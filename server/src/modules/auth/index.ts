/**
 * Authentication: login (+2FA), logout, current user, first-run setup, password reset,
 * impersonation ("log in as customer") and public panel metadata.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { config } from '../../config.ts';
import { audit } from '../../core/audit.ts';
import {
  canManageUser,
  clearSessionCookie,
  createSession,
  destroySessionByToken,
  hasPerm,
  hashPassword,
  ORIGINAL_SESSION_COOKIE,
  owesTwoFactor,
  panelBaseUrl,
  revokeCredentials,
  staffIpBlocked,
  throttleClear,
  throttleFail,
  throttlePrune,
  throttleState,
  totpConsume,
  twoFactorRequiredError,
  type SessionRow,
  publicUser,
  requireUser,
  SESSION_COOKIE,
  setSessionCookie,
  toSessionUser,
  verifyPassword,
} from '../../core/auth.ts';
import { get, insert, json, run, scalar, tx } from '../../core/db.ts';
import { defineModule, loadedModules } from '../../core/modules.ts';
import { httpError, parse, pickMsg, localeOf } from '../../core/http.ts';
import { mailLayout, sendMail, escapeHtml } from '../../core/notify.ts';
import { getSetting, patchSetting, type SecuritySettings } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import type { UserRow } from '../../core/types.ts';
import { addHours, randomToken, sha256, sqlDate } from '../../core/util.ts';
import { zDomain, zEmail, zLoginUsername, zPassword } from '../../core/validators.ts';

import { DEMO_CREDENTIALS } from '../../core/demo.ts';
import { runLoginGuards } from '../../core/loginguard.ts';

function landingPath(user: UserRow): string {
  if (user.role === 'super_admin' || user.role === 'admin') return '/admin';
  const accounts = Number(scalar('SELECT COUNT(*) FROM accounts WHERE owner_id = ?', user.id) ?? 0);
  if (accounts === 1) {
    const a = get<{ id: number }>('SELECT id FROM accounts WHERE owner_id = ?', user.id)!;
    return `/hosting/${a.id}`;
  }
  return '/hosting';
}

/**
 * The user a login name refers to: a panel username or email address, or else (as in cPanel) the username of a hosting
 * account, which signs in its customer with the customer's panel password. A panel username or email always wins.
 */
function loginUser(name: string): UserRow | undefined {
  return (
    get<UserRow>('SELECT * FROM users WHERE username = ? OR email = ? ORDER BY id LIMIT 1', name, name) ??
    get<UserRow>("SELECT u.* FROM accounts a JOIN users u ON u.id = a.owner_id WHERE a.username = ? AND u.role = 'customer' LIMIT 1", name)
  );
}

function recordAttempt(username: string, userId: number | null, ip: string, success: boolean, reason: string, ua: string) {
  insert('login_attempts', { username, user_id: userId, ip, success: success ? 1 : 0, reason, user_agent: ua.slice(0, 300) });
}

/** Constant-time check of the one-time setup token (linux mode only; header x-kp-setup-token or body.setup_token). */
function setupTokenOk(req: { headers: Record<string, unknown>; body?: unknown }): boolean {
  const expected = process.env.KP_SETUP_TOKEN ?? '';
  if (expected.length < 16) return false;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const given = String(req.headers['x-kp-setup-token'] ?? body.setup_token ?? '');
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

/** scrypt hash of a random password: unknown usernames verify against it so they cost the same time as real ones. */
let dummyHash: Promise<string> | undefined;
const dummyPasswordHash = () => (dummyHash ??= hashPassword(randomToken(24)));

/**
 * Per-username serialisation of login attempts. Attempts for one name queue (at most 8 waiting, then 429), so a
 * parallel burst cannot read the same stale counters and skip the lockout. Unknown names are serialised too.
 */
const loginChains = new Map<string, Promise<void>>();
const loginWaiting = new Map<string, number>();
async function withLoginLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const waiting = loginWaiting.get(key) ?? 0;
  if (waiting >= 8) throw httpError.tooMany();
  loginWaiting.set(key, waiting + 1);
  const prev = loginChains.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((r) => (release = r));
  const chain = prev.then(() => mine);
  loginChains.set(key, chain);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    const left = (loginWaiting.get(key) ?? 1) - 1;
    if (left <= 0) loginWaiting.delete(key);
    else loginWaiting.set(key, left);
    if (loginChains.get(key) === chain) loginChains.delete(key);
  }
}

/** An IP the user completed a login from during the last 30 days (never locked out by strangers' failures). */
function trustedIp(userId: number, ip: string): boolean {
  return !!get(
    "SELECT 1 FROM login_attempts WHERE user_id = ? AND ip = ? AND success = 1 AND reason IN ('ok', 'ok_mfa') AND created_at > ? LIMIT 1",
    userId,
    ip,
    sqlDate(addHours(new Date(), -24 * 30)),
  );
}

export default defineModule({
  name: 'auth',
  order: 1,
  async routes(app) {
    /** Public metadata for the login page / app shell. */
    app.get('/auth/meta', async () => {
      const branding = getSetting('branding');
      const users = Number(scalar('SELECT COUNT(*) FROM users') ?? 0);
      return {
        branding,
        mode: config.mode,
        demo: config.demo,
        version: config.version,
        setupRequired: users === 0,
        setupTokenRequired: config.mode === 'linux',
        demoCredentials: config.demo && users > 0 ? DEMO_CREDENTIALS : [],
        allowPasswordReset: getSetting<SecuritySettings>('security').allow_password_reset,
        // Lets the web shell skip optional APIs (notifications, announcements) whose module is not loaded.
        modules: loadedModules().map((m) => m.name),
      };
    });

    /** First-run setup wizard: creates the super admin. Only works while there are no users. */
    app.post('/auth/setup', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
      if (Number(scalar('SELECT COUNT(*) FROM users') ?? 0) > 0) throw httpError.forbidden({ id: 'Panel sudah disiapkan.', en: 'The panel is already set up.' });
      // On a real server the setup window is never open to whoever reaches the panel first: the installer creates the
      // admin itself (server/src/cli/create-admin.ts). A manual setup needs the one-time KP_SETUP_TOKEN from the env file.
      if (config.mode === 'linux' && !setupTokenOk(req)) {
        throw httpError.forbidden({ id: 'Penyiapan lewat web dinonaktifkan di server. Gunakan token penyiapan.', en: 'Web setup is disabled on this server. A setup token is required.' });
      }
      const body = parse(
        z.object({
          name: z.string().trim().min(2).max(100),
          username: zLoginUsername,
          email: zEmail,
          password: zPassword,
          company_name: z.string().trim().min(2).max(120).optional(),
          hostname: zDomain.optional(),
          ns1: zDomain.optional(),
          ns2: zDomain.optional(),
          ip_address: z.string().trim().optional(),
        }),
        req.body,
        req,
      );
      // hash first (async), then re-check and insert inside ONE synchronous transaction: exactly one super admin can win
      const passwordHash = await hashPassword(body.password);
      const id = tx(() => {
        if (Number(scalar('SELECT COUNT(*) FROM users') ?? 0) > 0) throw httpError.forbidden({ id: 'Panel sudah disiapkan.', en: 'The panel is already set up.' });
        return insert('users', {
          role: 'super_admin',
          username: body.username,
          email: body.email,
          name: body.name,
          password_hash: passwordHash,
          password_changed_at: sqlDate(),
        });
      });
      if (body.company_name) patchSetting('branding', { company_name: body.company_name });
      const serverPatch: Record<string, string> = { admin_email: body.email };
      if (body.hostname) serverPatch.hostname = body.hostname;
      if (body.ns1) serverPatch.ns1 = body.ns1;
      if (body.ns2) serverPatch.ns2 = body.ns2;
      if (body.ip_address) serverPatch.ip_address = body.ip_address;
      patchSetting('server', serverPatch);
      const token = createSession(id, req);
      setSessionCookie(reply, token);
      const user = get<UserRow>('SELECT * FROM users WHERE id = ?', id)!;
      req.user = toSessionUser(user);
      audit(req, 'auth.setup', { target: body.username });
      return { user: publicUser(user), redirect: '/admin' };
    });

    app.post('/auth/login', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
      const body = parse(z.object({ username: z.string().trim().min(1).max(254), password: z.string().min(1).max(256), remember: z.boolean().optional() }), req.body, req);
      const sec = getSetting<SecuritySettings>('security');
      const ua = String(req.headers['user-agent'] ?? '');
      const name = body.username.toLowerCase();
      // Login guards of feature modules (e.g. security: panel IP allow/deny list + brute-force block)
      const guard = runLoginGuards({ ip: req.ip, username: body.username, req });
      if (Math.random() < 0.02) throttlePrune();
      // queue per ACCOUNT (not per spelling): the username and the email of one user share a single queue
      const known = loginUser(name);
      return withLoginLock(known ? `u${known.id}` : `n:${name}`, async () => {
        // IP-based throttling (brute force protection), evaluated after earlier attempts of this name were recorded
        const recentFails = Number(
          scalar(`SELECT COUNT(*) FROM login_attempts WHERE ip = ? AND success = 0 AND created_at > ?`, req.ip, sqlDate(addHours(new Date(), -sec.lockout_minutes / 60))) ?? 0,
        );
        if (!guard.whitelisted && recentFails >= sec.login_max_attempts * 4) throw httpError.tooMany();

        const user = loginUser(name);
        const invalid = httpError.unauthorized({ id: 'Nama pengguna atau kata sandi salah.', en: 'Incorrect username or password.' });
        // Same bookkeeping and same answers for known and unknown names (no enumeration by lockout or by timing).
        const identity = user ? `u${user.id}` : `n:${name.slice(0, 120)}`;
        const ipKey = `login:${identity}:${req.ip}`;
        const nameKey = `login:${identity}`;
        const lockedOut = () =>
          httpError.tooMany({ id: `Akun dikunci sementara karena terlalu banyak percobaan. Coba lagi setelah ${sec.lockout_minutes} menit.`, en: `Account temporarily locked after too many attempts. Try again in ${sec.lockout_minutes} minutes.` });
        // 1) failures from THIS address for this name lock this address only
        let locked = !guard.whitelisted && throttleState(ipKey, sec.lockout_minutes).locked;
        // 2) failures from anywhere lock the account for addresses that never completed a login (a stranger cannot
        //    lock the real owner out of the addresses the owner uses)
        if (!locked && !guard.whitelisted) {
          const accountLocked = user ? !!(user.locked_until && user.locked_until > sqlDate()) : throttleState(nameKey, sec.lockout_minutes).locked;
          locked = accountLocked && !(user && trustedIp(user.id, req.ip));
        }
        if (locked) {
          recordAttempt(body.username, user?.id ?? null, req.ip, false, 'locked', ua);
          throw lockedOut();
        }
        // unknown names pay for a scrypt verify as well, so the answer takes equally long
        const passwordOk = user ? await verifyPassword(body.password, user.password_hash) : (await verifyPassword(body.password, await dummyPasswordHash()), false);
        if (!passwordOk) {
          const max = Math.max(1, sec.login_max_attempts);
          if (user) {
            // atomic increment: parallel guesses cannot all write "1"
            const row = get<{ failed_logins: number }>('UPDATE users SET failed_logins = failed_logins + 1 WHERE id = ? RETURNING failed_logins', user.id);
            if (row && row.failed_logins >= max) {
              run('UPDATE users SET failed_logins = 0, locked_until = ? WHERE id = ?', sqlDate(addHours(new Date(), sec.lockout_minutes / 60)), user.id);
            }
          } else {
            throttleFail(nameKey, max, sec.lockout_minutes);
          }
          throttleFail(ipKey, max, sec.lockout_minutes);
          recordAttempt(body.username, user?.id ?? null, req.ip, false, user ? 'bad_password' : 'unknown_user', ua);
          throw invalid;
        }
        if (user!.status !== 'active') {
          recordAttempt(body.username, user!.id, req.ip, false, 'suspended', ua);
          throw httpError.forbidden({ id: 'Akun Anda sedang ditangguhkan. Hubungi penyedia layanan.', en: 'Your account is suspended. Please contact your provider.' });
        }
        run('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?', user!.id);
        throttleClear(ipKey, nameKey);
        if (user!.totp_enabled) {
          const token = createSession(user!.id, req, { mfaPending: true });
          setSessionCookie(reply, token);
          recordAttempt(body.username, user!.id, req.ip, true, 'password_ok_mfa_pending', ua);
          return { mfaRequired: true };
        }
        const token = createSession(user!.id, req);
        setSessionCookie(reply, token);
        run('UPDATE users SET last_login_at = ?, last_login_ip = ? WHERE id = ?', sqlDate(), req.ip, user!.id);
        recordAttempt(body.username, user!.id, req.ip, true, 'ok', ua);
        req.user = toSessionUser(user!);
        audit(req, 'auth.login');
        return { user: publicUser(user!), redirect: landingPath(user!) };
      });
    });

    /** Second step of login when 2FA is enabled. */
    app.post('/auth/2fa', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
      const body = parse(z.object({ code: z.string().trim().min(6).max(32) }), req.body, req);
      const session = req.session;
      if (!session?.mfa_pending) throw httpError.unauthorized();
      const user = get<UserRow>('SELECT * FROM users WHERE id = ?', session.user_id);
      // the account may have been suspended, or the address blocked, since the password step
      if (!user || !user.totp_secret || user.status !== 'active' || staffIpBlocked(user, req.ip)) {
        run('DELETE FROM sessions WHERE id = ?', session.id);
        throw httpError.unauthorized();
      }
      const sec = getSetting<SecuritySettings>('security');
      const userKey = `2fa:u${user.id}`;
      const sessionKey = `2fa:s:${session.id}`;
      const tooManyCodes = () => httpError.tooMany({ id: `Terlalu banyak kode salah. Coba lagi setelah ${sec.lockout_minutes} menit.`, en: `Too many wrong codes. Try again in ${sec.lockout_minutes} minutes.` });
      if (throttleState(userKey, sec.lockout_minutes).locked) throw tooManyCodes();
      // a TOTP time step is accepted once (replay protection); a recovery code is consumed with a compare-and-swap
      let ok = totpConsume(user.id, user.totp_secret, body.code);
      if (!ok) {
        const codes = json<string[]>(user.recovery_codes, []);
        const h = sha256(body.code.replace(/\s|-/g, '').toLowerCase());
        if (codes.includes(h)) {
          ok = run('UPDATE users SET recovery_codes = ? WHERE id = ? AND recovery_codes IS ?', JSON.stringify(codes.filter((c) => c !== h)), user.id, user.recovery_codes).changes === 1;
        }
      }
      if (!ok) {
        recordAttempt(user.username, user.id, req.ip, false, 'bad_2fa', String(req.headers['user-agent'] ?? ''));
        const perUser = throttleFail(userKey, Math.max(3, sec.login_max_attempts * 2), sec.lockout_minutes);
        const perSession = throttleFail(sessionKey, Math.max(3, sec.login_max_attempts), 15);
        if (perSession.locked) run('DELETE FROM sessions WHERE id = ?', session.id); // the guesser must start over with the password
        if (perUser.locked) throw tooManyCodes();
        throw httpError.unauthorized({ id: 'Kode verifikasi salah.', en: 'Invalid verification code.' });
      }
      throttleClear(userKey, sessionKey);
      run('DELETE FROM sessions WHERE id = ?', session.id);
      const token = createSession(user.id, req);
      setSessionCookie(reply, token);
      run('UPDATE users SET last_login_at = ?, last_login_ip = ? WHERE id = ?', sqlDate(), req.ip, user.id);
      recordAttempt(user.username, user.id, req.ip, true, 'ok_mfa', String(req.headers['user-agent'] ?? ''));
      req.user = toSessionUser(user);
      audit(req, 'auth.login', { details: { mfa: true } });
      return { user: publicUser(user), redirect: landingPath(user) };
    });

    app.post('/auth/logout', async (req, reply) => {
      const cookies = req.cookies as Record<string, string | undefined>;
      if (req.user) audit(req, 'auth.logout');
      destroySessionByToken(cookies[SESSION_COOKIE]);
      destroySessionByToken(cookies[ORIGINAL_SESSION_COOKIE]);
      clearSessionCookie(reply);
      clearSessionCookie(reply, ORIGINAL_SESSION_COOKIE);
      return { ok: true };
    });

    app.get('/auth/me', async (req) => {
      const sessionUser = requireUser(req);
      const user = get<UserRow>('SELECT * FROM users WHERE id = ?', sessionUser.id)!;
      const impersonator = req.session?.impersonator_id
        ? get<UserRow>('SELECT id, username, name, role FROM users WHERE id = ?', req.session.impersonator_id)
        : null;
      const accounts = (
        user.role === 'customer'
          ? (await import('../../core/db.ts')).all<{ id: number; username: string; primary_domain: string; status: string }>(
              'SELECT id, username, primary_domain, status FROM accounts WHERE owner_id = ? ORDER BY id',
              user.id,
            )
          : []
      );
      const unread = Number(scalar('SELECT COUNT(*) FROM notifications WHERE user_id = ? AND read_at IS NULL', user.id) ?? 0);
      return {
        user: publicUser(user),
        impersonator: impersonator ? { id: impersonator.id, username: impersonator.username, name: impersonator.name, role: impersonator.role } : null,
        accounts,
        unreadNotifications: unread,
        mode: config.mode,
        demo: config.demo,
        apiToken: !!req.apiToken,
      };
    });

    /** Staff: log in as a customer (or super admin as an admin). */
    app.post('/auth/impersonate/:userId', async (req, reply) => {
      const actor = requireUser(req);
      // a browser login session only: an API token (perhaps limited to one account or read-only) must not turn into
      // a full session of the customer, and a staff member who still owes 2FA must not dodge the policy this way
      if (req.apiToken || !req.session) {
        throw httpError.forbidden({ id: 'Fitur "masuk sebagai" hanya tersedia dari sesi login di panel, tidak lewat token API.', en: '"Sign in as" is only available from a panel login session, not through an API token.' });
      }
      if (owesTwoFactor(actor)) throw twoFactorRequiredError();
      if (req.session?.impersonator_id) throw httpError.badRequest({ id: 'Akhiri sesi "masuk sebagai" yang aktif terlebih dahulu.', en: 'Stop the current impersonation first.' });
      if (!hasPerm(actor, 'accounts.impersonate')) throw httpError.forbidden();
      const target = get<UserRow>('SELECT * FROM users WHERE id = ?', Number((req.params as any).userId));
      if (!target || target.id === actor.id || !canManageUser(actor, target) || target.role === 'super_admin') throw httpError.notFound();
      const cookies = req.cookies as Record<string, string | undefined>;
      const original = cookies[SESSION_COOKIE];
      if (!original) throw httpError.badRequest({ id: 'Fitur ini hanya tersedia dari browser.', en: 'Only available from the browser.' });
      setSessionCookie(reply, original, ORIGINAL_SESSION_COOKIE);
      const token = createSession(target.id, req, { impersonatorId: actor.id });
      setSessionCookie(reply, token);
      audit(req, 'auth.impersonate', { target: target.username });
      return { ok: true, redirect: landingPath(target) };
    });

    app.post('/auth/impersonate/stop', async (req, reply) => {
      const cookies = req.cookies as Record<string, string | undefined>;
      if (!req.session?.impersonator_id) throw httpError.badRequest({ id: 'Tidak sedang masuk sebagai pengguna lain.', en: 'Not impersonating anyone.' });
      audit(req, 'auth.impersonate.stop');
      destroySessionByToken(cookies[SESSION_COOKIE]);
      const original = cookies[ORIGINAL_SESSION_COOKIE];
      clearSessionCookie(reply, ORIGINAL_SESSION_COOKIE);
      // the stored original cookie must be a live, completed session of the impersonator, nobody else's
      const originalRow = original ? get<SessionRow>('SELECT * FROM sessions WHERE id = ?', sha256(original)) : undefined;
      if (!original || !originalRow || originalRow.user_id !== req.session.impersonator_id || originalRow.mfa_pending || originalRow.impersonator_id || originalRow.expires_at < sqlDate()) {
        clearSessionCookie(reply);
        return { ok: true, redirect: '/login' };
      }
      setSessionCookie(reply, original);
      return { ok: true, redirect: '/admin' };
    });

    /** Request a password reset link (always answers OK to avoid account enumeration). */
    app.post('/auth/forgot', { config: { rateLimit: { max: 5, timeWindow: '15 minutes' } } }, async (req) => {
      const body = parse(z.object({ email: zEmail }), req.body, req);
      if (!getSetting<SecuritySettings>('security').allow_password_reset) return { ok: true };
      // Links only ever point at the configured panel URL (never Origin/Host). Checked before the user lookup so a
      // missing configuration answers the same for every address.
      const base = panelBaseUrl(req);
      const user = get<UserRow>('SELECT * FROM users WHERE email = ? AND status = ? ORDER BY id LIMIT 1', body.email, 'active');
      if (user) {
        // cooldown: repeated requests must not keep invalidating the link the victim already holds
        const recent = get('SELECT 1 FROM password_resets WHERE user_id = ? AND created_at > ? AND expires_at > ?', user.id, sqlDate(addHours(new Date(), -2 / 60)), sqlDate());
        if (recent) return { ok: true };
        const token = randomToken(32);
        run(`DELETE FROM password_resets WHERE user_id = ?`, user.id);
        insert('password_resets', { user_id: user.id, token_hash: sha256(token), expires_at: sqlDate(addHours(new Date(), 1)) });
        const b = getSetting('branding');
        const link = `${base}/reset-password?token=${token}`;
        // sent in the background: an existing address must not answer slower than an unknown one
        void Promise.resolve()
          .then(() =>
            sendMail({
              to: user.email,
              subject: `${b.panel_name}: atur ulang kata sandi`,
              text: `Halo ${user.name || user.username},\n\nKlik tautan berikut untuk mengatur ulang kata sandi (berlaku 1 jam):\n${link}\n\nAbaikan email ini jika Anda tidak memintanya.`,
              html: mailLayout('Atur ulang kata sandi', `<p>Halo ${escapeHtml(user.name || user.username)},</p><p>Klik tombol di bawah untuk mengatur ulang kata sandi Anda. Tautan berlaku 1 jam.</p><p><a href="${escapeHtml(link)}" style="display:inline-block;background:#2f6bff;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Atur ulang kata sandi</a></p><p style="color:#5b6b7f;font-size:13px">Abaikan email ini jika Anda tidak memintanya.</p>`),
            }),
          )
          .catch(() => undefined);
        audit(null, 'auth.password_reset.requested', { target: user.username });
      }
      return { ok: true };
    });

    app.post('/auth/reset', { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } }, async (req) => {
      const body = parse(z.object({ token: z.string().min(10), password: zPassword }), req.body, req);
      const row = get<{ id: number; user_id: number; expires_at: string }>('SELECT * FROM password_resets WHERE token_hash = ?', sha256(body.token));
      const invalidLink = () => httpError.badRequest({ id: 'Tautan atur ulang tidak valid atau sudah kedaluwarsa.', en: 'The reset link is invalid or has expired.' });
      if (!row || row.expires_at < sqlDate()) throw invalidLink();
      const hash = await hashPassword(body.password);
      // single use: whoever deletes the row first wins (parallel requests with one token)
      if (run('DELETE FROM password_resets WHERE id = ?', row.id).changes !== 1) throw invalidLink();
      run('UPDATE users SET password_hash = ?, password_changed_at = ?, failed_logins = 0, locked_until = NULL WHERE id = ?', hash, sqlDate(), row.user_id);
      run('DELETE FROM password_resets WHERE user_id = ?', row.user_id);
      revokeCredentials(row.user_id); // sessions and API tokens: whoever held them before the reset is out
      throttleClear(`login:u${row.user_id}`);
      audit(null, 'auth.password_reset.completed', { target: String(row.user_id) });
      return { ok: true, message: pickMsg({ id: 'Kata sandi berhasil diubah. Silakan masuk.', en: 'Password changed. Please sign in.' }, localeOf(req)) };
    });

    app.get('/auth/mode', async () => ({ mode: sys.mode }));
  },
  schema: `
    CREATE TABLE IF NOT EXISTS password_resets (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `,
});
