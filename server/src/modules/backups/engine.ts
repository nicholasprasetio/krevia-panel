/**
 * Backup + restore engine: building archives for one account, uploading to destinations, retention,
 * partial/full restores, single file/database restores and restoring a terminated account.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { auditSystem } from '../../core/audit.ts';
import { all, get, insert, json, run, scalar, tableHasColumn, tx, update } from '../../core/db.ts';
import * as dns from '../../core/dns.ts';
import { accountLimits, assertLimit } from '../../core/features.ts';
import { httpError } from '../../core/http.ts';
import { createAccount, createDomain, getAccount } from '../../core/provision.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow, UserRow } from '../../core/types.ts';
import { randomPassword, sqlDate } from '../../core/util.ts';
import { dumpDatabase, listAccountDatabases, restoreDatabase, type DbEngine } from '../databases/service.ts';
import { createUser, findDbByName, setGrant } from '../databases/ops.ts';
import { listMailboxes, rebuildMailConfig, ensureEmailDomain } from '../email/service.ts';
import { copyIntoHome, createArchive, extractMembers, handOverStage, readManifest, sanitizeTree, sha256File, type Manifest } from './archive.ts';
import { getDriver } from './destinations.ts';
import {
  DEFAULT_EXCLUDES, mailHashAcceptable, WORK_DIR, appendLog, archiveRel, assertFreeSpace, backupRoot, cacheDir, getBackup, getDestination, hasLocal, localFile, m, remoteIndexFile,
  safeDocroot, safeDomainName, safeForwardDest, safeMailLocal, seal,
  type BackupRow, type BackupType, type DestinationRow, type Includes, errMsg } from './lib.ts';

export interface JobCtx {
  progress(percent: number, message?: string): void;
  log(line: string): void;
}
const noCtx: JobCtx = { progress() {}, log() {} };

const dbFile = (engine: string, name: string) => `${engine}-${name}.sql`;
const safeDbName = /^[A-Za-z0-9_]{1,64}$/;
const stageDir = (prefix: string, id: number) => `${WORK_DIR}/${prefix}-${id}-${randomBytes(3).toString('hex')}`;

/**
 * Staging dirs are root-only (0700) while they hold dumps/metadata. Only for the account-user `cp` step the stage is
 * opened to 0711 (traverse, no listing) with its `homedir` (0700, owned by the account) as the only reachable child.
 */
export async function makeStage(stage: string): Promise<string> {
  await sys.mkdir(WORK_DIR, { mode: 0o755 });
  await sys.mkdir(stage, { mode: 0o700 });
  const machine = sys.path(stage);
  await fsp.chmod(machine, 0o700).catch(() => {});
  return machine;
}
export async function openStage(stageMachine: string, open: boolean): Promise<void> {
  if (open) await fsp.chmod(path.join(stageMachine, 'homedir'), 0o700).catch(() => {});
  await fsp.chmod(stageMachine, open ? 0o711 : 0o700).catch(() => {});
}

// ---------------------------------------------------------------------------------------------
// Guards
// ---------------------------------------------------------------------------------------------

/** One heavy operation (backup or restore) per account at a time. */
export function assertIdle(accountId: number) {
  const busyBackup = scalar("SELECT COUNT(*) FROM backups WHERE account_id = ? AND status = 'creating' AND created_at > datetime('now','-12 hours')", accountId);
  const busyRestore = scalar("SELECT COUNT(*) FROM backup_restores WHERE account_id = ? AND status IN ('queued','running') AND created_at > datetime('now','-12 hours')", accountId);
  if (busyBackup || busyRestore) {
    throw httpError.conflict({ id: 'Masih ada proses backup atau pemulihan yang berjalan untuk akun ini. Tunggu sampai selesai.', en: 'A backup or restore is still running for this account. Wait until it finishes.' });
  }
}

export function customerBackupCount(accountId: number): number {
  return Number(scalar("SELECT COUNT(*) FROM backups WHERE account_id = ? AND kind IN ('manual','uploaded') AND status IN ('creating','ready')", accountId));
}

// ---------------------------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------------------------

export interface ReserveOpts {
  type: BackupType;
  kind: BackupRow['kind'];
  note?: string | null;
  createdBy?: number | null;
  policyId?: number | null;
  runId?: number | null;
  customerVisible?: boolean;
  enforceLimit?: boolean;
}

export function reserveBackup(account: AccountRow, o: ReserveOpts): BackupRow {
  assertFreeSpace();
  assertIdle(account.id);
  if (o.enforceLimit) assertLimit(account, 'max_backups', customerBackupCount(account.id));
  const id = insert('backups', {
    account_id: account.id,
    username: account.username,
    primary_domain: account.primary_domain,
    owner_id: account.owner_id,
    reseller_id: account.reseller_id,
    type: o.type,
    kind: o.kind,
    status: 'creating',
    note: o.note ?? null,
    customer_visible: o.customerVisible === false ? 0 : 1,
    policy_id: o.policyId ?? null,
    run_id: o.runId ?? null,
    created_by: o.createdBy ?? null,
  });
  return getBackup(id)!;
}

export async function buildManifest(account: AccountRow, type: BackupType, dbs: { engine: DbEngine; name: string }[]): Promise<Manifest> {
  const wantDns = type === 'full' || type === 'dns';
  const wantMail = type === 'full' || type === 'email';
  const domains = all<any>('SELECT d.*, p.name AS parent_name FROM domains d LEFT JOIN domains p ON p.id = d.parent_id WHERE d.account_id = ? ORDER BY d.id', account.id);
  const pkg = account.package_id ? get<{ name: string }>('SELECT name FROM packages WHERE id = ?', account.package_id) : undefined;
  const owner = get<{ username: string }>('SELECT username FROM users WHERE id = ?', account.owner_id);
  const mailboxes: Manifest['mailboxes'] = [];
  const forwarders: Manifest['forwarders'] = [];
  if (wantMail && tableHasColumn('email_mailboxes', 'password_hash')) {
    for (const mb of listMailboxes(account)) {
      const row = get<any>('SELECT password_hash, login_enabled FROM email_mailboxes WHERE id = ?', mb.id);
      mailboxes.push({ address: mb.address, local: mb.local, domain: mb.domain, quota_mb: mb.quota_mb, password_hash: row?.password_hash ?? '', login_enabled: row?.login_enabled ?? 1 });
    }
    if (tableHasColumn('email_forwarders', 'destinations')) {
      for (const f of all<any>('SELECT * FROM email_forwarders WHERE account_id = ?', account.id)) {
        forwarders.push({ address: f.address, domain: f.domain, local: f.local, destinations: json<string[]>(f.destinations, []) });
      }
    }
  }
  const dnsOut: Manifest['dns'] = [];
  if (wantDns) {
    for (const z of all<{ id: number; name: string; ttl: number }>('SELECT id, name, ttl FROM dns_zones WHERE account_id = ? ORDER BY name', account.id)) {
      dnsOut.push({
        zone: z.name,
        ttl: z.ttl,
        records: dns.listRecords(z.id).map((r) => ({ name: r.name, type: r.type, content: r.content, ttl: r.ttl, priority: r.priority ?? null, managed_by: r.managed_by ?? null })),
      });
    }
  }
  const dbOut: Manifest['databases'] = dbs.map((d) => {
    const users = tableHasColumn('db_grants', 'privileges')
      ? all<{ username: string; privileges: string }>(
          'SELECT u.username, g.privileges FROM db_grants g JOIN db_users u ON u.id = g.user_id JOIN db_databases d ON d.id = g.database_id WHERE d.account_id = ? AND d.engine = ? AND d.name = ?',
          account.id, d.engine, d.name,
        ).map((u) => ({ username: u.username, privileges: json<string[]>(u.privileges, ['ALL']) }))
      : [];
    return { engine: d.engine, name: d.name, file: dbFile(d.engine, d.name), users };
  });
  return {
    format: 'krevia-backup',
    version: 1,
    created_at: sqlDate(),
    type,
    account: { username: account.username, primary_domain: account.primary_domain, php_version: account.php_version, package: pkg?.name ?? null, ip_address: account.ip_address, owner_username: owner?.username ?? null, home_dir: account.home_dir },
    domains: domains.map((d) => ({ name: d.name, type: d.type, document_root: d.document_root, parent: d.parent_name ?? null, php_version: d.php_version, force_https: d.force_https, www_mode: d.www_mode })),
    dns: dnsOut,
    mailboxes,
    forwarders,
    databases: dbOut,
    includes: { files: type === 'full' || type === 'files', mail: wantMail, databases: dbOut.length > 0, dns: wantDns },
  };
}

export interface ExecuteOpts {
  databases?: { engine: DbEngine; name: string }[];
  excludes?: string[];
}

/** Build the archive of a reserved backup row. Marks the row ready/failed. */
export async function executeBackup(backupId: number, o: ExecuteOpts = {}, ctx: JobCtx = noCtx): Promise<BackupRow> {
  const b = getBackup(backupId);
  if (!b) throw httpError.notFound();
  const account = b.account_id ? getAccount(b.account_id) : undefined;
  if (!account) {
    update('backups', b.id, { status: 'failed', error: 'Akun tidak ditemukan. / Account not found.', finished_at: sqlDate() });
    throw httpError.notFound({ id: 'Akun tidak ditemukan.', en: 'Account not found.' });
  }
  const stage = stageDir('backup', b.id);
  const rel = archiveRel(account.id, account.username, b.type);
  const out = localFile(rel);
  try {
    await makeStage(stage);
    ctx.progress(5, 'Mengumpulkan data akun…');
    const available = listAccountDatabases(account);
    const wantDbs = b.type === 'full' || b.type === 'databases';
    let dbs = wantDbs ? available.map((d) => ({ engine: d.engine, name: d.name })) : [];
    if (wantDbs && o.databases?.length) dbs = dbs.filter((d) => o.databases!.some((x) => x.engine === d.engine && x.name === d.name));
    const manifest = await buildManifest(account, b.type, dbs);
    if (dbs.length) await sys.mkdir(`${stage}/databases`, { mode: 0o700 });
    let i = 0;
    for (const d of dbs) {
      ctx.progress(10 + Math.round((i++ / dbs.length) * 30), `Mengekspor database ${d.name}…`);
      await dumpDatabase(account, d.engine, d.name, `${stage}/databases/${dbFile(d.engine, d.name)}`);
    }
    await sys.writeFile(`${stage}/manifest.json`, JSON.stringify(manifest, null, 1), { mode: 0o600 });
    ctx.progress(45, 'Mengarsipkan file…');
    const home = b.type === 'full' || b.type === 'files' || b.type === 'email'
      ? { excludes: [...DEFAULT_EXCLUDES, ...(o.excludes ?? [])], mailOnly: b.type === 'email', skipMail: b.type === 'files' }
      : false;
    const { size, sha256 } = await createArchive({ account, stage, out, home, hasDatabases: dbs.length > 0 });
    const includes: Includes = {
      files: manifest.includes.files,
      mail: manifest.includes.mail,
      dns: manifest.includes.dns,
      databases: dbs.map((d) => ({ engine: d.engine, name: d.name })),
      domains: manifest.domains.map((d) => d.name),
      mailboxes: manifest.mailboxes.length,
    };
    update('backups', b.id, { status: 'ready', file: rel, size_bytes: size, sha256, includes, error: null, finished_at: sqlDate() });
    auditSystem('backups.created', { accountId: account.id, target: `#${b.id}`, details: { type: b.type, kind: b.kind, size } });
    ctx.progress(100, 'Backup selesai');
    return getBackup(b.id)!;
  } catch (e: any) {
    await fsp.rm(`${out}.partial`, { force: true }).catch(() => {});
    await fsp.rm(out, { force: true }).catch(() => {});
    update('backups', b.id, { status: 'failed', file: null, error: errMsg(e).slice(0, 500), finished_at: sqlDate() });
    throw e;
  } finally {
    await sys.remove(stage, { recursive: true }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------------------------
// Destinations + deletion
// ---------------------------------------------------------------------------------------------

export const remoteKey = (b: Pick<BackupRow, 'username' | 'file'>) => `${b.username}/${path.basename(b.file ?? 'backup.tar.gz')}`;

export async function uploadBackup(b: BackupRow, dest: DestinationRow, opts: { keepLocal: boolean }, ctx: JobCtx = noCtx): Promise<void> {
  if (!b.file || !hasLocal(b)) throw new Error('Arsip lokal tidak ditemukan. / Local archive not found.');
  const key = remoteKey(b);
  ctx.log(`Mengunggah ke ${dest.name} (${dest.type})…`);
  try {
    await getDriver(dest).put(localFile(b.file), key);
  } catch (e: any) {
    update('backups', b.id, { destination_id: dest.id, remote_state: 'failed', remote_error: errMsg(e).slice(0, 400) });
    throw e;
  }
  update('backups', b.id, { destination_id: dest.id, remote_key: key, remote_state: 'uploaded', remote_error: null });
  if (!opts.keepLocal) {
    await fsp.rm(localFile(b.file), { force: true });
    await fsp.rm(`${localFile(b.file)}.idx`, { force: true }).catch(() => {});
    update('backups', b.id, { file: null });
  }
}

export async function deleteBackup(b: BackupRow): Promise<{ remote_error?: string }> {
  let remoteError: string | undefined;
  if (b.remote_state === 'uploaded' && b.remote_key) {
    const dest = getDestination(b.destination_id);
    if (dest) {
      try {
        await getDriver(dest).del(b.remote_key);
      } catch (e: any) {
        remoteError = errMsg(e);
      }
    }
  }
  if (b.file) {
    const f = localFile(b.file);
    await fsp.rm(f, { force: true });
    await fsp.rm(`${f}.idx`, { force: true }).catch(() => {});
    await fsp.rm(`${f}.partial`, { force: true }).catch(() => {});
  }
  await fsp.rm(remoteIndexFile(b), { force: true }).catch(() => {});
  run('DELETE FROM backups WHERE id = ?', b.id);
  return remoteError ? { remote_error: remoteError } : {};
}

/** Machine path of the archive; downloads the remote copy into a cache dir when the local one is gone. */
export async function ensureLocalArchive(b: BackupRow): Promise<{ machine: string; cleanup: () => Promise<void> }> {
  if (b.file && hasLocal(b)) return { machine: localFile(b.file), cleanup: async () => {} };
  const dest = getDestination(b.destination_id);
  if (b.remote_state !== 'uploaded' || !b.remote_key || !dest) {
    throw httpError.conflict({ id: 'Arsip backup ini tidak tersedia lagi.', en: 'The archive of this backup is no longer available.' });
  }
  const machine = path.join(cacheDir(), `${b.id}-${randomBytes(3).toString('hex')}.tar.gz`);
  await fsp.mkdir(cacheDir(), { recursive: true, mode: 0o700 });
  await getDriver(dest).get(b.remote_key, machine);
  return { machine, cleanup: async () => void (await fsp.rm(machine, { force: true }).catch(() => {})) };
}

/** Keep the newest `retention` scheduled backups of a policy per account. */
export async function applyRetention(policyId: number, accountId: number, retention: number): Promise<number> {
  if (retention <= 0) return 0;
  const rows = all<BackupRow>("SELECT * FROM backups WHERE policy_id = ? AND account_id = ? AND status = 'ready' ORDER BY id DESC", policyId, accountId);
  let removed = 0;
  for (const old of rows.slice(retention)) {
    await deleteBackup(old);
    removed++;
  }
  return removed;
}

// ---------------------------------------------------------------------------------------------
// Restore
// ---------------------------------------------------------------------------------------------

export type RestorePart = 'files' | 'databases' | 'email' | 'dns';
export interface RestoreOpts {
  parts?: RestorePart[];
  overwrite?: boolean;
  /** databases to restore (default: all in the backup) */
  databases?: { engine: DbEngine; name: string; as?: string }[];
  /** relative paths inside homedir for file/folder restore */
  paths?: string[];
  /** restore into this subfolder of the home instead of the original location */
  into?: string;
  /** account was just (re)created: also restore domains and database users */
  fresh?: boolean;
}

export interface RestoreResult {
  files?: { copied: number; skipped: number };
  databases?: { name: string; ok: boolean; error?: string }[];
  mail?: { mailboxes: number; forwarders: number };
  dns?: { zones: number; records: number };
  domains?: { created: string[]; skipped: string[] };
  warnings: string[];
  credentials?: { engine: string; username: string; password: string }[];
}

export function cleanRel(p: string): string {
  const n = path.posix.normalize(p.replace(/\\/g, '/')).replace(/^\.\//, '').replace(/\/+$/, '');
  if (!n || n === '.' || n.startsWith('/') || n === '..' || n.startsWith('../') || n.includes('\0') || n.split('/').includes('..')) {
    throw httpError.badRequest({ id: 'Path tidak valid.', en: 'Invalid path.' });
  }
  return n;
}

export function createRestoreRow(o: { backup: BackupRow | null; account: AccountRow | null; kind: string; items?: unknown; requestedBy?: number | null; username?: string }): number {
  return insert('backup_restores', {
    backup_id: o.backup?.id ?? null,
    account_id: o.account?.id ?? null,
    username: o.account?.username ?? o.backup?.username ?? o.username ?? null,
    kind: o.kind,
    items: o.items ?? {},
    status: 'queued',
    requested_by: o.requestedBy ?? null,
  });
}

async function ensureDomains(account: AccountRow, mf: Manifest, res: RestoreResult, log: (s: string) => void) {
  const created: string[] = [];
  const skipped: string[] = [];
  const order = { addon: 1, subdomain: 2, alias: 3, primary: 0 } as Record<string, number>;
  for (const d of [...(Array.isArray(mf.domains) ? mf.domains : [])].sort((a, b) => (order[a?.type] ?? 9) - (order[b?.type] ?? 9))) {
    if (!d || d.type === 'primary') continue;
    // manifest content is untrusted (uploaded archives): names/docroots end up in nginx, BIND and Postfix configs
    const name = safeDomainName(d.name);
    if (!name || !['addon', 'subdomain', 'alias'].includes(d.type)) {
      skipped.push(String(d.name ?? '').slice(0, 80));
      res.warnings.push(`Domain "${String(d.name ?? '').slice(0, 80)}" tidak valid, dilewati. / Invalid domain "${String(d.name ?? '').slice(0, 80)}" skipped.`);
      continue;
    }
    const docroot = d.type === 'alias' ? null : safeDocroot(d.document_root);
    if (d.type !== 'alias' && d.document_root && !docroot) res.warnings.push(`Folder dokumen ${name} tidak valid, memakai bawaan. / Invalid document root of ${name}, using the default.`);
    d.name = name;
    const have = get<{ account_id: number }>('SELECT account_id FROM domains WHERE name = ?', d.name);
    if (have) {
      if (have.account_id !== account.id) {
        skipped.push(d.name);
        res.warnings.push(`Domain ${d.name} sudah dipakai akun lain, dilewati. / Domain ${d.name} is used by another account, skipped.`);
      }
      continue;
    }
    const parentName = d.parent ? safeDomainName(d.parent) : null;
    const parent = parentName ? get<{ id: number }>('SELECT id FROM domains WHERE name = ? AND account_id = ?', parentName, account.id) : undefined;
    try {
      // Restore never skips the registration policy (core/provision.createDomain enforces it): the manifest is untrusted
      // (uploaded archives), so it must not claim the panel hostname, blocked names or names under another tenant's
      // domain. A domain the account still owns is not re-created at all (see `have` above), so own domains pass.
      await createDomain(account, { type: d.type as any, name: d.name, parentId: parent?.id ?? null, documentRoot: docroot, skipPolicy: false });
      created.push(d.name);
      log(`Domain ${d.name} dibuat ulang`);
    } catch (e: any) {
      skipped.push(d.name);
      res.warnings.push(`Domain ${d.name}: ${errMsg(e)}`);
    }
  }
  res.domains = { created, skipped };
}

async function restoreDnsZones(account: AccountRow, mf: Manifest, res: RestoreResult, log: (s: string) => void) {
  let zones = 0;
  let records = 0;
  const mine = new Set(all<{ name: string }>('SELECT name FROM domains WHERE account_id = ?', account.id).map((d) => d.name.toLowerCase()));
  for (const z of mf.dns) {
    const zoneName = z.zone.toLowerCase();
    if (!mine.has(zoneName)) {
      res.warnings.push(`Zona DNS ${zoneName} dilewati (bukan domain akun ini). / DNS zone ${zoneName} skipped (not a domain of this account).`);
      continue;
    }
    const valid: dns.RecordInput[] = [];
    for (const r of z.records) {
      try {
        valid.push(dns.validateRecord(zoneName, { name: r.name, type: r.type, content: r.content, ttl: r.ttl, priority: r.priority, managed_by: r.managed_by }));
      } catch {
        res.warnings.push(`Record DNS ${r.name} ${r.type} dilewati karena tidak valid. / DNS record ${r.name} ${r.type} skipped (invalid).`);
      }
    }
    const existing = dns.getZoneByName(zoneName);
    if (existing && existing.account_id !== account.id) {
      res.warnings.push(`Zona ${zoneName} milik akun lain, dilewati. / Zone ${zoneName} belongs to another account, skipped.`);
      continue;
    }
    if (!existing) {
      await dns.createZone(zoneName, account.id, { ip: account.ip_address ?? undefined, records: valid, apply: true });
    } else {
      const key = (r: { name: string; type: string; content: string; priority?: number | null }) => `${r.name}|${r.type}|${r.content}|${r.priority ?? ''}`;
      const wanted = new Set(valid.map(key));
      const current = dns.listRecords(existing.id);
      for (const r of current) if (!r.managed_by && !wanted.has(key(r))) await dns.deleteRecord(r.id, { apply: false });
      const have = new Set(dns.listRecords(existing.id).map(key));
      for (const r of valid) if (!have.has(key(r))) await dns.addRecord(existing.id, r, { apply: false });
      await dns.applyZone(existing.id);
    }
    zones++;
    records += valid.length;
    log(`Zona DNS ${zoneName}: ${valid.length} record dipulihkan`);
  }
  res.dns = { zones, records };
}

/**
 * Recreate missing mailbox/forwarder rows from a manifest. The manifest is untrusted (customer uploads, cPanel
 * tarballs): addresses are rebuilt from a validated local part + a domain OF THIS ACCOUNT, password hashes must be a
 * single passwd-file field and forwarder destinations valid addresses, so nothing can be injected into the
 * Dovecot passwd file or the Postfix maps.
 */
export function restoreMailRows(account: AccountRow, mf: Pick<Manifest, 'mailboxes' | 'forwarders'>, res: RestoreResult) {
  let mailboxes = 0;
  let forwarders = 0;
  if (!tableHasColumn('email_mailboxes', 'password_hash')) return;
  const domOf = (v: unknown) => {
    const n = safeDomainName(v);
    return n ? get<{ id: number; name: string }>('SELECT id, name FROM domains WHERE name = ? COLLATE NOCASE AND account_id = ?', n, account.id) : undefined;
  };
  const taken = (address: string) => !!(get('SELECT id FROM email_mailboxes WHERE address = ? COLLATE NOCASE', address) || get('SELECT id FROM email_forwarders WHERE address = ? COLLATE NOCASE', address));
  let rejected = 0;
  let overLimit = 0;
  // the manifest is attacker-controlled: package limits and quota ceilings apply exactly as for the normal UI/API
  const lim = accountLimits(account);
  const countRows = (table: string) => Number(scalar(`SELECT COUNT(*) FROM ${table} WHERE account_id = ?`, account.id) ?? 0);
  let mbCount = countRows('email_mailboxes');
  let fwCount = tableHasColumn('email_forwarders', 'destinations') ? countRows('email_forwarders') : 0;
  const quotaCap = lim.email_quota_mb > 0 ? lim.email_quota_mb : lim.disk_mb > 0 ? lim.disk_mb : 10_000_000;
  tx(() => {
    for (const mb of Array.isArray(mf.mailboxes) ? mf.mailboxes : []) {
      const dom = domOf(mb?.domain);
      const local = safeMailLocal(mb?.local);
      if (!dom || !local) {
        rejected++;
        continue;
      }
      const address = `${local}@${dom.name}`;
      if (taken(address)) continue;
      if (lim.max_email_accounts > 0 && mbCount >= lim.max_email_accounts) {
        overLimit++;
        continue;
      }
      const hashOk = mailHashAcceptable(mb.password_hash);
      const wantedQuota = Number.isInteger(mb.quota_mb) && mb.quota_mb >= 0 && mb.quota_mb <= 10_000_000 ? mb.quota_mb : 1024;
      const quota = Math.min(wantedQuota === 0 ? quotaCap : wantedQuota, quotaCap);
      ensureEmailDomain({ id: dom.id, account_id: account.id });
      insert('email_mailboxes', { account_id: account.id, domain_id: dom.id, domain: dom.name, local, address, password_hash: hashOk ? mb.password_hash : '{SHA512-CRYPT}!', quota_mb: quota, login_enabled: hashOk && mb.login_enabled !== 0 ? 1 : 0 });
      if (!hashOk) res.warnings.push(`Kotak email ${address} dipulihkan tanpa password; atur password baru. / Mailbox ${address} restored without a password; set a new one.`);
      mailboxes++;
      mbCount++;
    }
    if (tableHasColumn('email_forwarders', 'destinations')) {
      for (const f of Array.isArray(mf.forwarders) ? mf.forwarders : []) {
        const dom = domOf(f?.domain);
        const local = f?.local === '' ? '' : safeMailLocal(f?.local);
        const dests = (Array.isArray(f?.destinations) ? f.destinations : []).map(safeForwardDest).filter((x): x is string => !!x).slice(0, 20);
        if (!dom || local === null || !dests.length) {
          rejected++;
          continue;
        }
        const address = local ? `${local}@${dom.name}` : `@${dom.name}`;
        if (taken(address)) continue;
        if (lim.max_email_forwarders > 0 && fwCount >= lim.max_email_forwarders) {
          overLimit++;
          continue;
        }
        fwCount++;
        insert('email_forwarders', { account_id: account.id, domain_id: dom.id, domain: dom.name, local, address, destinations: dests });
        forwarders++;
      }
    }
  });
  if (rejected) res.warnings.push(`${rejected} kotak email/penerusan dilewati (domain bukan milik akun ini atau data tidak valid). / ${rejected} mailbox(es)/forwarder(s) skipped (domain not owned by this account or invalid data).`);
  if (overLimit) res.warnings.push(`${overLimit} kotak email/penerusan dilewati karena batas paket tercapai. / ${overLimit} mailbox(es)/forwarder(s) skipped because the package limit was reached.`);
  res.mail = { mailboxes, forwarders };
}

/** After restoring databases into a fresh account: recreate the database users with NEW passwords. */
async function recreateDbUsers(account: AccountRow, mf: Manifest, restored: Set<string>, res: RestoreResult) {
  res.credentials ??= [];
  const done = new Map<string, string>();
  for (const d of mf.databases) {
    if (!restored.has(`${d.engine}:${d.name}`)) continue;
    const db = findDbByName(account.id, d.engine, d.name);
    if (!db) continue;
    for (const u of d.users ?? []) {
      if (!u.username.startsWith(`${account.username}_`)) continue;
      try {
        let rec = get<any>('SELECT * FROM db_users WHERE engine = ? AND username = ? AND account_id = ?', d.engine, u.username, account.id);
        if (!rec) {
          const password = randomPassword(20);
          rec = await createUser(account, { engine: d.engine, username: u.username, password });
          done.set(`${d.engine}:${u.username}`, password);
          res.credentials.push({ engine: d.engine, username: u.username, password });
        }
        await setGrant(db, rec, u.privileges);
      } catch (e: any) {
        res.warnings.push(`Pengguna database ${u.username}: ${errMsg(e)}`);
      }
    }
  }
}

/**
 * Run a restore of one backup into its own account. Never touches other accounts: every file lands in the
 * account home (as the account user), every database name must start with the account username.
 */
export async function runRestore(restoreId: number, backup: BackupRow, account: AccountRow, opts: RestoreOpts, ctx: JobCtx = noCtx): Promise<RestoreResult> {
  const log = (s: string) => {
    appendLog('backup_restores', restoreId, s);
    ctx.log(s);
  };
  const res: RestoreResult = { warnings: [] };
  update('backup_restores', restoreId, { status: 'running', started_at: sqlDate() });
  const parts = new Set<RestorePart>(opts.parts ?? ['files', 'databases', 'email', 'dns']);
  const overwrite = opts.overwrite !== false;
  const stage = stageDir('restore', restoreId);
  const stageM = sys.path(stage);
  let cleanup: () => Promise<void> = async () => {};
  try {
    log('Menyiapkan arsip backup…');
    ctx.progress(3, 'Menyiapkan arsip…');
    const local = await ensureLocalArchive(backup);
    cleanup = local.cleanup;
    const mf = await readManifest(local.machine);
    if (!mf) throw httpError.conflict({ id: 'File backup rusak atau bukan format Krevia.', en: 'The backup file is damaged or not in Krevia format.' });
    if (backup.sha256 && backup.kind !== 'uploaded' && (await sha256File(local.machine)) !== backup.sha256) {
      throw httpError.conflict({ id: 'Checksum backup tidak cocok: file backup rusak.', en: 'Backup checksum mismatch: the backup file is damaged.' });
    }
    await makeStage(stage);

    if (opts.fresh) await ensureDomains(account, mf, res, log);

    // ---------------- files / email (both live in homedir/)
    const fileItems: { rel: string }[] = [];
    let members: string[] = [];
    if (opts.paths?.length) {
      for (const p of opts.paths) {
        const rel = cleanRel(p);
        members.push(`homedir/${rel}`);
        fileItems.push({ rel });
      }
    } else {
      if (parts.has('files') && mf.includes.files) {
        members.push('homedir');
        fileItems.push({ rel: '__files__' });
      }
      if (parts.has('email') && mf.includes.mail) {
        if (!members.includes('homedir')) members.push('homedir/mail');
        fileItems.push({ rel: 'mail' });
      }
    }
    if (members.length) {
      log('Mengekstrak file dari arsip…');
      ctx.progress(15, 'Mengekstrak file…');
      const ex = await extractMembers(local.machine, stageM, members);
      const clean = await sanitizeTree(path.join(stageM, 'homedir'));
      if (ex.skipped.length + clean.removed.length) res.warnings.push(`${ex.skipped.length + clean.removed.length} item tidak aman dilewati (tautan di luar akun/file khusus). / ${ex.skipped.length + clean.removed.length} unsafe item(s) skipped (links outside the account / special files).`);
      await handOverStage(account, `${stage}/homedir`);
      let items = fileItems;
      if (fileItems.some((f) => f.rel === '__files__')) {
        const top = await fsp.readdir(path.join(stageM, 'homedir')).catch(() => [] as string[]);
        items = top.filter((n) => n !== 'mail' || parts.has('email')).map((n) => ({ rel: n }));
      }
      if (opts.paths?.length) {
        for (const it of items) {
          if (!fs.existsSync(path.join(stageM, 'homedir', ...it.rel.split('/')))) res.warnings.push(`"${it.rel}" tidak ada di backup. / "${it.rel}" is not in the backup.`);
        }
      }
      await openStage(stageM, true);
      const cp = await copyIntoHome(account, `${stage}/homedir`, items, { overwrite, intoRel: opts.into ? cleanRel(opts.into) : undefined }).finally(() => openStage(stageM, false));
      res.files = { copied: cp.copied, skipped: ex.skipped.length + clean.removed.length };
      log(`${cp.copied} item dipulihkan ke folder home`);
    }

    // ---------------- databases
    if (parts.has('databases') && !opts.paths?.length) {
      const want = opts.databases?.length ? opts.databases : mf.databases.map((d) => ({ engine: d.engine, name: d.name, as: undefined as string | undefined }));
      res.databases = [];
      const restored = new Set<string>();
      let i = 0;
      for (const w of want) {
        const entry = mf.databases.find((d) => d.engine === w.engine && d.name === w.name);
        ctx.progress(50 + Math.round((i++ / Math.max(1, want.length)) * 30), `Memulihkan database ${w.name}…`);
        if (!entry || !safeDbName.test(entry.name) || entry.file !== dbFile(entry.engine, entry.name)) {
          res.databases.push({ name: w.name, ok: false, error: 'Tidak ada di backup. / Not in the backup.' });
          continue;
        }
        const target = w.as ?? entry.name;
        if (!safeDbName.test(target) || !target.startsWith(`${account.username}_`)) {
          res.databases.push({ name: target, ok: false, error: `Nama database harus diawali "${account.username}_". / The database name must start with "${account.username}_".` });
          continue;
        }
        try {
          await extractMembers(local.machine, stageM, [`databases/${entry.file}`]);
          await restoreDatabase(account, entry.engine, target, `${stage}/databases/${entry.file}`);
          res.databases.push({ name: target, ok: true });
          restored.add(`${entry.engine}:${target}`);
          log(`Database ${target} dipulihkan`);
        } catch (e: any) {
          res.databases.push({ name: target, ok: false, error: errMsg(e).slice(0, 300) });
          log(`Database ${target} GAGAL: ${errMsg(e)}`);
        }
      }
      if (opts.fresh) await recreateDbUsers(account, mf, restored, res);
    }

    // ---------------- email rows + dns
    if (parts.has('email') && !opts.paths?.length && mf.includes.mail) {
      restoreMailRows(account, mf, res);
      await rebuildMailConfig();
      log('Konfigurasi email dibangun ulang');
    }
    if (parts.has('dns') && !opts.paths?.length && mf.includes.dns) {
      ctx.progress(90, 'Memulihkan DNS…');
      await restoreDnsZones(account, mf, res, log);
    }

    const failedDb = (res.databases ?? []).some((d) => !d.ok);
    const status = failedDb ? ((res.databases ?? []).every((d) => !d.ok) && !res.files ? 'failed' : 'partial') : 'done';
    update('backup_restores', restoreId, {
      status,
      result: { ...res, credentials: undefined },
      secrets: res.credentials?.length ? seal({ db_users: res.credentials }) : '',
      finished_at: sqlDate(),
    });
    auditSystem('backups.restored', { accountId: account.id, target: `#${backup.id}`, details: { kind: backup.type, status, parts: [...parts], paths: opts.paths?.length ?? 0 } });
    ctx.progress(100, 'Pemulihan selesai');
    return res;
  } catch (e: any) {
    log(`GAGAL: ${errMsg(e)}`);
    update('backup_restores', restoreId, { status: 'failed', result: { ...res, error: errMsg(e).slice(0, 400) }, finished_at: sqlDate() });
    throw e;
  } finally {
    await cleanup();
    await sys.remove(stage, { recursive: true }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------------------------
// Restore a terminated account (new account from the manifest)
// ---------------------------------------------------------------------------------------------

export interface RecreateOpts {
  owner: UserRow;
  resellerId: number | null;
  packageId: number | null;
  username: string;
  domain: string;
  password?: string;
}

export async function restoreTerminatedAccount(restoreId: number, backup: BackupRow, o: RecreateOpts, ctx: JobCtx = noCtx): Promise<{ account: AccountRow; password: string; result: RestoreResult }> {
  if (backup.account_id && getAccount(backup.account_id)) {
    throw httpError.conflict({ id: 'Akun asal backup ini masih ada. Gunakan fitur pemulihan biasa.', en: 'The original account of this backup still exists. Use the normal restore.' });
  }
  const password = o.password || randomPassword(16);
  update('backup_restores', restoreId, { status: 'running', started_at: sqlDate() });
  appendLog('backup_restores', restoreId, `Membuat akun ${o.username} (${o.domain})…`);
  ctx.progress(5, 'Membuat akun…');
  const { account } = await createAccount({ username: o.username, domain: o.domain, ownerId: o.owner.id, resellerId: o.resellerId, packageId: o.packageId, password, skipPolicy: true /* policy (incl. the super-admin override) already applied by prepareNewAccount */ });
  // re-link this backup + the other orphan backups OF THE SAME terminated account (same username AND owner) — never
  // orphans of an unrelated old account that merely shares the new username
  run(
    `UPDATE backups SET account_id = ?, username = ?, primary_domain = ?, owner_id = ?, reseller_id = ?, orphaned_at = NULL
     WHERE account_id IS NULL AND (id = ? OR (username = ? AND owner_id IS ?))`,
    account.id, account.username, account.primary_domain, account.owner_id, account.reseller_id, backup.id, backup.username, backup.owner_id,
  );
  try {
    const result = await runRestoreInto(restoreId, backup, account, ctx);
    const secrets = { account_password: password, db_users: result.credentials ?? [] };
    update('backup_restores', restoreId, { account_id: account.id, username: account.username, secrets: seal(secrets) });
    return { account, password, result };
  } catch (e) {
    throw e;
  }
}

function runRestoreInto(restoreId: number, backup: BackupRow, account: AccountRow, ctx: JobCtx) {
  return runRestore(restoreId, backup, account, { parts: ['files', 'databases', 'email', 'dns'], overwrite: true, fresh: true }, ctx);
}

/** Mark rows left in a transient state by a crash/restart as failed. */
export function recoverInterrupted() {
  const msg = 'Terhenti karena server dimulai ulang. / Interrupted by a server restart.';
  run("UPDATE backups SET status = 'failed', error = ? WHERE status = 'creating'", msg);
  run("UPDATE backup_restores SET status = 'failed', finished_at = datetime('now') WHERE status IN ('queued','running')");
  run("UPDATE backup_runs SET status = 'failed', finished_at = datetime('now') WHERE status IN ('queued','running')");
}

export { backupRoot, getAccount };
