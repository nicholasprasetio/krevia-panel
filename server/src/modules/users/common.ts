/**
 * Shared helpers of the `users` module: messages, validation schemas, identity checks, password flows,
 * suspend/unsuspend cascades, reseller usage and the reseller registry file.
 */
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { hasPerm, hashPassword, panelBaseUrl, publicUser, requireUser, revokeCredentials } from '../../core/auth.ts';
import { all, get, insert, json, run, scalar, tx, update } from '../../core/db.ts';
import { emit, type EmitError } from '../../core/events.ts';
import { listAdminPermissions } from '../../core/features.ts';
import { httpError, localeOf, parse, pickMsg, type Msg } from '../../core/http.ts';
import { escapeHtml, mailLayout, notify, sendMail } from '../../core/notify.ts';
import { getAccount, suspendAccount, unsuspendAccount } from '../../core/provision.ts';
import { getSetting } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow, ResellerLimits, UserRow } from '../../core/types.ts';
import { addHours, randomPassword, randomToken, sha256, sqlDate } from '../../core/util.ts';
import { RESERVED_USERNAMES, zEmail, zLimit, zLoginUsername, zPassword, zBool, zId } from '../../core/validators.ts';

export const msg = (id: string, en: string): Msg => ({ id, en });
export const tr = (req: FastifyRequest, m: Msg) => pickMsg(m, localeOf(req));

/** Throw a 400 with a message on one form field. */
export function fieldError(req: FastifyRequest, field: string, m: Msg): never {
  throw httpError.badRequest(m, { fields: { [field]: tr(req, m) } });
}

export const truthy = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';

// ---------------------------------------------------------------------------------------------- zod
/** Optional trimmed text: '' / null become null, undefined stays undefined (= "do not touch"). */
export const zOptText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v === undefined ? undefined : v === null || v === '' ? null : v));

export const zPersonName = z.string().trim().min(2, { message: 'Nama minimal 2 karakter. / Name needs at least 2 characters.' }).max(100);
export const zPhone = z
  .string()
  .trim()
  .max(24)
  .regex(/^(\+?[0-9][0-9 ()\-.]{4,22})?$/, { message: 'Nomor telepon tidak valid. / Invalid phone number.' })
  .nullish()
  .transform((v) => (v === undefined ? undefined : v === null || v === '' ? null : v));
export const zLocale = z.enum(['id', 'en']);

export const zLimitsInput = z.object({
  max_accounts: zLimit.optional(),
  disk_mb: zLimit.optional(),
  bandwidth_mb: zLimit.optional(),
  overselling: zBool.optional(),
  allowed_packages: z.array(zId).max(500).optional(),
});

export const zWelcome = z.enum(['none', 'credentials', 'reset_link']);

export { zBool, zEmail, zId, zLoginUsername, zPassword };

// ---------------------------------------------------------------------------------------------- rows
export const getUser = (id: number | null | undefined): UserRow | undefined =>
  id ? get<UserRow>('SELECT * FROM users WHERE id = ?', id) : undefined;

export const isSuspended = (u: Pick<UserRow, 'status'>) => u.status === 'suspended';

export function activeSuperAdmins(excludeId = 0): number {
  return Number(scalar("SELECT COUNT(*) FROM users WHERE role = 'super_admin' AND status = 'active' AND id != ?", excludeId) ?? 0);
}

/** Username/email uniqueness (case-insensitive) + reserved names. */
export function assertIdentity(req: FastifyRequest, ident: { username?: string; email?: string; excludeId?: number }) {
  const excludeId = ident.excludeId ?? 0;
  if (ident.username !== undefined) {
    if (RESERVED_USERNAMES.has(ident.username.toLowerCase())) {
      fieldError(req, 'username', msg('Nama pengguna ini dicadangkan oleh sistem. Pilih yang lain.', 'This username is reserved by the system. Pick another one.'));
    }
    if (get('SELECT id FROM users WHERE username = ? COLLATE NOCASE AND id != ?', ident.username, excludeId)) {
      throw httpError.conflict(msg(`Nama pengguna "${ident.username}" sudah dipakai.`, `The username "${ident.username}" is already taken.`), {
        fields: { username: tr(req, msg('Sudah dipakai.', 'Already taken.')) },
      });
    }
  }
  if (ident.email !== undefined && get('SELECT id FROM users WHERE lower(email) = lower(?) AND id != ?', ident.email, excludeId)) {
    throw httpError.conflict(msg(`Email ${ident.email} sudah terdaftar pada pengguna lain.`, `The email ${ident.email} is already used by another user.`), {
      fields: { email: tr(req, msg('Sudah terdaftar.', 'Already registered.')) },
    });
  }
}

/** Password given explicitly, or generated. `generated` is true when the caller must reveal it once. */
export function resolvePassword(req: FastifyRequest, body: { password?: string; generate_password?: unknown }): { password: string; generated: boolean } {
  if (body.password) return { password: body.password, generated: false };
  if (truthy(body.generate_password)) return { password: randomPassword(16), generated: true };
  return fieldError(req, 'password', msg('Isi kata sandi atau pilih "buat otomatis".', 'Enter a password or choose "generate automatically".'));
}

// ---------------------------------------------------------------------------------------------- mail
/** Mail links come from the configured panel URL only (core/auth.ts panelBaseUrl): never from Origin/Host. */
const panelOrigin = (req: FastifyRequest): string => panelBaseUrl(req);

/** The core outbox keeps mail bodies; remove a secret from them once the mail has gone out. */
function scrubOutbox(mailId: number, secret: string) {
  const row = get<{ body_text: string; body_html: string | null }>('SELECT body_text, body_html FROM mail_outbox WHERE id = ?', mailId);
  if (!row) return;
  const hide = (s: string | null) => (s ? s.split(secret).join('********').split(escapeHtml(secret)).join('********') : s);
  run('UPDATE mail_outbox SET body_text = ?, body_html = ? WHERE id = ?', hide(row.body_text) ?? '', hide(row.body_html), mailId);
}

const roleLabel = (role: UserRow['role']) => (role === 'customer' ? 'pelanggan' : role === 'admin' ? 'reseller' : 'administrator');

/** One-hour password reset link (same table/flow as /api/auth/forgot). */
export function createResetLink(req: FastifyRequest, user: UserRow): string {
  const base = panelOrigin(req); // throws first when no panel URL is configured: no token is created for a link nobody may send
  const token = randomToken(32);
  run('DELETE FROM password_resets WHERE user_id = ?', user.id);
  insert('password_resets', { user_id: user.id, token_hash: sha256(token), expires_at: sqlDate(addHours(new Date(), 1)) });
  return `${base}/reset-password?token=${token}`;
}

export async function sendResetEmail(req: FastifyRequest, user: UserRow, opts: { welcome?: boolean } = {}): Promise<void> {
  const link = createResetLink(req, user);
  const b = getSetting('branding');
  const who = user.name || user.username;
  await sendMail({
    to: user.email,
    subject: opts.welcome ? `Selamat datang di ${b.panel_name}: atur kata sandi Anda` : `${b.panel_name}: atur ulang kata sandi`,
    text: `Halo ${who},\n\n${opts.welcome ? `Akun ${roleLabel(user.role)} Anda di ${b.panel_name} sudah dibuat. Nama pengguna: ${user.username}.\nKlik tautan berikut untuk membuat kata sandi (berlaku 1 jam):` : 'Administrator meminta Anda mengatur ulang kata sandi. Klik tautan berikut (berlaku 1 jam):'}\n${link}\n\nAbaikan email ini jika Anda tidak merasa memintanya.`,
    html: mailLayout(
      opts.welcome ? 'Selamat datang' : 'Atur ulang kata sandi',
      `<p>Halo ${escapeHtml(who)},</p><p>${opts.welcome ? `Akun ${roleLabel(user.role)} Anda di ${escapeHtml(String(b.panel_name))} sudah dibuat. Nama pengguna: <b>${escapeHtml(user.username)}</b>.` : 'Administrator meminta Anda mengatur ulang kata sandi.'} Klik tombol di bawah untuk ${opts.welcome ? 'membuat' : 'mengatur'} kata sandi. Tautan berlaku 1 jam.</p><p><a href="${escapeHtml(link)}" style="display:inline-block;background:#2f6bff;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Atur kata sandi</a></p>`,
    ),
  });
}

export async function sendCredentialsEmail(req: FastifyRequest, user: UserRow, password: string): Promise<void> {
  const b = getSetting('branding');
  const loginUrl = `${panelOrigin(req)}/login`;
  const who = user.name || user.username;
  const sent = await sendMail({
    to: user.email,
    subject: `Akun ${b.panel_name} Anda`,
    text: `Halo ${who},\n\nAkun ${roleLabel(user.role)} Anda di ${b.panel_name} sudah siap.\n\nMasuk: ${loginUrl}\nNama pengguna: ${user.username}\nKata sandi: ${password}\n\nDemi keamanan, segera ganti kata sandi setelah masuk.`,
    html: mailLayout(
      'Akun Anda sudah siap',
      `<p>Halo ${escapeHtml(who)},</p><p>Akun ${roleLabel(user.role)} Anda di ${escapeHtml(String(b.panel_name))} sudah siap.</p><p>Masuk: <a href="${escapeHtml(loginUrl)}">${escapeHtml(loginUrl)}</a><br>Nama pengguna: <b>${escapeHtml(user.username)}</b><br>Kata sandi: <code>${escapeHtml(password)}</code></p><p style="color:#5b6b7f;font-size:13px">Demi keamanan, segera ganti kata sandi setelah masuk.</p>`,
    ),
  });
  scrubOutbox(sent.id, password);
}

/** Mail failures never fail the API call; they become a warning. */
export async function safely(warnings: string[], req: FastifyRequest, what: Msg, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (e) {
    warnings.push(`${tr(req, what)}: ${(e as Error).message}`);
  }
}

export const emitWarnings = (errors: EmitError[]) => errors.map((e) => `${e.source}: ${e.message}`);

// ---------------------------------------------------------------------------------------------- create / password
export interface NewUserInput {
  role: UserRow['role'];
  username: string;
  email: string;
  name: string;
  password: string;
  parentId: number | null;
  phone?: string | null;
  company?: string | null;
  address?: string | null;
  locale?: 'id' | 'en';
  notes?: string | null;
  limits?: ResellerLimits;
  permissions?: string[];
}

export async function insertUser(input: NewUserInput): Promise<{ user: UserRow; warnings: string[] }> {
  const passwordHash = await hashPassword(input.password);
  const id = insert('users', {
    role: input.role,
    username: input.username,
    email: input.email,
    name: input.name,
    password_hash: passwordHash,
    password_changed_at: sqlDate(),
    parent_id: input.parentId,
    phone: input.phone ?? null,
    company: input.company ?? null,
    address: input.address ?? null,
    locale: input.locale ?? 'id',
    notes: input.notes ?? null,
    limits: input.limits ?? {},
    permissions: input.permissions ?? [],
  });
  const user = getUser(id)!;
  const warnings = emitWarnings(await emit('user.created', { user }));
  return { user, warnings };
}

/** Change a password and end every session and API token of the user. */
export async function applyPassword(user: UserRow, password: string): Promise<void> {
  const hash = await hashPassword(password);
  run(
    "UPDATE users SET password_hash = ?, password_changed_at = ?, failed_logins = 0, locked_until = NULL, updated_at = datetime('now') WHERE id = ?",
    hash, sqlDate(), user.id,
  );
  revokeCredentials(user.id); // sessions AND API tokens: a token stolen before the change must not survive it
  run('DELETE FROM password_resets WHERE user_id = ?', user.id);
  run("DELETE FROM auth_throttle WHERE key LIKE ?", `login:u${user.id}%`);
}

export const zPasswordBody = z.object({
  password: zPassword.optional(),
  generate_password: zBool.optional(),
  send_reset_link: zBool.optional(),
  send_email: zBool.optional(),
});

/** POST …/password for every user type. */
export async function handlePasswordChange(req: FastifyRequest, user: UserRow, auditAction: string) {
  const body = parseWith(zPasswordBody, req);
  const modes = [!!body.password, truthy(body.generate_password), truthy(body.send_reset_link)].filter(Boolean).length;
  if (modes !== 1) {
    fieldError(req, 'password', msg('Pilih salah satu: isi kata sandi baru, buat otomatis, atau kirim tautan atur ulang.', 'Choose one: enter a new password, generate one, or send a reset link.'));
  }
  const warnings: string[] = [];
  if (truthy(body.send_reset_link)) {
    await sendResetEmail(req, user);
    audit(req, auditAction, { target: user.username, details: { mode: 'reset_link' } });
    return { ok: true, reset_link_sent: true, warnings };
  }
  assertMayTakeOverCustomer(req, user);
  const { password, generated } = resolvePassword(req, body);
  await applyPassword(user, password);
  if (truthy(body.send_email)) await safely(warnings, req, msg('Email kata sandi gagal dikirim', 'Could not email the password'), () => sendCredentialsEmail(req, user, password));
  audit(req, auditAction, { target: user.username, details: { mode: generated ? 'generated' : 'set', emailed: truthy(body.send_email) } });
  return { ok: true, ...(generated ? { generated_password: password } : {}), warnings };
}

/** Validate the JSON body with zod through the shared 400 formatter. */
export function parseWith<S extends z.ZodType>(schema: S, req: FastifyRequest): z.infer<S> {
  return parse(schema, req.body ?? {}, req);
}

/** Deliver the "welcome" email chosen by the caller. */
export async function welcome(req: FastifyRequest, user: UserRow, password: string, mode: z.infer<typeof zWelcome>, warnings: string[]) {
  if (mode === 'credentials') await safely(warnings, req, msg('Email akun gagal dikirim', 'Could not email the account details'), () => sendCredentialsEmail(req, user, password));
  else if (mode === 'reset_link') await safely(warnings, req, msg('Email undangan gagal dikirim', 'Could not email the invitation'), () => sendResetEmail(req, user, { welcome: true }));
}

// ---------------------------------------------------------------------------------------------- serializers
export function publicUserRow(u: UserRow) {
  return {
    ...publicUser(u),
    password_changed_at: u.password_changed_at,
    locked: !!u.locked_until && u.locked_until > sqlDate(),
  };
}

export function activeSessions(userId: number): number {
  return Number(scalar('SELECT COUNT(*) FROM sessions WHERE user_id = ? AND expires_at > ?', userId, sqlDate()) ?? 0);
}

export function parentOf(u: Pick<UserRow, 'parent_id'>) {
  const p = getUser(u.parent_id);
  return p ? { id: p.id, username: p.username, name: p.name, role: p.role } : null;
}

/** Audit entries by the user, about the user, or on hosting accounts linked to him. `resellerId` limits the
 *  account part to accounts that reseller manages (an admin must not read activity of accounts outside his scope). */
export function recentActivity(user: UserRow, limit = 20, opts: { resellerId?: number } = {}) {
  const accountFilter = opts.resellerId
    ? 'SELECT id FROM accounts WHERE (owner_id = ? OR reseller_id = ?) AND reseller_id = ?'
    : 'SELECT id FROM accounts WHERE owner_id = ? OR reseller_id = ?';
  const rows = all<{ id: number; username: string | null; account_id: number | null; action: string; target: string | null; details: string; ip: string | null; created_at: string }>(
    `SELECT id, username, account_id, action, target, details, ip, created_at FROM audit_log
     WHERE user_id = ? OR (target = ? AND action LIKE 'users.%') OR account_id IN (${accountFilter}) ORDER BY id DESC LIMIT ?`,
    user.id, user.username, user.id, user.id, ...(opts.resellerId ? [opts.resellerId] : []), limit,
  );
  return rows.map((r) => ({ ...r, details: json(r.details, {}) }));
}

export function recentLogins(user: UserRow, limit = 10) {
  return all('SELECT ip, success, reason, user_agent, created_at FROM login_attempts WHERE user_id = ? OR username = ? ORDER BY id DESC LIMIT ?', user.id, user.username, limit).map((r: any) => ({
    ...r,
    success: !!r.success,
  }));
}

// ---------------------------------------------------------------------------------------------- suspend cascade
export type Cascade = 'owned' | 'managed' | 'none';

function cascadeAccounts(user: UserRow, cascade: Cascade, resellerId?: number): AccountRow[] {
  if (cascade === 'none') return [];
  const col = cascade === 'owned' ? 'owner_id' : 'reseller_id';
  const scope = resellerId ? ' AND reseller_id = ?' : '';
  return all<AccountRow>(`SELECT * FROM accounts WHERE ${col} = ? AND status = 'active'${scope} ORDER BY id`, user.id, ...(resellerId ? [resellerId] : []));
}

function actorOf(req: FastifyRequest) {
  try {
    return requireUser(req);
  } catch {
    return null;
  }
}

/**
 * Setting a customer's password / returning a credential (or changing the login e-mail) lets the caller log in as
 * that customer, exactly what impersonation does. A reseller therefore needs the same `accounts.impersonate`
 * privilege; sending a reset LINK to the customer stays allowed.
 */
export function assertMayTakeOverCustomer(req: FastifyRequest, target: UserRow) {
  const actor = actorOf(req);
  if (!actor || actor.role === 'super_admin' || target.role !== 'customer') return;
  if (!hasPerm(actor, 'accounts.impersonate')) {
    throw httpError.forbidden(msg(
      'Anda tidak memiliki izin untuk mengatur kata sandi/email pelanggan (butuh izin "Masuk sebagai pelanggan").',
      'You may not set the password or email of a customer (the Log in as customer privilege is required). Send a reset link instead.',
    ));
  }
}

/** Suspend a panel user: lock the login, end sessions, optionally suspend hosting accounts. Idempotent. */
export async function suspendUser(
  req: FastifyRequest,
  user: UserRow,
  opts: { reason: string; cascade: Cascade; notifyUser: boolean; resellerId?: number },
): Promise<{ user: UserRow; suspended_accounts: number; warnings: string[] }> {
  const warnings: string[] = [];
  const actor = actorOf(req);
  if (user.status !== 'suspended') update('users', user.id, { status: 'suspended' });
  // remember WHO suspended (a super admin's suspension cannot be lifted by a reseller); a super admin always takes over
  const prev = get<{ by_role: string }>('SELECT by_role FROM user_suspensions WHERE user_id = ?', user.id);
  if (actor && (!prev || user.status !== 'suspended' || actor.role === 'super_admin')) {
    run('INSERT OR REPLACE INTO user_suspensions (user_id, by_user_id, by_role, reason, created_at) VALUES (?, ?, ?, ?, ?)', user.id, actor.id, actor.role, opts.reason, sqlDate());
  }
  run('DELETE FROM sessions WHERE user_id = ?', user.id);
  let count = 0;
  for (const account of cascadeAccounts(user, opts.cascade, opts.resellerId)) {
    try {
      warnings.push(...emitWarnings(await suspendAccount(account, opts.reason)));
      run('INSERT OR IGNORE INTO user_suspend_cascade (user_id, account_id) VALUES (?, ?)', user.id, account.id);
      count++;
    } catch (e) {
      warnings.push(`${account.username}: ${(e as Error).message}`);
    }
  }
  if (opts.notifyUser && user.status !== 'suspended') {
    await safely(warnings, req, msg('Email pemberitahuan gagal dikirim', 'Could not send the notice email'), () =>
      sendMail({
        to: user.email,
        subject: 'Akun Anda ditangguhkan',
        text: `Halo ${user.name || user.username},\n\nAkun Anda ditangguhkan sementara.\nAlasan: ${opts.reason}\n\nHubungi kami bila Anda merasa ini keliru.`,
      }),
    );
  }
  return { user: getUser(user.id)!, suspended_accounts: count, warnings };
}

/** Reverse a suspension. Only accounts that *this* suspension suspended are brought back, and only when nobody else still blocks them. */
export async function unsuspendUser(
  req: FastifyRequest,
  user: UserRow,
  opts: { restoreAccounts: boolean; notifyUser: boolean; resellerId?: number },
): Promise<{ user: UserRow; unsuspended_accounts: number; warnings: string[] }> {
  const warnings: string[] = [];
  const actor = actorOf(req);
  if (actor?.role === 'admin' && user.status === 'suspended' && get('SELECT 1 FROM user_suspensions WHERE user_id = ? AND by_role = ?', user.id, 'super_admin')) {
    throw httpError.forbidden(msg(
      'Pengguna ini ditangguhkan oleh super admin dan hanya dapat diaktifkan kembali oleh super admin.',
      'This user was suspended by the super admin and can only be unsuspended by the super admin.',
    ));
  }
  if (user.status !== 'active') update('users', user.id, { status: 'active', failed_logins: 0, locked_until: null });
  run('DELETE FROM user_suspensions WHERE user_id = ?', user.id);
  let count = 0;
  const rows = all<{ account_id: number }>('SELECT account_id FROM user_suspend_cascade WHERE user_id = ?', user.id);
  const kept: number[] = [];
  for (const { account_id } of rows) {
    if (!opts.restoreAccounts) break;
    const account = getAccount(account_id);
    if (!account || account.status !== 'suspended') continue;
    // a reseller only wakes accounts he manages; the rest stays booked for the super admin
    if (opts.resellerId && account.reseller_id !== opts.resellerId) {
      kept.push(account.id);
      continue;
    }
    const blockers = all<{ id: number }>(
      `SELECT id FROM users WHERE status = 'suspended' AND id != ? AND id IN (?, COALESCE(?, 0))`,
      user.id, account.owner_id, account.reseller_id,
    );
    if (blockers.length) {
      // somebody else still blocks this account: hand it over so *their* unsuspend brings it back
      for (const b of blockers) run('INSERT OR IGNORE INTO user_suspend_cascade (user_id, account_id) VALUES (?, ?)', b.id, account.id);
      continue;
    }
    try {
      warnings.push(...emitWarnings(await unsuspendAccount(account)));
      count++;
    } catch (e) {
      warnings.push(`${account.username}: ${(e as Error).message}`);
    }
  }
  if (opts.restoreAccounts) {
    run('DELETE FROM user_suspend_cascade WHERE user_id = ? AND account_id NOT IN (SELECT value FROM json_each(?))', user.id, JSON.stringify(kept));
  }
  if (opts.notifyUser && user.status !== 'active') {
    notify(user.id, { level: 'success', title: 'Akun Anda aktif kembali', body: 'Penangguhan akun Anda telah dicabut.' });
    await safely(warnings, req, msg('Email pemberitahuan gagal dikirim', 'Could not send the notice email'), () =>
      sendMail({ to: user.email, subject: 'Akun Anda aktif kembali', text: `Halo ${user.name || user.username},\n\nPenangguhan akun Anda sudah dicabut. Anda dapat masuk kembali.` }),
    );
  }
  return { user: getUser(user.id)!, unsuspended_accounts: count, warnings };
}

// ---------------------------------------------------------------------------------------------- reseller usage
export interface ResellerAllocation {
  accounts: number;
  active: number;
  suspended: number;
  disk_mb: number;
  bandwidth_mb: number;
  unlimited_disk: boolean;
  unlimited_bandwidth: boolean;
  disk_used_mb: number;
  bandwidth_used_mb: number;
}

const EMPTY_ALLOCATION: ResellerAllocation = {
  accounts: 0, active: 0, suspended: 0, disk_mb: 0, bandwidth_mb: 0, unlimited_disk: false, unlimited_bandwidth: false, disk_used_mb: 0, bandwidth_used_mb: 0,
};

/** Everything resellers have handed out, one query for many resellers: effective limit = account override ?? package value (0 = unlimited). */
export function resellerAllocations(resellerIds: number[]): Map<number, ResellerAllocation> {
  const out = new Map<number, ResellerAllocation>();
  if (!resellerIds.length) return out;
  const rows = all<Record<string, number | null>>(
    `SELECT rid, COUNT(*) AS accounts,
            SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
            SUM(CASE WHEN status = 'suspended' THEN 1 ELSE 0 END) AS suspended,
            SUM(CASE WHEN d > 0 THEN d ELSE 0 END) AS disk, SUM(CASE WHEN b > 0 THEN b ELSE 0 END) AS bw,
            MAX(CASE WHEN d > 0 THEN 0 ELSE 1 END) AS unl_disk, MAX(CASE WHEN b > 0 THEN 0 ELSE 1 END) AS unl_bw,
            SUM(du) AS disk_used, SUM(bu) AS bw_used
     FROM (SELECT a.reseller_id AS rid, a.status AS status, a.disk_used_mb AS du, a.bandwidth_used_mb AS bu,
                  CAST(COALESCE(json_extract(a.overrides, '$.disk_mb'), p.disk_mb, 0) AS INTEGER) AS d,
                  CAST(COALESCE(json_extract(a.overrides, '$.bandwidth_mb'), p.bandwidth_mb, 0) AS INTEGER) AS b
           FROM accounts a LEFT JOIN packages p ON p.id = a.package_id
           WHERE a.reseller_id IN (SELECT value FROM json_each(?)))
     GROUP BY rid`,
    JSON.stringify(resellerIds),
  );
  for (const r of rows) {
    out.set(Number(r.rid), {
      accounts: Number(r.accounts ?? 0),
      active: Number(r.active ?? 0),
      suspended: Number(r.suspended ?? 0),
      disk_mb: Number(r.disk ?? 0),
      bandwidth_mb: Number(r.bw ?? 0),
      unlimited_disk: !!r.unl_disk,
      unlimited_bandwidth: !!r.unl_bw,
      disk_used_mb: Math.round(Number(r.disk_used ?? 0) * 10) / 10,
      bandwidth_used_mb: Math.round(Number(r.bw_used ?? 0) * 10) / 10,
    });
  }
  return out;
}

export function resellerAllocation(resellerId: number): ResellerAllocation {
  return resellerAllocations([resellerId]).get(resellerId) ?? { ...EMPTY_ALLOCATION };
}

const pct = (value: number, limit: number) => (limit > 0 ? Math.round((value / limit) * 1000) / 10 : null);

export function limitsOf(u: Pick<UserRow, 'limits'>): ResellerLimits {
  return json<ResellerLimits>(u.limits, {});
}

/** `pre` lets list endpoints pass batch-computed numbers (no N+1). */
export function resellerUsage(reseller: UserRow, pre: { allocation?: ResellerAllocation; customers?: number } = {}) {
  const limits = limitsOf(reseller);
  const a = pre.allocation ?? resellerAllocation(reseller.id);
  const max = { accounts: limits.max_accounts ?? 0, disk: limits.disk_mb ?? 0, bw: limits.bandwidth_mb ?? 0 };
  const customers = pre.customers ?? Number(scalar("SELECT COUNT(*) FROM users WHERE role = 'customer' AND parent_id = ?", reseller.id) ?? 0);
  const left = (limit: number, used: number) => (limit > 0 ? Math.max(0, limit - used) : null);
  return {
    reseller: { id: reseller.id, username: reseller.username, name: reseller.name, status: reseller.status },
    limits: { max_accounts: max.accounts, disk_mb: max.disk, bandwidth_mb: max.bw, overselling: !!limits.overselling, allowed_packages: limits.allowed_packages ?? [] },
    customers,
    accounts: { total: a.accounts, active: a.active, suspended: a.suspended, limit: max.accounts, remaining: left(max.accounts, a.accounts), percent: pct(a.accounts, max.accounts) },
    disk: {
      allocated_mb: a.disk_mb, used_mb: a.disk_used_mb, limit_mb: max.disk, remaining_mb: left(max.disk, a.disk_mb),
      percent: pct(a.disk_mb, max.disk), used_percent: pct(a.disk_used_mb, max.disk), has_unlimited_accounts: a.unlimited_disk,
    },
    bandwidth: {
      allocated_mb: a.bandwidth_mb, used_mb: a.bandwidth_used_mb, limit_mb: max.bw, remaining_mb: left(max.bw, a.bandwidth_mb),
      percent: pct(a.bandwidth_mb, max.bw), used_percent: pct(a.bandwidth_used_mb, max.bw), has_unlimited_accounts: a.unlimited_bandwidth,
    },
    over_limit: {
      accounts: max.accounts > 0 && a.accounts > max.accounts,
      disk: !limits.overselling && max.disk > 0 && (a.disk_mb > max.disk || a.unlimited_disk),
      bandwidth: !limits.overselling && max.bw > 0 && (a.bandwidth_mb > max.bw || a.unlimited_bandwidth),
    },
  };
}

// ---------------------------------------------------------------------------------------------- ACL + limits validation
export function validatePermissions(req: FastifyRequest, perms: string[]): string[] {
  const known = new Set(listAdminPermissions().map((p) => p.key));
  const unknown = perms.filter((p) => !known.has(p));
  if (unknown.length) {
    fieldError(req, 'permissions', msg(`Izin tidak dikenal: ${unknown.join(', ')}.`, `Unknown permissions: ${unknown.join(', ')}.`));
  }
  return [...new Set(perms)];
}

export function normalizeLimits(req: FastifyRequest, input: z.infer<typeof zLimitsInput>, base: ResellerLimits = {}): ResellerLimits {
  const out: ResellerLimits = { ...base };
  if (input.max_accounts !== undefined) out.max_accounts = input.max_accounts;
  if (input.disk_mb !== undefined) out.disk_mb = input.disk_mb;
  if (input.bandwidth_mb !== undefined) out.bandwidth_mb = input.bandwidth_mb;
  if (input.overselling !== undefined) out.overselling = truthy(input.overselling);
  if (input.allowed_packages !== undefined) {
    const ids = [...new Set(input.allowed_packages)];
    if (ids.length) {
      const found = all<{ id: number }>(`SELECT id FROM packages WHERE id IN (${ids.map(() => '?').join(',')}) AND (owner_id IS NULL OR owner_id = 0)`, ...ids);
      if (found.length !== ids.length) fieldError(req, 'limits.allowed_packages', msg('Ada paket yang tidak ditemukan atau bukan paket global.', 'Some packages were not found or are not global packages.'));
    }
    out.allowed_packages = ids;
  }
  return {
    max_accounts: out.max_accounts ?? 0,
    disk_mb: out.disk_mb ?? 0,
    bandwidth_mb: out.bandwidth_mb ?? 0,
    overselling: !!out.overselling,
    allowed_packages: out.allowed_packages ?? [],
  };
}

/** Refuse limits below what the reseller already handed out (unless the caller forces it). */
export function assertLimitsFit(req: FastifyRequest, reseller: UserRow, limits: ResellerLimits, force: boolean) {
  if (force) return;
  const a = resellerAllocation(reseller.id);
  if (limits.max_accounts && limits.max_accounts > 0 && a.accounts > limits.max_accounts) {
    throw httpError.conflict(
      msg(`${reseller.name || reseller.username} sudah memiliki ${a.accounts} akun, melebihi batas baru ${limits.max_accounts}. Kurangi akun lebih dulu atau gunakan "paksa".`, `${reseller.name || reseller.username} already has ${a.accounts} accounts, above the new limit of ${limits.max_accounts}. Remove accounts first or use "force".`),
      { fields: { 'limits.max_accounts': tr(req, msg(`Saat ini terpakai ${a.accounts}.`, `Currently ${a.accounts} in use.`)) } },
    );
  }
  if (!limits.overselling) {
    for (const [key, used, label] of [['disk_mb', a.disk_mb, 'disk'], ['bandwidth_mb', a.bandwidth_mb, 'bandwidth']] as const) {
      const max = limits[key] ?? 0;
      if (max > 0 && used > max) {
        throw httpError.conflict(
          msg(`Alokasi ${label} saat ini (${used} MB) melebihi batas baru (${max} MB). Aktifkan overselling atau gunakan "paksa".`, `Current ${label} allocation (${used} MB) is above the new limit (${max} MB). Enable overselling or use "force".`),
          { fields: { [`limits.${key}`]: tr(req, msg(`Teralokasi ${used} MB.`, `${used} MB allocated.`)) } },
        );
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------- reseller registry file
export const REGISTRY_DIR = '/etc/krevia/resellers';
export const registryPath = (username: string) => `${REGISTRY_DIR}/${username}.json`;

/** `/etc/krevia/resellers/<user>.json` (0600, root): ACL + limits snapshot for CLI tools, quota scripts and disaster recovery. */
export async function writeResellerRegistry(reseller: UserRow): Promise<void> {
  const body = {
    id: reseller.id,
    username: reseller.username,
    name: reseller.name,
    email: reseller.email,
    company: reseller.company,
    status: reseller.status,
    limits: limitsOf(reseller),
    permissions: json<string[]>(reseller.permissions, []),
    customers: Number(scalar("SELECT COUNT(*) FROM users WHERE role = 'customer' AND parent_id = ?", reseller.id) ?? 0),
    accounts: Number(scalar('SELECT COUNT(*) FROM accounts WHERE reseller_id = ?', reseller.id) ?? 0),
    updated_at: sqlDate(),
  };
  if (!(await sys.exists(REGISTRY_DIR))) await sys.mkdir(REGISTRY_DIR, { mode: 0o700 });
  await sys.writeFile(registryPath(reseller.username), JSON.stringify(body, null, 2) + '\n', { mode: 0o600, mkdir: true });
}

export async function removeResellerRegistry(username: string): Promise<void> {
  await sys.remove(registryPath(username));
}

export async function syncRegistry(warnings: string[], reseller: UserRow) {
  try {
    await writeResellerRegistry(reseller);
  } catch (e) {
    warnings.push(`registry: ${(e as Error).message}`);
  }
}

export { tx };
