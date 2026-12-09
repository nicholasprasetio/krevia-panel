/** /api/admin/resellers — admins in the reseller role (super admin only; usage readable by the reseller himself). */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit, auditSystem } from '../../core/audit.ts';
import { enqueue, type JobContext } from '../../core/jobs.ts';
import { requireRole } from '../../core/auth.ts';
import { all, json, paginate, run, scalar, tx, update } from '../../core/db.ts';
import { emit } from '../../core/events.ts';
import { defaultAdminPermissions, listAdminPermissions } from '../../core/features.ts';
import { httpError, likeTerm, listQuery, parse, sortColumn } from '../../core/http.ts';
import { getAccount, terminateAccount } from '../../core/provision.ts';
import type { AccountRow, UserRow } from '../../core/types.ts';
import {
  activeSessions, assertIdentity, assertLimitsFit, emitWarnings, fieldError, getUser, handlePasswordChange, insertUser, limitsOf, msg,
  normalizeLimits, parentOf, resellerAllocation, resellerAllocations, tr, type ResellerAllocation, parseWith, publicUserRow, recentActivity, recentLogins, removeResellerRegistry, resellerUsage, resolvePassword,
  suspendUser, syncRegistry, truthy, unsuspendUser, validatePermissions, welcome,
  zBool, zEmail, zId, zLimitsInput, zLocale, zLoginUsername, zOptText, zPassword, zPersonName, zPhone, zWelcome,
} from './common.ts';

const SORT = { name: 'u.name', username: 'u.username', email: 'u.email', company: 'u.company', created_at: 'u.created_at', last_login_at: 'u.last_login_at', status: 'u.status', accounts: 'accounts_count', customers: 'customers_count' };

function loadReseller(req: FastifyRequest): UserRow {
  requireRole(req, 'super_admin');
  const target = getUser(Number((req.params as any).id));
  if (!target || target.role !== 'admin') throw httpError.notFound();
  return target;
}

function listItem(u: UserRow & { accounts_count: number; customers_count: number }, allocations: Map<number, ResellerAllocation>) {
  const usage = resellerUsage(u, { allocation: allocations.get(u.id) ?? resellerAllocation(u.id), customers: Number(u.customers_count) });
  return {
    id: u.id, username: u.username, name: u.name, email: u.email, phone: u.phone, company: u.company, status: u.status,
    totp_enabled: !!u.totp_enabled, last_login_at: u.last_login_at, created_at: u.created_at,
    accounts_count: Number(u.accounts_count), customers_count: Number(u.customers_count),
    limits: usage.limits, usage: { accounts: usage.accounts, disk: usage.disk, bandwidth: usage.bandwidth }, over_limit: usage.over_limit,
    permissions_count: json<string[]>(u.permissions, []).length,
  };
}

function detail(u: UserRow) {
  const usage = resellerUsage(u);
  return {
    ...publicUserRow(u),
    limits: { ...limitsOf(u), max_accounts: usage.limits.max_accounts, disk_mb: usage.limits.disk_mb, bandwidth_mb: usage.limits.bandwidth_mb, overselling: usage.limits.overselling, allowed_packages: usage.limits.allowed_packages },
    parent: parentOf(u),
    usage,
    active_sessions: activeSessions(u.id),
    recent_accounts: all<AccountRow>('SELECT * FROM accounts WHERE reseller_id = ? ORDER BY id DESC LIMIT 5', u.id).map((a) => ({
      id: a.id, username: a.username, primary_domain: a.primary_domain, status: a.status, created_at: a.created_at,
    })),
    recent_customers: all<UserRow>("SELECT * FROM users WHERE role = 'customer' AND parent_id = ? ORDER BY id DESC LIMIT 5", u.id).map((c) => ({
      id: c.id, username: c.username, name: c.name, email: c.email, status: c.status,
    })),
    recent_activity: recentActivity(u),
    recent_logins: recentLogins(u),
  };
}

const bodyAndQuery = (req: FastifyRequest) => ({ ...((req.query as object) ?? {}), ...((req.body as object) ?? {}) });

function deletePreview(u: UserRow) {
  const accounts = all<AccountRow>('SELECT * FROM accounts WHERE reseller_id = ? ORDER BY id', u.id);
  return {
    reseller: { id: u.id, username: u.username, name: u.name },
    accounts: accounts.length,
    owned_accounts: Number(scalar('SELECT COUNT(*) FROM accounts WHERE owner_id = ?', u.id) ?? 0),
    customers: Number(scalar("SELECT COUNT(*) FROM users WHERE role = 'customer' AND parent_id = ?", u.id) ?? 0),
    packages: Number(scalar('SELECT COUNT(*) FROM packages WHERE owner_id = ?', u.id) ?? 0),
    account_list: accounts.slice(0, 20).map((a) => ({ id: a.id, username: a.username, primary_domain: a.primary_domain, status: a.status })),
    targets: all<UserRow>("SELECT * FROM users WHERE role = 'admin' AND status = 'active' AND id != ? ORDER BY name", u.id).map((r) => ({ id: r.id, username: r.username, name: r.name })),
  };
}

export function registerResellers(app: FastifyInstance) {
  app.get('/admin/resellers', async (req) => {
    requireRole(req, 'super_admin');
    const q = listQuery(req);
    const where = ["u.role = 'admin'"];
    const params: (string | number)[] = [];
    if (q.search) {
      where.push("(u.username LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\' OR u.company LIKE ? ESCAPE '\\')");
      const t = likeTerm(q.search);
      params.push(t, t, t, t);
    }
    if (q.status === 'active' || q.status === 'suspended') {
      where.push('u.status = ?');
      params.push(q.status);
    }
    const r = paginate<UserRow & { accounts_count: number; customers_count: number }>(
      `SELECT u.*, (SELECT COUNT(*) FROM accounts a WHERE a.reseller_id = u.id) AS accounts_count,
              (SELECT COUNT(*) FROM users c WHERE c.role = 'customer' AND c.parent_id = u.id) AS customers_count
       FROM users u WHERE ${where.join(' AND ')}`,
      params,
      { page: q.page, perPage: q.perPage, orderBy: `${sortColumn(q.sort, SORT, 'u.name')} ${q.order}, u.id` },
    );
    const allocations = resellerAllocations(r.items.map((u) => u.id));
    return { ...r, items: r.items.map((u) => listItem(u, allocations)) };
  });

  /** Everything the create/edit form needs: ACL catalogue (grouped), defaults, global packages. */
  app.get('/admin/resellers/meta', async (req) => {
    requireRole(req, 'super_admin');
    const permissions = listAdminPermissions();
    const groups = new Map<string, typeof permissions>();
    for (const p of permissions) groups.set(p.group, [...(groups.get(p.group) ?? []), p]);
    return {
      permissions,
      permission_groups: [...groups].map(([group, items]) => ({ group, items })),
      default_permissions: defaultAdminPermissions(),
      packages: all<{ id: number; name: string }>('SELECT id, name FROM packages WHERE owner_id IS NULL ORDER BY sort_order, name'),
      locales: ['id', 'en'],
    };
  });

  app.post('/admin/resellers', async (req, reply) => {
    const actor = requireRole(req, 'super_admin');
    const body = parseWith(
      z.object({
        name: zPersonName, username: zLoginUsername, email: zEmail, password: zPassword.optional(), generate_password: zBool.optional(),
        phone: zPhone, company: zOptText(120), address: zOptText(300), locale: zLocale.optional(), notes: zOptText(2000),
        limits: zLimitsInput.optional(), permissions: z.array(z.string().max(80)).max(200).optional(), welcome_email: zWelcome.optional(),
      }),
      req,
    );
    assertIdentity(req, { username: body.username, email: body.email });
    const { password, generated } = resolvePassword(req, body);
    const permissions = body.permissions ? validatePermissions(req, body.permissions) : defaultAdminPermissions();
    const limits = normalizeLimits(req, body.limits ?? {});
    const { user, warnings } = await insertUser({
      role: 'admin', username: body.username, email: body.email, name: body.name, password, parentId: actor.id, phone: body.phone,
      company: body.company, address: body.address, locale: body.locale, notes: body.notes, limits, permissions,
    });
    await welcome(req, user, password, body.welcome_email ?? (generated ? 'credentials' : 'none'), warnings);
    await syncRegistry(warnings, user);
    audit(req, 'users.reseller.create', { target: user.username, details: { id: user.id, limits, permissions: permissions.length } });
    reply.code(201);
    return { ...detail(user), ...(generated ? { generated_password: password } : {}), warnings };
  });

  app.get('/admin/resellers/:id', async (req) => detail(loadReseller(req)));

  app.get('/admin/resellers/:id/usage', async (req) => {
    const actor = requireRole(req, 'super_admin', 'admin');
    const raw = String((req.params as any).id);
    if (actor.role === 'admin') {
      if (raw !== 'me' && Number(raw) !== actor.id) throw httpError.notFound();
      return resellerUsage(getUser(actor.id)!);
    }
    const target = raw === 'me' ? undefined : getUser(Number(raw));
    if (!target || target.role !== 'admin') throw httpError.notFound();
    return resellerUsage(target);
  });

  app.patch('/admin/resellers/:id', async (req) => {
    const target = loadReseller(req);
    const body = parseWith(
      z.object({
        name: zPersonName.optional(), email: zEmail.optional(), phone: zPhone, company: zOptText(120), address: zOptText(300), locale: zLocale.optional(),
        notes: zOptText(2000), limits: zLimitsInput.optional(), permissions: z.array(z.string().max(80)).max(200).optional(), force: zBool.optional(),
      }),
      req,
    );
    return applyUpdate(req, target, body, 'users.reseller.update');
  });

  app.put('/admin/resellers/:id/limits', async (req) => {
    const target = loadReseller(req);
    const body = parseWith(zLimitsInput.extend({ limits: zLimitsInput.optional(), force: zBool.optional() }), req) as any;
    const limits = body.limits ?? { max_accounts: body.max_accounts, disk_mb: body.disk_mb, bandwidth_mb: body.bandwidth_mb, overselling: body.overselling, allowed_packages: body.allowed_packages };
    return applyUpdate(req, target, { limits, force: body.force }, 'users.reseller.limits');
  });

  app.put('/admin/resellers/:id/permissions', async (req) => {
    const target = loadReseller(req);
    const body = parseWith(z.object({ permissions: z.array(z.string().max(80)).max(200) }), req);
    return applyUpdate(req, target, { permissions: body.permissions }, 'users.reseller.permissions');
  });

  async function applyUpdate(req: FastifyRequest, target: UserRow, body: any, action: string) {
    const data: Record<string, any> = {};
    if (body.email !== undefined) {
      assertIdentity(req, { email: body.email, excludeId: target.id });
      data.email = body.email;
    }
    for (const k of ['name', 'phone', 'company', 'address', 'locale', 'notes'] as const) if (body[k] !== undefined) data[k] = body[k];
    if (body.permissions !== undefined) data.permissions = validatePermissions(req, body.permissions);
    if (body.limits !== undefined) {
      const limits = normalizeLimits(req, body.limits, limitsOf(target));
      assertLimitsFit(req, target, limits, truthy(body.force));
      data.limits = limits;
    }
    update('users', target.id, data);
    const fresh = getUser(target.id)!;
    const warnings: string[] = [];
    await syncRegistry(warnings, fresh);
    audit(req, action, { target: fresh.username, details: { fields: Object.keys(data), ...(data.limits ? { limits: data.limits } : {}), ...(data.permissions ? { permissions: data.permissions.length } : {}) } });
    return { ...detail(fresh), warnings };
  }

  app.post('/admin/resellers/:id/suspend', async (req) => {
    const target = loadReseller(req);
    const body = parseWith(z.object({ reason: zOptText(500), suspend_accounts: zBool.optional(), notify_user: zBool.optional() }), req);
    const reason = body.reason || 'Reseller ditangguhkan oleh administrator.';
    const r = await suspendUser(req, target, { reason, cascade: truthy(body.suspend_accounts) ? 'managed' : 'none', notifyUser: body.notify_user === undefined ? true : truthy(body.notify_user) });
    await syncRegistry(r.warnings, r.user);
    audit(req, 'users.reseller.suspend', { target: target.username, details: { reason, suspended_accounts: r.suspended_accounts } });
    return { ...detail(r.user), suspended_accounts: r.suspended_accounts, warnings: r.warnings };
  });

  app.post('/admin/resellers/:id/unsuspend', async (req) => {
    const target = loadReseller(req);
    const body = parseWith(z.object({ unsuspend_accounts: zBool.optional(), notify_user: zBool.optional() }), req);
    const r = await unsuspendUser(req, target, {
      restoreAccounts: body.unsuspend_accounts === undefined ? true : truthy(body.unsuspend_accounts),
      notifyUser: body.notify_user === undefined ? true : truthy(body.notify_user),
    });
    await syncRegistry(r.warnings, r.user);
    audit(req, 'users.reseller.unsuspend', { target: target.username, details: { unsuspended_accounts: r.unsuspended_accounts } });
    return { ...detail(r.user), unsuspended_accounts: r.unsuspended_accounts, warnings: r.warnings };
  });

  app.post('/admin/resellers/:id/password', async (req) => handlePasswordChange(req, loadReseller(req), 'users.reseller.password'));

  app.get('/admin/resellers/:id/delete-preview', async (req) => deletePreview(loadReseller(req)));

  app.delete('/admin/resellers/:id', async (req, reply) => {
    const actor = requireRole(req, 'super_admin');
    const target = loadReseller(req);
    const body = parse(
      z.object({ mode: z.enum(['move', 'terminate']), target_reseller_id: zId.nullish(), confirm: z.string().max(100).default('') }),
      bodyAndQuery(req),
      req,
    );
    if (body.confirm.trim() !== target.username) fieldError(req, 'confirm', msg(`Ketik "${target.username}" untuk mengonfirmasi.`, `Type "${target.username}" to confirm.`));

    if (body.mode === 'terminate') {
      // terminating many accounts (userdel, every module's cleanup) can take minutes: run it as a job
      const accounts = Number(scalar('SELECT COUNT(*) FROM accounts WHERE reseller_id = ? OR owner_id = ?', target.id, target.id) ?? 0);
      const id = enqueue('users.reseller.terminate', { resellerId: target.id, by: actor.username } satisfies ResellerTerminatePayload, {
        title: `Hapus reseller ${target.username} beserta ${accounts} akun`,
        userId: actor.id,
      });
      audit(req, 'users.reseller.delete_queued', { target: target.username, details: { id: target.id, job: id, accounts } });
      reply.code(202);
      return { ok: true, mode: 'terminate', accounts, job: { id, type: 'users.reseller.terminate', status: 'queued' } };
    }

    let newParent: UserRow | undefined;
    if (body.target_reseller_id) {
      newParent = getUser(body.target_reseller_id);
      if (!newParent || newParent.role !== 'admin' || newParent.status !== 'active' || newParent.id === target.id) {
        fieldError(req, 'target_reseller_id', msg('Reseller tujuan tidak valid atau tidak aktif.', 'The destination reseller is invalid or not active.'));
      }
    }
    // accounts.owner_id cascades on delete: hosting accounts the reseller owns himself would vanish from the DB
    // while their Linux user, files and services stay behind
    const owned = Number(scalar('SELECT COUNT(*) FROM accounts WHERE owner_id = ?', target.id) ?? 0);
    if (owned > 0) {
      throw httpError.conflict(
        msg(
          `Reseller ini memiliki ${owned} akun hosting atas namanya sendiri. Pindahkan pemilik akun tersebut atau pilih mode "terminasi".`,
          `This reseller owns ${owned} hosting account(s) himself. Change their owner first or use the "terminate" mode.`,
        ),
        { owned_accounts: owned },
      );
    }
    const warnings: string[] = emitWarnings(await emit('user.deleting', { user: target }));
    const parentId = newParent?.id ?? null;
    const summary = tx(() => {
      const moved_customers = Number(run("UPDATE users SET parent_id = ? WHERE role = 'customer' AND parent_id = ?", parentId, target.id).changes);
      const moved_accounts = Number(run('UPDATE accounts SET reseller_id = ? WHERE reseller_id = ?', parentId, target.id).changes);
      run('UPDATE packages SET owner_id = ? WHERE owner_id = ?', parentId, target.id);
      run('DELETE FROM users WHERE id = ?', target.id);
      return { moved_accounts, moved_customers, terminated_accounts: 0, deleted_customers: 0 };
    });
    try {
      await removeResellerRegistry(target.username);
    } catch (e) {
      warnings.push(`registry: ${(e as Error).message}`);
    }
    if (newParent) {
      const fresh = getUser(newParent.id)!;
      await syncRegistry(warnings, fresh);
      const over = resellerUsage(fresh).over_limit;
      if (over.accounts || over.disk || over.bandwidth) {
        warnings.push(tr(req, msg(`${fresh.name || fresh.username} sekarang melebihi batas resellernya. Periksa batasnya.`, `${fresh.name || fresh.username} is now above his reseller limits. Review them.`)));
      }
    }
    audit(req, 'users.reseller.delete', { target: target.username, details: { id: target.id, mode: body.mode, to: newParent?.username ?? 'super_admin', ...summary } });
    return { ok: true, mode: body.mode, ...summary, warnings };
  });
}


// ---------------------------------------------------------------------------------------------- terminate job
export interface ResellerTerminatePayload {
  resellerId: number;
  by: string;
}

/** Job `users.reseller.terminate`: terminate every account the reseller manages or owns, then remove him. One failure aborts. */
export async function resellerTerminateJob(ctx: JobContext<ResellerTerminatePayload>) {
  const target = getUser(ctx.payload.resellerId);
  if (!target || target.role !== 'admin') {
    ctx.log('Reseller sudah tidak ada, tidak ada yang perlu dihapus.');
    return { ok: true, already_deleted: true };
  }
  const warnings: string[] = [];
  const summary = { moved_accounts: 0, moved_customers: 0, terminated_accounts: 0, deleted_customers: 0 };
  const accounts = all<AccountRow>('SELECT * FROM accounts WHERE reseller_id = ? OR owner_id = ? ORDER BY id', target.id, target.id);
  const failed: string[] = [];
  for (const [i, a] of accounts.entries()) {
    ctx.progress(Math.round((i / Math.max(1, accounts.length)) * 90), `Menghapus akun ${a.username} (${i + 1}/${accounts.length})`);
    const fresh = getAccount(a.id);
    if (!fresh) continue;
    try {
      warnings.push(...emitWarnings(await terminateAccount(fresh)));
      summary.terminated_accounts++;
      ctx.log(`Akun ${a.username} dihapus.`);
    } catch (e) {
      failed.push(`${a.username}: ${(e as Error).message}`);
      ctx.log(`Akun ${a.username} gagal dihapus: ${(e as Error).message}`);
    }
  }
  if (failed.length) {
    auditSystem('users.reseller.delete_failed', { target: target.username, details: { by: ctx.payload.by, failed, ...summary } });
    throw new Error(`Sebagian akun gagal dihapus, reseller tidak dihapus / Some accounts could not be terminated, the reseller was not deleted: ${failed.join('; ')}`);
  }
  ctx.progress(92, 'Merapikan pelanggan dan paket');
  for (const c of all<UserRow>("SELECT * FROM users WHERE role = 'customer' AND parent_id = ?", target.id)) {
    if (Number(scalar('SELECT COUNT(*) FROM accounts WHERE owner_id = ?', c.id) ?? 0) > 0) {
      update('users', c.id, { parent_id: null });
      summary.moved_customers++;
      continue;
    }
    warnings.push(...emitWarnings(await emit('user.deleting', { user: c })));
    run('DELETE FROM users WHERE id = ?', c.id);
    summary.deleted_customers++;
  }
  warnings.push(...emitWarnings(await emit('user.deleting', { user: target })));
  tx(() => {
    // packages still used by someone else become global, the rest disappear with the reseller (FK cascade)
    run('UPDATE packages SET owner_id = NULL WHERE owner_id = ? AND id IN (SELECT package_id FROM accounts WHERE package_id IS NOT NULL)', target.id);
    run('DELETE FROM users WHERE id = ?', target.id);
  });
  try {
    await removeResellerRegistry(target.username);
  } catch (e) {
    warnings.push(`registry: ${(e as Error).message}`);
  }
  auditSystem('users.reseller.delete', { target: target.username, details: { id: target.id, mode: 'terminate', by: ctx.payload.by, ...summary } });
  ctx.progress(100, 'Selesai');
  return { ok: true, mode: 'terminate', ...summary, warnings };
}
