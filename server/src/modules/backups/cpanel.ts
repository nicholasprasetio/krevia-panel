/**
 * cPanel import: analyse and restore `cpmove-<user>.tar.gz` / `backup-<date>_<user>.tar.gz` tarballs into a NEW account.
 * Understood: homedir/ (files + mail), mysql/*.sql + mysql.sql (grants), va/ (forwarders), userdata/ (addon/sub/parked
 * domains), dnszones/*.db, cp/<user> (main domain, IP) and homedir/etc/<domain>/shadow (mailbox password hashes).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { all, get, tableHasColumn, update } from '../../core/db.ts';
import * as dns from '../../core/dns.ts';
import { httpError } from '../../core/http.ts';
import { createAccount, createDomain } from '../../core/provision.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow, UserRow } from '../../core/types.ts';
import { randomPassword, sqlDate } from '../../core/util.ts';
import { RESERVED_USERNAMES, zSystemUsername } from '../../core/validators.ts';
import { createUser, findDbByName, setGrant } from '../databases/ops.ts';
import { restoreDatabase } from '../databases/service.ts';
import { rebuildMailConfig } from '../email/service.ts';
import { copyIntoHome, extractMembers, handOverStage, sanitizeTree, scanArchive } from './archive.ts';
import { makeStage, openStage, restoreMailRows, type JobCtx, type RestoreResult } from './engine.ts';
import { WORK_DIR, appendLog, m, safeDocroot, safeDomainName, seal, settings, errMsg } from './lib.ts';
import type { Manifest } from './archive.ts';

export interface CpanelSummary {
  top: string;
  cpanel_user: string;
  suggested_username: string;
  main_domain: string;
  ip: string | null;
  plan: string | null;
  addon_domains: { domain: string; subdomain: string; docroot: string }[];
  sub_domains: { name: string; docroot: string }[];
  parked_domains: string[];
  databases: { name: string; size_bytes?: number }[];
  db_users: { username: string; databases: { name: string; privileges: string[] }[] }[];
  mailboxes: { address: string; quota_mb: number; has_password: boolean; hash?: string }[];
  forwarders: { address: string; destinations: string[] }[];
  dns_zones: string[];
  files: number;
  uncompressed_bytes: number;
  warnings: string[];
}

const HOME_SKIP = ['etc', '.cpanel', '.cphorde', '.cpanel-logs', 'logs', 'access-logs', 'tmp', 'ssl', '.trash', '.contactemail', '.lastlogin', '.cpaddons', 'lscache'];
const DNS_SKIP_NAMES = new Set(['cpanel', 'whm', 'webdisk', 'cpcalendars', 'cpcontacts', 'autoconfig', 'autodiscover']);

// ---------------------------------------------------------------------------------------------
// Parsers
// ---------------------------------------------------------------------------------------------

export function parseKeyValues(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const mt = /^([A-Za-z0-9_]+)=(.*)$/.exec(line.trim());
    if (mt) out[mt[1]] = mt[2].trim();
  }
  return out;
}

export function parseUserdataMain(text: string) {
  const out = { main_domain: '', addon: {} as Record<string, string>, subs: [] as string[], parked: [] as string[] };
  let section = '';
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    let mt: RegExpExecArray | null;
    if ((mt = /^main_domain:\s*(\S+)/.exec(line))) out.main_domain = mt[1].toLowerCase();
    else if (/^addon_domains:/.test(line)) section = 'addon';
    else if (/^sub_domains:/.test(line)) section = 'sub';
    else if (/^parked_domains:/.test(line)) section = 'parked';
    else if (/^\S/.test(line)) section = '';
    else if (section === 'addon' && (mt = /^\s+([^:\s]+):\s*(\S+)/.exec(line))) out.addon[mt[1].toLowerCase()] = mt[2].toLowerCase();
    else if (section === 'sub' && (mt = /^\s*-\s*(\S+)/.exec(line))) out.subs.push(mt[1].toLowerCase());
    else if (section === 'parked' && (mt = /^\s*-\s*(\S+)/.exec(line))) out.parked.push(mt[1].toLowerCase());
  }
  return out;
}

/** Parse `GRANT` lines of mysql.sql into user -> databases (+ privileges). */
export function parseGrants(sql: string): CpanelSummary['db_users'] {
  const users = new Map<string, Map<string, string[]>>();
  for (const line of sql.split('\n')) {
    const mt = /^GRANT\s+(.+?)\s+ON\s+(?:`([^`]+)`|\*)\.(\*|`[^`]+`)\s+TO\s+'([^']+)'@/i.exec(line.trim());
    if (!mt) continue;
    const user = mt[4];
    if (!users.has(user)) users.set(user, new Map());
    if (mt[2]) {
      const db = mt[2].replace(/\\_/g, '_').replace(/\\%/g, '%');
      const privs = /^ALL/i.test(mt[1]) ? ['ALL'] : mt[1].split(',').map((p) => p.trim().toUpperCase());
      users.get(user)!.set(db, privs);
    }
  }
  return [...users].map(([username, dbs]) => ({ username, databases: [...dbs].map(([name, privileges]) => ({ name, privileges })) }));
}

export function parseForwarders(text: string): { address: string; destinations: string[] }[] {
  const out: { address: string; destinations: string[] }[] = [];
  for (const line of text.split('\n')) {
    const mt = /^([^:#\s]+):\s*(.+)$/.exec(line.trim());
    if (!mt) continue;
    const dests = mt[2].split(',').map((d) => d.trim()).filter((d) => /^[^\s|:"]+@[^\s|:"]+$/.test(d));
    if (dests.length) out.push({ address: mt[1].toLowerCase(), destinations: dests });
  }
  return out;
}

export function convertShadowHash(h: string): string {
  if (h.startsWith('$6$')) return `{SHA512-CRYPT}${h}`;
  if (h.startsWith('$5$')) return `{SHA256-CRYPT}${h}`;
  if (h.startsWith('$1$')) return `{MD5-CRYPT}${h}`;
  if (/^\$2[aby]\$/.test(h)) return `{BLF-CRYPT}${h}`;
  return '';
}

export interface ZoneRecord { name: string; type: string; ttl: number; priority: number | null; content: string }

/** Minimal BIND zone file parser (comments, parentheses, $ORIGIN/$TTL, relative/absolute names, quoted TXT). */
export function parseZoneFile(text: string, zone: string): ZoneRecord[] {
  // strip comments (outside quotes) and join parenthesised continuation lines
  const logical: string[] = [];
  let buf = '';
  let depth = 0;
  for (const raw of text.split(/\r?\n/)) {
    let line = '';
    let q = false;
    for (const ch of raw) {
      if (ch === '"') q = !q;
      if (ch === ';' && !q) break;
      if (!q && ch === '(') {
        depth++;
        line += ' ';
        continue;
      }
      if (!q && ch === ')') {
        depth = Math.max(0, depth - 1);
        line += ' ';
        continue;
      }
      line += ch;
    }
    buf += (buf ? ' ' : '') + (buf ? line.trim() : line.replace(/\s+$/, ''));
    if (depth === 0) {
      if (buf.trim()) logical.push(buf);
      buf = '';
    }
  }
  const tokenize = (s: string): string[] => {
    const toks: string[] = [];
    const re = /"((?:[^"\\]|\\.)*)"|(\S+)/g;
    let mt: RegExpExecArray | null;
    while ((mt = re.exec(s))) toks.push(mt[1] !== undefined ? `"${mt[1]}` : mt[2]);
    return toks;
  };
  const out: ZoneRecord[] = [];
  let origin = `${zone}.`;
  let defaultTtl = 14400;
  let owner = '@';
  const ttlRe = /^\d+[smhdw]?$/i;
  const secs = (t: string) => {
    const n = parseInt(t, 10);
    const u = t.slice(-1).toLowerCase();
    return u === 'm' ? n * 60 : u === 'h' ? n * 3600 : u === 'd' ? n * 86400 : u === 'w' ? n * 604800 : n;
  };
  const rel = (n: string): string => {
    if (n === '@') return '@';
    const abs = n.endsWith('.') ? n : `${n}.${origin}`;
    const z = `${zone}.`;
    if (abs === z) return '@';
    return abs.endsWith(`.${z}`) ? abs.slice(0, -(z.length + 1)) : abs.replace(/\.$/, '');
  };
  const absTarget = (n: string) => (n === '@' ? origin : n.endsWith('.') ? n : `${n}.${origin}`);
  for (const line of logical) {
    const toks = tokenize(line);
    if (!toks.length) continue;
    if (toks[0] === '$ORIGIN') {
      origin = toks[1].endsWith('.') ? toks[1] : `${toks[1]}.${origin}`;
      continue;
    }
    if (toks[0] === '$TTL') {
      defaultTtl = secs(toks[1]);
      continue;
    }
    if (toks[0].startsWith('$')) continue;
    let i = 0;
    if (!/^\s/.test(line)) owner = toks[i++];
    let ttl = defaultTtl;
    while (i < toks.length && (ttlRe.test(toks[i]) || /^IN$/i.test(toks[i]))) {
      if (ttlRe.test(toks[i])) ttl = secs(toks[i]);
      i++;
    }
    const type = (toks[i++] ?? '').toUpperCase();
    const rd = toks.slice(i);
    if (!type || !rd.length) continue;
    const name = rel(owner);
    if (type === 'A' || type === 'AAAA') out.push({ name, type, ttl, priority: null, content: rd[0] });
    else if (type === 'CNAME') out.push({ name, type, ttl, priority: null, content: absTarget(rd[0]) });
    else if (type === 'MX') out.push({ name, type, ttl, priority: Number(rd[0]), content: absTarget(rd[1] ?? '') });
    else if (type === 'TXT') out.push({ name, type, ttl, priority: null, content: rd.map((t) => (t.startsWith('"') ? t.slice(1) : t)).join('') });
    else if (type === 'SRV') out.push({ name, type, ttl, priority: Number(rd[0]), content: `${rd[1]} ${rd[2]} ${absTarget(rd[3] ?? '')}` });
    else if (type === 'CAA') out.push({ name, type, ttl, priority: null, content: `${rd[0]} ${rd[1]} "${(rd[2] ?? '').replace(/^"/, '')}"` });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Analyse
// ---------------------------------------------------------------------------------------------

export function suggestUsername(cp: string): string {
  let base = cp.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^[0-9]+/, '').slice(0, 12);
  if (base.length < 3) base = `${base}krv`.slice(0, 12);
  const ok = (u: string) => zSystemUsername.safeParse(u).success && !RESERVED_USERNAMES.has(u) && !get('SELECT id FROM accounts WHERE username = ?', u);
  if (ok(base)) return base;
  for (let i = 0; i < 20; i++) {
    const cand = `${base.slice(0, 10)}${randomBytes(2).toString('hex').slice(0, 3)}`.replace(/^[0-9]/, 'k');
    if (ok(cand)) return cand;
  }
  return `kp${randomBytes(4).toString('hex')}`;
}

const readText = async (p: string) => fsp.readFile(p, 'utf8').catch(() => '');

async function readMeta(stage: string, top: string, members: string[]): Promise<Omit<CpanelSummary, 'files' | 'uncompressed_bytes' | 'warnings'> & { _docroots: Record<string, string> }> {
  const cpFiles = members.filter((p) => new RegExp(`^${escapeRe(top)}/cp/[^/]+$`).test(p));
  const cpUserGuess = cpFiles.length === 1 ? path.posix.basename(cpFiles[0]) : (/^cpmove-(.+)$/.exec(top)?.[1] ?? /_([^_]+)$/.exec(top)?.[1] ?? top);
  const cp = parseKeyValues(await readText(path.join(stage, 'cp', cpUserGuess)));
  const main = parseUserdataMain(await readText(path.join(stage, 'userdata', 'main')));
  const mainDomain = (main.main_domain || cp.DNS || '').toLowerCase();
  const docroots: Record<string, string> = {};
  const docOf = async (d: string) => {
    const mt = /^documentroot:\s*(\S+)/im.exec(await readText(path.join(stage, 'userdata', d)));
    if (mt) docroots[d] = mt[1];
    return mt ? mt[1] : '';
  };
  const relDoc = (abs: string, fallback: string) => {
    const mt = new RegExp(`^/home\\d*/${escapeRe(cpUserGuess)}/(.+)$`).exec(abs);
    const r = mt ? mt[1].replace(/\/+$/, '') : fallback;
    return r && !r.split('/').includes('..') ? r : fallback;
  };
  const addons = [];
  for (const [domain, subdomain] of Object.entries(main.addon)) addons.push({ domain, subdomain, docroot: relDoc((await docOf(subdomain)) || (await docOf(domain)), `public_html/${domain}`) });
  const hidden = new Set(Object.values(main.addon));
  const subs = [];
  for (const s of main.subs) if (!hidden.has(s)) subs.push({ name: s, docroot: relDoc(await docOf(s), `public_html/${s.split('.')[0]}`) });
  const grants = parseGrants(await readText(path.join(stage, 'mysql.sql')));
  const dnsZones = members.map((p) => new RegExp(`^${escapeRe(top)}/dnszones/([^/]+)\\.db$`).exec(p)?.[1]).filter((x): x is string => !!x);
  const databases = members.map((p) => new RegExp(`^${escapeRe(top)}/mysql/([^/]+)\\.sql$`).exec(p)?.[1]).filter((x): x is string => !!x).map((name) => ({ name }));

  const mailboxes: CpanelSummary['mailboxes'] = [];
  const etc = path.join(stage, 'homedir', 'etc');
  for (const dom of await fsp.readdir(etc).catch(() => [] as string[])) {
    const shadow = await readText(path.join(etc, dom, 'shadow'));
    const quotas = Object.fromEntries((await readText(path.join(etc, dom, 'quota'))).split('\n').map((l) => l.split(':')).filter((a) => a.length >= 2).map((a) => [a[0], Number(a[1])]));
    for (const l of shadow.split('\n')) {
      const [user, hash] = l.split(':');
      if (!user || !/^[A-Za-z0-9._%+-]+$/.test(user)) continue;
      const q = quotas[user] ?? 0;
      mailboxes.push({ address: `${user}@${dom}`.toLowerCase(), quota_mb: q > 1_000_000 ? Math.round(q / 1048576) : q, has_password: !!convertShadowHash(hash ?? ''), hash: convertShadowHash(hash ?? '') });
    }
  }
  const forwarders: CpanelSummary['forwarders'] = [];
  for (const dom of await fsp.readdir(path.join(stage, 'va')).catch(() => [] as string[])) {
    for (const f of parseForwarders(await readText(path.join(stage, 'va', dom)))) {
      // valiases keys are either the local part (`info`), `*`, or - on newer cPanel - the full address (`info@domain`)
      const at = f.address.lastIndexOf('@');
      const keyLocal = at > 0 ? f.address.slice(0, at) : f.address;
      if (at > 0 && f.address.slice(at + 1).toLowerCase() !== dom.toLowerCase()) continue;
      forwarders.push({ address: keyLocal === '*' ? `@${dom}` : `${keyLocal}@${dom}`.toLowerCase(), destinations: f.destinations });
    }
  }
  return {
    top,
    cpanel_user: cpUserGuess,
    suggested_username: suggestUsername(cpUserGuess),
    main_domain: mainDomain,
    ip: cp.IP ?? null,
    plan: cp.PLAN ?? null,
    addon_domains: addons,
    sub_domains: subs,
    parked_domains: main.parked,
    databases,
    db_users: grants.filter((g) => g.username !== 'root'),
    mailboxes,
    forwarders,
    dns_zones: dnsZones,
    _docroots: docroots,
  };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function scanCpanel(archive: string) {
  const scan = await scanArchive(archive, { rootOf: (top) => `${top}/homedir`, keepMembers: true });
  if (!scan.top || !(scan.entries.length || scan.members.some((p) => p === `${scan.top}/homedir`))) {
    throw httpError.badRequest(m('File ini bukan backup cPanel yang dikenali (folder homedir tidak ditemukan).', 'This is not a recognised cPanel backup (no homedir folder found).'));
  }
  if (scan.issues.some((i) => i.startsWith('path:'))) throw httpError.badRequest(m('Arsip berisi path berbahaya dan ditolak.', 'The archive contains dangerous paths and was rejected.'));
  return scan as typeof scan & { top: string };
}

export async function analyzeCpanel(archive: string, ctx?: JobCtx): Promise<CpanelSummary> {
  const scan = await scanCpanel(archive);
  const top = scan.top;
  ctx?.progress(40, 'Membaca metadata cPanel…');
  const stage = `${WORK_DIR}/analyze-${randomBytes(4).toString('hex')}`;
  const stageM = sys.path(stage);
  try {
    await makeStage(stage);
    await extractMembers(archive, stageM, [`${top}/cp`, `${top}/userdata`, `${top}/va`, `${top}/dnszones`, `${top}/mysql.sql`, `${top}/homedir/etc`], { strip: 1 });
    const meta = await readMeta(stageM, top, scan.members);
    const { _docroots, ...summary } = meta;
    const warnings: string[] = [];
    if (!summary.main_domain) warnings.push('Domain utama tidak ditemukan di backup; isi manual. / The main domain was not found in the backup; enter it manually.');
    if (summary.mailboxes.some((x) => !x.has_password)) warnings.push('Sebagian kotak email tidak punya password yang bisa dipakai; reset password setelah impor. / Some mailboxes have no usable password; reset it after the import.');
    if (summary.db_users.length) warnings.push('Pengguna database dibuat ulang dengan password baru; perbarui konfigurasi aplikasi (mis. wp-config.php). / Database users are recreated with new passwords; update application configs (e.g. wp-config.php).');
    return { ...summary, mailboxes: summary.mailboxes.map(({ hash: _h, ...x }) => x), files: scan.files, uncompressed_bytes: scan.total_bytes, warnings };
  } finally {
    await sys.remove(stage, { recursive: true }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------------------------

export interface ImportOpts {
  archive: string; // machine path
  restoreId: number;
  owner: UserRow;
  resellerId: number | null;
  packageId: number | null;
  username: string;
  domain: string;
  password?: string;
  /** package disk limit in MB (0 = unlimited) for a pre-flight check */
  diskLimitMb: number;
}

const mapName = (cpUser: string, newUser: string, name: string) => (name.startsWith(`${cpUser}_`) ? `${newUser}_${name.slice(cpUser.length + 1)}` : `${newUser}_${name}`).slice(0, 32);

export async function importCpanel(o: ImportOpts, ctx: JobCtx): Promise<{ account: AccountRow; password: string; summary: CpanelSummary; result: RestoreResult }> {
  const log = (s: string) => {
    appendLog('backup_restores', o.restoreId, s);
    ctx.log(s);
  };
  update('backup_restores', o.restoreId, { status: 'running', started_at: sqlDate() });
  ctx.progress(3, 'Menganalisis backup cPanel…');
  const scan = await scanCpanel(o.archive);
  const maxBytes = settings().import_max_gb * 1024 ** 3;
  if (scan.total_bytes > maxBytes) throw httpError.badRequest(m(`Ukuran backup (${Math.round(scan.total_bytes / 1048576)} MB) melebihi batas impor.`, `The backup size (${Math.round(scan.total_bytes / 1048576)} MB) exceeds the import limit.`));
  if (o.diskLimitMb > 0 && scan.total_bytes > o.diskLimitMb * 1048576) {
    throw httpError.limit(m(`Isi backup (${Math.round(scan.total_bytes / 1048576)} MB) melebihi kuota disk paket (${o.diskLimitMb} MB). Pilih paket yang lebih besar.`, `The backup content (${Math.round(scan.total_bytes / 1048576)} MB) exceeds the package disk quota (${o.diskLimitMb} MB). Choose a larger package.`));
  }
  const top = scan.top;
  const res: RestoreResult = { warnings: [], credentials: [] };
  const stage = `${WORK_DIR}/import-${o.restoreId}-${randomBytes(3).toString('hex')}`;
  const stageM = sys.path(stage);
  const password = o.password || randomPassword(16);
  let account: AccountRow | undefined;
  try {
    await makeStage(stage);
    log('Mengekstrak arsip…');
    ctx.progress(10, 'Mengekstrak arsip…');
    const ex = await extractMembers(o.archive, stageM, [`${top}/homedir`, `${top}/mysql`, `${top}/mysql.sql`, `${top}/va`, `${top}/userdata`, `${top}/dnszones`, `${top}/cp`], { strip: 1, maxBytes });
    const meta = await readMeta(stageM, top, scan.members);
    const cpUser = meta.cpanel_user;
    const clean = await sanitizeTree(path.join(stageM, 'homedir'));
    if (ex.skipped.length + clean.removed.length) res.warnings.push(`${ex.skipped.length + clean.removed.length} item tidak aman dilewati. / ${ex.skipped.length + clean.removed.length} unsafe item(s) skipped.`);

    ctx.progress(30, 'Membuat akun…');
    const created = await createAccount({ username: o.username, domain: o.domain, ownerId: o.owner.id, resellerId: o.resellerId, packageId: o.packageId, password, skipPolicy: true /* policy (incl. the super-admin override) already applied by prepareNewAccount */ });
    account = created.account;
    log(`Akun ${account.username} dibuat untuk ${o.domain}`);

    // ----- home directory
    const homeStage = path.join(stageM, 'homedir');
    for (const n of HOME_SKIP) await fsp.rm(path.join(homeStage, n), { recursive: true, force: true });
    const mailDir = path.join(homeStage, 'mail');
    if (fs.existsSync(mailDir)) {
      for (const n of await fsp.readdir(mailDir)) {
        if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(n)) await fsp.rm(path.join(mailDir, n), { recursive: true, force: true });
      }
    }
    await handOverStage(account, `${stage}/homedir`);
    ctx.progress(45, 'Menyalin file ke akun…');
    const top1 = await fsp.readdir(homeStage);
    await fsp.chmod(path.join(stageM, 'mysql'), 0o700).catch(() => {});
    await openStage(stageM, true);
    const cp = await copyIntoHome(account, `${stage}/homedir`, top1.map((rel) => ({ rel })), { overwrite: true }).finally(() => openStage(stageM, false));
    res.files = { copied: cp.copied, skipped: ex.skipped.length + clean.removed.length };
    log(`${cp.copied} item dari homedir disalin`);

    // ----- domains
    const created2: string[] = [];
    const skipped: string[] = [];
    const primary = get<{ id: number }>('SELECT id FROM domains WHERE account_id = ? AND type = ?', account.id, 'primary');
    const addDomain = async (type: 'addon' | 'subdomain' | 'alias', rawName: string, rawDocroot: string | null) => {
      // userdata is untrusted: names/docroots end up in nginx, BIND and Postfix configs
      const name = safeDomainName(rawName);
      if (!name) {
        skipped.push(String(rawName).slice(0, 80));
        res.warnings.push(`Domain "${String(rawName).slice(0, 80)}" tidak valid, dilewati. / Invalid domain "${String(rawName).slice(0, 80)}" skipped.`);
        return;
      }
      const docroot = rawDocroot === null ? null : safeDocroot(rawDocroot);
      if (rawDocroot !== null && !docroot) res.warnings.push(`Folder dokumen ${name} tidak valid, memakai bawaan. / Invalid document root of ${name}, using the default.`);
      if (get('SELECT id FROM domains WHERE name = ?', name)) {
        skipped.push(name);
        res.warnings.push(`Domain ${name} sudah terdaftar di server ini, dilewati. / Domain ${name} already exists on this server, skipped.`);
        return;
      }
      try {
        // never skipPolicy: cPanel userdata is untrusted (core/provision.createDomain applies the blocklist + foreign-parent check)
        await createDomain(account!, { type, name, parentId: type === 'addon' ? null : primary?.id ?? null, documentRoot: docroot, skipPolicy: false });
        created2.push(name);
      } catch (e: any) {
        skipped.push(name);
        res.warnings.push(`Domain ${name}: ${errMsg(e)}`);
      }
    };
    for (const a of meta.addon_domains) await addDomain('addon', a.domain, a.docroot);
    for (const s of meta.sub_domains) if (s.name !== o.domain) await addDomain('subdomain', s.name, s.docroot);
    for (const p of meta.parked_domains) if (p !== o.domain) await addDomain('alias', p, null);
    res.domains = { created: created2, skipped };

    // ----- databases
    ctx.progress(60, 'Memulihkan database…');
    res.databases = [];
    const nameMap = new Map<string, string>();
    for (const d of meta.databases) {
      const target = mapName(cpUser, account.username, d.name);
      nameMap.set(d.name, target);
      const file = path.join(stageM, 'mysql', `${d.name}.sql`);
      if (!/^[A-Za-z0-9_]{1,64}$/.test(d.name) || !fs.existsSync(file)) {
        res.databases.push({ name: target, ok: false, error: 'File dump tidak ditemukan. / Dump file not found.' });
        continue;
      }
      try {
        await restoreDatabase(account, 'mysql', target, `${stage}/mysql/${d.name}.sql`);
        res.databases.push({ name: target, ok: true });
        log(`Database ${d.name} -> ${target} dipulihkan`);
      } catch (e: any) {
        res.databases.push({ name: target, ok: false, error: errMsg(e).slice(0, 300) });
      }
    }
    for (const u of meta.db_users) {
      const uname = mapName(cpUser, account.username, u.username);
      try {
        const password2 = randomPassword(20);
        let rec = get<any>('SELECT * FROM db_users WHERE engine = ? AND username = ? AND account_id = ?', 'mysql', uname, account.id);
        if (!rec) {
          rec = await createUser(account, { engine: 'mysql', username: uname, password: password2 });
          res.credentials!.push({ engine: 'mysql', username: uname, password: password2 });
        }
        for (const g of u.databases) {
          const db = findDbByName(account.id, 'mysql', nameMap.get(g.name) ?? mapName(cpUser, account.username, g.name));
          if (db) await setGrant(db, rec, g.privileges);
        }
      } catch (e: any) {
        res.warnings.push(`Pengguna database ${uname}: ${errMsg(e)}`);
      }
    }

    // ----- DNS
    ctx.progress(80, 'Mengimpor DNS…');
    const mine = new Set(all<{ name: string }>('SELECT name FROM domains WHERE account_id = ?', account.id).map((d) => d.name.toLowerCase()));
    let dnsRecords = 0;
    let dnsZones = 0;
    for (const zn of meta.dns_zones) {
      const zone = zn.toLowerCase();
      if (!mine.has(zone)) continue;
      const z = dns.getZoneByName(zone);
      if (!z || z.account_id !== account.id) continue;
      const recs = parseZoneFile(await readText(path.join(stageM, 'dnszones', `${zn}.db`)), zone);
      const existing = dns.listRecords(z.id);
      let added = 0;
      for (const r of recs) {
        if (['SOA', 'NS', 'MX'].includes(r.type) || DNS_SKIP_NAMES.has(r.name)) continue;
        if (r.type === 'TXT' && (/^v=spf1/i.test(r.content) || r.name.endsWith('_domainkey') || r.name === '_dmarc')) continue;
        let content = r.content;
        if ((r.type === 'A') && meta.ip && content === meta.ip && account.ip_address) content = account.ip_address;
        const same = existing.some((e) => e.name === r.name && e.type === r.type && (['TXT', 'SRV', 'CAA'].includes(r.type) ? e.content === content : true));
        if (same) continue;
        try {
          await dns.addRecord(z.id, { name: r.name, type: r.type, content, ttl: r.ttl, priority: r.priority }, { apply: false });
          added++;
        } catch {
          res.warnings.push(`Record DNS ${r.name} ${r.type} dilewati. / DNS record ${r.name} ${r.type} skipped.`);
        }
      }
      if (added) await dns.applyZone(z.id);
      dnsRecords += added;
      dnsZones++;
    }
    res.dns = { zones: dnsZones, records: dnsRecords };

    // ----- mail
    ctx.progress(90, 'Mengimpor email…');
    const mf = { mailboxes: [] as Manifest['mailboxes'], forwarders: [] as Manifest['forwarders'] } as Manifest;
    for (const mb of meta.mailboxes) {
      const [local, domain] = mb.address.split('@');
      const hash = mb.hash ?? '';
      mf.mailboxes.push({ address: mb.address, local, domain, quota_mb: mb.quota_mb || 0, password_hash: hash || `{SHA512-CRYPT}!`, login_enabled: hash ? 1 : 0 });
    }
    for (const f of meta.forwarders) {
      const [local, domain] = f.address.startsWith('@') ? ['', f.address.slice(1)] : f.address.split('@');
      mf.forwarders.push({ address: f.address, domain, local, destinations: f.destinations });
    }
    if (tableHasColumn('email_mailboxes', 'password_hash')) {
      restoreMailRows(account, mf, res);
      await rebuildMailConfig();
    }
    update('backup_restores', o.restoreId, {
      account_id: account.id,
      username: account.username,
      status: res.databases.some((d) => !d.ok) ? 'partial' : 'done',
      result: { ...res, credentials: undefined, cpanel_user: cpUser },
      secrets: seal({ account_password: password, db_users: res.credentials }),
      finished_at: sqlDate(),
    });
    const summary = { ...meta, files: scan.files, uncompressed_bytes: scan.total_bytes, warnings: [] } as unknown as CpanelSummary;
    ctx.progress(100, 'Impor selesai');
    return { account, password, summary, result: res };
  } catch (e: any) {
    log(`GAGAL: ${errMsg(e)}`);
    update('backup_restores', o.restoreId, { status: 'failed', account_id: account?.id ?? null, result: { ...res, credentials: undefined, error: errMsg(e).slice(0, 400) }, finished_at: sqlDate() });
    throw e;
  } finally {
    await sys.remove(stage, { recursive: true }).catch(() => {});
  }
}
