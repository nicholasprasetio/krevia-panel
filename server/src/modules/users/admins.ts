/** /api/admin/admins — super administrators (super admin only). */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { requireRole } from '../../core/auth.ts';
import { emit } from '../../core/events.ts';
import { httpError, likeTerm, listQuery, parse, sortColumn } from '../../core/http.ts';
import { all, paginate, run, scalar, update } from '../../core/db.ts';
import type { UserRow } from '../../core/types.ts';
import {
  activeSessions, activeSuperAdmins, assertIdentity, emitWarnings, fieldError, getUser, handlePasswordChange, insertUser, msg, parseWith,
  publicUserRow, recentActivity, recentLogins, resolvePassword, suspendUser, unsuspendUser, welcome,
  zBool, zEmail, zLocale, zLoginUsername, zOptText, zPassword, zPersonName, zPhone, zWelcome,
} from './common.ts';

const SORT = { name: 'u.name', username: 'u.username', email: 'u.email', created_at: 'u.created_at', last_login_at: 'u.last_login_at', status: 'u.status' };

function listItem(u: UserRow, selfId: number) {
  return {
    id: u.id, username: u.username, name: u.name, email: u.email, phone: u.phone, company: u.company, status: u.status,
    totp_enabled: !!u.totp_enabled, last_login_at: u.last_login_at, last_login_ip: u.last_login_ip, created_at: u.created_at, is_self: u.id === selfId,
  };
}

function loadAdmin(req: any): { actor: ReturnType<typeof requireRole>; target: UserRow } {
  const actor = requireRole(req, 'super_admin');
  const target = getUser(Number(req.params.id));
  if (!target || target.role !== 'super_admin') throw httpError.notFound();
  return { actor, target };
}

export function registerAdmins(app: FastifyInstance) {
  app.get('/admin/admins', async (req) => {
    const actor = requireRole(req, 'super_admin');
    const q = listQuery(req);
    const where = ["u.role = 'super_admin'"];
    const params: (string | number)[] = [];
    if (q.search) {
      where.push("(u.username LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\')");
      const t = likeTerm(q.search);
      params.push(t, t, t);
    }
    if (q.status === 'active' || q.status === 'suspended') {
      where.push('u.status = ?');
      params.push(q.status);
    }
    const r = paginate<UserRow>(`SELECT u.* FROM users u WHERE ${where.join(' AND ')}`, params, {
      page: q.page, perPage: q.perPage, orderBy: `${sortColumn(q.sort, SORT, 'u.name')} ${q.order}, u.id`,
    });
    return { ...r, items: r.items.map((u) => listItem(u, actor.id)) };
  });

  app.post('/admin/admins', async (req, reply) => {
    const actor = requireRole(req, 'super_admin');
    const body = parseWith(
      z.object({
        name: zPersonName, username: zLoginUsername, email: zEmail, password: zPassword.optional(), generate_password: zBool.optional(),
        phone: zPhone, company: zOptText(120), locale: zLocale.optional(), notes: zOptText(2000), welcome_email: zWelcome.optional(),
      }),
      req,
    );
    assertIdentity(req, { username: body.username, email: body.email });
    const { password, generated } = resolvePassword(req, body);
    const { user, warnings } = await insertUser({
      role: 'super_admin', username: body.username, email: body.email, name: body.name, password, parentId: null,
      phone: body.phone, company: body.company, locale: body.locale, notes: body.notes,
    });
    await welcome(req, user, password, body.welcome_email ?? (generated ? 'credentials' : 'none'), warnings);
    audit(req, 'users.admin.create', { target: user.username, details: { id: user.id } });
    reply.code(201);
    return { ...publicUserRow(user), ...(generated ? { generated_password: password } : {}), warnings };
  });

  app.get('/admin/admins/:id', async (req) => {
    const { target } = loadAdmin(req);
    return { ...publicUserRow(target), active_sessions: activeSessions(target.id), recent_activity: recentActivity(target), recent_logins: recentLogins(target) };
  });

  app.patch('/admin/admins/:id', async (req) => {
    const { target } = loadAdmin(req);
    const body = parseWith(
      z.object({ name: zPersonName.optional(), email: zEmail.optional(), phone: zPhone, company: zOptText(120), locale: zLocale.optional(), notes: zOptText(2000) }),
      req,
    );
    if (body.email !== undefined) assertIdentity(req, { email: body.email, excludeId: target.id });
    update('users', target.id, { name: body.name, email: body.email, phone: body.phone, company: body.company, locale: body.locale, notes: body.notes });
    const fresh = getUser(target.id)!;
    audit(req, 'users.admin.update', { target: fresh.username, details: { fields: Object.keys(body).filter((k) => (body as any)[k] !== undefined) } });
    return publicUserRow(fresh);
  });

  app.post('/admin/admins/:id/suspend', async (req) => {
    const { actor, target } = loadAdmin(req);
    const body = parseWith(z.object({ reason: zOptText(500) }), req);
    if (target.id === actor.id) throw httpError.badRequest(msg('Anda tidak dapat menangguhkan akun Anda sendiri.', 'You cannot suspend your own account.'));
    if (target.status === 'active' && activeSuperAdmins(target.id) < 1) {
      throw httpError.badRequest(msg('Tidak bisa menangguhkan super admin aktif terakhir.', 'You cannot suspend the last active super admin.'));
    }
    const r = await suspendUser(req, target, { reason: body.reason || 'Ditangguhkan oleh administrator.', cascade: 'none', notifyUser: false });
    audit(req, 'users.admin.suspend', { target: target.username, details: { reason: body.reason ?? null } });
    return { ...publicUserRow(r.user), warnings: r.warnings };
  });

  app.post('/admin/admins/:id/unsuspend', async (req) => {
    const { target } = loadAdmin(req);
    const r = await unsuspendUser(req, target, { restoreAccounts: false, notifyUser: false });
    audit(req, 'users.admin.unsuspend', { target: target.username });
    return { ...publicUserRow(r.user), warnings: r.warnings };
  });

  app.post('/admin/admins/:id/password', async (req) => {
    const { actor, target } = loadAdmin(req);
    if (target.id === actor.id) {
      throw httpError.badRequest(msg('Ganti kata sandi Anda sendiri melalui halaman Profil & Keamanan.', 'Change your own password from Profile & Security.'));
    }
    return handlePasswordChange(req, target, 'users.admin.password');
  });

  app.delete('/admin/admins/:id', async (req) => {
    const { actor, target } = loadAdmin(req);
    const body = parse(z.object({ confirm: z.string().max(100).default('') }), { ...((req.query as object) ?? {}), ...((req.body as object) ?? {}) }, req);
    const confirm = body.confirm.trim();
    if (target.id === actor.id) throw httpError.badRequest(msg('Anda tidak dapat menghapus akun Anda sendiri.', 'You cannot delete your own account.'));
    const supers = all<{ id: number }>("SELECT id FROM users WHERE role = 'super_admin'").length;
    if (supers <= 1 || activeSuperAdmins(target.id) < 1) {
      throw httpError.badRequest(msg('Tidak bisa menghapus super admin terakhir.', 'You cannot delete the last super admin.'));
    }
    // accounts.owner_id cascades on delete: never let hosting accounts vanish from the DB while their Linux user, files and services stay behind
    const owned = Number(scalar('SELECT COUNT(*) FROM accounts WHERE owner_id = ?', target.id) ?? 0);
    if (owned > 0) {
      throw httpError.conflict(
        msg(`Super admin ini masih memiliki ${owned} akun hosting. Pindahkan atau hapus akun tersebut terlebih dahulu.`, `This super admin still owns ${owned} hosting account(s). Move or terminate them first.`),
        { accounts: owned },
      );
    }
    if (confirm !== target.username) fieldError(req, 'confirm', msg(`Ketik "${target.username}" untuk mengonfirmasi.`, `Type "${target.username}" to confirm.`));
    const warnings = emitWarnings(await emit('user.deleting', { user: target }));
    run('DELETE FROM users WHERE id = ?', target.id);
    audit(req, 'users.admin.delete', { target: target.username, details: { id: target.id, email: target.email } });
    return { ok: true, warnings };
  });
}

