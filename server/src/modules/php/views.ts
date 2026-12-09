/** Response shapes shared by the hosting and admin routes. */
import { all, scalar } from '../../core/db.ts';
import { getSetting, type ServerSettings } from '../../core/settings.ts';
import type { AccountRow } from '../../core/types.ts';
import { compareVersions, EXTENSIONS, extensionsFor, PHP_RELEASES, releaseOf, zendModuleNames } from './catalog.ts';
import { boundsOf, crossCheck, defsFor, formatSize, POOL_FIELDS, renderRawIni, type Ceiling, type IniMap, type IniScope, type PoolPartial } from './ini.ts';
import { allVersionRows, effectiveIni, getVersion, versionInfo, versionUsage, type VersionState } from './state.ts';

export function iniItems(scope: IniScope, serverIni: IniMap, overrides: IniMap, ceiling: Ceiling) {
  const eff = scope === 'account' ? effectiveIni(serverIni, overrides, ceiling) : null;
  return defsFor(scope).map((def) => {
    const { min, max } = boundsOf(def, scope, ceiling);
    const e = eff ? eff[def.key] : { value: overrides[def.key] ?? def.php_default, source: overrides[def.key] !== undefined ? 'server' : 'default' };
    const override = overrides[def.key];
    const text = (n: number | undefined) => (n === undefined ? null : def.kind === 'size' ? formatSize(n) : String(n));
    const serverDefault = scope === 'account' ? (serverIni[def.key] ?? null) : null;
    return {
      key: def.key,
      group: def.group,
      kind: def.kind,
      label: def.label,
      description: def.description,
      unit: def.unit ?? null,
      options: def.options ?? null,
      lock: def.lock,
      staff_only: !!def.staff,
      php_default: def.php_default,
      server_default: serverDefault,
      default_value: serverDefault ?? def.php_default,
      value: override ?? null,
      effective: e.value,
      source: e.source,
      modified: override !== undefined,
      min: min ?? null,
      max: max ?? null,
      min_text: text(min),
      max_text: text(max),
    };
  });
}

export function iniWarnings(serverIni: IniMap, overrides: IniMap, ceiling: Ceiling) {
  const eff = effectiveIni(serverIni, overrides, ceiling);
  const flat: IniMap = {};
  for (const [k, v] of Object.entries(eff)) flat[k] = v.value;
  return crossCheck(flat);
}

export function accountIniView(account: AccountRow, version: string, overrides: IniMap, ceiling: Ceiling) {
  const serverIni = getVersion(version)?.ini ?? {};
  const check = iniWarnings(serverIni, overrides, ceiling);
  return {
    version,
    items: iniItems('account', serverIni, overrides, ceiling),
    raw: renderRawIni(overrides),
    overridden: Object.keys(overrides).length,
    warnings: check.warnings,
    ceiling: { memory_mb: ceiling.memoryBytes ? Math.round(ceiling.memoryBytes / 1048576) : 0 },
  };
}

export function poolView(version: string, accountFpm: PoolPartial, effective: object, extras: Record<string, unknown> = {}) {
  const defaults = getVersion(version)?.fpm ?? {};
  return {
    version,
    effective,
    server_defaults: defaults,
    overrides: accountFpm,
    fields: POOL_FIELDS,
    ...extras,
  };
}

// ---- version listings ---------------------------------------------------------------------------------------

export function versionSummary(state: VersionState | undefined, version: string, defaultPhp: string) {
  const info = versionInfo(version);
  const row = state?.row;
  const usage = versionUsage(version);
  const status = row?.status ?? 'available';
  return {
    ...info,
    status,
    installed: status === 'installed' || status === 'removing',
    full_version: row?.full_version ?? null,
    is_default: version === defaultPhp,
    in_use: usage,
    packages: state?.packages ?? [],
    extension_count: state?.modules.length ?? 0,
    has_global_ini: Object.keys(state?.ini ?? {}).length > 0,
    has_fpm_defaults: Object.keys(state?.fpm ?? {}).length > 0,
    job_id: row?.job_id ?? null,
    last_error: row?.last_error ?? null,
    installed_at: row?.installed_at ?? null,
    requires_ppa: info.source === 'ppa',
  };
}

export function allVersionSummaries() {
  const defaultPhp = getSetting<ServerSettings>('server').default_php;
  const rows = new Map(allVersionRows().map((s) => [s.row.version, s]));
  const versions = new Set([...PHP_RELEASES.map((r) => r.version), ...rows.keys()]);
  return [...versions]
    .sort((a, b) => compareVersions(b, a))
    .map((v) => versionSummary(rows.get(v), v, defaultPhp));
}

export function extensionCatalog(version: string, state: VersionState | undefined) {
  const installed = new Set(state?.packages ?? []);
  return extensionsFor(version).map((e) => ({
    key: e.key,
    package: `php${version}-${e.key}`,
    label: e.label,
    group: e.group,
    description: e.description,
    modules: e.modules,
    default: !!e.default,
    installed: installed.has(e.key),
  }));
}

export function moduleList(state: VersionState | undefined) {
  const zend = zendModuleNames();
  return (state?.modules ?? []).map((name) => ({ name, zend: zend.has(name) }));
}

export function knownExtensionKeys(): Set<string> {
  return new Set(EXTENSIONS.map((e) => e.key));
}

export function releaseSource(version: string) {
  return releaseOf(version)?.source ?? 'ppa';
}

export function countAccountsUsing(version: string): number {
  return scalar('SELECT COUNT(*) FROM accounts WHERE php_version = ?', version);
}

export function accountsForVersion(version: string): AccountRow[] {
  return all<AccountRow>(`SELECT * FROM accounts WHERE php_version = ? OR id IN (SELECT account_id FROM domains WHERE php_version = ?)`, version, version);
}
