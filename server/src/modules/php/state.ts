/**
 * Database-backed state of the PHP module: version registry, per-account overrides and the helpers
 * that compute "what is effectively configured". No system calls in here (see host.ts).
 */
import { get, json, run, all, scalar } from '../../core/db.ts';
import { accountLimits, packageOf } from '../../core/features.ts';
import { getSetting, patchSetting, type ServerSettings } from '../../core/settings.ts';
import type { AccountRow } from '../../core/types.ts';
import { compareVersions, defaultExtensionKeys, eolInfo, releaseOf, simModules, sortVersions } from './catalog.ts';
import { defsFor, formatSize, parseSize, resolvePool, type Ceiling, type IniMap, type PoolPartial, type PoolSettings } from './ini.ts';

export type VersionStatus = 'available' | 'installing' | 'installed' | 'removing' | 'failed';

export interface VersionRow {
  version: string;
  status: VersionStatus;
  full_version: string | null;
  packages: string;
  modules: string;
  ini: string;
  fpm: string;
  job_id: number | null;
  last_error: string | null;
  installed_at: string | null;
  updated_at: string;
}

export interface VersionState {
  row: VersionRow;
  packages: string[];
  modules: string[];
  ini: IniMap;
  fpm: PoolPartial;
}

export function parseVersionRow(row: VersionRow): VersionState {
  return {
    row,
    packages: json<string[]>(row.packages, []),
    modules: json<string[]>(row.modules, []),
    ini: json<IniMap>(row.ini, {}),
    fpm: json<PoolPartial>(row.fpm, {}),
  };
}

export function getVersion(version: string): VersionState | undefined {
  const row = get<VersionRow>('SELECT * FROM php_versions WHERE version = ?', version);
  return row ? parseVersionRow(row) : undefined;
}

export function allVersionRows(): VersionState[] {
  return all<VersionRow>('SELECT * FROM php_versions').map(parseVersionRow).sort((a, b) => compareVersions(a.row.version, b.row.version));
}

export function isInstalled(version: string): boolean {
  const row = get<{ status: string }>('SELECT status FROM php_versions WHERE version = ?', version);
  return row?.status === 'installed' || row?.status === 'removing';
}

export function installedVersions(): string[] {
  return sortVersions(all<{ version: string }>(`SELECT version FROM php_versions WHERE status IN ('installed','removing')`).map((r) => r.version));
}

/** Versions that can be selected right now (installed and not being removed). */
export function readyVersions(): string[] {
  return sortVersions(all<{ version: string }>(`SELECT version FROM php_versions WHERE status = 'installed'`).map((r) => r.version));
}

/**
 * Rows left in 'installing'/'removing' whose job is gone or finished (e.g. the panel restarted mid-job, core marks
 * running jobs failed) would block every later install/remove with 409. Put them back into a consistent state.
 */
export function recoverStuckVersions(): string[] {
  const stuck = all<{ version: string; status: string; job_status: string | null }>(
    `SELECT v.version, v.status, j.status AS job_status FROM php_versions v LEFT JOIN jobs j ON j.id = v.job_id
      WHERE v.status IN ('installing','removing') AND (j.id IS NULL OR j.status IN ('done','failed','cancelled'))`,
  );
  for (const r of stuck) {
    const message = 'Proses sebelumnya terhenti (panel dimulai ulang). Silakan ulangi. / The previous run was interrupted (panel restart). Please retry.';
    if (r.status === 'installing') upsertVersion(r.version, { status: r.job_status === 'done' ? 'installed' : 'failed', last_error: r.job_status === 'done' ? null : message });
    else upsertVersion(r.version, { status: r.job_status === 'done' ? 'available' : 'installed', last_error: r.job_status === 'done' ? null : message });
  }
  return stuck.map((r) => r.version);
}

export function upsertVersion(version: string, patch: Partial<Omit<VersionRow, 'version' | 'updated_at' | 'packages' | 'modules' | 'ini' | 'fpm'>> & { packages?: string[] | string; modules?: string[] | string; ini?: IniMap | string; fpm?: PoolPartial | string }) {
  const enc = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));
  const existing = get('SELECT version FROM php_versions WHERE version = ?', version);
  const data: Record<string, unknown> = { ...patch };
  for (const k of ['packages', 'modules', 'ini', 'fpm'] as const) if (data[k] !== undefined) data[k] = enc(data[k]);
  if (!existing) run('INSERT INTO php_versions (version) VALUES (?)', version);
  const keys = Object.keys(data);
  if (keys.length) {
    run(`UPDATE php_versions SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE version = ?`, ...(keys.map((k) => data[k]) as any[]), version);
  }
}

/** Make sure every version listed in server settings has a registry row (installed). Sim mode fills realistic data. */
export function ensureRowsFromSettings(simulate: boolean) {
  const s = getSetting<ServerSettings>('server');
  for (const v of s.php_versions) {
    const state = getVersion(v);
    if (state && state.row.status !== 'available') continue;
    const release = releaseOf(v);
    const packages = defaultExtensionKeys(v);
    upsertVersion(v, {
      status: 'installed',
      full_version: simulate ? (release?.full ?? `${v}.0`) : null,
      packages: simulate ? packages : [],
      modules: simulate ? simModules(v, packages) : [],
      installed_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
    });
  }
}

/** Keep core settings (server.php_versions / default_php) in step with the registry. */
export function syncServerSettings(): { php_versions: string[]; default_php: string } {
  const list = installedVersions();
  const s = getSetting<ServerSettings>('server');
  let def = s.default_php;
  if (!list.includes(def)) {
    const supported = list.filter((v) => !eolInfo(releaseOf(v)).eol);
    def = (supported.length ? supported : list).at(-1) ?? def;
  }
  const same = list.length === s.php_versions.length && list.every((v, i) => v === s.php_versions[i]);
  if (!same || def !== s.default_php) patchSetting<ServerSettings>('server', { php_versions: list, default_php: def });
  return { php_versions: list, default_php: def };
}

// ---- per-account settings -------------------------------------------------------------------

export interface AccountPhp {
  ini: IniMap;
  fpm: PoolPartial;
  updated_at: string | null;
  updated_by: number | null;
}

export function getAccountPhp(accountId: number): AccountPhp {
  const row = get<{ ini: string; fpm: string; updated_at: string; updated_by: number | null }>('SELECT * FROM php_account_settings WHERE account_id = ?', accountId);
  return { ini: json<IniMap>(row?.ini, {}), fpm: json<PoolPartial>(row?.fpm, {}), updated_at: row?.updated_at ?? null, updated_by: row?.updated_by ?? null };
}

export function saveAccountPhp(accountId: number, patch: { ini?: IniMap; fpm?: PoolPartial }, userId: number | null) {
  const cur = getAccountPhp(accountId);
  const ini = JSON.stringify(patch.ini ?? cur.ini);
  const fpm = JSON.stringify(patch.fpm ?? cur.fpm);
  run(
    `INSERT INTO php_account_settings (account_id, ini, fpm, updated_by, updated_at) VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(account_id) DO UPDATE SET ini = excluded.ini, fpm = excluded.fpm, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    accountId, ini, fpm, userId,
  );
}

export function ceilingOf(account: AccountRow): Ceiling {
  const mb = accountLimits(account).memory_mb;
  return { memoryBytes: mb > 0 ? mb * 1024 * 1024 : null };
}

/** Versions the account may pick: installed on the server AND allowed by the package (empty package list = all). */
export function allowedVersions(account: AccountRow): string[] {
  const installed = readyVersions();
  const pkgList = accountLimits(account).php_versions;
  return pkgList.length ? installed.filter((v) => pkgList.includes(v)) : installed;
}

export function versionUsage(version: string): { accounts: number; domains: number } {
  return {
    accounts: scalar('SELECT COUNT(*) FROM accounts WHERE php_version = ?', version),
    domains: scalar('SELECT COUNT(*) FROM domains WHERE php_version = ?', version),
  };
}

export function labelOf(version: string) {
  return `PHP ${version}`;
}

export function versionInfo(version: string) {
  const release = releaseOf(version);
  const eol = eolInfo(release);
  return { version, label: labelOf(version), source: release?.source ?? 'ppa', ...eol };
}

// ---- effective values -----------------------------------------------------------------------------

export type IniSource = 'default' | 'server' | 'account';

export interface EffectiveIni {
  key: string;
  value: string;
  source: IniSource;
}

/** php defaults < server defaults of this PHP version < account overrides (memory_limit clamped to the package). */
export function effectiveIni(versionIni: IniMap, accountIni: IniMap, ceiling: Ceiling): Record<string, EffectiveIni> {
  const out: Record<string, EffectiveIni> = {};
  for (const def of defsFor('server')) {
    let value = def.php_default;
    let source: IniSource = 'default';
    if (versionIni[def.key] !== undefined) {
      value = versionIni[def.key];
      source = 'server';
    }
    if (accountIni[def.key] !== undefined && !def.staff) {
      value = accountIni[def.key];
      source = 'account';
    }
    if (def.key === 'memory_limit' && ceiling.memoryBytes && ceiling.memoryBytes > 0) {
      const b = parseSize(value);
      if (b !== null && b > ceiling.memoryBytes) value = formatSize(ceiling.memoryBytes);
    }
    out[def.key] = { key: def.key, value, source };
  }
  return out;
}

export function effectivePool(version: string, accountFpm: PoolPartial): PoolSettings {
  const v = getVersion(version);
  return resolvePool(v?.fpm ?? {}, accountFpm).settings;
}

