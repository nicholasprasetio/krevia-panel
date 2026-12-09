/**
 * Admin area (WHM-like) routes for hosting accounts: /api/admin/accounts/…
 * Super admin sees everything; an admin (reseller) is scoped to accounts with reseller_id = admin.id.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { accountScope, canAccessAccount, hasPerm, loadAccount, requirePerm, requireRole } from '../../core/auth.ts';
import { all, get, json, paginate, scalar, tx, update } from '../../core/db.ts';
import { emit } from '../../core/events.ts';
import { LIMIT_KEYS, accountLimits } from '../../core/features.ts';
import { HttpError, badRequest, conflict, httpError, listQuery, localeOf, pickMsg, sortColumn } from '../../core/http.ts';
import { applyResourceLimits, getAccount, terminateAccount } from '../../core/provision.ts';
import { getSetting, patchSetting } from '../../core/settings.ts';
import type { ServerSettings } from '../../core/settings.ts';
import type { AccountRow, SessionUser, UserRow } from '../../core/types.ts';
import { zBool, zEmail, zId, zIp, zLoginUsername, zPassword, zPhpVersion, zSystemUsername, zDomain } from '../../core/validators.ts';
import { rebuildAccount, rebuildPools } from '../../core/webserver.ts';
import {
  ACCOUNT_SORTS, allowedPhpVersions, assertResellerCapacity, assignablePackages, bindIp, buildAdminDetail, createHostingAccount,
  doChangePackage, doSetShell, doSuspend, doUnsuspend, fieldError, getPackage, getUserRow, listAccountsSql, listIps, minPasswordLength, msg,
  packageViolations, renamePrimaryDomain, resellerCapacity, resolveIp, resolveOwner, serializeListItem, serializePackage, suggestUsername,
  usernameTaken, parse, CEILING_KEYS, assertWithinResourceCeilings, assertMayEnableShell, resellerCeilings, type ResellerCeilings,
} from './service.ts';
import { changeSystemPassword } from './password.ts';

const requireStaff = (req: FastifyRequest) => requireRole(req, 'super_admin', 'admin');

export const zStrongPassword = () =>
  zPassword.refine((v) => v.length >= minPasswordLength(), {
    message: `Kata sandi minimal ${minPasswordLength()} karakter. / Password must be at least ${minPasswordLength()} characters.`,
  });

const zDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Format tanggal YYYY-MM-DD. / Use YYYY-MM-DD.')
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), 'Tanggal tidak valid. / Invalid date.');
const zCycle = z.string().trim().toLowerCase().regex(/^[a-z_]{3,20}$/);

const createSchema = () =>
  z
    .object({
      domain: zDomain,
      username: zSystemUsername.optional(),
      owner_id: zId.optional(),
      new_owner: z
        .object({
          username: zLoginUsername,
          email: zEmail,
          name: z.string().trim().min(2).max(100),
          password: zStrongPassword().optional(),
          phone: z.string().trim().max(30).nullish(),
          company: z.string().trim().max(120).nullish(),
        })
        .optional(),
      reseller_id: zId.nullish(),
      package_id: zId,
      password: zStrongPassword().optional(),
      php_version: zPhpVersion.optional(),
      shell_access: zBool.optional(),
      ip_address: zIp.optional(),
      notes: z.string().trim().max(2000).nullish(),
      next_due_date: zDate.nullish(),
      billing_cycle: zCycle.optional(),
      send_welcome: zBool.optional(),
      send_credentials: zBool.optional(),
      ignore_reseller_limits: zBool.optional(),
    })
    .refine((v) => !!v.owner_id !== !!v.new_owner, {
      message: 'Pilih pelanggan yang sudah ada ATAU isi data pelanggan baru. / Choose an existing customer OR fill in a new customer.',
      path: ['owner_id'],
    });

const truthy = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';

/** Error text of any thrown error in the request language (bulk results). */
function errorText(err: unknown, req: FastifyRequest): string {
  if (err instanceof HttpError) return pickMsg(err.msg, localeOf(req));
  return (err as Error)?.message ?? 'error';
}

function loadStaffAccount(req: FastifyRequest, opts: { write?: boolean } = {}): { user: SessionUser; account: AccountRow } {
  const user = requireStaff(req);
  const account = loadAccount(req, (req.params as any).id, opts);
  return { user, account };
}

export function registerAdminAccountRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------------ list + stats + wizard helpers
  app.get('/admin/accounts', async (req) => {
    const user = requireStaff(req);
    const q = listQuery(req);
    const qs = req.query as Record<string, string | undefined>;
    const resellerFilter = user.role === 'super_admin' && qs.reseller_id ? (qs.reseller_id === 'none' ? 'none' : Number(qs.reseller_id) || undefined) : undefined;
    const { sql, params } = listAccountsSql(accountScope(user, 'a'), {
      search: q.search,
      status: q.status,
      packageId: Number(qs.package_id) || undefined,
      resellerId: resellerFilter as any,
      ownerId: Number(qs.owner_id) || undefined,
      phpVersion: qs.php_version || undefined,
    });
    const sort = sortColumn(q.sort, ACCOUNT_SORTS, 'a.created_at');
    const res = paginate(sql, params as any[], { page: q.page, perPage: q.perPage, orderBy: `${sort} ${q.sort ? q.order : 'DESC'}, a.id DESC` });
    return { ...res, items: res.items.map(serializeListItem) };
  });

  app.get('/admin/accounts/stats', async (req) => {
    const user = requireStaff(req);
    const scope = accountScope(user, 'a');
    const rows = all<{ status: string; c: number; disk: number; bw: number }>(
      `SELECT a.status, COUNT(*) c, COALESCE(SUM(a.disk_used_mb),0) disk, COALESCE(SUM(a.bandwidth_used_mb),0) bw FROM accounts a WHERE ${scope.where} GROUP BY a.status`,
      ...scope.params,
    );
    const byStatus: Record<string, number> = { active: 0, suspended: 0, provisioning: 0, error: 0 };
    let total = 0;
    let disk = 0;
    let bw = 0;
    for (const r of rows) {
      byStatus[r.status] = r.c;
      total += r.c;
      disk += r.disk;
      bw += r.bw;
    }
    const byPackage = all<{ package_id: number | null; name: string | null; c: number }>(
      `SELECT a.package_id, p.name, COUNT(*) c FROM accounts a LEFT JOIN packages p ON p.id = a.package_id WHERE ${scope.where} GROUP BY a.package_id ORDER BY c DESC`,
      ...scope.params,
    );
    const nearQuota = Number(
      scalar(
        `SELECT COUNT(*) FROM accounts a LEFT JOIN packages p ON p.id = a.package_id WHERE ${scope.where}
         AND COALESCE(json_extract(a.overrides, '$.disk_mb'), p.disk_mb, 0) > 0
         AND a.disk_used_mb * 100.0 / COALESCE(json_extract(a.overrides, '$.disk_mb'), p.disk_mb) >= 90`,
        ...scope.params,
      ) ?? 0,
    );
    return {
      total,
      by_status: byStatus,
      disk_used_mb: Math.round(disk),
      bandwidth_used_mb: Math.round(bw),
      near_disk_quota: nearQuota,
      by_package: byPackage.map((r) => ({ package_id: r.package_id, name: r.name, count: r.c })),
      ...(user.role === 'admin' ? { reseller: resellerCapacity(getUserRow(user.id)!) } : {}),
    };
  });

  /** Everything the "create account" wizard needs in one call. */
  app.get('/admin/accounts/meta', async (req) => {
    const user = requireStaff(req);
    const server = getSetting<ServerSettings>('server');
    const q = req.query as Record<string, string | undefined>;
    const resellerId = user.role === 'admin' ? user.id : q.reseller_id ? Number(q.reseller_id) || null : null;
    const packages = assignablePackages(user, resellerId);
    const out: Record<string, unknown> = {
      server: { ip_address: server.ip_address, php_versions: server.php_versions, default_php: server.default_php, hostname: server.hostname, ns1: server.ns1, ns2: server.ns2 },
      // resellers do not learn which foreign account holds a dedicated IP
      ips: listIps().map((i) => (user.role === 'super_admin' || i.account_id === null ? i : { ...i, account_id: null })),
      packages: packages.map((p) => serializePackage(p, { allowed_php_versions: allowedPhpVersions(p) })),
      password_policy: { min_length: minPasswordLength() },
      can: {
        create: hasPerm(user, 'accounts.create'),
        edit: hasPerm(user, 'accounts.edit'),
        suspend: hasPerm(user, 'accounts.suspend'),
        terminate: hasPerm(user, 'accounts.terminate'),
        password: hasPerm(user, 'accounts.password'),
        package: hasPerm(user, 'accounts.package'),
        limits: hasPerm(user, 'accounts.limits'),
        impersonate: hasPerm(user, 'accounts.impersonate'),
        manage_customers: hasPerm(user, 'customers.manage'),
        change_reseller: user.role === 'super_admin',
      },
    };
    if (user.role === 'super_admin') {
      out.resellers = all<UserRow>("SELECT * FROM users WHERE role = 'admin' AND status = 'active' ORDER BY name, username").map((r) => ({
        id: r.id,
        username: r.username,
        name: r.name,
        company: r.company,
        capacity: resellerCapacity(r),
      }));
    } else {
      out.reseller = resellerCapacity(getUserRow(user.id)!);
    }
    return out;
  });

  /** Customer picker for the wizard. */
  app.get('/admin/accounts/owners', async (req) => {
    const user = requireStaff(req);
    const q = listQuery(req);
    const where = ["u.role = 'customer'", "u.status = 'active'"];
    const params: unknown[] = [];
    if (user.role === 'admin') {
      where.push('u.parent_id = ?');
      params.push(user.id);
    } else if ((req.query as any).reseller_id !== undefined) {
      const r = (req.query as any).reseller_id;
      if (r === 'none' || r === '') where.push('u.parent_id IS NULL');
      else {
        where.push('u.parent_id = ?');
        params.push(Number(r) || 0);
      }
    }
    if (q.search) {
      const like = `%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push("(u.username LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\' OR u.company LIKE ? ESCAPE '\\')");
      params.push(like, like, like, like);
    }
    const items = all(
      `SELECT u.id, u.username, u.name, u.email, u.company, u.parent_id AS reseller_id, (SELECT COUNT(*) FROM accounts a WHERE a.owner_id = u.id) AS account_count
       FROM users u WHERE ${where.join(' AND ')} ORDER BY u.name, u.username LIMIT 30`,
      ...(params as any[]),
    );
    return { items };
  });

  app.get('/admin/accounts/suggest-username', async (req) => {
    requireStaff(req);
    const q = req.query as Record<string, string | undefined>;
    if (q.username) {
      const parsed = zSystemUsername.safeParse(q.username);
      if (!parsed.success) return { username: q.username, valid: false, available: false, reason: parsed.error.issues[0]?.message ?? 'invalid' };
      const taken = await usernameTaken(parsed.data);
      return { username: parsed.data, valid: true, available: !taken, reason: taken ? pickMsg({ id: 'Nama pengguna sudah dipakai.', en: 'Username already taken.' }, localeOf(req)) : null };
    }
    const parsedDomain = zDomain.safeParse(q.domain ?? '');
    if (!parsedDomain.success) throw badRequest(msg('Isi nama domain yang valid.', 'Enter a valid domain name.'));
    return { username: await suggestUsername(parsedDomain.data), valid: true, available: true, reason: null };
  });

  // ------------------------------------------------------------------ create
  app.post('/admin/accounts', async (req, reply) => {
    const user = requirePerm(req, 'accounts.create');
    const body = parse(createSchema(), req.body, req);
    if (body.new_owner) requirePerm(req, 'customers.manage');
    if (user.role === 'admin' && body.reseller_id && body.reseller_id !== user.id) throw httpError.forbidden();
    const result = await createHostingAccount(req, user, {
      domain: body.domain,
      username: body.username,
      ownerId: body.owner_id,
      newOwner: body.new_owner as any,
      resellerId: body.reseller_id ?? null,
      packageId: body.package_id,
      password: body.password,
      phpVersion: body.php_version,
      ipAddress: body.ip_address,
      shellAccess: body.shell_access === undefined ? undefined : truthy(body.shell_access),
      notes: body.notes ?? null,
      nextDueDate: body.next_due_date,
      billingCycle: body.billing_cycle,
      sendWelcome: body.send_welcome === undefined ? true : truthy(body.send_welcome),
      sendCredentials: truthy(body.send_credentials),
      ignoreResellerLimits: truthy(body.ignore_reseller_limits),
    });
    reply.code(201);
    return {
      account: buildAdminDetail(result.account, user),
      password: result.generated_password,
      owner_created: result.owner_created,
      warnings: result.warnings,
    };
  });

  // ------------------------------------------------------------------ bulk actions
  app.post('/admin/accounts/bulk', async (req) => {
    const user = requireStaff(req);
    const body = parse(
      z.object({
        action: z.enum(['suspend', 'unsuspend', 'change_package']),
        ids: z.array(zId).min(1).max(100),
        reason: z.string().trim().max(500).optional(),
        package_id: zId.optional(),
        force: zBool.optional(),
        clear_overrides: zBool.optional(),
        ignore_reseller_limits: zBool.optional(),
      }),
      req.body,
      req,
    );
    requirePerm(req, body.action === 'change_package' ? 'accounts.package' : 'accounts.suspend');
    if (body.action === 'change_package' && !body.package_id) fieldError(req, 'package_id', { id: 'Pilih paket tujuan.', en: 'Choose a target package.' });
    const results: { id: number; username: string | null; ok: boolean; error?: string }[] = [];
    for (const id of [...new Set(body.ids)]) {
      const account = get<AccountRow>('SELECT * FROM accounts WHERE id = ?', id);
      if (!account || !canAccessAccount(user, account)) {
        results.push({ id, username: null, ok: false, error: pickMsg(msg('Akun tidak ditemukan.', 'Account not found.'), localeOf(req)) });
        continue;
      }
      try {
        if (body.action === 'suspend') await doSuspend(req, account, body.reason || 'Ditangguhkan oleh administrator.');
        else if (body.action === 'unsuspend') await doUnsuspend(req, account);
        else {
          await doChangePackage(req, user, account, body.package_id!, {
            force: truthy(body.force),
            clearOverrides: truthy(body.clear_overrides),
            ignoreResellerLimits: truthy(body.ignore_reseller_limits),
          });
        }
        results.push({ id, username: account.username, ok: true });
      } catch (err) {
        results.push({ id, username: account.username, ok: false, error: errorText(err, req) });
      }
    }
    const succeeded = results.filter((r) => r.ok).length;
    audit(req, `accounts.bulk.${body.action}`, { details: { ids: body.ids, succeeded, failed: results.length - succeeded } });
    return { action: body.action, results, succeeded, failed: results.length - succeeded };
  });

  // ------------------------------------------------------------------ detail
  app.get('/admin/accounts/:id', async (req) => {
    const { user, account } = loadStaffAccount(req);
    return buildAdminDetail(account, user);
  });

  app.get('/admin/accounts/:id/domains', async (req) => {
    const { account } = loadStaffAccount(req);
    return { items: all('SELECT id, name, type, parent_id, document_root, php_version, force_https, www_mode, ssl_enabled, status, created_at FROM domains WHERE account_id = ? ORDER BY type = \'primary\' DESC, name', account.id) };
  });

  app.get('/admin/accounts/:id/activity', async (req) => {
    const { account } = loadStaffAccount(req);
    const q = listQuery(req);
    const res = paginate('SELECT id, user_id, username, impersonator_id, action, target, details, ip, created_at FROM audit_log WHERE account_id = ?', [account.id], {
      page: q.page,
      perPage: q.perPage,
      orderBy: 'id DESC',
    });
    return { ...res, items: res.items.map((r: any) => ({ ...r, details: json(r.details, {}) })) };
  });

  app.get('/admin/accounts/:id/commands', async (req) => {
    requireRole(req, 'super_admin');
    const { account } = loadStaffAccount(req);
    const q = listQuery(req);
    const res = paginate('SELECT id, command, args, exit_code, output, simulated, duration_ms, created_at FROM system_commands WHERE account_id = ?', [account.id], {
      page: q.page,
      perPage: q.perPage,
      orderBy: 'id DESC',
    });
    return { ...res, items: res.items.map((r: any) => ({ ...r, args: json(r.args, []), simulated: !!r.simulated })) };
  });

  // ------------------------------------------------------------------ modify
  app.patch('/admin/accounts/:id', async (req) => {
    requirePerm(req, 'accounts.edit');
    const { user, account } = loadStaffAccount(req);
    const body = parse(
      z.object({
        notes: z.string().trim().max(2000).nullable().optional(),
        ip_address: zIp.optional(),
        owner_id: zId.optional(),
        reseller_id: zId.nullable().optional(),
        primary_domain: zDomain.optional(),
        php_version: zPhpVersion.optional(),
        next_due_date: zDate.nullable().optional(),
        billing_cycle: zCycle.optional(),
        ignore_reseller_limits: zBool.optional(),
      }),
      req.body,
      req,
    );
    if (!Object.keys(body).length) throw badRequest(msg('Tidak ada perubahan yang dikirim.', 'No changes were sent.'));
    if (body.reseller_id !== undefined && user.role !== 'super_admin') throw httpError.forbidden(msg('Hanya super admin yang dapat memindahkan akun ke reseller lain.', 'Only the super admin can move accounts to another reseller.'));
    if (account.status === 'provisioning') throw conflict(msg('Akun masih dalam proses pembuatan.', 'The account is still being provisioned.'));

    const changes: Record<string, unknown> = {};
    const patch: Record<string, unknown> = {};
    let nextReseller = account.reseller_id;
    let nextOwner = account.owner_id;
    let ownerReparent: { id: number; parent_id: number | null } | null = null;

    // owner / reseller (the owner's parent must be the reseller: the reseller can only see his own customers)
    if (body.owner_id !== undefined && body.owner_id !== account.owner_id) {
      const owner = resolveOwner(req, user, body.owner_id);
      const target = body.reseller_id !== undefined ? body.reseller_id : account.reseller_id;
      if ((owner.parent_id ?? null) !== (target ?? null) && !(body.reseller_id !== undefined && user.role === 'super_admin')) {
        fieldError(req, 'owner_id', { id: 'Pelanggan harus berada di bawah reseller yang sama dengan akun ini.', en: 'The customer must belong to the same reseller as this account.' });
      }
      nextOwner = owner.id;
    }
    if (body.reseller_id !== undefined && body.reseller_id !== account.reseller_id) {
      if (body.reseller_id !== null) {
        const r = getUserRow(body.reseller_id);
        if (!r || r.role !== 'admin') fieldError(req, 'reseller_id', { id: 'Reseller tidak ditemukan.', en: 'Reseller not found.' });
      }
      nextReseller = body.reseller_id;
    }
    if (nextOwner !== account.owner_id || nextReseller !== account.reseller_id) {
      const owner = getUserRow(nextOwner)!;
      if ((owner.parent_id ?? null) !== (nextReseller ?? null)) {
        // follow the account when it is the only thing tying the customer to the old reseller
        const others = Number(scalar('SELECT COUNT(*) FROM accounts WHERE owner_id = ? AND id != ? AND COALESCE(reseller_id, 0) != ?', owner.id, account.id, nextReseller ?? 0) ?? 0);
        if (others > 0) {
          throw conflict(msg('Pelanggan ini memiliki akun lain di bawah reseller berbeda. Pindahkan akun tersebut lebih dulu.', 'This customer has other accounts under a different reseller. Move those first.'));
        }
        ownerReparent = { id: owner.id, parent_id: nextReseller };
        changes.owner_parent = { from: owner.parent_id, to: nextReseller };
      }
      if (nextReseller !== account.reseller_id) {
        const pkg = getPackage(account.package_id);
        if (pkg?.owner_id && pkg.owner_id !== nextReseller) {
          throw conflict(msg('Paket akun ini milik reseller lain. Ganti paket lebih dulu.', "This account's package belongs to another reseller. Change the package first."));
        }
        const r = getUserRow(nextReseller);
        if (r && !truthy(body.ignore_reseller_limits)) assertResellerCapacity(r, accountLimits(account), { isNew: true });
      }
      if (nextOwner !== account.owner_id) {
        patch.owner_id = nextOwner;
        changes.owner_id = { from: account.owner_id, to: nextOwner };
      }
      if (nextReseller !== account.reseller_id) {
        patch.reseller_id = nextReseller;
        changes.reseller_id = { from: account.reseller_id, to: nextReseller };
      }
    }

    if (body.notes !== undefined && body.notes !== account.notes) {
      patch.notes = body.notes;
      changes.notes = true;
    }
    if (body.next_due_date !== undefined && body.next_due_date !== account.next_due_date) {
      patch.next_due_date = body.next_due_date;
      changes.next_due_date = { from: account.next_due_date, to: body.next_due_date };
    }
    if (body.billing_cycle !== undefined && body.billing_cycle !== account.billing_cycle) {
      patch.billing_cycle = body.billing_cycle;
      changes.billing_cycle = { from: account.billing_cycle, to: body.billing_cycle };
    }
    let ipChoice: { address: string; dedicated: boolean } | null = null;
    if (body.ip_address !== undefined && body.ip_address !== account.ip_address) {
      ipChoice = resolveIp(req, body.ip_address, account.id);
      patch.ip_address = ipChoice.address;
      changes.ip_address = { from: account.ip_address, to: ipChoice.address };
    }
    let phpChanged = false;
    if (body.php_version !== undefined && body.php_version !== account.php_version) {
      const allowed = allowedPhpVersions(getPackage(account.package_id));
      if (!allowed.includes(body.php_version)) {
        fieldError(req, 'php_version', { id: `PHP ${body.php_version} tidak tersedia. Pilihan: ${allowed.join(', ') || '-'}.`, en: `PHP ${body.php_version} is not available. Options: ${allowed.join(', ') || '-'}.` });
      }
      patch.php_version = body.php_version;
      changes.php_version = { from: account.php_version, to: body.php_version };
      phpChanged = true;
    }

    // every check passed: write all database changes atomically
    tx(() => {
      if (ownerReparent) update('users', ownerReparent.id, { parent_id: ownerReparent.parent_id });
      if (Object.keys(patch).length) update('accounts', account.id, patch as any);
      if (ipChoice) bindIp(account.id, ipChoice.address, ipChoice.dedicated);
    });
    let fresh = getAccount(account.id)!;
    const warnings = [];
    if (phpChanged || ipChoice) {
      try {
        await rebuildAccount(account.id);
      } catch (err) {
        // revert so the panel never claims something the web server does not serve
        tx(() => {
          update('accounts', account.id, { php_version: account.php_version, ip_address: account.ip_address });
          if (ipChoice) bindIp(account.id, account.ip_address ?? '', !!get('SELECT 1 FROM ip_addresses WHERE address = ? AND is_shared = 0', account.ip_address ?? ''));
        });
        await rebuildAccount(account.id).catch(() => {});
        throw err;
      }
      fresh = getAccount(account.id)!;
    }
    if (body.primary_domain !== undefined && body.primary_domain !== account.primary_domain) {
      const r = await renamePrimaryDomain(fresh, body.primary_domain);
      warnings.push(...r.warnings);
      changes.primary_domain = { from: account.primary_domain, to: r.domain.name };
      fresh = getAccount(account.id)!;
    }
    if (Object.keys(changes).length) {
      warnings.push(...(await emit('account.updated', { account: fresh, changes })));
      audit(req, 'accounts.update', { accountId: account.id, target: account.username, details: changes });
    }
    return { account: buildAdminDetail(fresh, user), warnings };
  });

  // ------------------------------------------------------------------ suspend / unsuspend
  app.post('/admin/accounts/:id/suspend', async (req) => {
    requirePerm(req, 'accounts.suspend');
    const { user, account } = loadStaffAccount(req);
    const body = parse(z.object({ reason: z.string().trim().max(500).optional(), notify_owner: zBool.optional() }), req.body, req);
    const r = await doSuspend(req, account, body.reason || 'Ditangguhkan oleh administrator.', body.notify_owner === undefined ? true : truthy(body.notify_owner));
    return { account: buildAdminDetail(r.account, user), warnings: r.warnings };
  });

  app.post('/admin/accounts/:id/unsuspend', async (req) => {
    requirePerm(req, 'accounts.suspend');
    const { user, account } = loadStaffAccount(req);
    const body = parse(z.object({ notify_owner: zBool.optional() }), req.body, req);
    const r = await doUnsuspend(req, account, body.notify_owner === undefined ? true : truthy(body.notify_owner));
    return { account: buildAdminDetail(r.account, user), warnings: r.warnings };
  });

  // ------------------------------------------------------------------ terminate
  app.delete('/admin/accounts/:id', async (req) => {
    requirePerm(req, 'accounts.terminate');
    const { account } = loadStaffAccount(req);
    const confirm = String((req.body as any)?.confirm ?? (req.query as any)?.confirm ?? '').trim();
    if (confirm !== account.username) {
      throw badRequest(
        msg(
          `Ketik nama pengguna "${account.username}" untuk mengonfirmasi. Semua file, email, database, dan DNS akun ini akan dihapus permanen.`,
          `Type the username "${account.username}" to confirm. All files, email, databases and DNS of this account will be permanently deleted.`,
        ),
        { fields: { confirm: pickMsg(msg(`Ketik "${account.username}".`, `Type "${account.username}".`), localeOf(req)) } },
      );
    }
    const warnings = await terminateAccount(account);
    audit(req, 'accounts.terminate', { accountId: null, target: account.username, details: { id: account.id, domain: account.primary_domain, owner_id: account.owner_id } });
    return { ok: true, warnings };
  });

  // ------------------------------------------------------------------ package change
  app.get('/admin/accounts/:id/package-check', async (req) => {
    const { user, account } = loadStaffAccount(req);
    const q = parse(z.object({ package_id: zId, clear_overrides: zBool.optional() }).passthrough(), req.query ?? {}, req);
    const pkg = getPackage(q.package_id);
    // a reseller may only look at his own packages and the global public ones
    const visible = pkg && (user.role === 'super_admin' || pkg.owner_id === user.id || (pkg.owner_id === null && !!pkg.is_public));
    if (!pkg || !visible) fieldError(req, 'package_id', { id: 'Paket tidak ditemukan.', en: 'Package not found.' });
    const violations = packageViolations(account, pkg!, truthy(q.clear_overrides));
    let reseller: { ok: boolean; error?: string } | null = null;
    const owner = getUserRow(account.reseller_id);
    if (owner) {
      try {
        assertResellerCapacity(owner, accountLimits({ ...account, package_id: pkg!.id, overrides: truthy(q.clear_overrides) ? '{}' : account.overrides } as AccountRow), { isNew: false, excludeAccountId: account.id });
        reseller = { ok: true };
      } catch (err) {
        reseller = { ok: false, error: errorText(err, req) };
      }
    }
    const from = getPackage(account.package_id);
    const direction = !from ? 'new' : pkg!.disk_mb === 0 && from.disk_mb !== 0 ? 'upgrade' : from.disk_mb === 0 && pkg!.disk_mb !== 0 ? 'downgrade' : pkg!.disk_mb > from.disk_mb ? 'upgrade' : pkg!.disk_mb < from.disk_mb ? 'downgrade' : 'same';
    return {
      ok: violations.length === 0 && (reseller?.ok ?? true),
      direction,
      violations,
      reseller,
      php_version_will_change: (() => {
        const allowed = allowedPhpVersions(pkg!);
        return allowed.length > 0 && !allowed.includes(account.php_version);
      })(),
      from: from ? { id: from.id, name: from.name } : null,
      to: { id: pkg!.id, name: pkg!.name },
      can_assign: assignablePackages(user, account.reseller_id).some((p) => p.id === pkg!.id) || user.role === 'super_admin',
    };
  });

  app.post('/admin/accounts/:id/package', async (req) => {
    requirePerm(req, 'accounts.package');
    const { user, account } = loadStaffAccount(req);
    const body = parse(z.object({ package_id: zId, force: zBool.optional(), clear_overrides: zBool.optional(), ignore_reseller_limits: zBool.optional() }), req.body, req);
    const r = await doChangePackage(req, user, account, body.package_id, {
      force: truthy(body.force),
      clearOverrides: truthy(body.clear_overrides),
      ignoreResellerLimits: truthy(body.ignore_reseller_limits),
    });
    return { account: buildAdminDetail(r.account, user), warnings: r.warnings, php_version_changed: r.php_version_changed, unchanged: r.unchanged };
  });

  // ------------------------------------------------------------------ system password (admin alias of /accounts/:id/password)
  app.post('/admin/accounts/:id/password', async (req) => {
    requireStaff(req);
    const account = loadAccount(req, (req.params as any).id, { write: true });
    return changeSystemPassword(req, account);
  });

  // ------------------------------------------------------------------ shell access
  app.post('/admin/accounts/:id/shell', async (req) => {
    requirePerm(req, 'accounts.edit');
    const { user, account } = loadStaffAccount(req);
    const body = parse(z.object({ enabled: zBool }), req.body, req);
    if (truthy(body.enabled)) assertMayEnableShell(user);
    const fresh = await doSetShell(req, account, truthy(body.enabled));
    return { account: buildAdminDetail(fresh, user) };
  });

  // ------------------------------------------------------------------ per-account limit overrides
  app.get('/admin/settings/reseller-ceilings', async (req) => {
    requireRole(req, 'super_admin');
    return { ceilings: resellerCeilings() };
  });

  app.put('/admin/settings/reseller-ceilings', async (req) => {
    const user = requireRole(req, 'super_admin');
    const body = parse(z.object(Object.fromEntries(CEILING_KEYS.map((k) => [k, zLimitNumber.optional()]))).strict(), req.body, req);
    const next = patchSetting<ResellerCeilings>('reseller_ceilings', body as Partial<ResellerCeilings>);
    audit(req, 'accounts.reseller_ceilings', { details: { ...next, by: user.username } });
    return { ceilings: next };
  });

  app.get('/admin/accounts/:id/limits', async (req) => {
    const { account } = loadStaffAccount(req);
    const pkg = getPackage(account.package_id);
    const overrides = json<Record<string, number>>(account.overrides, {});
    const effective = accountLimits(account);
    return {
      overrides,
      package: pkg ? Object.fromEntries(LIMIT_KEYS.map((k) => [k, (pkg as any)[k]])) : null,
      effective: Object.fromEntries(LIMIT_KEYS.map((k) => [k, effective[k]])),
    };
  });

  app.put('/admin/accounts/:id/limits', async (req) => {
    requirePerm(req, 'accounts.limits');
    const { user, account } = loadStaffAccount(req);
    const body = parse(
      z.object({
        overrides: z.record(z.string(), z.union([z.null(), zLimitNumber])),
        ignore_reseller_limits: zBool.optional(),
      }),
      req.body,
      req,
    );
    const allowedKeys = new Set<string>([...LIMIT_KEYS, 'shell_access']);
    const unknown = Object.keys(body.overrides).filter((k) => !allowedKeys.has(k));
    if (unknown.length) fieldError(req, 'overrides', { id: `Batas tidak dikenal: ${unknown.join(', ')}.`, en: `Unknown limits: ${unknown.join(', ')}.` });
    const clean: Record<string, number> = {};
    // shell access is not a stored override: it is applied to the Linux user (usermod) like POST /shell
    let shell: boolean | null = null;
    for (const [k, v] of Object.entries(body.overrides)) {
      // null = drop the override: shell access falls back to the package value
      if (v === null) {
        if (k === 'shell_access') shell = !!get<{ shell_access: number }>('SELECT shell_access FROM packages WHERE id = ?', account.package_id)?.shell_access;
        continue;
      }
      if (k === 'shell_access') shell = v > 0;
      else clean[k] = v;
    }
    // a reseller may not grant more than the server ceilings allow (0 = unlimited is refused) nor turn shell on
    assertWithinResourceCeilings(user, clean, 'overrides.');
    if (shell === true && !account.shell_access) assertMayEnableShell(user);
    const hypothetical = { ...account, overrides: JSON.stringify(clean) } as AccountRow;
    const reseller = getUserRow(account.reseller_id);
    if (reseller && (user.role === 'admin' || !truthy(body.ignore_reseller_limits))) {
      assertResellerCapacity(reseller, accountLimits(hypothetical), { isNew: false, excludeAccountId: account.id });
    }
    const before = json<Record<string, unknown>>(account.overrides, {});
    update('accounts', account.id, { overrides: clean });
    if (shell !== null && shell !== !!account.shell_access) await doSetShell(req, getAccount(account.id)!, shell);
    const fresh = getAccount(account.id)!;
    await applyResourceLimits(fresh);
    await rebuildPools(fresh);
    const warnings = await emit('account.updated', { account: fresh, changes: { overrides: { from: before, to: clean } } });
    audit(req, 'accounts.limits', { accountId: account.id, target: account.username, details: { from: before, to: clean } });
    return { account: buildAdminDetail(fresh, user), warnings };
  });

  // ------------------------------------------------------------------ re-apply configuration
  app.post('/admin/accounts/:id/rebuild', async (req) => {
    requirePerm(req, 'accounts.edit');
    const { user, account } = loadStaffAccount(req);
    await applyResourceLimits(account);
    await rebuildAccount(account.id);
    if (account.status === 'error') update('accounts', account.id, { status: 'active' });
    audit(req, 'accounts.rebuild', { accountId: account.id, target: account.username });
    return { account: buildAdminDetail(getAccount(account.id)!, user) };
  });
}

const zLimitNumber = z.coerce.number().int().min(0).max(1_000_000_000);

