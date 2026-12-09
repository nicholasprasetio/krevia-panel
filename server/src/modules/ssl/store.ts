/** Certificate storage: DB rows, files in /etc/krevia/ssl/<domain>/, history, install/remove with rollback. */
import { all, get, insert, json, run, tx, update } from '../../core/db.ts';
import { pickMsg, type Msg } from '../../core/http.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { fromSqlDate } from '../../core/util.ts';
import { rebuildSite } from '../../core/webserver.ts';
import { describeCert } from './certs.ts';
import { rebuildMailSni } from './mailsni.ts';
import { ACME_HOME, SSL_ROOT, sslSettings } from './settings.ts';

export type CertKind = 'autossl' | 'custom' | 'selfsigned';
export type CertStatus = 'valid' | 'expiring' | 'expired' | 'selfsigned';
export type Source = 'user' | 'admin' | 'timer' | 'event';

export interface CertRow {
  id: number;
  scope: 'domain' | 'service';
  account_id: number | null;
  domain_id: number | null;
  service: string | null;
  name: string;
  kind: CertKind;
  provider: string;
  names: string;
  subject_cn: string;
  issuer_cn: string;
  issuer_org: string;
  serial: string;
  fingerprint: string;
  key_type: string;
  key_bits: number;
  not_before: string;
  not_after: string;
  auto_renew: number;
  simulated: number;
  chain_complete: number;
  notified_days: number | null;
  last_renewed_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export const msgId = (m: Msg) => pickMsg(m, 'id');
export const msgEn = (m: Msg) => pickMsg(m, 'en');

// ------------------------------------------------------------------ paths

export function domainCertDir(name: string) {
  return `${SSL_ROOT}/${name}`;
}
export const certFiles = (dir: string) => ({
  fullchain: `${dir}/fullchain.pem`,
  key: `${dir}/privkey.pem`,
  cert: `${dir}/cert.pem`,
  chain: `${dir}/chain.pem`,
});
export function certDirOf(row: Pick<CertRow, 'scope' | 'name' | 'service'>) {
  return row.scope === 'service' ? `${SSL_ROOT}/_service/${row.service}` : domainCertDir(row.name);
}

// ------------------------------------------------------------------ status

export function daysLeft(notAfter: string, now = new Date()): number {
  const end = fromSqlDate(notAfter)!.getTime();
  return Math.floor((end - now.getTime()) / 86400_000);
}

export function certStatus(row: Pick<CertRow, 'kind' | 'not_after'>, expiringDays = sslSettings().expiring_days): CertStatus {
  const d = daysLeft(row.not_after);
  if (d < 0) return 'expired';
  if (d < expiringDays) return 'expiring';
  return row.kind === 'selfsigned' ? 'selfsigned' : 'valid';
}

export function serializeCert(row: CertRow, extra: { domain?: string; staff?: boolean } = {}) {
  const d = daysLeft(row.not_after);
  const dir = certDirOf(row);
  return {
    id: row.id,
    scope: row.scope,
    account_id: row.account_id,
    domain_id: row.domain_id,
    domain: extra.domain ?? row.name,
    service: row.service,
    kind: row.kind,
    provider: row.provider,
    names: json<string[]>(row.names, []),
    subject_cn: row.subject_cn,
    issuer_cn: row.issuer_cn,
    issuer_org: row.issuer_org,
    serial: row.serial,
    fingerprint_sha256: row.fingerprint,
    key_type: row.key_type,
    key_bits: row.key_bits,
    not_before: row.not_before,
    not_after: row.not_after,
    days_left: d,
    status: certStatus(row),
    auto_renew: !!row.auto_renew,
    simulated: !!row.simulated,
    chain_complete: !!row.chain_complete,
    last_renewed_at: row.last_renewed_at,
    last_error: row.last_error,
    created_at: row.created_at,
    updated_at: row.updated_at,
    ...(extra.staff ? { files: { fullchain: certFiles(dir).fullchain, privkey: certFiles(dir).key } } : {}),
  };
}

export function certForDomain(domainId: number): CertRow | undefined {
  return get<CertRow>('SELECT * FROM ssl_certs WHERE domain_id = ?', domainId);
}

// ------------------------------------------------------------------ history

export interface HistoryInput {
  account_id?: number | null;
  domain_id?: number | null;
  domain_name: string;
  action: 'issue' | 'renew' | 'install' | 'selfsigned' | 'delete' | 'check';
  kind?: string;
  provider?: string;
  status: 'success' | 'failed' | 'skipped';
  message: Msg;
  detail?: string;
  names?: string[];
  not_after?: string | null;
  simulated?: boolean;
  source: Source;
  user_id?: number | null;
}

export function recordHistory(h: HistoryInput): number {
  return insert('ssl_history', {
    account_id: h.account_id ?? null,
    domain_id: h.domain_id ?? null,
    domain_name: h.domain_name,
    action: h.action,
    kind: h.kind ?? '',
    provider: h.provider ?? '',
    status: h.status,
    message: msgId(h.message),
    message_en: msgEn(h.message),
    detail: (h.detail ?? '').slice(-2000),
    names: h.names ?? [],
    not_after: h.not_after ?? null,
    simulated: h.simulated ?? false,
    source: h.source,
    user_id: h.user_id ?? null,
  });
}

export function serializeHistory(row: Record<string, any>, locale: 'id' | 'en' = 'id') {
  return {
    id: row.id,
    account_id: row.account_id,
    account: row.account_username ?? undefined,
    domain_id: row.domain_id,
    domain: row.domain_name,
    action: row.action,
    kind: row.kind,
    provider: row.provider,
    status: row.status,
    message: locale === 'en' && row.message_en ? row.message_en : row.message,
    detail: row.detail,
    names: json<string[]>(row.names, []),
    not_after: row.not_after,
    simulated: !!row.simulated,
    source: row.source,
    created_at: row.created_at,
  };
}

// ------------------------------------------------------------------ files

type Snapshot = Record<string, string | null>;

async function snapshotDir(dir: string): Promise<Snapshot> {
  const f = certFiles(dir);
  const snap: Snapshot = {};
  for (const p of Object.values(f)) snap[p] = await sys.readFile(p);
  return snap;
}

async function restoreDir(snap: Snapshot) {
  for (const [p, content] of Object.entries(snap)) {
    if (content === null) {
      if (await sys.exists(p)) await sys.remove(p);
    } else await sys.writeFile(p, content, { mode: p.endsWith('privkey.pem') ? 0o600 : 0o644 });
  }
}

export async function writeCertFiles(dir: string, p: { leaf: string; chain: string[]; keyPem: string }) {
  const f = certFiles(dir);
  await sys.mkdir(dir, { mode: 0o700 });
  const chainText = p.chain.join('');
  await sys.writeFile(f.key, p.keyPem, { mode: 0o600 });
  await sys.writeFile(f.cert, p.leaf, { mode: 0o644 });
  await sys.writeFile(f.fullchain, p.leaf + chainText, { mode: 0o644 });
  if (chainText) await sys.writeFile(f.chain, chainText, { mode: 0o644 });
  else if (await sys.exists(f.chain)) await sys.remove(f.chain);
}

export async function removeCertFiles(dir: string) {
  if (await sys.exists(dir)) await sys.remove(dir, { recursive: true });
}

// ------------------------------------------------------------------ install / remove

export interface InstallArgs {
  account: AccountRow;
  site: DomainRow;
  certPem: string;
  chainPems: string[];
  /** unencrypted PKCS#8 PEM */
  keyPem: string;
  kind: CertKind;
  provider: string;
  simulated?: boolean;
  autoRenew?: boolean;
  chainComplete?: boolean;
  action: 'issue' | 'renew' | 'install' | 'selfsigned';
  source: Source;
  userId?: number | null;
  message?: Msg;
  detail?: string;
}

/**
 * Write the certificate files, store/replace the DB row, switch the site to HTTPS and rebuild nginx.
 * Everything is rolled back (files, row, flag) when nginx rejects the new configuration.
 */
export async function installDomainCert(a: InstallArgs): Promise<CertRow> {
  const info = describeCert(a.certPem);
  const dir = domainCertDir(a.site.name);
  const prevRow = certForDomain(a.site.id);
  const prevFiles = await snapshotDir(dir);
  const prevFlag = a.site.ssl_enabled;
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19);

  await writeCertFiles(dir, { leaf: a.certPem, chain: a.chainPems, keyPem: a.keyPem });
  const data = {
    scope: 'domain',
    account_id: a.account.id,
    domain_id: a.site.id,
    service: null,
    name: a.site.name,
    kind: a.kind,
    provider: a.provider,
    names: info.names,
    subject_cn: info.subject_cn,
    issuer_cn: info.issuer_cn,
    issuer_org: info.issuer_org,
    serial: info.serial,
    fingerprint: info.fingerprint,
    key_type: info.key_type,
    key_bits: info.key_bits,
    not_before: info.not_before,
    not_after: info.not_after,
    auto_renew: a.autoRenew ?? a.kind === 'autossl',
    simulated: a.simulated ?? false,
    chain_complete: a.chainComplete ?? true,
    notified_days: null,
    last_renewed_at: a.action === 'renew' || a.action === 'issue' ? now : (prevRow?.last_renewed_at ?? null),
    last_error: null,
  };
  let id: number;
  tx(() => {
    if (prevRow) {
      update('ssl_certs', prevRow.id, data);
      id = prevRow.id;
    } else id = insert('ssl_certs', data);
    run('UPDATE domains SET ssl_enabled = 1 WHERE id = ?', a.site.id);
  });
  try {
    await rebuildSite(a.site.id);
  } catch (err) {
    await restoreDir(prevFiles);
    if (!prevFiles[certFiles(dir).fullchain] && (await sys.exists(dir))) await removeCertFiles(dir);
    tx(() => {
      if (prevRow) {
        run('DELETE FROM ssl_certs WHERE id = ?', prevRow.id);
        insert('ssl_certs', { ...(prevRow as unknown as Record<string, any>) });
      } else run('DELETE FROM ssl_certs WHERE id = ?', id!);
      run('UPDATE domains SET ssl_enabled = ? WHERE id = ?', prevFlag, a.site.id);
    });
    throw err;
  }
  const row = get<CertRow>('SELECT * FROM ssl_certs WHERE id = ?', id!)!;
  recordHistory({
    account_id: a.account.id,
    domain_id: a.site.id,
    domain_name: a.site.name,
    action: a.action,
    kind: a.kind,
    provider: a.provider,
    status: 'success',
    message:
      a.message ??
      (a.action === 'install'
        ? { id: 'Sertifikat kustom dipasang.', en: 'Custom certificate installed.' }
        : a.action === 'selfsigned'
          ? { id: 'Sertifikat self-signed dibuat dan dipasang.', en: 'Self-signed certificate created and installed.' }
          : { id: `Sertifikat berhasil ${a.action === 'renew' ? 'diperpanjang' : 'diterbitkan'} dan dipasang.`, en: `Certificate ${a.action === 'renew' ? 'renewed' : 'issued'} and installed.` }),
    detail: a.detail,
    names: info.names,
    not_after: info.not_after,
    simulated: a.simulated,
    source: a.source,
    user_id: a.userId,
  });
  await rebuildMailSni().catch((err) => console.error('[ssl] mail SNI rebuild failed', err));
  return row;
}

/**
 * Forget a name in the acme.sh home: `acme.sh --remove` only drops it from the renewal list and leaves
 * `<home>/<name>_ecc` (or `<name>`) with the private key behind, so delete those directories as well.
 */
export async function forgetAcmeName(name: string, accountId: number | null): Promise<void> {
  await sys.exec('acme.sh', ['--home', ACME_HOME, '--remove', '-d', name, '--ecc'], { accountId, allowFail: true });
  await sys.exec('acme.sh', ['--home', ACME_HOME, '--remove', '-d', name], { accountId, allowFail: true });
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(name) || name.includes('..')) return;
  for (const dir of [`${ACME_HOME}/${name}_ecc`, `${ACME_HOME}/${name}`]) {
    await sys.remove(dir, { recursive: true }).catch(() => undefined);
  }
}

/** Remove the certificate of a site: back to plain HTTP, delete files. Returns false when there was none. */
export async function removeDomainCert(
  site: DomainRow,
  account: AccountRow | undefined,
  opts: { source: Source; userId?: number | null; skipRebuild?: boolean; quiet?: boolean },
): Promise<boolean> {
  const row = certForDomain(site.id);
  if (!row) return false;
  const dir = domainCertDir(site.name);
  if (!opts.skipRebuild) {
    run('UPDATE domains SET ssl_enabled = 0 WHERE id = ?', site.id);
    try {
      await rebuildSite(site.id);
    } catch (err) {
      run('UPDATE domains SET ssl_enabled = 1 WHERE id = ?', site.id);
      throw err;
    }
  }
  await removeCertFiles(dir);
  run('DELETE FROM ssl_certs WHERE id = ?', row.id);
  if (row.kind === 'autossl' && !row.simulated) await forgetAcmeName(site.name, account?.id ?? null);
  if (!opts.quiet) {
    recordHistory({
      account_id: account?.id ?? row.account_id,
      domain_id: site.id,
      domain_name: site.name,
      action: 'delete',
      kind: row.kind,
      provider: row.provider,
      status: 'success',
      message: { id: 'Sertifikat dihapus. Situs kembali tanpa HTTPS.', en: 'Certificate removed. The site no longer serves HTTPS.' },
      source: opts.source,
      user_id: opts.userId,
    });
  }
  await rebuildMailSni().catch((err) => console.error('[ssl] mail SNI rebuild failed', err));
  return true;
}

/** Domain rows of an account that are real sites (aliases are served by their parent). */
export function sitesOf(accountId: number): DomainRow[] {
  return all<DomainRow>(`SELECT * FROM domains WHERE account_id = ? AND type != 'alias' ORDER BY type = 'primary' DESC, name`, accountId);
}
