/** /api/admin/customers — hosting customers. Super admin: all. Admin (reseller): own customers, permission `customers.manage`. */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { hasPerm, requirePerm } from '../../core/auth.ts';
import { all, paginate, run, scalar, tx, update } from '../../core/db.ts';
import { emit } from '../../core/events.ts';
import { httpError, likeTerm, listQuery, parse, sortColumn } from '../../core/http.ts';
import { getAccount, terminateAccount } from '../../core/provision.ts';
import type { AccountRow, SessionUser, UserRow } from '../../core/types.ts';
import {
  activeSessions, assertIdentity, emitWarnings, fieldError, getUser, handlePasswordChange, insertUser, msg, parentOf, parseWith, publicUserRow,
  assertMayTakeOverCustomer, recentActivity, recentLogins, resolvePassword, suspendUser, syncRegistry, truthy, unsuspendUser, welcome,
  zBool, zEmail, zId, zLocale, zLoginUsername, zOptText, zPassword, zPersonName, zPhone, zWelcome,
} from './common.ts';

const SORT = {
  name: 'u.name', username: 'u.username', email: 'u.email', company: 'u.company', created_at: 'u.created_at', last_login_at: 'u.last_login_at',
  status: 'u.status', accounts: 'accounts_count', reseller: 'reseller_name',
};

type ListRow = UserRow & { reseller_username: string | null; reseller_name: string | null; accounts_count: number; accounts_active: number };

function listItem(u: ListRow) {
  return {
    id: u.id, username: u.username, name: u.name, email: u.email, phone: u.phone, company: u.company, status: u.status, locale: u.locale,
    reseller: u.parent_id ? { id: u.parent_id, username: u.reseller_username, name: u.reseller_name } : null,
    accounts_count: Number(u.accounts_count), accounts_active: Number(u.accounts_active),
    totp_enabled: !!u.totp_enabled, last_login_at: u.last_login_at, created_at: u.created_at,
  };
}

/** The staff member allowed on /admin/customers (super admin, or an admin holding `customers.manage`). */
function staff(req: FastifyRequest): SessionUser {
  return requirePerm(req, 'customers.manage');
}

function loadCustomer(req: FastifyRequest, actor: SessionUser): UserRow {
  const u = getUser(Number((req.params as any).id));
  if (!u || u.role !== 'customer' || (actor.role === 'admin' && u.parent_id !== actor.id)) throw httpError.notFound();
  return u;
}

/** Hosting accounts of the customer that `actor` may see. */
function accountsOf(u: UserRow, actor: SessionUser) {
  const rows = all<AccountRow & { package_name: string | null }>(
    `SELECT a.*, p.name AS package_name FROM accounts a LEFT JOIN packages p ON p.id = a.package_id
     WHERE a.owner_id = ? ${actor.role === 'admin' ? 'AND a.reseller_id = ?' : ''} ORDER BY a.id`,
    ...(actor.role === 'admin' ? [u.id, actor.id] : [u.id]),
  );
  return rows.map((a) => ({
    id: a.id, username: a.username, primary_domain: a.primary_domain, status: a.status, suspend_reason: a.suspend_reason,
    package: a.package_id ? { id: a.package_id, name: a.package_name } : null,
    disk_used_mb: a.disk_used_mb, bandwidth_used_mb: a.bandwidth_used_mb, next_due_date: a.next_due_date, created_at: a.created_at,
  }));
}

function detail(u: UserRow, actor: SessionUser) {
  return {
    ...publicUserRow(u),
    reseller: parentOf(u),
    accounts: accountsOf(u, actor),
    contacts_count: Number(scalar('SELECT COUNT(*) FROM user_contacts WHERE user_id = ?', u.id) ?? 0),
    notes_count: Number(scalar('SELECT COUNT(*) FROM user_notes WHERE user_id = ?', u.id) ?? 0),
    active_sessions: activeSessions(u.id),
    recent_activity: recentActivity(u, 20, actor.role === 'admin' ? { resellerId: actor.id } : {}),
    recent_logins: recentLogins(u),
    can: {
      impersonate: hasPerm(actor, 'accounts.impersonate'),
      change_reseller: actor.role === 'super_admin',
      suspend_accounts: hasPerm(actor, 'accounts.suspend'),
      terminate_accounts: hasPerm(actor, 'accounts.terminate'),
    },
  };
}

function resellerOrFail(req: FastifyRequest, id: number | null | undefined): UserRow | null {
  if (id === null || id === undefined) return null;
  const r = getUser(id);
  if (!r || r.role !== 'admin' || r.status !== 'active') fieldError(req, 'reseller_id', msg('Reseller tidak ditemukan atau tidak aktif.', 'The reseller was not found or is not active.'));
  return r;
}

export function registerCustomers(app: FastifyInstance) {
  app.get('/admin/customers', async (req) => {
    const actor = staff(req);
    const q = listQuery(req);
    const qs = parse(
      z.object({ reseller_id: z.union([z.literal('none'), z.coerce.number().int().positive()]).optional(), has_accounts: z.enum(['yes', 'no', '']).optional() }),
      { reseller_id: (req.query as any)?.reseller_id || undefined, has_accounts: (req.query as any)?.has_accounts },
      req,
    );
    const where = ["u.role = 'customer'"];
    const params: (string | number)[] = [];
    if (actor.role === 'admin') {
      where.push('u.parent_id = ?');
      params.push(actor.id);
    } else if (qs.reseller_id === 'none') {
      where.push('u.parent_id IS NULL');
    } else if (typeof qs.reseller_id === 'number') {
      where.push('u.parent_id = ?');
      params.push(Number(qs.reseller_id));
    }
    if (q.search) {
      where.push("(u.username LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\' OR u.company LIKE ? ESCAPE '\\' OR u.phone LIKE ? ESCAPE '\\')");
      const t = likeTerm(q.search);
      params.push(t, t, t, t, t);
    }
    if (q.status === 'active' || q.status === 'suspended') {
      where.push('u.status = ?');
      params.push(q.status);
    }
    if (qs.has_accounts === 'yes') where.push('EXISTS (SELECT 1 FROM accounts a WHERE a.owner_id = u.id)');
    if (qs.has_accounts === 'no') where.push('NOT EXISTS (SELECT 1 FROM accounts a WHERE a.owner_id = u.id)');
    const r = paginate<ListRow>(
      `SELECT u.*, p.username AS reseller_username, p.name AS reseller_name,
              (SELECT COUNT(*) FROM accounts a WHERE a.owner_id = u.id) AS accounts_count,
              (SELECT COUNT(*) FROM accounts a WHERE a.owner_id = u.id AND a.status = 'active') AS accounts_active
       FROM users u LEFT JOIN users p ON p.id = u.parent_id WHERE ${where.join(' AND ')}`,
      params,
      { page: q.page, perPage: q.perPage, orderBy: `${sortColumn(q.sort, SORT, 'u.name')} ${q.order}, u.id` },
    );
    const totals = {
      all: Number(scalar(`SELECT COUNT(*) FROM users u WHERE u.role = 'customer' ${actor.role === 'admin' ? 'AND u.parent_id = ?' : ''}`, ...(actor.role === 'admin' ? [actor.id] : [])) ?? 0),
      suspended: Number(scalar(`SELECT COUNT(*) FROM users u WHERE u.role = 'customer' AND u.status = 'suspended' ${actor.role === 'admin' ? 'AND u.parent_id = ?' : ''}`, ...(actor.role === 'admin' ? [actor.id] : [])) ?? 0),
    };
    return { ...r, items: r.items.map(listItem), totals };
  });

  app.get('/admin/customers/meta', async (req) => {
    const actor = staff(req);
    return {
      can_assign_reseller: actor.role === 'super_admin',
      resellers: actor.role === 'super_admin'
        ? all<UserRow>("SELECT * FROM users WHERE role = 'admin' AND status = 'active' ORDER BY name, username").map((r) => ({ id: r.id, username: r.username, name: r.name, company: r.company }))
        : [],
      locales: ['id', 'en'],
      welcome_modes: ['none', 'credentials', 'reset_link'],
    };
  });

  app.post('/admin/customers', async (req, reply) => {
    const actor = staff(req);
    const body = parseWith(
      z.object({
        name: zPersonName, username: zLoginUsername, email: zEmail, password: zPassword.optional(), generate_password: zBool.optional(),
        phone: zPhone, company: zOptText(120), address: zOptText(300), locale: zLocale.optional(), notes: zOptText(2000),
        reseller_id: zId.nullish(), welcome_email: zWelcome.optional(),
      }),
      req,
    );
    let parentId: number | null;
    if (actor.role === 'admin') {
      if (body.reseller_id && body.reseller_id !== actor.id) throw httpError.forbidden();
      parentId = actor.id;
    } else {
      parentId = resellerOrFail(req, body.reseller_id)?.id ?? null;
    }
    assertIdentity(req, { username: body.username, email: body.email });
    const { password, generated } = resolvePassword(req, body);
    const { user, warnings } = await insertUser({
      role: 'customer', username: body.username, email: body.email, name: body.name, password, parentId, phone: body.phone, company: body.company,
      address: body.address, locale: body.locale, notes: body.notes,
    });
    await welcome(req, user, password, body.welcome_email ?? (generated ? 'credentials' : 'none'), warnings);
    audit(req, 'users.customer.create', { target: user.username, details: { id: user.id, reseller_id: parentId } });
    reply.code(201);
    return { ...detail(user, actor), ...(generated ? { generated_password: password } : {}), warnings };
  });

  app.get('/admin/customers/:id', async (req) => {
    const actor = staff(req);
    return detail(loadCustomer(req, actor), actor);
  });

  app.patch('/admin/customers/:id', async (req) => {
    const actor = staff(req);
    const target = loadCustomer(req, actor);
    const body = parseWith(
      z.object({
        name: zPersonName.optional(), email: zEmail.optional(), phone: zPhone, company: zOptText(120), address: zOptText(300), locale: zLocale.optional(),
        notes: zOptText(2000), reseller_id: zId.nullish(), move_accounts: zBool.optional(),
      }),
      req,
    );
    const data: Record<string, any> = {};
    if (body.email !== undefined && body.email.toLowerCase() !== target.email.toLowerCase()) {
      assertMayTakeOverCustomer(req, target);
    }
    if (body.email !== undefined) {
      assertIdentity(req, { email: body.email, excludeId: target.id });
      data.email = body.email;
    }
    for (const k of ['name', 'phone', 'company', 'address', 'locale', 'notes'] as const) if (body[k] !== undefined) data[k] = body[k];
    let moveAccountsTo: number | null | undefined;
    const touchedResellers = new Set<number>();
    if (body.reseller_id !== undefined && (body.reseller_id ?? null) !== target.parent_id) {
      if (actor.role !== 'super_admin') throw httpError.forbidden(msg('Hanya super admin yang dapat memindahkan pelanggan ke reseller lain.', 'Only the super admin can move customers to another reseller.'));
      const next = resellerOrFail(req, body.reseller_id);
      data.parent_id = next?.id ?? null;
      if (body.move_accounts === undefined || truthy(body.move_accounts)) moveAccountsTo = next?.id ?? null;
      if (target.parent_id) touchedResellers.add(target.parent_id);
      if (next) touchedResellers.add(next.id);
    }
    const movedAccounts = tx(() => {
      let moved = 0;
      if (moveAccountsTo !== undefined) {
        for (const a of all<{ reseller_id: number | null }>('SELECT reseller_id FROM accounts WHERE owner_id = ?', target.id)) if (a.reseller_id) touchedResellers.add(a.reseller_id);
        moved = Number(run('UPDATE accounts SET reseller_id = ? WHERE owner_id = ?', moveAccountsTo, target.id).changes);
      }
      update('users', target.id, data);
      return moved;
    });
    const warnings: string[] = [];
    for (const rid of touchedResellers) {
      const r = getUser(rid);
      if (r?.role === 'admin') await syncRegistry(warnings, r);
    }
    const fresh = getUser(target.id)!;
    audit(req, 'users.customer.update', { target: fresh.username, details: { fields: Object.keys(data), moved_accounts: movedAccounts } });
    return { ...detail(fresh, actor), moved_accounts: movedAccounts, warnings };
  });

  app.post('/admin/customers/:id/suspend', async (req) => {
    const actor = staff(req);
    const target = loadCustomer(req, actor);
    const body = parseWith(z.object({ reason: zOptText(500), suspend_accounts: zBool.optional(), notify_user: zBool.optional() }), req);
    const cascade = truthy(body.suspend_accounts);
    if (cascade && !hasPerm(actor, 'accounts.suspend')) throw httpError.forbidden();
    const reason = body.reason || 'Akun pemilik ditangguhkan oleh administrator.';
    const r = await suspendUser(req, target, {
      reason, cascade: cascade ? 'owned' : 'none', notifyUser: body.notify_user === undefined ? true : truthy(body.notify_user),
      // a reseller only cascades to the accounts he manages
      resellerId: actor.role === 'admin' ? actor.id : undefined,
    });
    audit(req, 'users.customer.suspend', { target: target.username, details: { reason, suspended_accounts: r.suspended_accounts } });
    return { ...detail(r.user, actor), suspended_accounts: r.suspended_accounts, warnings: r.warnings };
  });

  app.post('/admin/customers/:id/unsuspend', async (req) => {
    const actor = staff(req);
    const target = loadCustomer(req, actor);
    const body = parseWith(z.object({ unsuspend_accounts: zBool.optional(), notify_user: zBool.optional() }), req);
    const restore = body.unsuspend_accounts === undefined ? true : truthy(body.unsuspend_accounts);
    if (restore && !hasPerm(actor, 'accounts.suspend')) throw httpError.forbidden();
    const r = await unsuspendUser(req, target, {
      restoreAccounts: restore, notifyUser: body.notify_user === undefined ? true : truthy(body.notify_user),
      resellerId: actor.role === 'admin' ? actor.id : undefined,
    });
    audit(req, 'users.customer.unsuspend', { target: target.username, details: { unsuspended_accounts: r.unsuspended_accounts } });
    return { ...detail(r.user, actor), unsuspended_accounts: r.unsuspended_accounts, warnings: r.warnings };
  });

  app.post('/admin/customers/:id/password', async (req) => {
    const actor = staff(req);
    return handlePasswordChange(req, loadCustomer(req, actor), 'users.customer.password');
  });

  app.delete('/admin/customers/:id', async (req) => {
    const actor = staff(req);
    const target = loadCustomer(req, actor);
    const body = parse(
      z.object({ terminate_accounts: zBool.optional(), confirm: z.string().default('') }),
      { ...((req.query as object) ?? {}), ...((req.body as object) ?? {}) },
      req,
    );
    const accounts = all<AccountRow>('SELECT * FROM accounts WHERE owner_id = ? ORDER BY id', target.id);
    const terminate = truthy(body.terminate_accounts);
    if (accounts.length && !terminate) {
      throw httpError.conflict(
        msg(
          `Pelanggan ini masih memiliki ${accounts.length} akun hosting. Hapus/terminasi akun terlebih dahulu, atau pilih "terminasi akun sekaligus".`,
          `This customer still has ${accounts.length} hosting account(s). Terminate them first, or choose "terminate accounts too".`,
        ),
        { accounts: accounts.length },
      );
    }
    if (accounts.length) {
      if (!hasPerm(actor, 'accounts.terminate')) throw httpError.forbidden();
      if (actor.role === 'admin' && accounts.some((a) => a.reseller_id !== actor.id)) {
        throw httpError.conflict(msg('Pelanggan ini memiliki akun di luar kewenangan Anda, sehingga tidak dapat dihapus.', 'This customer owns accounts outside your control and cannot be deleted.'));
      }
    }
    if (terminate && body.confirm.trim() !== target.username) {
      fieldError(req, 'confirm', msg(`Ketik "${target.username}" untuk mengonfirmasi. Semua file, email, database dan DNS akun akan dihapus permanen.`, `Type "${target.username}" to confirm. All files, email, databases and DNS of the accounts will be deleted permanently.`));
    }
    const warnings: string[] = [];
    let terminated = 0;
    for (const a of accounts) {
      const fresh = getAccount(a.id);
      if (!fresh) continue;
      try {
        warnings.push(...emitWarnings(await terminateAccount(fresh)));
        terminated++;
      } catch (e) {
        audit(req, 'users.customer.delete_failed', { target: target.username, details: { account: a.username, error: (e as Error).message } });
        throw httpError.server(msg(`Akun ${a.username} gagal dihapus, pelanggan tidak dihapus: ${(e as Error).message}`, `Account ${a.username} could not be terminated, the customer was not deleted: ${(e as Error).message}`));
      }
    }
    // only announce the deletion once nothing can abort it any more
    warnings.push(...emitWarnings(await emit('user.deleting', { user: target })));
    run('DELETE FROM users WHERE id = ?', target.id);
    audit(req, 'users.customer.delete', { target: target.username, details: { id: target.id, email: target.email, terminated_accounts: terminated } });
    return { ok: true, terminated_accounts: terminated, warnings };
  });
}

