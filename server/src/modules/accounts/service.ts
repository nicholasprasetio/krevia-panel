/**
 * Shared logic of the accounts module: serializers, reseller capacity checks, package assignment rules,
 * account creation (with new-owner support and rollback), package change checks and primary-domain rename.
 * Provisioning itself (Linux user, nginx, DNS, quotas) is always delegated to core/provision.ts.
 */
import type { FastifyRequest } from 'fastify';
import { audit } from '../../core/audit.ts';
import { hashPassword, requireUser } from '../../core/auth.ts';
import { all, get, insert, json, run, scalar, tx, update } from '../../core/db.ts';
import * as dns from '../../core/dns.ts';
import { emit, type EmitError } from '../../core/events.ts';
import { LIMIT_KEYS, accountLimits, accountUsage, listFeatures, packageOf, registerAdminPermission, type LimitKey } from '../../core/features.ts';
import { HttpError, badRequest, conflict, httpError, localeOf, parse as coreParse, pickMsg, type Msg } from '../../core/http.ts';
import type { z } from 'zod';
import { notify, sendMail, escapeHtml, mailLayout } from '../../core/notify.ts';
import {
  changePackage, createAccount, getAccount, setShellAccess, suspendAccount, unsuspendAccount, applyResourceLimits,
} from '../../core/provision.ts';
import { getSetting, registerSettingDefaults, usablePhpDefault } from '../../core/settings.ts';
import type { ServerSettings } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow, DomainRow, PackageRow, ResellerLimits, SessionUser, UserRow } from '../../core/types.ts';
import { randomPassword, sqlDate } from '../../core/util.ts';
import { normalizeDomain, zSystemUsername } from '../../core/validators.ts';
import { rebuildAccount, rebuildPools, removeSite } from '../../core/webserver.ts';
import { assertDomainAssignable } from '../domains/security.ts';

/**
 * `parse` from core, but field messages written as "Indonesia / English" (shared zod schemas) are reduced to the
 * request language, so the UI never shows both languages in one inline error.
 */
export function parse<S extends z.ZodType>(schema: S, data: unknown, req?: FastifyRequest): z.infer<S> {
  try {
    return coreParse(schema, data, req);
  } catch (err) {
    const fields = err instanceof HttpError ? (err.details as { fields?: Record<string, string> } | undefined)?.fields : undefined;
    if (fields) {
      const en = localeOf(req) === 'en';
      for (const [k, v] of Object.entries(fields)) {
        const parts = typeof v === 'string' ? v.split(' / ') : [];
        if (parts.length === 2) fields[k] = (en ? parts[1] : parts[0]).trim();
      }
    }
    throw err;
  }
}

export const msg = (id: string, en: string): Msg => ({ id, en });

/** Throw a 400 validation-style error for one field (same shape as `parse`). */
export function fieldError(req: FastifyRequest | null, field: string, m: { id: string; en: string }): never {
  throw badRequest(msg('Periksa kembali data yang Anda isi.', 'Please check the highlighted fields.'), {
    fields: { [field]: pickMsg(m, localeOf(req)) },
  });
}

export const toFlag = (v: unknown): number => (v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0);

// ------------------------------------------------------------------------------------------------
// Users / resellers
// ------------------------------------------------------------------------------------------------

export const getUserRow = (id: number | null | undefined): UserRow | undefined =>
  id ? get<UserRow>('SELECT * FROM users WHERE id = ?', id) : undefined;

export function resellerLimitsOf(user: Pick<UserRow, 'limits'>): ResellerLimits {
  return json<ResellerLimits>(user.limits, {});
}

export interface ResellerAllocation {
  accounts: number;
  disk_mb: number;
  bandwidth_mb: number;
  unlimited_disk: boolean;
  unlimited_bandwidth: boolean;
}

/** What a reseller has already handed out to customers (package limit + overrides of every account). */
export function resellerAllocation(
  resellerId: number,
  excludeAccountId?: number,
  /** pretend package `id` had these disk/bandwidth values (package edit pre-check) */
  pkgOverride?: { id: number; disk_mb?: number; bandwidth_mb?: number },
): ResellerAllocation {
  // one query instead of accountLimits() per account: effective limit = override ?? package column (0 = unlimited)
  const pid = pkgOverride?.id ?? 0;
  const r = get<{ accounts: number; disk: number | null; bw: number | null; unl_disk: number | null; unl_bw: number | null }>(
    `SELECT COUNT(*) AS accounts,
            SUM(CASE WHEN d > 0 THEN d ELSE 0 END) AS disk, SUM(CASE WHEN b > 0 THEN b ELSE 0 END) AS bw,
            MAX(CASE WHEN d > 0 THEN 0 ELSE 1 END) AS unl_disk, MAX(CASE WHEN b > 0 THEN 0 ELSE 1 END) AS unl_bw
     FROM (SELECT CAST(COALESCE(json_extract(a.overrides, '$.disk_mb'), CASE WHEN a.package_id = ? THEN COALESCE(?, p.disk_mb) ELSE p.disk_mb END, 0) AS INTEGER) AS d,
                  CAST(COALESCE(json_extract(a.overrides, '$.bandwidth_mb'), CASE WHEN a.package_id = ? THEN COALESCE(?, p.bandwidth_mb) ELSE p.bandwidth_mb END, 0) AS INTEGER) AS b
           FROM accounts a LEFT JOIN packages p ON p.id = a.package_id
           WHERE a.reseller_id = ? AND a.id != ?)`,
    pid, pkgOverride?.disk_mb ?? null, pid, pkgOverride?.bandwidth_mb ?? null, resellerId, excludeAccountId ?? 0,
  );
  return {
    accounts: Number(r?.accounts ?? 0),
    disk_mb: Number(r?.disk ?? 0),
    bandwidth_mb: Number(r?.bw ?? 0),
    unlimited_disk: !!r?.unl_disk,
    unlimited_bandwidth: !!r?.unl_bw,
  };
}

export function resellerCapacity(reseller: UserRow) {
  const limits = resellerLimitsOf(reseller);
  const alloc = resellerAllocation(reseller.id);
  const remaining = (max: number | undefined, used: number) => (max && max > 0 ? Math.max(0, max - used) : null);
  return {
    limits: {
      max_accounts: limits.max_accounts ?? 0,
      disk_mb: limits.disk_mb ?? 0,
      bandwidth_mb: limits.bandwidth_mb ?? 0,
      overselling: !!limits.overselling,
    },
    allocated: alloc,
    remaining: {
      accounts: remaining(limits.max_accounts, alloc.accounts),
      disk_mb: remaining(limits.disk_mb, alloc.disk_mb),
      bandwidth_mb: remaining(limits.bandwidth_mb, alloc.bandwidth_mb),
    },
  };
}

/**
 * Enforce users.limits of a reseller (max_accounts, disk_mb, bandwidth_mb unless overselling).
 * `newLimits` are the effective limits the account would have after the operation.
 */
export function assertResellerCapacity(
  reseller: UserRow,
  newLimits: { disk_mb: number; bandwidth_mb: number },
  opts: { isNew: boolean; excludeAccountId?: number },
) {
  const limits = resellerLimitsOf(reseller);
  const alloc = resellerAllocation(reseller.id, opts.excludeAccountId);
  const who = reseller.name || reseller.username;
  if (opts.isNew && limits.max_accounts && limits.max_accounts > 0 && alloc.accounts >= limits.max_accounts) {
    throw httpError.limit(msg(
      `Batas reseller tercapai: ${who} hanya boleh memiliki ${limits.max_accounts} akun hosting.`,
      `Reseller limit reached: ${who} may only have ${limits.max_accounts} hosting accounts.`,
    ));
  }
  if (limits.overselling) return;
  const check = (key: 'disk_mb' | 'bandwidth_mb', label: { id: string; en: string }) => {
    const max = limits[key] ?? 0;
    if (max <= 0) return;
    const wanted = newLimits[key];
    if (wanted <= 0) {
      throw httpError.limit(msg(
        `${who} memiliki batas ${label.id} total ${max} MB tanpa overselling, sehingga tidak dapat memberi paket dengan ${label.id} tak terbatas.`,
        `${who} has a total ${label.en} limit of ${max} MB without overselling and cannot hand out unlimited ${label.en}.`,
      ));
    }
    const used = alloc[key];
    if (used + wanted > max) {
      throw httpError.limit(msg(
        `Alokasi ${label.id} reseller akan melebihi batas (${used + wanted} dari ${max} MB). Sisa: ${Math.max(0, max - used)} MB.`,
        `The reseller's ${label.en} allocation would exceed the limit (${used + wanted} of ${max} MB). Remaining: ${Math.max(0, max - used)} MB.`,
      ));
    }
  };
  check('disk_mb', { id: 'disk', en: 'disk' });
  check('bandwidth_mb', { id: 'bandwidth', en: 'bandwidth' });
}

// ------------------------------------------------------------------------------------------------
// Packages
// ------------------------------------------------------------------------------------------------

export const getPackage = (id: number | null | undefined): PackageRow | undefined =>
  id ? get<PackageRow>('SELECT * FROM packages WHERE id = ?', id) : undefined;

export const packageAccountCount = (id: number): number => Number(scalar('SELECT COUNT(*) FROM accounts WHERE package_id = ?', id) ?? 0);

export function serializePackage(p: PackageRow, extra: Record<string, unknown> = {}) {
  const pre = p as PackageRow & { accounts_count?: number; owner_username?: string | null; owner_name?: string | null };
  const owner = !p.owner_id
    ? undefined
    : pre.owner_username !== undefined
      ? { id: p.owner_id, username: pre.owner_username ?? '', name: pre.owner_name ?? '' }
      : getUserRow(p.owner_id);
  const { owner_username: _ou, owner_name: _on, ...row } = pre;
  return {
    ...row,
    shell_access: !!p.shell_access,
    is_public: !!p.is_public,
    disabled_features: json<string[]>(p.disabled_features, []),
    php_versions: json<string[]>(p.php_versions, []),
    scope: p.owner_id ? 'reseller' : 'global',
    owner: owner ? { id: owner.id, username: owner.username, name: owner.name } : null,
    accounts_count: pre.accounts_count !== undefined ? Number(pre.accounts_count) : packageAccountCount(p.id),
    ...extra,
  };
}

/** Packages the user may assign to accounts (super admin: all; reseller: own + allowed public global ones). */
export function assignablePackages(user: SessionUser, forResellerId?: number | null): PackageRow[] {
  if (user.role === 'super_admin') {
    if (forResellerId) {
      return all<PackageRow>('SELECT * FROM packages WHERE owner_id IS NULL OR owner_id = ? ORDER BY sort_order, name', forResellerId);
    }
    return all<PackageRow>('SELECT * FROM packages WHERE owner_id IS NULL ORDER BY sort_order, name');
  }
  const allowed = (user.limits.allowed_packages ?? []) as number[];
  return all<PackageRow>(
    'SELECT * FROM packages WHERE owner_id = ? OR (owner_id IS NULL AND is_public = 1) ORDER BY sort_order, name',
    user.id,
  ).filter((p) => p.owner_id === user.id || allowed.length === 0 || allowed.includes(p.id));
}

/** Load a package the actor may assign to an account of `resellerId`, or fail with 400. */
export function loadAssignablePackage(req: FastifyRequest | null, actor: SessionUser, packageId: number, resellerId: number | null, field = 'package_id'): PackageRow {
  const pkg = getPackage(packageId);
  const bad = () => fieldError(req, field, { id: 'Paket hosting tidak tersedia untuk akun ini.', en: 'This hosting package is not available for this account.' });
  if (!pkg) return bad();
  // reseller-owned packages only for that reseller's accounts
  if (pkg.owner_id !== null && pkg.owner_id !== resellerId) return bad();
  if (actor.role === 'admin') {
    const allowed = (actor.limits.allowed_packages ?? []) as number[];
    if (pkg.owner_id === null && (!pkg.is_public || (allowed.length > 0 && !allowed.includes(pkg.id)))) return bad();
    if (pkg.owner_id !== null && pkg.owner_id !== actor.id) return bad();
  }
  return pkg;
}

/** Package value a reseller-owned package must respect: disk/bandwidth must fit in the reseller's own limits. */
export function assertPackageFitsReseller(req: FastifyRequest | null, reseller: UserRow, values: { disk_mb?: number; bandwidth_mb?: number }) {
  const limits = resellerLimitsOf(reseller);
  if (limits.overselling) return;
  for (const key of ['disk_mb', 'bandwidth_mb'] as const) {
    const max = limits[key] ?? 0;
    const v = values[key];
    if (max <= 0 || v === undefined) continue;
    if (v <= 0) fieldError(req, key, { id: 'Reseller ini tidak boleh membuat paket tanpa batas pada kolom ini.', en: 'This reseller may not create unlimited packages for this field.' });
    if (v > max) fieldError(req, key, { id: `Nilai melebihi batas reseller (${max} MB).`, en: `Value exceeds the reseller limit (${max} MB).` });
  }
}

// ---- server-wide ceilings for resources that a reseller may hand out (A6)
export const CEILING_KEYS = ['cpu_percent', 'memory_mb', 'max_processes', 'inodes', 'max_emails_per_hour', 'io_weight'] as const;
export type ResellerCeilings = Record<(typeof CEILING_KEYS)[number], number>;
registerSettingDefaults<ResellerCeilings>('reseller_ceilings', {
  cpu_percent: 400, memory_mb: 16384, max_processes: 1000, inodes: 5_000_000, max_emails_per_hour: 2000, io_weight: 1000,
});
/** Shell access is a super-admin-delegated privilege: resellers need it granted explicitly. */
registerAdminPermission({ key: 'accounts.shell', group: 'accounts', label: { id: 'Aktifkan akses shell (SSH)', en: 'Enable shell (SSH) access' }, default: false });

export const resellerCeilings = (): ResellerCeilings => getSetting<ResellerCeilings>('reseller_ceilings');

/**
 * A non-super-admin actor (reseller) must stay within the server-wide ceilings: 0 means "unlimited" for cpu, memory,
 * processes, inodes and mail rate and is therefore refused; io_weight 0 is the system default and fine.
 * Values are limit numbers keyed by LIMIT_KEYS name. `fieldPrefix` is only used for the error field path.
 */
export function assertWithinResourceCeilings(actor: SessionUser, values: Partial<Record<string, number | null | undefined>>, _fieldPrefix = '') {
  if (actor.role === 'super_admin') return;
  const ceil = resellerCeilings();
  for (const key of CEILING_KEYS) {
    const v = values[key];
    if (v === undefined || v === null) continue;
    const max = Number(ceil[key] ?? 0);
    if (v === 0 && key !== 'io_weight') {
      throw httpError.limit(msg(`Anda tidak dapat memberi ${key} tak terbatas. Hubungi administrator server.`, `You cannot hand out unlimited ${key}. Contact the server administrator.`));
    }
    if (max > 0 && v > max) {
      throw httpError.limit(msg(`Nilai ${key} melebihi batas server (${max}).`, `The ${key} value exceeds the server ceiling (${max}).`));
    }
  }
}

/** Enabling shell access needs the explicit `accounts.shell` privilege for resellers (super admins always may). */
export function assertMayEnableShell(actor: SessionUser) {
  if (actor.role === 'super_admin') return;
  if (!actor.permissions.includes('accounts.shell')) throw httpError.forbidden();
}

/**
 * Raising disk/bandwidth of a reseller-owned package raises the allocation of every account on it: the
 * reseller's total caps (without overselling) must still hold afterwards. Lowering is always allowed.
 */
export function assertPackageEditFitsReseller(reseller: UserRow, pkg: PackageRow, values: { disk_mb?: number; bandwidth_mb?: number }) {
  const limits = resellerLimitsOf(reseller);
  if (limits.overselling) return;
  const raised = (key: 'disk_mb' | 'bandwidth_mb') => {
    const v = values[key];
    if (v === undefined) return false;
    const old = pkg[key];
    return old > 0 && (v <= 0 || v > old);
  };
  if (!raised('disk_mb') && !raised('bandwidth_mb')) return;
  const alloc = resellerAllocation(reseller.id, undefined, { id: pkg.id, ...values });
  for (const key of ['disk_mb', 'bandwidth_mb'] as const) {
    const max = limits[key] ?? 0;
    if (max <= 0 || !raised(key)) continue;
    const unlimited = key === 'disk_mb' ? alloc.unlimited_disk : alloc.unlimited_bandwidth;
    if (unlimited || alloc[key] > max) {
      const label = key === 'disk_mb' ? 'disk' : 'bandwidth';
      throw httpError.limit(msg(
        `Perubahan ini membuat total alokasi ${label} semua akun pada paket ini melebihi batas reseller (${unlimited ? 'tanpa batas' : alloc[key]} dari ${max} MB).`,
        `This change would push the total ${label} allocation of the accounts on this package over the reseller limit (${unlimited ? 'unlimited' : alloc[key]} of ${max} MB).`,
      ));
    }
  }
}

export const USAGE_TO_LIMIT: Record<string, LimitKey> = {
  disk_mb: 'disk_mb',
  inodes: 'inodes',
  domains: 'max_domains',
  subdomains: 'max_subdomains',
  aliases: 'max_aliases',
  email_accounts: 'max_email_accounts',
  mailing_lists: 'max_mailing_lists',
  databases: 'max_databases',
  ftp_accounts: 'max_ftp_accounts',
  cron_jobs: 'max_cron_jobs',
  apps: 'max_apps',
  backups: 'max_backups',
};

export interface Violation {
  key: string;
  usage_key: string;
  usage: number;
  limit: number;
}

/** Resources the account already uses beyond what the target package (+ overrides) would allow. */
export function packageViolations(account: AccountRow, pkg: PackageRow, clearOverrides: boolean): Violation[] {
  const hypothetical = { ...account, package_id: pkg.id, overrides: clearOverrides ? '{}' : account.overrides } as AccountRow;
  const limits = accountLimits(hypothetical);
  const usage = accountUsage(account);
  const out: Violation[] = [];
  for (const [usageKey, limitKey] of Object.entries(USAGE_TO_LIMIT)) {
    const limit = limits[limitKey] as number;
    const used = usage[usageKey] ?? 0;
    if (limit > 0 && used > limit) out.push({ key: limitKey, usage_key: usageKey, usage: used, limit });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------
// Account serializers
// ------------------------------------------------------------------------------------------------

export function serverInfo() {
  const s = getSetting<ServerSettings>('server');
  return { hostname: s.hostname, ns1: s.ns1, ns2: s.ns2 };
}

export function allowedPhpVersions(pkg: PackageRow | undefined): string[] {
  const installed = getSetting<ServerSettings>('server').php_versions ?? [];
  const allowed = json<string[]>(pkg?.php_versions, []);
  return allowed.length ? installed.filter((v) => allowed.includes(v)) : installed;
}

/** Row of the shared list query (see listAccountsSql) to its API shape. */
export function serializeListItem(r: Record<string, any>) {
  return {
    id: r.id,
    username: r.username,
    primary_domain: r.primary_domain,
    status: r.status,
    suspend_reason: r.suspend_reason,
    suspended_at: r.suspended_at,
    owner: { id: r.owner_id, username: r.owner_username, name: r.owner_name, email: r.owner_email },
    reseller: r.reseller_id ? { id: r.reseller_id, username: r.reseller_username, name: r.reseller_name } : null,
    package: r.package_id ? { id: r.package_id, name: r.package_name } : null,
    php_version: r.php_version,
    ip_address: r.ip_address,
    shell_access: !!r.shell_access,
    disk_used_mb: Number(r.disk_used_mb) || 0,
    disk_limit_mb: Number(r.disk_limit_mb) || 0,
    inodes_used: Number(r.inodes_used) || 0,
    bandwidth_used_mb: Number(r.bandwidth_used_mb) || 0,
    bandwidth_limit_mb: Number(r.bandwidth_limit_mb) || 0,
    usage_updated_at: r.usage_updated_at,
    billing_cycle: r.billing_cycle,
    next_due_date: r.next_due_date,
    created_at: r.created_at,
  };
}

const ACCOUNT_SELECT = `
  SELECT a.id, a.username, a.primary_domain, a.status, a.suspend_reason, a.suspended_at, a.php_version, a.ip_address,
         a.shell_access, a.disk_used_mb, a.inodes_used, a.bandwidth_used_mb, a.usage_updated_at, a.billing_cycle,
         a.next_due_date, a.created_at, a.package_id, p.name AS package_name,
         a.owner_id, o.username AS owner_username, o.name AS owner_name, o.email AS owner_email,
         a.reseller_id, r.username AS reseller_username, r.name AS reseller_name,
         COALESCE(json_extract(a.overrides, '$.disk_mb'), p.disk_mb, 0) AS disk_limit_mb,
         COALESCE(json_extract(a.overrides, '$.bandwidth_mb'), p.bandwidth_mb, 0) AS bandwidth_limit_mb
  FROM accounts a
  JOIN users o ON o.id = a.owner_id
  LEFT JOIN users r ON r.id = a.reseller_id
  LEFT JOIN packages p ON p.id = a.package_id`;

export const ACCOUNT_SORTS: Record<string, string> = {
  created: 'a.created_at',
  username: 'a.username',
  domain: 'a.primary_domain',
  status: 'a.status',
  disk: 'a.disk_used_mb',
  bandwidth: 'a.bandwidth_used_mb',
  disk_pct: 'CASE WHEN COALESCE(json_extract(a.overrides, \'$.disk_mb\'), p.disk_mb, 0) > 0 THEN a.disk_used_mb * 100.0 / COALESCE(json_extract(a.overrides, \'$.disk_mb\'), p.disk_mb) ELSE 0 END',
  due: 'a.next_due_date',
  package: 'p.name',
  owner: 'o.username',
  reseller: 'r.username',
};

export interface AccountFilters {
  search?: string;
  status?: string;
  packageId?: number;
  resellerId?: number | 'none';
  ownerId?: number;
  phpVersion?: string;
}

/** SQL (without ORDER BY) + params for a scoped, filtered account list. */
export function listAccountsSql(scope: { where: string; params: unknown[] }, f: AccountFilters) {
  const where = [scope.where];
  const params: unknown[] = [...scope.params];
  if (f.search) {
    const like = `%${f.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    where.push(`(a.username LIKE ? ESCAPE '\\' OR a.primary_domain LIKE ? ESCAPE '\\' OR o.username LIKE ? ESCAPE '\\' OR o.email LIKE ? ESCAPE '\\' OR o.name LIKE ? ESCAPE '\\' OR a.ip_address LIKE ? ESCAPE '\\'
      OR EXISTS (SELECT 1 FROM domains d WHERE d.account_id = a.id AND d.name LIKE ? ESCAPE '\\'))`);
    params.push(like, like, like, like, like, like, like);
  }
  if (f.status && ['active', 'suspended', 'provisioning', 'error'].includes(f.status)) {
    where.push('a.status = ?');
    params.push(f.status);
  }
  if (f.packageId) {
    where.push('a.package_id = ?');
    params.push(f.packageId);
  }
  if (f.resellerId === 'none') where.push('a.reseller_id IS NULL');
  else if (f.resellerId) {
    where.push('a.reseller_id = ?');
    params.push(f.resellerId);
  }
  if (f.ownerId) {
    where.push('a.owner_id = ?');
    params.push(f.ownerId);
  }
  if (f.phpVersion) {
    where.push('a.php_version = ?');
    params.push(f.phpVersion);
  }
  return { sql: `${ACCOUNT_SELECT} WHERE ${where.join(' AND ')}`, params };
}

export function getListItem(id: number) {
  const row = get(`${ACCOUNT_SELECT} WHERE a.id = ?`, id);
  return row ? serializeListItem(row) : null;
}

/** GET /api/accounts/:accountId — the contract of docs/MODULE_GUIDE.md section 3. */
export function buildAccountContract(account: AccountRow) {
  const owner = getUserRow(account.owner_id);
  const reseller = getUserRow(account.reseller_id);
  const pkg = packageOf(account);
  const limits = accountLimits(account);
  const numericLimits: Record<string, number> = {};
  for (const k of LIMIT_KEYS) numericLimits[k] = limits[k] as number;
  const disabled = new Set(limits.disabled_features);
  return {
    id: account.id,
    username: account.username,
    primary_domain: account.primary_domain,
    status: account.status,
    suspend_reason: account.suspend_reason,
    owner: owner ? { id: owner.id, username: owner.username, name: owner.name, email: owner.email } : null,
    reseller: reseller ? { id: reseller.id, username: reseller.username, name: reseller.name } : null,
    package: pkg ? { id: pkg.id, name: pkg.name } : null,
    php_version: account.php_version,
    allowed_php_versions: allowedPhpVersions(pkg),
    ip_address: account.ip_address,
    home_dir: account.home_dir,
    shell_access: !!account.shell_access,
    created_at: account.created_at,
    next_due_date: account.next_due_date,
    limits: numericLimits,
    usage: accountUsage(account),
    features: listFeatures().map((f) => f.key).filter((k) => !disabled.has(k)),
    server: serverInfo(),
  };
}

/** Admin detail = contract + management extras. */
export function buildAdminDetail(account: AccountRow, actor: SessionUser) {
  const base = buildAccountContract(account);
  const overrides = json<Record<string, unknown>>(account.overrides, {});
  const pkg = packageOf(account);
  const limitSources: Record<string, 'package' | 'override'> = {};
  for (const k of LIMIT_KEYS) limitSources[k] = overrides[k] !== undefined && overrides[k] !== null ? 'override' : 'package';
  const domains = all<DomainRow>('SELECT id, name, type, parent_id, document_root, php_version, ssl_enabled, status FROM domains WHERE account_id = ? ORDER BY type = \'primary\' DESC, name', account.id);
  const owner = getUserRow(account.owner_id);
  const canImpersonate = actor.role === 'super_admin' || actor.permissions.includes('accounts.impersonate');
  return {
    ...base,
    notes: account.notes,
    overrides,
    limit_sources: limitSources,
    uid: account.uid,
    gid: account.gid,
    suspended_at: account.suspended_at,
    billing_cycle: account.billing_cycle,
    usage_updated_at: account.usage_updated_at,
    package_detail: pkg ? serializePackage(pkg) : null,
    domains: domains.map((d) => ({ ...d, ssl_enabled: !!d.ssl_enabled })),
    links: {
      hosting: `/hosting/${account.id}`,
      impersonate: canImpersonate && owner && actor.role !== 'customer' ? `/api/auth/impersonate/${owner.id}` : null,
    },
  };
}

// ------------------------------------------------------------------------------------------------
// Username / IP helpers
// ------------------------------------------------------------------------------------------------

async function linuxUserExists(name: string): Promise<boolean> {
  const r = await sys.exec('getent', ['passwd', name], { allowFail: true });
  return r.code === 0 && r.stdout.trim().length > 0;
}

export async function usernameTaken(name: string): Promise<boolean> {
  if (get('SELECT id FROM accounts WHERE username = ?', name)) return true;
  return linuxUserExists(name);
}

/** Suggest a free system username from a domain name (first label, a-z0-9, max 12 chars + optional number). */
export async function suggestUsername(domain: string): Promise<string> {
  const norm = normalizeDomain(domain) ?? domain.toLowerCase();
  let base = (norm.split('.')[0] ?? '').replace(/^xn--/, '').replace(/[^a-z0-9]/g, '');
  base = base.replace(/^[0-9]+/, '');
  if (base.length < 3) base = (base + 'web').slice(0, 12);
  base = base.slice(0, 12);
  if (!base || !/^[a-z]/.test(base)) base = `u${base}`.slice(0, 12);
  for (let i = 0; i < 200; i++) {
    const candidate = i === 0 ? base : `${base.slice(0, 12)}${i + 1}`;
    if (!zSystemUsername.safeParse(candidate).success) continue;
    if (!(await usernameTaken(candidate))) return candidate;
  }
  return `${base.slice(0, 9)}${Math.floor(100 + Math.random() * 900)}`;
}

export interface IpChoice {
  address: string;
  is_shared: boolean;
  available: boolean;
  account_id: number | null;
  note: string | null;
}

export function listIps(): IpChoice[] {
  const s = getSetting<ServerSettings>('server');
  const rows = all<{ address: string; is_shared: number; account_id: number | null; note: string | null }>('SELECT * FROM ip_addresses ORDER BY version, address');
  const out: IpChoice[] = rows.map((r) => ({ address: r.address, is_shared: !!r.is_shared, available: !!r.is_shared || r.account_id === null, account_id: r.account_id, note: r.note }));
  if (s.ip_address && !out.some((i) => i.address === s.ip_address)) {
    out.unshift({ address: s.ip_address, is_shared: true, available: true, account_id: null, note: null });
  }
  return out;
}

/** Validate the IP chosen for an account; returns the address (server IP when empty). */
export function resolveIp(req: FastifyRequest | null, wanted: string | undefined | null, currentAccountId?: number): { address: string; dedicated: boolean } {
  const s = getSetting<ServerSettings>('server');
  if (!wanted) return { address: s.ip_address, dedicated: false };
  const found = listIps().find((i) => i.address === wanted);
  if (!found) return fieldError(req, 'ip_address', { id: 'Alamat IP ini tidak terdaftar di server. Tambahkan dahulu di menu Alamat IP.', en: 'This IP address is not registered on the server. Add it under IP addresses first.' });
  if (!found.is_shared && found.account_id !== null && found.account_id !== currentAccountId) {
    return fieldError(req, 'ip_address', { id: 'IP khusus ini sudah dipakai akun lain.', en: 'This dedicated IP is already used by another account.' });
  }
  return { address: found.address, dedicated: !found.is_shared };
}

/** Claim a dedicated IP for an account (and free the one it had before). */
export function bindIp(accountId: number, address: string, dedicated: boolean) {
  run('UPDATE ip_addresses SET account_id = NULL WHERE account_id = ? AND is_shared = 0 AND address != ?', accountId, address);
  if (dedicated) run('UPDATE ip_addresses SET account_id = ? WHERE address = ? AND is_shared = 0', accountId, address);
}

// ------------------------------------------------------------------------------------------------
// Account creation
// ------------------------------------------------------------------------------------------------

export interface NewOwnerInput {
  username: string;
  email: string;
  name: string;
  password?: string;
  phone?: string | null;
  company?: string | null;
}

export interface CreateHostingInput {
  domain: string;
  username?: string;
  ownerId?: number;
  newOwner?: NewOwnerInput;
  resellerId?: number | null;
  packageId: number;
  password?: string;
  phpVersion?: string;
  ipAddress?: string;
  shellAccess?: boolean;
  notes?: string | null;
  nextDueDate?: string | null;
  billingCycle?: string;
  sendWelcome?: boolean;
  sendCredentials?: boolean;
  ignoreResellerLimits?: boolean;
}

/** Customer the actor may attach accounts to. Returns the row or throws 400/404. */
export function resolveOwner(req: FastifyRequest, actor: SessionUser, ownerId: number): UserRow {
  const owner = getUserRow(ownerId);
  const notFound = () => fieldError(req, 'owner_id', { id: 'Pelanggan tidak ditemukan.', en: 'Customer not found.' });
  if (!owner || owner.role !== 'customer') return notFound();
  if (actor.role === 'admin' && owner.parent_id !== actor.id) return notFound();
  if (owner.status !== 'active') return fieldError(req, 'owner_id', { id: 'Pelanggan ini sedang dinonaktifkan.', en: 'This customer is suspended.' });
  return owner;
}

export interface CreatedAccountResult {
  account: AccountRow;
  warnings: EmitError[];
  /** system password of the hosting account, only set when generated */
  generated_password: string | null;
  owner_created: { id: number; username: string; password: string | null } | null;
}

export async function createHostingAccount(req: FastifyRequest, actor: SessionUser, input: CreateHostingInput): Promise<CreatedAccountResult> {
  const server = getSetting<ServerSettings>('server');
  const domain = normalizeDomain(input.domain);
  if (!domain) return fieldError(req, 'domain', { id: 'Nama domain tidak valid.', en: 'Invalid domain name.' });
  // panel hostname / name servers / blocklist / names under another tenant's domain: only a super admin may bypass
  assertDomainAssignable(null, domain, { override: actor.role === 'super_admin' });
  if (get('SELECT id FROM domains WHERE name = ?', domain) || dns.getZoneByName(domain)) {
    throw conflict(msg(`Domain ${domain} sudah terdaftar di server ini.`, `Domain ${domain} already exists on this server.`));
  }

  // --- owner & reseller
  let owner: UserRow | undefined;
  let resellerId: number | null;
  if (input.ownerId) {
    owner = resolveOwner(req, actor, input.ownerId);
    resellerId = owner.parent_id ?? null;
    if (actor.role === 'admin' && resellerId !== actor.id) return fieldError(req, 'owner_id', { id: 'Pelanggan tidak ditemukan.', en: 'Customer not found.' });
    if (input.resellerId !== undefined && input.resellerId !== null && input.resellerId !== resellerId) {
      return fieldError(req, 'reseller_id', { id: 'Reseller tidak sesuai dengan reseller milik pelanggan ini.', en: "Reseller does not match the customer's reseller." });
    }
  } else {
    resellerId = actor.role === 'admin' ? actor.id : (input.resellerId ?? null);
    if (resellerId) {
      const r = getUserRow(resellerId);
      if (!r || r.role !== 'admin') return fieldError(req, 'reseller_id', { id: 'Reseller tidak ditemukan.', en: 'Reseller not found.' });
    }
  }
  const reseller = resellerId ? getUserRow(resellerId) : undefined;

  // --- package, limits
  const pkg = loadAssignablePackage(req, actor, input.packageId, resellerId);
  if (input.shellAccess === true && !pkg.shell_access) assertMayEnableShell(actor);
  if (reseller && (actor.role === 'admin' || !input.ignoreResellerLimits)) {
    const l = accountLimits({ package_id: pkg.id, overrides: '{}', shell_access: 0 } as AccountRow);
    assertResellerCapacity(reseller, l, { isNew: true });
  }

  // --- username, php, ip
  const username = input.username ?? (await suggestUsername(domain));
  if (await usernameTaken(username)) {
    throw conflict(msg(`Nama pengguna sistem "${username}" sudah dipakai.`, `System username "${username}" is already taken.`));
  }
  const allowedPhp = allowedPhpVersions(pkg);
  let phpVersion = input.phpVersion;
  if (phpVersion && !allowedPhp.includes(phpVersion)) {
    return fieldError(req, 'php_version', { id: `PHP ${phpVersion} tidak tersedia untuk paket ini. Pilihan: ${allowedPhp.join(', ') || '-'}.`, en: `PHP ${phpVersion} is not available for this package. Options: ${allowedPhp.join(', ') || '-'}.` });
  }
  if (!phpVersion) phpVersion = usablePhpDefault(server, allowedPhp);
  const ip = resolveIp(req, input.ipAddress);

  // --- new owner (rolled back when provisioning fails)
  let ownerPassword: string | null = null;
  let createdOwner: UserRow | undefined;
  if (!owner) {
    const n = input.newOwner!;
    if (get('SELECT id FROM users WHERE username = ? COLLATE NOCASE', n.username)) {
      return fieldError(req, 'new_owner.username', { id: 'Nama pengguna panel ini sudah dipakai.', en: 'This panel username is already taken.' });
    }
    ownerPassword = n.password || randomPassword(14);
    const id = insert('users', {
      role: 'customer',
      username: n.username,
      email: n.email,
      name: n.name,
      password_hash: await hashPassword(ownerPassword),
      parent_id: resellerId,
      phone: n.phone ?? null,
      company: n.company ?? null,
      locale: 'id',
      password_changed_at: sqlDate(),
    });
    createdOwner = getUserRow(id)!;
    owner = createdOwner;
  }

  const password = input.password || randomPassword(16);
  let result: Awaited<ReturnType<typeof createAccount>>;
  try {
    result = await createAccount({
      username,
      domain,
      ownerId: owner.id,
      resellerId,
      packageId: pkg.id,
      password,
      phpVersion,
      ipAddress: ip.address,
      shellAccess: input.shellAccess ?? !!pkg.shell_access,
      notes: input.notes ?? null,
      skipPolicy: actor.role === 'super_admin',
    });
  } catch (err) {
    if (createdOwner) run('DELETE FROM users WHERE id = ?', createdOwner.id);
    throw err;
  }
  let account = result.account;
  const patch: Record<string, unknown> = {};
  if (input.nextDueDate !== undefined) patch.next_due_date = input.nextDueDate;
  if (input.billingCycle) patch.billing_cycle = input.billingCycle;
  if (Object.keys(patch).length) {
    update('accounts', account.id, patch as any);
    account = getAccount(account.id)!;
  }
  bindIp(account.id, ip.address, ip.dedicated);
  if (createdOwner) {
    const warn = await emit('user.created', { user: createdOwner });
    result.warnings.push(...warn);
  }
  audit(req, 'accounts.create', {
    accountId: account.id,
    target: account.username,
    details: { domain, package: pkg.name, owner: owner.username, reseller: reseller?.username ?? null, new_owner: !!createdOwner, php_version: phpVersion, ip: ip.address },
  });
  if (input.sendWelcome !== false) {
    await sendWelcomeEmail(owner, account, { accountPassword: input.sendCredentials ? password : null, panelPassword: input.sendCredentials ? ownerPassword : null }).catch(() => {});
  }
  return {
    account,
    warnings: result.warnings,
    generated_password: input.password ? null : password,
    owner_created: createdOwner ? { id: createdOwner.id, username: createdOwner.username, password: input.newOwner?.password ? null : ownerPassword } : null,
  };
}

async function sendWelcomeEmail(owner: UserRow, account: AccountRow, creds: { accountPassword: string | null; panelPassword: string | null }) {
  const b = getSetting('branding');
  const s = getSetting<ServerSettings>('server');
  const lines = [
    `Halo ${owner.name || owner.username},`,
    '',
    `Akun hosting untuk ${account.primary_domain} sudah aktif.`,
    '',
    `Nama pengguna hosting : ${account.username}`,
    `Alamat IP server      : ${account.ip_address ?? s.ip_address}`,
    `Nameserver            : ${s.ns1}, ${s.ns2}`,
    `Nama pengguna panel   : ${owner.username}`,
  ];
  if (creds.panelPassword) lines.push(`Kata sandi panel      : ${creds.panelPassword}`);
  if (creds.accountPassword) lines.push(`Kata sandi hosting    : ${creds.accountPassword}`);
  if (!creds.panelPassword) lines.push('', 'Gunakan fitur "Lupa kata sandi" di halaman login bila Anda belum mengatur kata sandi panel.');
  lines.push('', `Salam,`, `${b.company_name}`);
  const text = lines.join('\n');
  const html = mailLayout(
    `Hosting ${account.primary_domain} sudah aktif`,
    `<p>Halo ${escapeHtml(owner.name || owner.username)},</p><p>Akun hosting untuk <strong>${escapeHtml(account.primary_domain)}</strong> sudah aktif.</p><pre style="font-size:13px;background:#f3f6fa;padding:12px;border-radius:8px">${escapeHtml(lines.slice(3, -3).join('\n'))}</pre><p>Salam,<br>${escapeHtml(b.company_name)}</p>`,
  );
  await sendMail({ to: owner.email, subject: `${b.panel_name}: hosting ${account.primary_domain} sudah aktif`, text, html });
}

// ------------------------------------------------------------------------------------------------
// Operations shared by single and bulk endpoints
// ------------------------------------------------------------------------------------------------

export async function doSuspend(req: FastifyRequest, account: AccountRow, reason: string, notifyOwner = true) {
  const warnings = await suspendAccount(account, reason);
  audit(req, 'accounts.suspend', { accountId: account.id, target: account.username, details: { reason } });
  if (notifyOwner) {
    notify(account.owner_id, {
      level: 'warning',
      title: `Hosting ${account.primary_domain} ditangguhkan`,
      body: reason,
      link: `/hosting/${account.id}`,
    });
  }
  return { account: getAccount(account.id)!, warnings };
}

/**
 * WHM-style suspension lock: an account the super admin suspended (e.g. for abuse) cannot be unsuspended by
 * its reseller. The decision is taken from the latest suspend/unsuspend audit entry of the account.
 */
export function suspendedBySuperAdmin(accountId: number): boolean {
  const last = get<{ action: string; role: string | null }>(
    `SELECT l.action, u.role FROM audit_log l LEFT JOIN users u ON u.id = COALESCE(l.impersonator_id, l.user_id)
     WHERE l.account_id = ? AND l.action IN ('accounts.suspend', 'accounts.unsuspend') ORDER BY l.id DESC LIMIT 1`,
    accountId,
  );
  return last?.action === 'accounts.suspend' && last.role === 'super_admin';
}

export async function doUnsuspend(req: FastifyRequest, account: AccountRow, notifyOwner = true) {
  const actor = requireUser(req);
  if (actor.role === 'admin' && account.status === 'suspended' && suspendedBySuperAdmin(account.id)) {
    throw httpError.forbidden(msg(
      'Akun ini ditangguhkan oleh super admin dan hanya dapat diaktifkan kembali oleh super admin.',
      'This account was suspended by the super admin and can only be unsuspended by the super admin.',
    ));
  }
  const warnings = await unsuspendAccount(account);
  audit(req, 'accounts.unsuspend', { accountId: account.id, target: account.username });
  if (notifyOwner) {
    notify(account.owner_id, { level: 'success', title: `Hosting ${account.primary_domain} aktif kembali`, link: `/hosting/${account.id}` });
  }
  return { account: getAccount(account.id)!, warnings };
}

export interface ChangePackageOptions {
  force?: boolean;
  clearOverrides?: boolean;
  ignoreResellerLimits?: boolean;
}

export async function doChangePackage(req: FastifyRequest, actor: SessionUser, account: AccountRow, packageId: number, opts: ChangePackageOptions = {}) {
  const pkg = loadAssignablePackage(req, actor, packageId, account.reseller_id);
  const clear = !!opts.clearOverrides;
  if (account.package_id === pkg.id && !clear) {
    return { account, warnings: [] as EmitError[], php_version_changed: null as string | null, unchanged: true };
  }
  const violations = packageViolations(account, pkg, clear);
  if (violations.length && !opts.force) {
    throw conflict(
      msg(
        'Pemakaian akun saat ini melebihi batas paket baru. Kurangi pemakaian atau paksa perubahan paket.',
        "The account's current usage exceeds the new package limits. Reduce usage or force the change.",
      ),
      { violations },
    );
  }
  const reseller = getUserRow(account.reseller_id);
  if (reseller && (actor.role === 'admin' || !opts.ignoreResellerLimits)) {
    const l = accountLimits({ ...account, package_id: pkg.id, overrides: clear ? '{}' : account.overrides } as AccountRow);
    assertResellerCapacity(reseller, l, { isNew: false, excludeAccountId: account.id });
  }
  const oldPkg = getPackage(account.package_id);
  let phpChanged: string | null = null;
  const allowedPhp = allowedPhpVersions(pkg);
  const patch: Record<string, unknown> = {};
  if (allowedPhp.length && !allowedPhp.includes(account.php_version)) {
    const def = getSetting<ServerSettings>('server').default_php;
    phpChanged = allowedPhp.includes(def) ? def : allowedPhp[allowedPhp.length - 1]!;
    patch.php_version = phpChanged;
  }
  if (clear) patch.overrides = {};
  if (Object.keys(patch).length) update('accounts', account.id, patch as any);
  const warnings = await changePackage(getAccount(account.id)!, pkg.id);
  audit(req, 'accounts.package', {
    accountId: account.id,
    target: account.username,
    details: { from: oldPkg?.name ?? null, to: pkg.name, forced: !!opts.force && violations.length > 0, php_version_changed: phpChanged, overrides_cleared: clear },
  });
  return { account: getAccount(account.id)!, warnings, php_version_changed: phpChanged, unchanged: false };
}

export async function doSetShell(req: FastifyRequest, account: AccountRow, enabled: boolean) {
  await setShellAccess(account, enabled);
  audit(req, 'accounts.shell', { accountId: account.id, target: account.username, details: { enabled } });
  return getAccount(account.id)!;
}

/** Apply a changed package to every account that uses it (resource limits + PHP pools). */
export async function reapplyPackage(packageId: number): Promise<{ applied: number; failed: { id: number; error: string }[] }> {
  const rows = all<AccountRow>('SELECT * FROM accounts WHERE package_id = ?', packageId);
  const failed: { id: number; error: string }[] = [];
  let applied = 0;
  for (const a of rows) {
    try {
      await applyResourceLimits(a);
      await rebuildPools(a);
      applied++;
    } catch (err) {
      failed.push({ id: a.id, error: (err as Error).message });
    }
  }
  return { applied, failed };
}

// ------------------------------------------------------------------------------------------------
// Primary domain rename
// ------------------------------------------------------------------------------------------------

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function replaceDomain(text: string, from: string, to: string): string {
  return text.replace(new RegExp(`(?<![a-z0-9-])${escapeRe(from)}(?![a-z0-9-])`, 'gi'), to);
}

/**
 * Change the primary domain of an account: domains row, subdomains of it, DNS zone (+ record contents),
 * nginx sites. Everything is restored when applying the web/DNS configuration fails.
 */
export async function renamePrimaryDomain(account: AccountRow, newNameRaw: string): Promise<{ domain: DomainRow; warnings: EmitError[] }> {
  const newName = normalizeDomain(newNameRaw);
  if (!newName) throw badRequest(msg('Nama domain tidak valid.', 'Invalid domain name.'));
  const primary = get<DomainRow>("SELECT * FROM domains WHERE account_id = ? AND type = 'primary'", account.id);
  if (!primary) throw conflict(msg('Akun ini belum memiliki domain utama.', 'This account has no primary domain.'));
  const old = primary.name;
  if (newName === old) return { domain: primary, warnings: [] };
  if (get('SELECT id FROM domains WHERE name = ?', newName) || dns.getZoneByName(newName)) {
    throw conflict(msg(`Domain ${newName} sudah terdaftar di server ini.`, `Domain ${newName} already exists on this server.`));
  }
  const subs = all<DomainRow>("SELECT * FROM domains WHERE parent_id = ? AND type = 'subdomain'", primary.id);
  const zone = dns.getZoneByName(old);
  const zoneRecords = zone ? dns.listRecords(zone.id) : [];
  const subName = (n: string) => (n.endsWith(`.${old}`) ? `${n.slice(0, -old.length)}${newName}` : n);

  tx(() => {
    update('domains', primary.id, { name: newName, updated_at: sqlDate() });
    update('accounts', account.id, { primary_domain: newName });
    for (const s of subs) update('domains', s.id, { name: subName(s.name), updated_at: sqlDate() });
    if (zone) {
      update('dns_zones', zone.id, {
        name: newName,
        soa_email: zone.soa_email ? replaceDomain(zone.soa_email, old, newName) : zone.soa_email,
        serial: dns.nextSerial(zone.serial),
      });
      for (const r of zoneRecords) {
        const content = replaceDomain(r.content, old, newName);
        if (content !== r.content) update('dns_records', r.id, { content });
      }
    }
  });

  const revertDb = () =>
    tx(() => {
      update('domains', primary.id, { name: old });
      update('accounts', account.id, { primary_domain: account.primary_domain });
      for (const s of subs) update('domains', s.id, { name: s.name });
      if (zone) {
        update('dns_zones', zone.id, { name: zone.name, soa_email: zone.soa_email, serial: zone.serial });
        for (const r of zoneRecords) update('dns_records', r.id, { content: r.content });
      }
    });

  try {
    for (const s of subs) await removeSite(s.name, account.id);
    await removeSite(old, account.id);
    if (zone) {
      await dns.applyZone(zone.id, { newZone: true });
      await sys.remove(dns.zoneFilePath(old));
    }
    await rebuildAccount(account.id);
  } catch (err) {
    revertDb();
    try {
      if (zone) {
        await dns.applyZone(zone.id, { newZone: true });
        await sys.remove(dns.zoneFilePath(newName));
      }
      await rebuildAccount(account.id);
    } catch {
      /* best effort: the database is consistent again, an admin can press "rebuild" */
    }
    throw err;
  }
  const domain = get<DomainRow>('SELECT * FROM domains WHERE id = ?', primary.id)!;
  const fresh = getAccount(account.id)!;
  const warnings = await emit('domain.updated', { domain, account: fresh, changes: { name: { from: old, to: newName } } });
  return { domain, warnings };
}

// ------------------------------------------------------------------------------------------------
// Password helper
// ------------------------------------------------------------------------------------------------

export function minPasswordLength(): number {
  return Math.max(8, Number(getSetting<{ min_password_length: number }>('security')?.min_password_length) || 8);
}
