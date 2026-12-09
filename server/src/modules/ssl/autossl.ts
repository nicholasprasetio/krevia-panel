/** AutoSSL: per-site issuance/renewal, the daily cycle and expiry notifications. */
import { all, get, json, run, update } from '../../core/db.ts';
import { auditSystem } from '../../core/audit.ts';
import { accountHasFeature } from '../../core/features.ts';
import { HttpError, pickMsg, type Msg } from '../../core/http.ts';
import { escapeHtml, mailLayout, notify, notifyStaff, sendMail } from '../../core/notify.ts';
import type { AccountRow, DomainRow, UserRow } from '../../core/types.ts';
import { siteOf } from '../../core/webserver.ts';
import { AcmeError, acmeIssue, checkDns, dnsProblemMsg, type AcmeTarget } from './acme.ts';
import { buildChain, certCoversHost, describeCert, keyMatchesCert, normalizePrivateKey } from './certs.ts';
import { renewServiceCerts } from './services.ts';
import { ACME_WEBROOT, patchSslState, sslSettings, sslState } from './settings.ts';
import {
  certForDomain,
  daysLeft,
  installDomainCert,
  msgEn,
  msgId,
  recordHistory,
  sitesOf,
  type CertRow,
  type Source,
} from './store.ts';

export interface SiteResult {
  domain_id: number;
  domain: string;
  status: 'issued' | 'renewed' | 'skipped' | 'failed';
  message: string;
  message_en: string;
  cert_id?: number;
  names?: string[];
}

const locks = new Set<number>();

// ------------------------------------------------------------------ eligibility

export function accountAutosslEnabled(accountId: number): boolean {
  const pref = get<{ autossl: number }>('SELECT autossl FROM ssl_account_prefs WHERE account_id = ?', accountId);
  return pref ? !!pref.autossl : true;
}

export function domainAutosslEnabled(domainId: number): boolean {
  const pref = get<{ autossl: number }>('SELECT autossl FROM ssl_domain_prefs WHERE domain_id = ?', domainId);
  return pref ? !!pref.autossl : true;
}

/** Reason why AutoSSL cannot run for this account at all (null = allowed). */
export function autosslBlockedReason(account: AccountRow): Msg | null {
  if (!sslSettings().autossl_enabled) {
    return { id: 'AutoSSL sedang dinonaktifkan oleh administrator server.', en: 'AutoSSL is currently disabled by the server administrator.' };
  }
  if (!accountAutosslEnabled(account.id)) {
    return { id: 'AutoSSL dinonaktifkan untuk akun ini oleh administrator.', en: 'AutoSSL has been disabled for this account by the administrator.' };
  }
  if (!accountHasFeature(account, 'autossl')) {
    return { id: 'Paket hosting Anda tidak menyertakan AutoSSL.', en: 'Your hosting package does not include AutoSSL.' };
  }
  if (account.status === 'suspended') {
    return { id: 'Akun sedang ditangguhkan, sertifikat tidak dapat diterbitkan.', en: 'The account is suspended; certificates cannot be issued.' };
  }
  return null;
}

/** Host names an AutoSSL certificate for this site should cover (before the DNS check). */
export function desiredNames(site: DomainRow): { name: string; kind: 'site' | 'mail' }[] {
  const s = sslSettings();
  const out: { name: string; kind: 'site' | 'mail' }[] = [{ name: site.name, kind: 'site' }];
  const add = (d: DomainRow) => {
    if (d.name !== site.name) out.push({ name: d.name, kind: 'site' });
    if (d.type !== 'subdomain' && s.include_www) out.push({ name: `www.${d.name}`, kind: 'site' });
  };
  if (site.type !== 'subdomain' && s.include_www) out.push({ name: `www.${site.name}`, kind: 'site' });
  for (const a of all<DomainRow>(`SELECT * FROM domains WHERE parent_id = ? AND type = 'alias' ORDER BY name`, site.id)) add(a);
  if (s.include_mail && (site.type === 'primary' || site.type === 'addon')) out.push({ name: `mail.${site.name}`, kind: 'mail' });
  return out;
}

// ------------------------------------------------------------------ issuance

function fail(site: DomainRow, account: AccountRow, existing: CertRow | undefined, message: Msg, o: { source: Source; userId?: number | null; detail?: string; names?: string[] }): SiteResult {
  recordHistory({
    account_id: account.id,
    domain_id: site.id,
    domain_name: site.name,
    action: existing ? 'renew' : 'issue',
    kind: 'autossl',
    provider: sslSettings().provider,
    status: 'failed',
    message,
    detail: o.detail,
    names: o.names,
    source: o.source,
    user_id: o.userId,
  });
  if (existing) run('UPDATE ssl_certs SET last_error = ? WHERE id = ?', msgId(message), existing.id);
  return { domain_id: site.id, domain: site.name, status: 'failed', message: msgId(message), message_en: msgEn(message) };
}

function skip(site: DomainRow, account: AccountRow, message: Msg, o: { source: Source; userId?: number | null; record: boolean; cert?: CertRow }): SiteResult {
  if (o.record) {
    recordHistory({ account_id: account.id, domain_id: site.id, domain_name: site.name, action: 'check', kind: o.cert?.kind ?? '', status: 'skipped', message, source: o.source, user_id: o.userId });
  }
  return { domain_id: site.id, domain: site.name, status: 'skipped', message: msgId(message), message_en: msgEn(message), cert_id: o.cert?.id };
}

export interface IssueOptions {
  source: Source;
  userId?: number | null;
  /** issue even if the current certificate is still fresh */
  force?: boolean;
  /** replace a valid custom certificate */
  replaceCustom?: boolean;
  /** record "skipped" results in the history (explicit requests) */
  recordSkips?: boolean;
}

/** Issue or renew the AutoSSL certificate of one site. Never throws for expected failures. */
export async function issueForSite(siteIn: DomainRow, account: AccountRow, opts: IssueOptions): Promise<SiteResult> {
  const site = siteOf(siteIn);
  const s = sslSettings();
  const base = { source: opts.source, userId: opts.userId };
  if (locks.has(site.id)) {
    return skip(site, account, { id: 'Penerbitan sertifikat untuk domain ini sedang berjalan.', en: 'A certificate request for this domain is already in progress.' }, { ...base, record: false });
  }
  locks.add(site.id);
  const existing = certForDomain(site.id);
  try {
    if (site.type === 'alias') {
      return skip(site, account, { id: 'Domain alias memakai sertifikat situs induknya.', en: 'Alias domains use the certificate of their parent site.' }, { ...base, record: false });
    }
    if (existing?.kind === 'custom' && daysLeft(existing.not_after) >= 0 && !opts.replaceCustom) {
      return skip(site, account, { id: 'Sertifikat kustom masih berlaku, AutoSSL tidak menggantinya.', en: 'The custom certificate is still valid; AutoSSL will not replace it.' }, { ...base, record: !!opts.recordSkips, cert: existing });
    }

    // DNS readiness: the primary name must point here; other names are dropped when they do not.
    const wanted = desiredNames(site);
    const checks = await checkDns(wanted.map((w) => w.name), account);
    const primary = checks[0];
    if (!primary.ok) {
      return fail(site, account, existing, dnsProblemMsg(primary), { ...base, names: wanted.map((w) => w.name) });
    }
    const okNames = wanted.filter((_, i) => checks[i].ok);
    const dropped = checks.filter((c) => !c.ok).map((c) => c.name);

    if (existing?.kind === 'autossl' && !opts.force) {
      const covered = json<string[]>(existing.names, []);
      const missing = okNames.some((n) => !covered.includes(n.name));
      if (daysLeft(existing.not_after) > s.renew_days_before && !missing) {
        return skip(site, account, { id: `Sertifikat masih berlaku ${daysLeft(existing.not_after)} hari lagi, belum perlu diperpanjang.`, en: `The certificate is valid for ${daysLeft(existing.not_after)} more days; no renewal needed.` }, { ...base, record: !!opts.recordSkips, cert: existing });
      }
    }

    // Every name uses the shared webroot (/var/lib/krevia-acme, served by core for all vhosts on port 80):
    // acme.sh runs as root and must never write into a customer-controlled document root.
    const targets: AcmeTarget[] = okNames.map((n) => ({ name: n.name, webroot: ACME_WEBROOT }));
    let issued;
    try {
      issued = await acmeIssue(targets, { accountId: account.id, stage: site.name });
    } catch (err) {
      if (err instanceof AcmeError) return fail(site, account, existing, err.msg, { ...base, detail: err.output, names: targets.map((t) => t.name) });
      throw err;
    }

    // Verify what the CA returned before touching the live site.
    const info = describeCert(issued.certPem);
    const key = normalizePrivateKey(issued.keyPem);
    if (!keyMatchesCert(issued.certPem, key.key) || !certCoversHost(issued.certPem, site.name)) {
      return fail(site, account, existing, { id: 'Sertifikat yang diterima tidak cocok dengan kunci atau domain. Penerbitan dibatalkan.', en: 'The received certificate does not match the key or the domain. Issuance was cancelled.' }, { ...base, detail: issued.output });
    }
    const chain = buildChain(issued.certPem, issued.chainPems);
    const action = existing ? 'renew' : 'issue';
    const note = dropped.length
      ? { id: `Sertifikat terpasang untuk ${info.names.join(', ')}. Dilewati karena DNS belum mengarah ke server: ${dropped.join(', ')}.`, en: `Certificate installed for ${info.names.join(', ')}. Skipped because DNS does not point to this server: ${dropped.join(', ')}.` }
      : undefined;
    let row: CertRow;
    try {
      row = await installDomainCert({
        account,
        site,
        certPem: issued.certPem,
        chainPems: chain.chain,
        keyPem: key.pem,
        kind: 'autossl',
        provider: s.provider,
        simulated: issued.simulated,
        autoRenew: existing && existing.kind === 'autossl' ? !!existing.auto_renew : true,
        chainComplete: chain.complete,
        action,
        source: opts.source,
        userId: opts.userId,
        message: note,
        detail: issued.output,
      });
    } catch (err) {
      if (err instanceof HttpError) return fail(site, account, existing, err.msg ?? { id: 'Konfigurasi web server menolak sertifikat baru; perubahan dibatalkan.', en: 'The web server rejected the new certificate; changes were rolled back.' }, { ...base, detail: issued.output });
      throw err;
    }
    auditSystem(`ssl.${action}`, { accountId: account.id, target: site.name, details: { provider: s.provider, simulated: issued.simulated, source: opts.source, names: info.names, user_id: opts.userId ?? null } });
    return {
      domain_id: site.id,
      domain: site.name,
      status: existing ? 'renewed' : 'issued',
      message: msgId(note ?? { id: `Sertifikat ${existing ? 'diperpanjang' : 'diterbitkan'} untuk ${info.names.join(', ')}.`, en: `Certificate ${existing ? 'renewed' : 'issued'} for ${info.names.join(', ')}.` }),
      message_en: msgEn(note ?? { id: '', en: `Certificate ${existing ? 'renewed' : 'issued'} for ${info.names.join(', ')}.` }),
      cert_id: row.id,
      names: info.names,
    };
  } finally {
    locks.delete(site.id);
  }
}

/** AutoSSL for a whole account (or the given sites). */
export async function issueForAccount(account: AccountRow, opts: IssueOptions & { domainIds?: number[]; onProgress?: (done: number, total: number, last: SiteResult) => void }): Promise<SiteResult[]> {
  let sites = sitesOf(account.id);
  if (opts.domainIds?.length) {
    const wanted = new Set(opts.domainIds.map((id) => siteOf(get<DomainRow>('SELECT * FROM domains WHERE id = ?', id) ?? ({} as DomainRow)).id));
    sites = sites.filter((d) => wanted.has(d.id));
  }
  const results: SiteResult[] = [];
  for (const site of sites) {
    const res = await issueForSite(site, account, opts);
    results.push(res);
    opts.onProgress?.(results.length, sites.length, res);
  }
  return results;
}

// ------------------------------------------------------------------ daily cycle

/** Hours to wait after N consecutive failures (6h, 12h, 24h … capped at 7 days). */
function backoffActive(domainId: number): boolean {
  const rows = all<{ status: string; created_at: string }>(
    `SELECT status, created_at FROM ssl_history WHERE domain_id = ? AND action IN ('issue','renew') ORDER BY id DESC LIMIT 8`,
    domainId,
  );
  let n = 0;
  for (const r of rows) {
    if (r.status === 'failed') n++;
    else break;
  }
  if (!n) return false;
  const waitHours = Math.min(6 * 2 ** (n - 1), 168);
  const last = new Date(rows[0].created_at.replace(' ', 'T') + 'Z').getTime();
  return Date.now() - last < waitHours * 3600_000;
}

/** Does this site need (re)issuance during the daily cycle? */
function needsCertificate(site: DomainRow): boolean {
  const cert = certForDomain(site.id);
  if (!cert) return true;
  const left = daysLeft(cert.not_after);
  if (cert.kind === 'selfsigned') return true;
  if (cert.kind === 'custom') return left < 0;
  if (!cert.auto_renew) return false;
  if (left <= sslSettings().renew_days_before) return true;
  // alias / www names added since the last issuance
  const covered = json<string[]>(cert.names, []);
  return desiredNames(site).some((n) => n.kind === 'site' && !covered.includes(n.name) && !covered.includes(`*.${n.name.split('.').slice(1).join('.')}`));
}

export interface CycleSummary {
  issued: number;
  renewed: number;
  failed: number;
  skipped: number;
  notified: number;
  services: number;
}

export async function runCycle(opts: { source: 'timer' | 'admin'; accountId?: number | null; resellerId?: number | null; userId?: number | null; onProgress?: (pct: number, msg: string) => void }): Promise<CycleSummary> {
  const s = sslSettings();
  const summary: CycleSummary = { issued: 0, renewed: 0, failed: 0, skipped: 0, notified: 0, services: 0 };
  const accounts = opts.accountId
    ? all<AccountRow>('SELECT * FROM accounts WHERE id = ?', opts.accountId)
    : opts.resellerId
      ? all<AccountRow>(`SELECT * FROM accounts WHERE status = 'active' AND reseller_id = ? ORDER BY id`, opts.resellerId)
      : all<AccountRow>(`SELECT * FROM accounts WHERE status = 'active' ORDER BY id`);
  let budget = s.max_issue_per_run;
  let i = 0;
  if (s.autossl_enabled) {
    for (const account of accounts) {
      i++;
      opts.onProgress?.(Math.round((i / Math.max(1, accounts.length)) * 80), `AutoSSL ${account.username}`);
      if (budget <= 0) break;
      if (autosslBlockedReason(account) || !accountHasFeature(account, 'ssl')) continue;
      for (const site of sitesOf(account.id)) {
        if (budget <= 0) break;
        if (!domainAutosslEnabled(site.id) || !needsCertificate(site) || backoffActive(site.id)) continue;
        const res = await issueForSite(site, account, { source: opts.source, userId: opts.userId ?? null, replaceCustom: true });
        if (res.status === 'issued') summary.issued++;
        else if (res.status === 'renewed') summary.renewed++;
        else if (res.status === 'failed') summary.failed++;
        else summary.skipped++;
        if (res.status === 'issued' || res.status === 'renewed' || res.status === 'failed') budget--;
      }
    }
  }
  const global = !opts.accountId && !opts.resellerId;
  if (global) {
    opts.onProgress?.(85, 'Sertifikat layanan');
    summary.services = await renewServiceCerts(opts.source).catch((err) => {
      console.error('[ssl] service certificate renewal failed', err);
      return 0;
    });
  }
  opts.onProgress?.(92, 'Notifikasi');
  summary.notified = await sendExpiryNotices(opts.accountId ?? null);
  if (global) {
    run(`DELETE FROM ssl_history WHERE created_at < datetime('now', '-180 days')`);
    patchSslState({ last_run_at: new Date().toISOString().replace('T', ' ').slice(0, 19), last_run_summary: summary });
  }
  return summary;
}

/** Timer entry: run the cycle at most once per ~day. */
export async function dailyTick() {
  const last = sslState().last_run_at;
  if (last && Date.now() - new Date(last.replace(' ', 'T') + 'Z').getTime() < 23 * 3600_000) return;
  await runCycle({ source: 'timer' });
}

// ------------------------------------------------------------------ expiry notifications

async function notifyOwner(user: UserRow, account: AccountRow, row: CertRow, left: number, locale: 'id' | 'en') {
  const expired = left < 0;
  const autossl = row.kind === 'autossl';
  const date = row.not_after.slice(0, 10);
  const title: Msg = expired
    ? { id: `Sertifikat SSL ${row.name} telah kedaluwarsa`, en: `The SSL certificate for ${row.name} has expired` }
    : { id: `Sertifikat SSL ${row.name} segera kedaluwarsa`, en: `The SSL certificate for ${row.name} is about to expire` };
  const body: Msg = expired
    ? { id: `Sertifikat untuk ${row.name} kedaluwarsa pada ${date}. Pengunjung akan melihat peringatan keamanan. ${autossl ? 'Buka menu SSL/TLS lalu jalankan AutoSSL, atau hubungi penyedia hosting.' : 'Pasang sertifikat baru atau gunakan AutoSSL.'}` , en: `The certificate for ${row.name} expired on ${date}. Visitors will see a security warning. ${autossl ? 'Open SSL/TLS and run AutoSSL, or contact your hosting provider.' : 'Install a new certificate or use AutoSSL.'}` }
    : { id: `Sertifikat untuk ${row.name} akan kedaluwarsa dalam ${left} hari (${date}). ${autossl ? 'Perpanjangan otomatis belum berhasil; periksa DNS domain dan jalankan AutoSSL.' : 'Pasang sertifikat baru atau gunakan AutoSSL agar situs tetap aman.'}`, en: `The certificate for ${row.name} expires in ${left} days (${date}). ${autossl ? 'Automatic renewal has not succeeded; check the domain DNS and run AutoSSL.' : 'Install a new certificate or use AutoSSL to keep the site secure.'}` };
  notify(user.id, { level: left <= 3 ? 'danger' : 'warning', title: pickMsg(title, locale), body: pickMsg(body, locale), link: `/hosting/${account.id}/ssl` });
  try {
    await sendMail({
      to: user.email,
      subject: pickMsg(title, locale),
      text: pickMsg(body, locale),
      html: mailLayout(pickMsg(title, locale), `<p>${escapeHtml(pickMsg(body, locale))}</p>`),
    });
  } catch (err) {
    console.error('[ssl] expiry mail failed', err);
  }
}

/** Notify owners (and super admins for service certificates) when a certificate crosses an expiry threshold. */
export async function sendExpiryNotices(accountId: number | null = null): Promise<number> {
  const s = sslSettings();
  const thresholds = [...s.notify_days].sort((a, b) => b - a);
  if (!thresholds.length) return 0;
  const widest = thresholds[0];
  const rows = all<CertRow>(
    `SELECT * FROM ssl_certs WHERE not_after < datetime('now', ?) ${accountId ? 'AND account_id = ?' : ''} ORDER BY not_after`,
    `+${widest} days`,
    ...(accountId ? [accountId] : []),
  );
  let sent = 0;
  for (const row of rows) {
    const left = daysLeft(row.not_after);
    // AutoSSL certificates renew themselves; only warn once renewal has clearly failed (<= 7 days).
    if (row.kind === 'autossl' && row.auto_renew && left > 7) continue;
    const bucket = left < 0 ? 0 : (thresholds.filter((t) => left <= t).pop() ?? widest);
    if (row.notified_days !== null && row.notified_days <= bucket) continue;
    if (row.scope === 'service') {
      notifyStaff({ level: left <= 3 ? 'danger' : 'warning', title: `Sertifikat layanan ${row.service} (${row.name}) ${left < 0 ? 'kedaluwarsa' : `kedaluwarsa dalam ${left} hari`}`, body: 'Perbarui sertifikat layanan di menu Admin > SSL > Sertifikat Layanan.', link: '/admin/ssl' });
    } else {
      const account = get<AccountRow>('SELECT * FROM accounts WHERE id = ?', row.account_id);
      const owner = account ? get<UserRow>('SELECT * FROM users WHERE id = ?', account.owner_id) : undefined;
      if (!account || !owner) continue;
      await notifyOwner(owner, account, row, left, owner.locale === 'en' ? 'en' : 'id');
    }
    update('ssl_certs', row.id, { notified_days: bucket });
    sent++;
  }
  return sent;
}

