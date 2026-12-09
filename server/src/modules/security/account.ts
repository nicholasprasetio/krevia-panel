/** Hosting-area security: IP blocker, AI-bot blocking, per-site ModSecurity, security score + nginx contributor. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { loadAccount } from '../../core/auth.ts';
import { all, get, insert, json, paginate, run, scalar, update } from '../../core/db.ts';
import { registerUsageProvider } from '../../core/features.ts';
import { httpError, listQuery, likeTerm, parse, sortColumn } from '../../core/http.ts';
import { getSetting, type ServerSettings } from '../../core/settings.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { rebuildAccount, rebuildSite, registerVhostContributor } from '../../core/webserver.ts';
import { AI_BOTS, AI_BOT_KEYS, AI_PRESETS, MAX_BLOCKED_IPS, malwareSettings, modsecSettings, sshSettings } from './catalog.ts';
import { listModsecEvents, modsecInstalled } from './modsec.ts';
import { cidrOverlaps, isCatchAll, ipInCidr, normalizeIpOrCidr, oneLine, rangeToCidrs } from './util.ts';

interface BlockedRow {
  id: number;
  account_id: number;
  ip: string;
  note: string;
  created_at: string;
}
interface DomSettings {
  domain_id: number;
  account_id: number;
  ai_enabled: number;
  ai_bots: string;
  ai_robots_hint: number;
  modsec_enabled: number;
  modsec_disabled_rules: string;
}

registerUsageProvider('blocked_ips', (a) => Number(scalar('SELECT COUNT(*) FROM sec_blocked_ips WHERE account_id = ?', a.id) ?? 0));

// ---------------------------------------------------------------- nginx contributor

/** Which bots (with a user-agent) are blocked for a site. */
export function blockedUaTokens(keys: string[]): string[] {
  return AI_BOTS.filter((b) => b.ua && keys.includes(b.key)).map((b) => b.ua!);
}

registerVhostContributor(
  'security',
  (ctx) => {
    const server: string[] = [];
    const ips = all<{ ip: string }>('SELECT ip FROM sec_blocked_ips WHERE account_id = ? ORDER BY id', ctx.account.id);
    if (ips.length) {
      server.push('# krevia security: IP blocker');
      for (const r of ips) server.push(`deny ${r.ip};`);
    }
    const ds = get<DomSettings>('SELECT * FROM sec_domain_settings WHERE domain_id = ?', ctx.domain.id);
    if (ds?.ai_enabled) {
      const keys = json<string[]>(ds.ai_bots, []);
      const tokens = blockedUaTokens(keys);
      server.push('# krevia security: AI bot blocking');
      if (tokens.length) server.push(`if ($http_user_agent ~* "(${tokens.join('|')})") { return 403; }`);
      if (ds.ai_robots_hint) server.push('add_header X-Robots-Tag "noai, noimageai" always;');
    }
    if (ds?.modsec_enabled && modsecSettings().enabled) {
      server.push('# krevia security: ModSecurity');
      server.push('modsecurity on;'); // rule set comes from the http{}-level include (MODSEC_HTTP_CONF)
      const rules = json<number[]>(ds.modsec_disabled_rules, []).filter((n) => Number.isInteger(n) && n > 0);
      if (rules.length) server.push(`modsecurity_rules 'SecRuleRemoveById ${rules.join(' ')}';`);
    }
    return server.length ? { server } : null;
  },
  10,
);

async function rebuildOrRevert(accountId: number, revert: () => void) {
  try {
    await rebuildAccount(accountId);
  } catch (e) {
    revert();
    await rebuildAccount(accountId).catch(() => undefined);
    throw e;
  }
}

function sites(accountId: number): DomainRow[] {
  return all<DomainRow>("SELECT * FROM domains WHERE account_id = ? AND type != 'alias' ORDER BY type = 'primary' DESC, name", accountId);
}

function siteOfAccount(account: AccountRow, id: unknown): DomainRow {
  const d = get<DomainRow>('SELECT * FROM domains WHERE id = ? AND account_id = ?', Number(id), account.id);
  if (!d) throw httpError.notFound();
  if (d.type === 'alias') {
    throw httpError.badRequest({ id: 'Domain alias mengikuti pengaturan situs induknya. Ubah pengaturan pada domain induk.', en: 'An alias domain follows its parent site. Change the setting on the parent domain.' });
  }
  return d;
}

function publicDomSettings(d: DomainRow, s: DomSettings | undefined) {
  return {
    id: d.id,
    name: d.name,
    type: d.type,
    ai: { enabled: !!s?.ai_enabled, bots: json<string[]>(s?.ai_bots, []), robots_hint: s ? !!s.ai_robots_hint : true },
    modsec: { enabled: !!s?.modsec_enabled, disabled_rules: json<number[]>(s?.modsec_disabled_rules, []) },
  };
}

function saveDomSettings(account: AccountRow, domain: DomainRow, patch: Record<string, unknown>) {
  const existing = get<DomSettings>('SELECT * FROM sec_domain_settings WHERE domain_id = ?', domain.id);
  const data = { ...patch, updated_at: new Date().toISOString().slice(0, 19).replace('T', ' ') };
  if (existing) update('sec_domain_settings', domain.id, data, 'domain_id');
  else insert('sec_domain_settings', { domain_id: domain.id, account_id: account.id, ...data });
  return existing;
}

function restoreDomSettings(domainId: number, prev: DomSettings | undefined) {
  if (!prev) run('DELETE FROM sec_domain_settings WHERE domain_id = ?', domainId);
  else update('sec_domain_settings', domainId, { ...prev, domain_id: undefined } as any, 'domain_id');
}

// ---------------------------------------------------------------- score card

export interface ScoreCheck {
  key: string;
  status: 'ok' | 'warn' | 'fail' | 'info';
  weight: number;
  title: { id: string; en: string };
  detail: { id: string; en: string };
  link: string | null;
}

export function securityScore(account: AccountRow) {
  const checks: ScoreCheck[] = [];
  const list = sites(account.id);
  const owner = get<{ totp_enabled: number }>('SELECT totp_enabled FROM users WHERE id = ?', account.owner_id);

  checks.push(
    owner?.totp_enabled
      ? { key: '2fa', status: 'ok', weight: 25, title: { id: 'Autentikasi dua faktor (2FA)', en: 'Two-factor authentication (2FA)' }, detail: { id: '2FA aktif untuk pemilik akun.', en: '2FA is enabled for the account owner.' }, link: null }
      : { key: '2fa', status: 'warn', weight: 25, title: { id: 'Autentikasi dua faktor (2FA)', en: 'Two-factor authentication (2FA)' }, detail: { id: 'Aktifkan 2FA agar login tetap aman walau kata sandi bocor.', en: 'Enable 2FA so a leaked password alone cannot log in.' }, link: '/me/security' },
  );

  const ssl = list.filter((d) => d.ssl_enabled).length;
  checks.push({
    key: 'ssl', status: ssl === list.length && list.length > 0 ? 'ok' : ssl > 0 ? 'warn' : 'fail', weight: 25,
    title: { id: 'Sertifikat SSL', en: 'SSL certificates' },
    detail: { id: `${ssl} dari ${list.length} domain memakai SSL.`, en: `${ssl} of ${list.length} domains use SSL.` },
    link: ssl === list.length ? null : `/hosting/${account.id}/ssl`,
  });
  const https = list.filter((d) => d.force_https).length;
  checks.push({
    key: 'https_redirect', status: https === list.length && list.length > 0 ? 'ok' : https > 0 ? 'warn' : 'fail', weight: 10,
    title: { id: 'Paksa HTTPS', en: 'Force HTTPS' },
    detail: { id: `${https} dari ${list.length} domain dialihkan otomatis ke HTTPS.`, en: `${https} of ${list.length} domains redirect to HTTPS.` },
    link: https === list.length ? null : `/hosting/${account.id}/domains`,
  });

  const gm = modsecSettings();
  if (gm.enabled) {
    const on = scalar('SELECT COUNT(*) FROM sec_domain_settings WHERE account_id = ? AND modsec_enabled = 1', account.id) as number;
    checks.push({
      key: 'modsecurity', status: on >= list.length && list.length ? 'ok' : on > 0 ? 'warn' : 'warn', weight: 15,
      title: { id: 'Firewall aplikasi web (ModSecurity)', en: 'Web application firewall (ModSecurity)' },
      detail: { id: `ModSecurity aktif di ${on} dari ${list.length} situs.`, en: `ModSecurity is on for ${on} of ${list.length} sites.` },
      link: on >= list.length ? null : `/hosting/${account.id}/security/modsecurity`,
    });
  }
  const ai = scalar('SELECT COUNT(*) FROM sec_domain_settings WHERE account_id = ? AND ai_enabled = 1', account.id) as number;
  checks.push({
    key: 'ai_bots', status: ai > 0 ? 'ok' : 'info', weight: 5,
    title: { id: 'Blokir bot AI', en: 'AI bot blocking' },
    detail: { id: ai > 0 ? `Bot AI diblokir di ${ai} situs.` : 'Konten Anda masih bisa dipakai melatih model AI. Aktifkan jika tidak ingin.', en: ai > 0 ? `AI bots are blocked on ${ai} sites.` : 'Your content may still be used to train AI models. Enable blocking if you do not want that.' },
    link: ai > 0 ? null : `/hosting/${account.id}/security/ai-bots`,
  });

  if (account.shell_access) {
    const keys = scalar('SELECT COUNT(*) FROM sec_ssh_keys WHERE account_id = ?', account.id) as number;
    checks.push({
      key: 'ssh_keys', status: keys > 0 ? 'ok' : 'warn', weight: 10,
      title: { id: 'Login SSH dengan kunci', en: 'SSH key login' },
      detail: { id: keys > 0 ? `${keys} kunci SSH terdaftar.` : 'Akses SSH aktif tetapi belum ada kunci SSH. Kunci lebih aman daripada kata sandi.', en: keys > 0 ? `${keys} SSH keys registered.` : 'SSH access is on but no SSH key is registered. Keys are safer than passwords.' },
      link: keys > 0 ? null : `/hosting/${account.id}/security/ssh`,
    });
  }

  const threats = scalar("SELECT COUNT(*) FROM sec_threats WHERE account_id = ? AND status = 'found'", account.id) as number;
  const lastScan = get<{ finished_at: string }>("SELECT finished_at FROM sec_scans WHERE status = 'done' AND (account_id = ? OR scope = 'all') ORDER BY id DESC LIMIT 1", account.id);
  const fresh = lastScan && Date.now() - Date.parse(lastScan.finished_at.replace(' ', 'T') + 'Z') < 7 * 86400_000;
  checks.push({
    key: 'malware', status: threats > 0 ? 'fail' : fresh ? 'ok' : 'warn', weight: 20,
    title: { id: 'Pemindaian malware', en: 'Malware scan' },
    detail: threats > 0
      ? { id: `${threats} file berbahaya ditemukan dan belum ditangani.`, en: `${threats} malicious files were found and not handled yet.` }
      : fresh ? { id: 'Tidak ada ancaman pada pemindaian terakhir.', en: 'No threats in the latest scan.' }
      : { id: 'Belum ada pemindaian dalam 7 hari terakhir.', en: 'No scan in the last 7 days.' },
    link: threats > 0 || !fresh ? `/hosting/${account.id}/security/malware` : null,
  });

  const scored = checks.filter((c) => c.status !== 'info' || c.weight > 0);
  const total = scored.reduce((s, c) => s + c.weight, 0);
  const earned = scored.reduce((s, c) => s + (c.status === 'ok' ? c.weight : c.status === 'warn' ? c.weight / 2 : c.status === 'info' ? c.weight / 2 : 0), 0);
  const score = total ? Math.round((earned / total) * 100) : 0;
  const grade = score >= 90 ? 'A' : score >= 75 ? 'B' : score >= 60 ? 'C' : score >= 40 ? 'D' : 'E';
  return { score, grade, checks };
}

// ---------------------------------------------------------------- IP entries

function expandIpInput(raw: string): string[] {
  const s = raw.trim();
  if (s.includes('-') && !s.includes('/')) {
    const [a, b] = s.split('-').map((x) => x.trim());
    const cidrs = a && b ? rangeToCidrs(a, b) : null;
    if (!cidrs) throw httpError.badRequest({ id: 'Rentang IP tidak valid. Contoh: 203.0.113.10-203.0.113.50', en: 'Invalid IP range. Example: 203.0.113.10-203.0.113.50' });
    if (cidrs.length > 64) throw httpError.badRequest({ id: 'Rentang IP terlalu lebar (maksimal 64 blok CIDR). Gunakan notasi CIDR.', en: 'IP range is too wide (max 64 CIDR blocks). Use CIDR notation.' });
    return cidrs;
  }
  const n = normalizeIpOrCidr(s);
  if (!n) throw httpError.badRequest({ id: 'Alamat IP atau CIDR tidak valid. Contoh: 203.0.113.7 atau 203.0.113.0/24', en: 'Invalid IP address or CIDR. Example: 203.0.113.7 or 203.0.113.0/24' });
  return [n];
}

function protectedAddresses(account: AccountRow): string[] {
  const s = getSetting<ServerSettings>('server');
  return [s.ip_address, s.ipv6_address, account.ip_address ?? ''].filter(Boolean);
}

// ---------------------------------------------------------------- routes

export function registerAccountRoutes(app: FastifyInstance) {
  const A = '/accounts/:accountId/security';
  const load = (req: any, write = false, feature = 'security') => loadAccount(req, (req.params as any).accountId, { feature, write });

  app.get(`${A}/overview`, async (req) => {
    const account = load(req);
    const card = securityScore(account);
    return {
      ...card,
      counts: {
        blocked_ips: Number(scalar('SELECT COUNT(*) FROM sec_blocked_ips WHERE account_id = ?', account.id)),
        ssh_keys: Number(scalar('SELECT COUNT(*) FROM sec_ssh_keys WHERE account_id = ?', account.id)),
        ai_sites: Number(scalar('SELECT COUNT(*) FROM sec_domain_settings WHERE account_id = ? AND ai_enabled = 1', account.id)),
        modsec_sites: Number(scalar('SELECT COUNT(*) FROM sec_domain_settings WHERE account_id = ? AND modsec_enabled = 1', account.id)),
        open_threats: Number(scalar("SELECT COUNT(*) FROM sec_threats WHERE account_id = ? AND status = 'found'", account.id)),
      },
      ssh: { enabled: !!account.shell_access, port: sshSettings().port },
      modsecurity_available: modsecSettings().enabled,
      malware_schedule: malwareSettings().schedule,
    };
  });

  // ------------------------------------------------------------ IP blocker
  app.get(`${A}/blocked-ips`, async (req) => {
    const account = load(req);
    const q = listQuery(req);
    const where = ['account_id = ?'];
    const params: (string | number)[] = [account.id];
    if (q.search) {
      where.push("(ip LIKE ? ESCAPE '\\' OR note LIKE ? ESCAPE '\\')");
      params.push(`%${likeTerm(q.search)}%`, `%${likeTerm(q.search)}%`);
    }
    const order = sortColumn(q.sort, { ip: 'ip', created_at: 'id', note: 'note' }, 'id');
    const page = paginate<BlockedRow>(`SELECT * FROM sec_blocked_ips WHERE ${where.join(' AND ')}`, params, { page: q.page, perPage: q.perPage, orderBy: `${order} ${q.sort ? q.order : 'DESC'}` });
    return { ...page, limit: MAX_BLOCKED_IPS };
  });

  app.post(`${A}/blocked-ips`, async (req, reply) => {
    const account = load(req, true);
    const body = parse(z.object({ ip: z.string().trim().min(2).max(100), note: z.string().trim().max(200).default('') }), req.body, req);
    const entries = expandIpInput(body.ip);
    const guards = protectedAddresses(account);
    for (const e of entries) {
      if (isCatchAll(e)) throw httpError.badRequest({ id: 'Rentang ini mencakup hampir seluruh internet dan akan memblokir semua pengunjung.', en: 'This range covers nearly the whole internet and would block every visitor.' });
      if (ipInCidr('127.0.0.1', e) || ipInCidr('::1', e)) throw httpError.badRequest({ id: 'Alamat loopback (127.0.0.1) tidak boleh diblokir.', en: 'The loopback address (127.0.0.1) cannot be blocked.' });
      if (guards.some((g) => cidrOverlaps(e, g))) throw httpError.badRequest({ id: 'Alamat IP server ini tidak boleh diblokir karena situs Anda membutuhkannya.', en: "This server's own IP address cannot be blocked because your site needs it." });
    }
    const existing = all<{ ip: string }>('SELECT ip FROM sec_blocked_ips WHERE account_id = ?', account.id).map((r) => r.ip);
    const added: BlockedRow[] = [];
    const skipped: { ip: string; reason: string }[] = [];
    for (const e of entries) {
      if (existing.includes(e)) {
        if (entries.length === 1) throw httpError.conflict({ id: `IP ${e} sudah ada dalam daftar blokir.`, en: `IP ${e} is already blocked.` });
        skipped.push({ ip: e, reason: 'duplicate' });
        continue;
      }
      if (existing.length + added.length >= MAX_BLOCKED_IPS) throw httpError.limit({ id: `Batas ${MAX_BLOCKED_IPS} IP terblokir per akun tercapai.`, en: `The limit of ${MAX_BLOCKED_IPS} blocked IPs per account was reached.` });
      const id = insert('sec_blocked_ips', { account_id: account.id, ip: e, note: oneLine(body.note), created_by: req.user?.id ?? null });
      added.push(get<BlockedRow>('SELECT * FROM sec_blocked_ips WHERE id = ?', id)!);
      existing.push(e);
    }
    if (added.length) await rebuildOrRevert(account.id, () => added.forEach((r) => run('DELETE FROM sec_blocked_ips WHERE id = ?', r.id)));
    audit(req, 'security.ip.block', { accountId: account.id, target: body.ip, details: { added: added.map((r) => r.ip) } });
    reply.code(201);
    return { items: added, skipped };
  });

  app.delete(`${A}/blocked-ips/:id`, async (req) => {
    const account = load(req, true);
    const row = get<BlockedRow>('SELECT * FROM sec_blocked_ips WHERE id = ? AND account_id = ?', Number((req.params as any).id), account.id);
    if (!row) throw httpError.notFound();
    run('DELETE FROM sec_blocked_ips WHERE id = ?', row.id);
    await rebuildOrRevert(account.id, () => insert('sec_blocked_ips', { ...row }));
    audit(req, 'security.ip.unblock', { accountId: account.id, target: row.ip });
    return { ok: true };
  });

  app.post(`${A}/blocked-ips/remove`, async (req) => {
    const account = load(req, true);
    const body = parse(z.object({ ids: z.array(z.number().int().positive()).min(1).max(500) }), req.body, req);
    const rows = all<BlockedRow>(`SELECT * FROM sec_blocked_ips WHERE account_id = ? AND id IN (${body.ids.map(() => '?').join(',')})`, account.id, ...body.ids);
    for (const r of rows) run('DELETE FROM sec_blocked_ips WHERE id = ?', r.id);
    if (rows.length) await rebuildOrRevert(account.id, () => rows.forEach((r) => insert('sec_blocked_ips', { ...r })));
    audit(req, 'security.ip.unblock', { accountId: account.id, target: `${rows.length} IP`, details: { ips: rows.map((r) => r.ip) } });
    return { ok: true, removed: rows.length };
  });

  // ------------------------------------------------------------ AI bots
  const aiSchema = z.object({
    enabled: z.boolean(),
    bots: z.array(z.string().trim().max(40)).max(60).default([]),
    robots_hint: z.boolean().default(true),
  });
  function checkBots(bots: string[]) {
    const unknown = bots.filter((b) => !AI_BOT_KEYS.has(b));
    if (unknown.length) throw httpError.badRequest({ id: `Bot tidak dikenal: ${unknown.join(', ')}`, en: `Unknown bots: ${unknown.join(', ')}` });
    return [...new Set(bots)];
  }

  app.get(`${A}/ai-bots`, async (req) => {
    const account = load(req);
    const rows = all<DomSettings>('SELECT * FROM sec_domain_settings WHERE account_id = ?', account.id);
    return {
      catalog: AI_BOTS.map((b) => ({ key: b.key, name: b.name, vendor: b.vendor, purpose: b.purpose, robots_only: b.ua === null })),
      presets: AI_PRESETS,
      domains: sites(account.id).map((d) => {
        const p = publicDomSettings(d, rows.find((r) => r.domain_id === d.id));
        return { id: d.id, name: d.name, type: d.type, ...p.ai };
      }),
    };
  });

  app.put(`${A}/ai-bots/:domainId`, async (req) => {
    const account = load(req, true);
    const domain = siteOfAccount(account, (req.params as any).domainId);
    const body = parse(aiSchema, req.body, req);
    const bots = checkBots(body.bots);
    if (body.enabled && !bots.length) throw httpError.badRequest({ id: 'Pilih minimal satu bot untuk diblokir.', en: 'Select at least one bot to block.' });
    const prev = saveDomSettings(account, domain, { ai_enabled: body.enabled, ai_bots: bots, ai_robots_hint: body.robots_hint });
    try {
      await rebuildSite(domain.id);
    } catch (e) {
      restoreDomSettings(domain.id, prev);
      await rebuildSite(domain.id).catch(() => undefined);
      throw e;
    }
    audit(req, 'security.ai_bots.update', { accountId: account.id, target: domain.name, details: { enabled: body.enabled, bots } });
    return { id: domain.id, name: domain.name, type: domain.type, enabled: body.enabled, bots, robots_hint: body.robots_hint };
  });

  app.post(`${A}/ai-bots/apply-all`, async (req) => {
    const account = load(req, true);
    const body = parse(aiSchema, req.body, req);
    const bots = checkBots(body.bots);
    if (body.enabled && !bots.length) throw httpError.badRequest({ id: 'Pilih minimal satu bot untuk diblokir.', en: 'Select at least one bot to block.' });
    const list = sites(account.id);
    const prevs = list.map((d) => ({ d, prev: saveDomSettings(account, d, { ai_enabled: body.enabled, ai_bots: bots, ai_robots_hint: body.robots_hint }) }));
    await rebuildOrRevert(account.id, () => prevs.forEach((p) => restoreDomSettings(p.d.id, p.prev)));
    audit(req, 'security.ai_bots.apply_all', { accountId: account.id, target: account.username, details: { enabled: body.enabled, bots } });
    return { ok: true, domains: list.length };
  });

  app.get(`${A}/ai-bots/:domainId/robots-txt`, async (req) => {
    const account = load(req);
    const domain = siteOfAccount(account, (req.params as any).domainId);
    const s = get<DomSettings>('SELECT * FROM sec_domain_settings WHERE domain_id = ?', domain.id);
    const keys = s ? json<string[]>(s.ai_bots, []) : [];
    const lines = AI_BOTS.filter((b) => keys.includes(b.key)).flatMap((b) => [`User-agent: ${b.name}`, 'Disallow: /', '']);
    return { domain: domain.name, robots_txt: lines.join('\n'), note: { id: 'Tempel isi ini ke file robots.txt di folder dokumen situs Anda.', en: "Paste this into the robots.txt file in your site's document root." } };
  });

  // ------------------------------------------------------------ ModSecurity (per site)
  app.get(`${A}/modsecurity`, async (req) => {
    const account = load(req);
    const g = modsecSettings();
    const rows = all<DomSettings>('SELECT * FROM sec_domain_settings WHERE account_id = ?', account.id);
    return {
      available: g.enabled && (await modsecInstalled()),
      mode: g.mode,
      crs: g.crs,
      domains: sites(account.id).map((d) => ({ id: d.id, name: d.name, type: d.type, ...publicDomSettings(d, rows.find((r) => r.domain_id === d.id)).modsec })),
    };
  });

  app.put(`${A}/modsecurity/:domainId`, async (req) => {
    const account = load(req, true);
    const domain = siteOfAccount(account, (req.params as any).domainId);
    const body = parse(z.object({ enabled: z.boolean(), disabled_rules: z.array(z.number().int().min(1).max(99_999_999)).max(50).optional() }), req.body, req);
    const g = modsecSettings();
    if (body.enabled && (!g.enabled || !(await modsecInstalled()))) {
      throw httpError.conflict({ id: 'ModSecurity belum diaktifkan oleh penyedia hosting.', en: 'ModSecurity has not been enabled by your hosting provider.' });
    }
    const patch: Record<string, unknown> = { modsec_enabled: body.enabled };
    if (body.disabled_rules) patch.modsec_disabled_rules = [...new Set(body.disabled_rules)];
    const prev = saveDomSettings(account, domain, patch);
    try {
      await rebuildSite(domain.id);
    } catch (e) {
      restoreDomSettings(domain.id, prev);
      await rebuildSite(domain.id).catch(() => undefined);
      throw e;
    }
    audit(req, 'security.modsec.site', { accountId: account.id, target: domain.name, details: { enabled: body.enabled, disabled_rules: body.disabled_rules } });
    const fresh = publicDomSettings(domain, get<DomSettings>('SELECT * FROM sec_domain_settings WHERE domain_id = ?', domain.id));
    return { id: domain.id, name: domain.name, ...fresh.modsec };
  });

  app.get(`${A}/modsecurity/events`, async (req) => {
    const account = load(req);
    const names = all<{ name: string }>('SELECT name FROM domains WHERE account_id = ?', account.id).map((d) => d.name);
    return { items: await listModsecEvents({ hosts: names, accountId: account.id, limit: 100 }) };
  });
}

/** Used by hooks: remove everything this part stores for an account / domain. */
export function dropAccountRows(accountId: number) {
  for (const t of ['sec_blocked_ips', 'sec_domain_settings', 'sec_modsec_events']) run(`DELETE FROM ${t} WHERE account_id = ?`, accountId);
}
export function dropDomainRows(domainId: number) {
  run('DELETE FROM sec_domain_settings WHERE domain_id = ?', domainId);
}
