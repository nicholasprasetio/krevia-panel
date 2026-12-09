/**
 * Hosting packages (WHM "Packages", AdminBolt "Hosting Plans" + "Feature Lists").
 *   GET    /api/admin/packages                 list (global + own; resellers see global ones read-only)
 *   GET    /api/admin/packages/features        feature list editor data + limit catalogue
 *   POST   /api/admin/packages                 create            (perm packages.manage)
 *   PUT    /api/admin/packages/order           drag & drop order (perm packages.manage)
 *   GET    /api/admin/packages/:id             detail
 *   PATCH  /api/admin/packages/:id             update            (perm packages.manage)
 *   DELETE /api/admin/packages/:id[?move_to=]  delete / move accounts first
 *   POST   /api/admin/packages/:id/clone       clone
 *   GET    /api/admin/packages/:id/accounts    accounts using the package
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { accountScope, hasPerm, requirePerm, requireRole } from '../../core/auth.ts';
import { all, get, insert, paginate, run, scalar, tx, update } from '../../core/db.ts';
import { LIMIT_KEYS, listFeatures, type LimitKey } from '../../core/features.ts';
import { badRequest, conflict, httpError, listQuery, likeTerm, localeOf, pickMsg, sortColumn } from '../../core/http.ts';
import { enqueue } from '../../core/jobs.ts';
import { getSetting } from '../../core/settings.ts';
import type { ServerSettings } from '../../core/settings.ts';
import type { AccountRow, PackageRow, SessionUser } from '../../core/types.ts';
import { sqlDate } from '../../core/util.ts';
import { zBool, zId, zLimit, zPhpVersion } from '../../core/validators.ts';
import {
  ACCOUNT_SORTS, assertPackageEditFitsReseller, assertPackageFitsReseller, doChangePackage, fieldError, getPackage, getUserRow, listAccountsSql, msg,
  packageAccountCount, reapplyPackage, serializeListItem, serializePackage, toFlag, parse, assertWithinResourceCeilings, assertMayEnableShell, resellerCeilings,
} from './service.ts';

/** Description of every numeric package column for the editor (unit + group). */
export const LIMIT_CATALOG: { key: LimitKey; group: string; unit: string; label: { id: string; en: string } }[] = [
  { key: 'disk_mb', group: 'resources', unit: 'MB', label: { id: 'Kuota disk', en: 'Disk quota' } },
  { key: 'bandwidth_mb', group: 'resources', unit: 'MB/bulan', label: { id: 'Bandwidth bulanan', en: 'Monthly bandwidth' } },
  { key: 'inodes', group: 'resources', unit: 'file', label: { id: 'Jumlah file (inode)', en: 'File count (inodes)' } },
  { key: 'max_domains', group: 'domains', unit: 'jumlah', label: { id: 'Domain tambahan', en: 'Addon domains' } },
  { key: 'max_subdomains', group: 'domains', unit: 'jumlah', label: { id: 'Subdomain', en: 'Subdomains' } },
  { key: 'max_aliases', group: 'domains', unit: 'jumlah', label: { id: 'Domain alias (parked)', en: 'Alias domains' } },
  { key: 'max_email_accounts', group: 'email', unit: 'jumlah', label: { id: 'Akun email', en: 'Email accounts' } },
  { key: 'email_quota_mb', group: 'email', unit: 'MB', label: { id: 'Kuota default per kotak surat', en: 'Default mailbox quota' } },
  { key: 'max_email_forwarders', group: 'email', unit: 'jumlah', label: { id: 'Forwarder email', en: 'Email forwarders' } },
  { key: 'max_mailing_lists', group: 'email', unit: 'jumlah', label: { id: 'Milis (mailing list)', en: 'Mailing lists' } },
  { key: 'max_emails_per_hour', group: 'email', unit: 'email/jam', label: { id: 'Batas kirim email per jam', en: 'Emails per hour' } },
  { key: 'max_databases', group: 'tools', unit: 'jumlah', label: { id: 'Database', en: 'Databases' } },
  { key: 'max_ftp_accounts', group: 'tools', unit: 'jumlah', label: { id: 'Akun FTP', en: 'FTP accounts' } },
  { key: 'max_cron_jobs', group: 'tools', unit: 'jumlah', label: { id: 'Cron job', en: 'Cron jobs' } },
  { key: 'max_apps', group: 'tools', unit: 'jumlah', label: { id: 'Aplikasi Node.js / Python', en: 'Node.js / Python apps' } },
  { key: 'max_backups', group: 'tools', unit: 'jumlah', label: { id: 'Backup tersimpan', en: 'Stored backups' } },
  { key: 'cpu_percent', group: 'performance', unit: '% (100 = 1 core)', label: { id: 'Batas CPU', en: 'CPU limit' } },
  { key: 'memory_mb', group: 'performance', unit: 'MB', label: { id: 'Batas memori (RAM)', en: 'Memory limit' } },
  { key: 'max_processes', group: 'performance', unit: 'proses', label: { id: 'Jumlah proses maksimum', en: 'Max processes' } },
  { key: 'io_weight', group: 'performance', unit: '1–10000', label: { id: 'Prioritas I/O disk', en: 'Disk I/O weight' } },
];

const limitShape = Object.fromEntries(LIMIT_KEYS.map((k) => [k, zLimit.optional()])) as Record<LimitKey, z.ZodOptional<typeof zLimit>>;

const packageFields = z.object({
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(500),
  ...limitShape,
  shell_access: zBool,
  disabled_features: z.array(z.string().trim().min(1).max(80)).max(300),
  php_versions: z.array(zPhpVersion).max(20),
  price_monthly: zLimit,
  price_yearly: zLimit,
  is_public: zBool,
  sort_order: z.coerce.number().int().min(0).max(100000),
});
const createSchema = packageFields.partial().required({ name: true }).extend({ owner_id: zId.nullish() });
const updateSchema = packageFields.partial();

type PackageBody = Partial<z.infer<typeof packageFields>>;

const COLUMN_DEFAULTS: Record<string, number> = { disk_mb: 1024, bandwidth_mb: 10240 };

function requireStaff(req: Parameters<typeof requireRole>[0]) {
  return requireRole(req, 'super_admin', 'admin');
}

function visibleTo(user: SessionUser, p: PackageRow): boolean {
  if (user.role === 'super_admin') return true;
  if (p.owner_id === user.id) return true;
  if (p.owner_id !== null || !p.is_public) return false;
  const allowed = (user.limits.allowed_packages ?? []) as number[];
  return allowed.length === 0 || allowed.includes(p.id);
}

function canEdit(user: SessionUser, p: PackageRow): boolean {
  if (!hasPerm(user, 'packages.manage')) return false;
  return user.role === 'super_admin' || p.owner_id === user.id;
}

function loadVisible(req: Parameters<typeof requireRole>[0], id: unknown): { user: SessionUser; pkg: PackageRow } {
  const user = requireStaff(req);
  const pkg = getPackage(Number(id));
  if (!pkg || !visibleTo(user, pkg)) throw httpError.notFound(msg('Paket tidak ditemukan.', 'Package not found.'));
  return { user, pkg };
}

function loadEditable(req: Parameters<typeof requireRole>[0], id: unknown): { user: SessionUser; pkg: PackageRow } {
  requirePerm(req, 'packages.manage');
  const { user, pkg } = loadVisible(req, id);
  if (!canEdit(user, pkg)) {
    throw httpError.forbidden(msg('Paket bawaan server hanya dapat diubah oleh super admin. Gunakan "Duplikat" untuk membuat salinan Anda sendiri.', 'Server-wide packages can only be changed by the super admin. Use "Clone" to make your own copy.'));
  }
  return { user, pkg };
}

/** SQL for the number of accounts on package alias `p` the user may see (a reseller only counts his own accounts). */
function countSql(user: SessionUser): string {
  return user.role === 'admin'
    ? `(SELECT COUNT(*) FROM accounts x WHERE x.package_id = p.id AND x.reseller_id = ${Number(user.id)})`
    : '(SELECT COUNT(*) FROM accounts x WHERE x.package_id = p.id)';
}

/** Package as API object with the usage count scoped to the caller. */
function present(user: SessionUser, p: PackageRow, extra: Record<string, unknown> = {}) {
  const count = user.role === 'admin' ? Number(scalar('SELECT COUNT(*) FROM accounts WHERE package_id = ? AND reseller_id = ?', p.id, user.id) ?? 0) : packageAccountCount(p.id);
  return serializePackage(p, { editable: canEdit(user, p), ...extra, accounts_count: count });
}

function nameTaken(ownerId: number | null, name: string, excludeId?: number): boolean {
  return !!get('SELECT id FROM packages WHERE owner_id IS ? AND lower(name) = lower(?) AND id != ?', ownerId, name, excludeId ?? 0);
}

function validateBody(req: Parameters<typeof requireRole>[0], body: PackageBody) {
  const server = getSetting<ServerSettings>('server');
  if (body.disabled_features) {
    const known = new Set(listFeatures().map((f) => f.key));
    const unknown = body.disabled_features.filter((k) => !known.has(k));
    if (unknown.length) fieldError(req, 'disabled_features', { id: `Fitur tidak dikenal: ${unknown.join(', ')}.`, en: `Unknown features: ${unknown.join(', ')}.` });
  }
  if (body.php_versions) {
    const bad = body.php_versions.filter((v) => !server.php_versions.includes(v));
    if (bad.length) fieldError(req, 'php_versions', { id: `Versi PHP belum terpasang di server: ${bad.join(', ')}.`, en: `PHP versions not installed on this server: ${bad.join(', ')}.` });
  }
  if (body.io_weight !== undefined && body.io_weight !== 0 && (body.io_weight < 1 || body.io_weight > 10000)) {
    fieldError(req, 'io_weight', { id: 'Prioritas I/O harus 1–10000 (0 = bawaan sistem).', en: 'I/O weight must be 1–10000 (0 = system default).' });
  }
}

/** Resellers: no unlimited/over-ceiling cpu, memory, processes, inodes, mail rate; shell only with `accounts.shell`. */
function assertPackageGrantsAllowed(user: SessionUser, body: PackageBody, existing?: PackageRow) {
  assertWithinResourceCeilings(user, body as Record<string, number | undefined>);
  if (user.role !== 'super_admin' && toFlag(body.shell_access) && !(existing && existing.shell_access)) assertMayEnableShell(user);
}

/** Convert the validated body to DB columns. */
function toColumns(body: PackageBody): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) {
    if (v === undefined) continue;
    if (k === 'shell_access' || k === 'is_public') out[k] = toFlag(v);
    else if (k === 'disabled_features') out[k] = [...new Set(v as string[])].sort();
    else if (k === 'php_versions') out[k] = [...new Set(v as string[])].sort();
    else out[k] = v;
  }
  return out;
}

export function registerPackageRoutes(app: FastifyInstance) {
  // ---------------------------------------------------------------- list
  app.get('/admin/packages', async (req) => {
    const user = requireStaff(req);
    const q = listQuery(req);
    const query = req.query as Record<string, string | undefined>;
    const where: string[] = [];
    const params: unknown[] = [];
    if (user.role === 'admin') {
      const allowed = (user.limits.allowed_packages ?? []) as number[];
      where.push(`(p.owner_id = ? OR (p.owner_id IS NULL AND p.is_public = 1${allowed.length ? ` AND p.id IN (${allowed.map(() => '?').join(',')})` : ''}))`);
      params.push(user.id, ...allowed);
    }
    if (query.scope === 'global') where.push('p.owner_id IS NULL');
    else if (query.scope === 'mine') {
      where.push(user.role === 'admin' ? 'p.owner_id = ?' : 'p.owner_id IS NULL');
      if (user.role === 'admin') params.push(user.id);
    } else if (query.scope === 'reseller') where.push('p.owner_id IS NOT NULL');
    if (query.owner_id && user.role === 'super_admin') {
      where.push('p.owner_id = ?');
      params.push(Number(query.owner_id) || 0);
    }
    if (query.public === '1' || query.public === 'true') where.push('p.is_public = 1');
    if (q.search) {
      where.push("(p.name LIKE ? ESCAPE '\\' OR p.description LIKE ? ESCAPE '\\')");
      params.push(likeTerm(q.search), likeTerm(q.search));
    }
    const sort = sortColumn(q.sort, { name: 'p.name', disk: 'p.disk_mb', price: 'p.price_monthly', created: 'p.created_at', order: 'p.sort_order', accounts: countSql(user) }, 'p.sort_order');
    const res = paginate<PackageRow>(`SELECT p.*, ${countSql(user)} AS accounts_count, ou.username AS owner_username, ou.name AS owner_name
       FROM packages p LEFT JOIN users ou ON ou.id = p.owner_id ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`, params as any[], {
      page: q.page,
      perPage: q.perPage,
      orderBy: `${sort} ${q.sort ? q.order : 'ASC'}, p.name ASC, p.id ASC`,
    });
    return { ...res, items: res.items.map((p) => serializePackage(p, { editable: canEdit(user, p) })) };
  });

  // ---------------------------------------------------------------- feature list editor data
  app.get('/admin/packages/features', async (req) => {
    requireStaff(req);
    const groups = new Map<string, { key: string; label: string; description?: unknown }[]>();
    for (const f of listFeatures()) {
      if (!groups.has(f.group)) groups.set(f.group, []);
      groups.get(f.group)!.push({ key: f.key, label: f.label as any, description: f.description });
    }
    const server = getSetting<ServerSettings>('server');
    return {
      groups: [...groups.entries()].map(([key, features]) => ({ key, features })),
      limits: LIMIT_CATALOG,
      php_versions: server.php_versions,
      default_php: server.default_php,
    };
  });

  // ---------------------------------------------------------------- create
  app.post('/admin/packages', async (req, reply) => {
    const user = requirePerm(req, 'packages.manage');
    const body = parse(createSchema, req.body, req);
    validateBody(req, body);
    // A6: an omitted inodes column defaults to 0 (= unlimited) in the table; a reseller gets the server ceiling instead
    if (user.role !== 'super_admin' && (body as Record<string, unknown>).inodes === undefined) (body as Record<string, unknown>).inodes = resellerCeilings().inodes > 0 ? resellerCeilings().inodes : 250_000;
    assertPackageGrantsAllowed(user, body);
    let ownerId: number | null = null;
    if (user.role === 'admin') ownerId = user.id;
    else if (body.owner_id) {
      const owner = getUserRow(body.owner_id);
      if (!owner || owner.role !== 'admin') fieldError(req, 'owner_id', { id: 'Reseller tidak ditemukan.', en: 'Reseller not found.' });
      ownerId = body.owner_id;
    }
    if (nameTaken(ownerId, body.name)) throw conflict(msg(`Paket bernama "${body.name}" sudah ada.`, `A package named "${body.name}" already exists.`), { fields: { name: pickMsg({ id: 'Nama paket sudah dipakai.', en: 'Package name already in use.' }, localeOf(req)) } });
    if (ownerId) {
      const reseller = getUserRow(ownerId)!;
      assertPackageFitsReseller(req, reseller, { disk_mb: body.disk_mb ?? COLUMN_DEFAULTS.disk_mb, bandwidth_mb: body.bandwidth_mb ?? COLUMN_DEFAULTS.bandwidth_mb });
    }
    const { owner_id: _o, ...rest } = body;
    const id = insert('packages', { ...toColumns(rest), owner_id: ownerId } as any);
    const pkg = getPackage(id)!;
    audit(req, 'packages.create', { target: pkg.name, details: { id, owner_id: ownerId } });
    reply.code(201);
    return present(user, pkg);
  });

  // ---------------------------------------------------------------- order
  app.put('/admin/packages/order', async (req) => {
    const user = requirePerm(req, 'packages.manage');
    const body = parse(z.object({ ids: z.array(zId).min(1).max(500) }), req.body, req);
    let i = 0;
    tx(() => {
      for (const id of [...new Set(body.ids)]) {
        const pkg = getPackage(id);
        if (!pkg || !visibleTo(user, pkg) || !canEdit(user, pkg)) continue;
        update('packages', id, { sort_order: i * 10, updated_at: sqlDate() });
        i++;
      }
    });
    audit(req, 'packages.reorder', { details: { count: i } });
    return { ok: true, updated: i };
  });

  // ---------------------------------------------------------------- detail
  app.get('/admin/packages/:id', async (req) => {
    const { user, pkg } = loadVisible(req, (req.params as any).id);
    return present(user, pkg);
  });

  // ---------------------------------------------------------------- update
  app.patch('/admin/packages/:id', async (req) => {
    const { user, pkg } = loadEditable(req, (req.params as any).id);
    const body = parse(updateSchema, req.body, req);
    if (!Object.keys(body).length) throw badRequest(msg('Tidak ada perubahan yang dikirim.', 'No changes were sent.'));
    validateBody(req, body);
    assertPackageGrantsAllowed(user, body, pkg);
    if (body.name !== undefined && nameTaken(pkg.owner_id, body.name, pkg.id)) {
      throw conflict(msg(`Paket bernama "${body.name}" sudah ada.`, `A package named "${body.name}" already exists.`), { fields: { name: pickMsg({ id: 'Nama paket sudah dipakai.', en: 'Package name already in use.' }, localeOf(req)) } });
    }
    if (pkg.owner_id && (body.disk_mb !== undefined || body.bandwidth_mb !== undefined)) {
      const reseller = getUserRow(pkg.owner_id)!;
      assertPackageFitsReseller(req, reseller, { disk_mb: body.disk_mb, bandwidth_mb: body.bandwidth_mb });
      // the accounts already on this package must still fit in the reseller's total allocation
      assertPackageEditFitsReseller(reseller, pkg, { disk_mb: body.disk_mb, bandwidth_mb: body.bandwidth_mb });
    }
    const cols = toColumns(body);
    const same = (prev: unknown, next: unknown) => (typeof next === 'object' && next !== null ? prev === JSON.stringify(next) : String(prev) === String(next));
    const changed = Object.keys(cols).filter((k) => !same((pkg as any)[k], cols[k]));
    update('packages', pkg.id, { ...cols, updated_at: sqlDate() } as any);
    const fresh = getPackage(pkg.id)!;
    const affecting = changed.some((k) => (LIMIT_KEYS as readonly string[]).includes(k) || k === 'php_versions' || k === 'disabled_features' || k === 'shell_access');
    const count = packageAccountCount(pkg.id);
    let applied: unknown = null;
    if (affecting && count > 0) {
      if (count <= 25) applied = await reapplyPackage(pkg.id);
      else applied = { job: { id: enqueue('accounts.package.reapply', { packageId: pkg.id }, { title: `Terapkan paket ${fresh.name} ke ${count} akun`, userId: user.id }) } };
    }
    audit(req, 'packages.update', { target: fresh.name, details: { id: pkg.id, changed } });
    return present(user, fresh, { applied });
  });

  // ---------------------------------------------------------------- delete (optionally moving accounts)
  app.delete('/admin/packages/:id', async (req) => {
    const { user, pkg } = loadEditable(req, (req.params as any).id);
    const q = parse(z.object({ move_to: zId.optional() }).passthrough(), req.query ?? {}, req);
    const b = parse(z.object({ move_to: zId.optional() }).passthrough(), req.body ?? {}, req);
    const moveToRaw = q.move_to ?? b.move_to;
    const count = packageAccountCount(pkg.id);
    let moved = 0;
    if (count > 0) {
      if (!moveToRaw) {
        throw conflict(
          msg(
            `Paket "${pkg.name}" masih dipakai ${count} akun. Pindahkan akun ke paket lain terlebih dahulu.`,
            `Package "${pkg.name}" is still used by ${count} accounts. Move those accounts to another package first.`,
          ),
          { accounts_count: count, can_move: true },
        );
      }
      const target = getPackage(Number(moveToRaw));
      if (!target || target.id === pkg.id || !visibleTo(user, target)) fieldError(req, 'move_to', { id: 'Paket tujuan tidak valid.', en: 'Invalid target package.' });
      const rows = all<AccountRow>('SELECT * FROM accounts WHERE package_id = ?', pkg.id);
      // pre-flight: the target must be assignable to every affected account
      for (const a of rows) {
        if (target!.owner_id !== null && target!.owner_id !== a.reseller_id) {
          fieldError(req, 'move_to', { id: `Paket tujuan tidak dapat dipakai oleh akun ${a.username}.`, en: `The target package cannot be used by account ${a.username}.` });
        }
      }
      for (const a of rows) {
        try {
          await doChangePackage(req, user, a, target!.id, { force: true, ignoreResellerLimits: user.role === 'super_admin' });
          moved++;
        } catch (err) {
          throw conflict(
            msg(`Gagal memindahkan akun ${a.username}; ${moved} akun sudah dipindahkan. Paket belum dihapus.`, `Could not move account ${a.username}; ${moved} accounts were already moved. The package was not deleted.`),
            { moved, failed_account: a.username, reason: (err as Error).message },
          );
        }
      }
    }
    run('DELETE FROM packages WHERE id = ?', pkg.id);
    audit(req, 'packages.delete', { target: pkg.name, details: { id: pkg.id, moved_accounts: moved, move_to: moveToRaw ? Number(moveToRaw) : null } });
    return { ok: true, moved };
  });

  // ---------------------------------------------------------------- clone
  app.post('/admin/packages/:id/clone', async (req, reply) => {
    const user = requirePerm(req, 'packages.manage');
    const { pkg } = loadVisible(req, (req.params as any).id);
    const body = parse(z.object({ name: z.string().trim().min(2).max(60).optional(), owner_id: zId.nullish() }), req.body, req);
    let ownerId: number | null;
    if (user.role === 'admin') ownerId = user.id;
    else if (body.owner_id !== undefined) {
      ownerId = body.owner_id ?? null;
      if (ownerId && getUserRow(ownerId)?.role !== 'admin') fieldError(req, 'owner_id', { id: 'Reseller tidak ditemukan.', en: 'Reseller not found.' });
    } else ownerId = pkg.owner_id;
    let name = body.name ?? `${pkg.name} (salinan)`;
    if (!body.name) for (let i = 2; nameTaken(ownerId, name); i++) name = `${pkg.name} (salinan ${i})`;
    else if (nameTaken(ownerId, name)) throw conflict(msg(`Paket bernama "${name}" sudah ada.`, `A package named "${name}" already exists.`));
    if (ownerId) assertPackageFitsReseller(req, getUserRow(ownerId)!, { disk_mb: pkg.disk_mb, bandwidth_mb: pkg.bandwidth_mb });
    // A6: a reseller-owned copy is editable by that reseller, so it must respect the same ceilings as a new package
    if (user.role !== 'super_admin') assertPackageGrantsAllowed(user, pkg as unknown as PackageBody);
    const { id: _id, created_at: _c, updated_at: _u, ...rest } = pkg;
    const id = insert('packages', { ...rest, name, owner_id: ownerId, is_public: ownerId ? rest.is_public : 0 } as any);
    const created = getPackage(id)!;
    audit(req, 'packages.clone', { target: created.name, details: { from: pkg.id, id } });
    reply.code(201);
    return present(user, created);
  });

  // ---------------------------------------------------------------- accounts using a package
  app.get('/admin/packages/:id/accounts', async (req) => {
    const { user, pkg } = loadVisible(req, (req.params as any).id);
    const q = listQuery(req);
    const scope = accountScope(user, 'a');
    const { sql, params } = listAccountsSql(scope, { packageId: pkg.id, search: q.search, status: q.status });
    const sort = sortColumn(q.sort, ACCOUNT_SORTS, 'a.created_at');
    const res = paginate(sql, params as any[], { page: q.page, perPage: q.perPage, orderBy: `${sort} ${q.sort ? q.order : 'DESC'}, a.id ASC` });
    return { ...res, items: res.items.map(serializeListItem) };
  });
}

