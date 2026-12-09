/** Shared helpers of the domains module: loaders, serializers, safe rebuilds, docroot rules. */
import fs from 'node:fs';
import path from 'node:path';
import { all, get, json, tx, update } from '../../core/db.ts';
import type { EmitError } from '../../core/events.ts';
import { accountLimits } from '../../core/features.ts';
import { httpError, localeOf, pickMsg, type Msg } from '../../core/http.ts';
import { getDomain } from '../../core/provision.ts';
import { getSetting, type ServerSettings } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { rebuildSite, siteOf } from '../../core/webserver.ts';
import type { FastifyRequest } from 'fastify';
import { readMaintenance, type MaintenanceSettings } from './maintenance.ts';
import type { RedirectRow } from './redirects.ts';

export const FEATURE_OF_TYPE = { addon: 'domains', subdomain: 'subdomains', alias: 'aliases' } as const;
export const LIMIT_OF_TYPE = { addon: 'max_domains', subdomain: 'max_subdomains', alias: 'max_aliases' } as const;

export const flag = (v: unknown) => !!Number(v);

export function warningsOf(req: FastifyRequest, warnings: EmitError[]): string[] {
  return warnings.map((w) => `${w.source}: ${w.message}`);
}

export function msg(req: FastifyRequest, m: Msg): string {
  return pickMsg(m, localeOf(req));
}

/** Domain of the given account or 404 (a foreign id never leaks). */
export function loadDomain(account: AccountRow, id: number | string): DomainRow {
  const d = getDomain(Number(id));
  if (!d || d.account_id !== account.id) throw httpError.notFound({ id: 'Domain tidak ditemukan.', en: 'Domain not found.' });
  return d;
}

export type DomainListRow = DomainRow & {
  parent_name: string | null;
  parent_docroot: string | null;
  parent_php: string | null;
  parent_settings: string | null;
  redirect_count: number;
  account_username?: string;
  account_php?: string;
  account_status?: string;
};

export const DOMAIN_SELECT = `
  d.*, p.name AS parent_name, p.document_root AS parent_docroot, p.php_version AS parent_php, p.settings AS parent_settings,
  (SELECT COUNT(*) FROM domain_redirects r WHERE r.domain_id = d.id) AS redirect_count`;

export function selectDomainRow(id: number): DomainListRow | undefined {
  return get<DomainListRow>(`SELECT ${DOMAIN_SELECT} FROM domains d LEFT JOIN domains p ON p.id = d.parent_id WHERE d.id = ?`, id);
}

export function serializeDomain(account: Pick<AccountRow, 'php_version' | 'status'>, d: DomainListRow) {
  const isAlias = d.type === 'alias';
  const siteSettings = json<Record<string, any>>(isAlias ? d.parent_settings : d.settings, {});
  const maintenance = readMaintenance(siteSettings);
  const suspended = (d.account_status ?? account.status) === 'suspended';
  return {
    id: d.id,
    account_id: d.account_id,
    name: d.name,
    type: d.type,
    parent_id: d.parent_id,
    parent_name: d.parent_name,
    document_root: isAlias ? d.parent_docroot : d.document_root,
    php_version: isAlias ? null : d.php_version,
    effective_php_version: isAlias ? d.parent_php || account.php_version : d.php_version || account.php_version,
    force_https: flag(d.force_https),
    www_mode: d.www_mode,
    ssl_enabled: flag(d.ssl_enabled),
    status: d.status,
    state: suspended ? 'suspended' : maintenance.enabled ? 'maintenance' : 'active',
    maintenance: { enabled: maintenance.enabled, started_at: maintenance.started_at },
    redirect_count: Number(d.redirect_count ?? 0),
    url: `${flag(d.ssl_enabled) ? 'https' : 'http'}://${d.name}`,
    created_at: d.created_at,
    updated_at: d.updated_at,
  };
}

export function serializeRedirect(r: RedirectRow & { domain_name?: string }) {
  return {
    id: r.id,
    domain_id: r.domain_id,
    domain_name: r.domain_name ?? null,
    source_path: r.source_path,
    source_url: `${r.domain_name ?? ''}${r.source_path}${r.wildcard ? '*' : ''}`,
    destination: r.destination,
    status_code: r.status_code,
    wildcard: flag(r.wildcard),
    www_handling: r.www_handling,
    enabled: flag(r.enabled),
    note: r.note,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

/** PHP versions an account may pick (installed ∩ package). */
export function availablePhpVersions(account: AccountRow): string[] {
  const installed = getSetting<ServerSettings>('server').php_versions;
  const allowed = accountLimits(account).php_versions;
  return allowed.length ? installed.filter((v) => allowed.includes(v)) : installed;
}

export { siteOf };

/**
 * Run a DB mutation, then re-render the site's nginx config. If nginx rejects the config (core already restored
 * the previous files) the DB mutation is undone too and the error is re-thrown.
 */
export async function withSiteRebuild<T>(siteId: number, mutate: () => T, undo: () => void): Promise<T> {
  return withSitesRebuild([siteId], mutate, undo);
}

/** Same as withSiteRebuild for a change that touches several sites: any nginx failure undoes the DB change everywhere. */
export async function withSitesRebuild<T>(siteIds: number[], mutate: () => T, undo: () => void): Promise<T> {
  const result = tx(mutate);
  const done: number[] = [];
  try {
    for (const id of siteIds) {
      await rebuildSite(id);
      done.push(id);
    }
  } catch (err) {
    try {
      tx(undo);
      // sites that were already re-rendered with the new state must be rendered again with the old one
      for (const id of done) await rebuildSite(id).catch(() => {});
    } catch {
      /* best effort: the failing site's nginx files were already restored by the core */
    }
    throw err;
  }
  return result;
}

export function setMaintenance(domain: DomainRow, m: MaintenanceSettings) {
  const settings = json<Record<string, any>>(domain.settings, {});
  update('domains', domain.id, { settings: { ...settings, maintenance: m } });
}

// ---------------------------------------------------------------- document root rules

const BLOCKED_ROOTS = new Set(['mail', 'etc', 'logs', 'tmp', 'ssl', 'cgi-bin-private']);

/** A document root is a relative path with a conservative charset (it ends up unquoted in nginx.conf). */
export function assertSafeDocroot(account: Pick<AccountRow, 'home_dir'>, rel: string): string {
  const clean = rel.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const invalid = () =>
    httpError.badRequest({
      id: 'Folder dokumen tidak valid. Gunakan huruf, angka, titik, minus, garis bawah dan garis miring (tanpa spasi), di dalam folder akun Anda.',
      en: 'Invalid document root. Use letters, digits, dots, dashes, underscores and slashes (no spaces), inside your account folder.',
    });
  if (!clean || clean.length > 200 || !/^[A-Za-z0-9._\-/]+$/.test(clean)) throw invalid();
  const parts = clean.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) throw invalid();
  if (parts[0].startsWith('.') || BLOCKED_ROOTS.has(parts[0])) {
    throw httpError.badRequest({
      id: `Folder "${parts[0]}" dicadangkan untuk sistem dan tidak bisa dijadikan folder dokumen.`,
      en: `The folder "${parts[0]}" is reserved by the system and cannot be a document root.`,
    });
  }
  // never follow a symlink that could leave the home directory
  let current = account.home_dir;
  for (const part of parts) {
    current = path.posix.join(current, part);
    try {
      if (fs.lstatSync(sys.path(current)).isSymbolicLink()) throw invalid();
    } catch (err: any) {
      if (err?.code === 'ENOENT') break;
      if (err?.status) throw err;
    }
  }
  return clean;
}

/** Document roots (relative) that would be deleted with these domains but are still used by another domain. */
export function docrootConflicts(accountId: number, doomed: DomainRow[]): string[] {
  const doomedIds = new Set(doomed.map((d) => d.id));
  const others = all<{ id: number; document_root: string | null }>(
    `SELECT id, document_root FROM domains WHERE account_id = ? AND document_root IS NOT NULL`,
    accountId,
  ).filter((o) => !doomedIds.has(o.id));
  const out: string[] = [];
  for (const d of doomed) {
    const root = d.document_root;
    if (!root) continue;
    for (const o of others) {
      const oRoot = o.document_root!;
      if (oRoot === root || oRoot.startsWith(`${root}/`)) out.push(root);
    }
  }
  return [...new Set(out)];
}

