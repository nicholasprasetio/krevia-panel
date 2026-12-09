/**
 * me — personal area (`/api/me/…`), available to every role:
 * profile & preferences, password, two-factor (TOTP), active sessions, API tokens,
 * notifications (+ e-mail preferences), login history, activity log and a security overview.
 *
 * Nothing here touches Linux services: the panel database is the only state (see docs/api/me.md).
 */
import { randomBytes } from 'node:crypto';
import QRCode from 'qrcode';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import {
  hashPassword,
  loadAccount,
  publicUser,
  requireUser,
  revokeCredentials,
  totpConsume,
  totpGenerateSecret,
  totpUri,
  totpVerify,
  verifyPassword,
} from '../../core/auth.ts';
import { all, get, insert, json, paginate, run, scalar, tx } from '../../core/db.ts';
import { HttpError, httpError, listQuery, localeOf, likeTerm, parse, pickMsg, type Msg } from '../../core/http.ts';
import { defineModule, readSchema } from '../../core/modules.ts';
import { escapeHtml, mailLayout, notify, sendMail } from '../../core/notify.ts';
import { getSetting } from '../../core/settings.ts';
import type { AccountRow, UserRow } from '../../core/types.ts';
import { addDays, addHours, randomToken, sha256, sqlDate } from '../../core/util.ts';
import { zEmail, zIpOrCidr, zPassword } from '../../core/validators.ts';
import type { FastifyRequest } from 'fastify';
import {
  CATEGORY_LABELS,
  LOCKED_CATEGORIES,
  NOTIFICATION_CATEGORIES,
  parseUserAgent,
  shouldEmail,
  type NotificationCategory,
} from './service.ts';
import { seedMe } from './seed.ts';

const MAX_TOKENS_PER_USER = 25;
const TOKEN_NAME_TAKEN = { id: 'Sudah ada token dengan nama itu. Gunakan nama lain.', en: 'A token with that name already exists. Pick another name.' };
const MAX_IPS_PER_TOKEN = 20;
const REAUTH_MAX_FAILURES = 5;
const REAUTH_WINDOW_MIN = 15;
const RECOVERY_CODE_COUNT = 10;
const SESSION_ID_LEN = 20;

// ---------------------------------------------------------------- helpers

const VALIDATION_MSG: Msg = { id: 'Periksa kembali data yang Anda isi.', en: 'Please check the highlighted fields.' };

/** 400 validation error attached to one form field (same JSON shape as parse()). */
function fieldError(req: FastifyRequest, field: string, msg: Msg) {
  return new HttpError(400, 'validation', VALIDATION_MSG, { fields: { [field]: pickMsg(msg, localeOf(req)) } });
}

function userRow(id: number): UserRow {
  const row = get<UserRow>('SELECT * FROM users WHERE id = ?', id);
  if (!row) throw httpError.unauthorized();
  return row;
}

/** Security-sensitive actions need the browser session itself: no API tokens, no impersonation. */
function requireInteractive(req: FastifyRequest) {
  const user = requireUser(req);
  if (req.apiToken) {
    throw httpError.forbidden({
      id: 'Tindakan ini hanya bisa dilakukan dari sesi login di panel, tidak lewat token API.',
      en: 'This action is only available from a panel login session, not through an API token.',
    });
  }
  if (req.session?.impersonator_id) {
    throw httpError.forbidden({
      id: 'Tindakan ini tidak tersedia saat Anda masuk sebagai pengguna lain. Keluar dari mode "masuk sebagai" terlebih dahulu.',
      en: 'This action is not available while you are signed in as another user. Leave "sign in as" mode first.',
    });
  }
  return user;
}

function recentFailures(userId: number): number {
  const since = sqlDate(addHours(new Date(), -REAUTH_WINDOW_MIN / 60));
  return Number(scalar('SELECT COUNT(*) FROM me_reauth_failures WHERE user_id = ? AND created_at > ?', userId, since) ?? 0);
}

function guardThrottle(userId: number) {
  if (recentFailures(userId) >= REAUTH_MAX_FAILURES) {
    throw httpError.tooMany({
      id: `Terlalu banyak percobaan yang salah. Coba lagi dalam ${REAUTH_WINDOW_MIN} menit.`,
      en: `Too many failed attempts. Try again in ${REAUTH_WINDOW_MIN} minutes.`,
    });
  }
}

function recordFailure(req: FastifyRequest, userId: number) {
  insert('me_reauth_failures', { user_id: userId, ip: req.ip });
}

function clearFailures(userId: number) {
  run('DELETE FROM me_reauth_failures WHERE user_id = ?', userId);
}

/** Re-check the current password before a sensitive change (throttled). */
async function reauthPassword(req: FastifyRequest, user: UserRow, password: string, field = 'current_password') {
  guardThrottle(user.id);
  if (!(await verifyPassword(password, user.password_hash))) {
    recordFailure(req, user.id);
    throw fieldError(req, field, { id: 'Kata sandi saat ini salah.', en: 'The current password is incorrect.' });
  }
}

function normalizeRecovery(code: string): string {
  return code.replace(/\s|-/g, '').toLowerCase();
}

/** Verify a TOTP code (or, when allowed, an unused recovery code). Returns which one matched. */
function checkSecondFactor(req: FastifyRequest, user: UserRow, code: string, allowRecovery: boolean, consume = true): 'totp' | 'recovery' {
  guardThrottle(user.id);
  const clean = code.replace(/\s/g, '');
  // a TOTP step is single use (replay protection); enrolment only proves the app works, so it does not consume the step
  if (user.totp_secret && /^\d{6}$/.test(clean) && (consume ? totpConsume(user.id, user.totp_secret, clean) : totpVerify(user.totp_secret, clean))) return 'totp';
  if (allowRecovery) {
    const codes = json<string[]>(user.recovery_codes, []);
    if (codes.includes(sha256(normalizeRecovery(code)))) return 'recovery';
  }
  recordFailure(req, user.id);
  throw fieldError(req, 'code', { id: 'Kode verifikasi salah atau sudah kedaluwarsa.', en: 'The verification code is wrong or has expired.' });
}

function generateRecoveryCodes(): { plain: string[]; hashed: string[] } {
  const plain: string[] = [];
  while (plain.length < RECOVERY_CODE_COUNT) {
    const hex = randomBytes(5).toString('hex'); // 40 bits
    const code = `${hex.slice(0, 5)}-${hex.slice(5)}`;
    if (!plain.includes(code)) plain.push(code);
  }
  return { plain, hashed: plain.map((c) => sha256(normalizeRecovery(c))) };
}

function recoveryRemaining(user: Pick<UserRow, 'recovery_codes'>): number {
  return json<string[]>(user.recovery_codes, []).length;
}

/** In-app notification + e-mail for security events (the security category cannot be muted). */
async function securityAlert(user: UserRow, req: FastifyRequest, title: Msg, body: Msg, level: 'info' | 'warning' = 'warning') {
  const locale = user.locale;
  notify(user.id, { level, title: pickMsg(title, locale), body: pickMsg(body, locale), link: '/account/security' });
  if (!user.email || !shouldEmail(user.id, 'security')) return;
  const text = `${pickMsg(body, locale)}\n\nIP: ${req.ip}\n${sqlDate()} UTC`;
  try {
    await sendMail({
      to: user.email,
      subject: pickMsg(title, locale),
      text,
      html: mailLayout(
        pickMsg(title, locale),
        `<p>${escapeHtml(pickMsg(body, locale))}</p><p style="color:#5b6b7f;font-size:13px">IP: ${escapeHtml(req.ip)}<br>${escapeHtml(sqlDate())} UTC</p>`,
      ),
    });
  } catch {
    /* a broken mail transport must never block a security action */
  }
}

function emptyToNull(v: string | null | undefined): string | null {
  const t = (v ?? '').trim();
  return t === '' ? null : t;
}

const zOptText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, { message: `Maksimal ${max} karakter. / At most ${max} characters.` })
    .nullable()
    .optional();

const zPhone = z
  .string()
  .trim()
  .max(30, { message: "Nomor telepon maksimal 30 karakter. / Phone number can be at most 30 characters." })
  .regex(/^(\+?[0-9][0-9 ()\-.]{5,28})?$/, { message: 'Nomor telepon tidak valid. / Invalid phone number.' })
  .nullable()
  .optional();

const zSecret = z.string().min(1).max(128);

function serializeSession(row: any, currentId: string | undefined) {
  const dev = parseUserAgent(row.user_agent);
  return {
    id: String(row.id).slice(0, SESSION_ID_LEN),
    current: row.id === currentId,
    impersonated: !!row.impersonator_id,
    ip: row.ip,
    user_agent: row.user_agent,
    browser: dev.browser,
    os: dev.os,
    device: dev.device,
    label: dev.label,
    created_at: row.created_at,
    last_seen_at: row.last_seen_at,
    expires_at: row.expires_at,
  };
}

function serializeToken(row: any) {
  const expired = !!row.expires_at && row.expires_at < sqlDate();
  return {
    id: row.id,
    name: row.name,
    prefix: row.token_prefix,
    read_only: !!row.read_only,
    ip_allowlist: json<string[]>(row.ip_allowlist, []),
    account: row.account_id ? { id: row.account_id, username: row.account_username ?? null, primary_domain: row.account_domain ?? null } : null,
    last_used_at: row.last_used_at,
    expires_at: row.expires_at,
    expired,
    status: expired ? 'expired' : 'active',
    created_at: row.created_at,
  };
}

const TOKEN_SELECT = `SELECT t.*, a.username AS account_username, a.primary_domain AS account_domain
  FROM api_tokens t LEFT JOIN accounts a ON a.id = t.account_id`;

function ownToken(userId: number, id: unknown) {
  const row = get<any>(`${TOKEN_SELECT} WHERE t.id = ? AND t.user_id = ?`, Number(id) || 0, userId);
  if (!row) throw httpError.notFound({ id: 'Token API tidak ditemukan.', en: 'API token not found.' });
  return row;
}

/** Accepts a date (YYYY-MM-DD → end of that day) or a datetime; returns "YYYY-MM-DD HH:MM:SS" UTC. */
function normalizeExpiry(input: string): string | null {
  const s = input.trim();
  const m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(:\d{2}(?:\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(s);
  if (!m) return null;
  const [, day, hm, sec, zone] = m;
  // no offset = UTC; "+0700" -> "+07:00"
  const tz = !zone ? 'Z' : zone === 'Z' ? 'Z' : zone.includes(':') ? zone : `${zone.slice(0, 3)}:${zone.slice(3)}`;
  const d = new Date(hm ? `${day}T${hm}${sec ?? ':00'}${tz}` : `${day}T23:59:59Z`);
  if (Number.isNaN(d.getTime())) return null;
  // reject rolled-over dates such as 2027-02-31
  if (tz === 'Z' && d.toISOString().slice(0, 10) !== day) return null;
  return sqlDate(d);
}

const LOGIN_REASONS: Record<string, { label: Msg; ok?: boolean }> = {
  ok: { label: { id: 'Berhasil masuk', en: 'Signed in' } },
  password_ok_mfa_pending: { label: { id: 'Kata sandi benar, menunggu kode 2FA', en: 'Password accepted, waiting for 2FA code' } },
  bad_password: { label: { id: 'Kata sandi salah', en: 'Wrong password' } },
  bad_2fa: { label: { id: 'Kode 2FA salah', en: 'Wrong 2FA code' } },
  locked: { label: { id: 'Akun terkunci sementara', en: 'Account temporarily locked' } },
  suspended: { label: { id: 'Akun ditangguhkan', en: 'Account suspended' } },
  unknown_user: { label: { id: 'Nama pengguna tidak dikenal', en: 'Unknown username' } },
};

const truthy = (v: unknown) => v === '1' || v === 'true' || v === 1 || v === true;

// ---------------------------------------------------------------- module

export default defineModule({
  name: 'me',
  order: 5,
  schema: readSchema(import.meta.url),

  async routes(app) {
    // ------------------------------------------------------------ profile
    app.get('/me', async (req) => {
      const user = userRow(requireUser(req).id);
      const unread = Number(scalar('SELECT COUNT(*) FROM notifications WHERE user_id = ? AND read_at IS NULL', user.id) ?? 0);
      return { user: publicUser(user), unread_notifications: unread };
    });

    app.patch('/me/profile', async (req) => {
      const sessionUser = requireUser(req);
      const body = parse(
        z.object({
          name: z.string().trim().min(2, { message: 'Nama minimal 2 karakter. / Name needs at least 2 characters.' }).max(100, { message: 'Nama maksimal 100 karakter. / Name can be at most 100 characters.' }).optional(),
          email: zEmail.optional(),
          phone: zPhone,
          company: zOptText(120),
          address: zOptText(500),
          current_password: zSecret.optional(),
        }),
        req.body,
        req,
      );
      const user = userRow(sessionUser.id);
      const patch: Record<string, string | null> = {};
      if (body.name !== undefined) patch.name = body.name;
      if (body.phone !== undefined) patch.phone = emptyToNull(body.phone);
      if (body.company !== undefined) patch.company = emptyToNull(body.company);
      if (body.address !== undefined) patch.address = emptyToNull(body.address);

      const emailChanged = body.email !== undefined && body.email.toLowerCase() !== (user.email ?? '').toLowerCase();
      if (emailChanged) {
        // the e-mail address receives password resets → treat the change like a security change
        requireInteractive(req);
        if (!body.current_password) {
          throw fieldError(req, 'current_password', { id: 'Masukkan kata sandi saat ini untuk mengganti email.', en: 'Enter your current password to change your email.' });
        }
        await reauthPassword(req, user, body.current_password);
        clearFailures(user.id);
        // checked only after re-authentication so the endpoint is no e-mail enumeration oracle;
        // login and password reset look users up by e-mail, so it must stay unique
        if (get('SELECT 1 FROM users WHERE lower(email) = ? AND id <> ?', body.email!.toLowerCase(), user.id)) {
          throw new HttpError(409, 'conflict', { id: 'Alamat email itu sudah dipakai pengguna lain.', en: 'That email address is already used by another user.' }, {
            fields: { email: pickMsg({ id: 'Alamat email sudah dipakai.', en: 'Email address already in use.' }, localeOf(req)) },
          });
        }
        patch.email = body.email!;
      }
      if (!Object.keys(patch).length) {
        throw httpError.badRequest({ id: 'Tidak ada perubahan yang dikirim.', en: 'No changes were submitted.' });
      }
      run(
        `UPDATE users SET ${Object.keys(patch).map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
        ...Object.values(patch),
        sqlDate(),
        user.id,
      );
      audit(req, 'me.profile.update', {
        target: user.username,
        details: { fields: Object.keys(patch), ...(emailChanged ? { email_from: user.email, email_to: patch.email } : {}) },
      });
      if (emailChanged) {
        revokeCredentials(user.id, { keepSessionId: req.session!.id });
        // tell the OLD address too — classic account-takeover signal
        await securityAlert(
          user,
          req,
          { id: 'Alamat email akun Anda diganti', en: 'Your account email address was changed' },
          {
            id: `Alamat email akun ${user.username} diganti dari ${user.email} menjadi ${patch.email}. Jika bukan Anda, segera hubungi penyedia layanan.`,
            en: `The email address of account ${user.username} was changed from ${user.email} to ${patch.email}. If this was not you, contact your provider immediately.`,
          },
        );
      }
      return { user: publicUser(userRow(user.id)) };
    });

    app.patch('/me/preferences', async (req) => {
      const sessionUser = requireUser(req);
      const body = parse(
        z.object({
          locale: z.enum(['id', 'en']).optional(),
          theme: z.enum(['light', 'dark', 'system']).optional(),
        }),
        req.body,
        req,
      );
      if (body.locale === undefined && body.theme === undefined) {
        throw httpError.badRequest({ id: 'Kirim minimal salah satu: locale atau theme.', en: 'Send at least one of: locale or theme.' });
      }
      const user = userRow(sessionUser.id);
      const next = { locale: body.locale ?? user.locale, theme: body.theme ?? user.theme };
      if (next.locale !== user.locale || next.theme !== user.theme) {
        run('UPDATE users SET locale = ?, theme = ?, updated_at = ? WHERE id = ?', next.locale, next.theme, sqlDate(), user.id);
        audit(req, 'me.preferences', { target: user.username, details: { ...body } });
      }
      return next;
    });

    // ------------------------------------------------------------ password
    app.post('/me/password', { config: { rateLimit: { max: 15, timeWindow: '1 minute' } } }, async (req) => {
      const sessionUser = requireInteractive(req);
      const body = parse(
        z.object({
          current_password: zSecret,
          new_password: z.string().max(128),
          sign_out_others: z.boolean().default(true),
        }),
        req.body,
        req,
      );
      const user = userRow(sessionUser.id);
      const minLen = Math.max(8, Number(getSetting<{ min_password_length: number }>('security').min_password_length) || 8);
      parse(z.object({ new_password: zPassword }), { new_password: body.new_password }, req);
      if (body.new_password.length < minLen) {
        throw fieldError(req, 'new_password', { id: `Kata sandi baru minimal ${minLen} karakter.`, en: `The new password needs at least ${minLen} characters.` });
      }
      await reauthPassword(req, user, body.current_password);
      if (body.new_password === body.current_password || (await verifyPassword(body.new_password, user.password_hash))) {
        throw fieldError(req, 'new_password', { id: 'Kata sandi baru harus berbeda dari kata sandi saat ini.', en: 'The new password must differ from the current one.' });
      }
      if (body.new_password.toLowerCase().includes(user.username.toLowerCase()) && user.username.length >= 4) {
        throw fieldError(req, 'new_password', { id: 'Kata sandi tidak boleh memuat nama pengguna Anda.', en: 'The password must not contain your username.' });
      }
      const hash = await hashPassword(body.new_password);
      let signedOut = 0;
      let revokedTokens = 0;
      tx(() => {
        run(
          'UPDATE users SET password_hash = ?, password_changed_at = ?, failed_logins = 0, locked_until = NULL, updated_at = ? WHERE id = ?',
          hash,
          sqlDate(),
          sqlDate(),
          user.id,
        );
        if (body.sign_out_others) {
          // other sessions AND API tokens: a token minted with a stolen session must not survive the change
          const revoked = revokeCredentials(user.id, { keepSessionId: req.session!.id });
          signedOut = revoked.sessions;
          revokedTokens = revoked.tokens;
        }
        clearFailures(user.id);
      });
      audit(req, 'me.password.change', { target: user.username, details: { signed_out_sessions: signedOut } });
      await securityAlert(
        user,
        req,
        { id: 'Kata sandi akun Anda diubah', en: 'Your account password was changed' },
        {
          id: `Kata sandi akun ${user.username} baru saja diubah.${signedOut ? ` ${signedOut} sesi lain telah dikeluarkan.` : ''} Jika bukan Anda, segera atur ulang kata sandi.`,
          en: `The password of account ${user.username} was just changed.${signedOut ? ` ${signedOut} other session(s) were signed out.` : ''} If this was not you, reset your password immediately.`,
        },
      );
      return {
        ok: true,
        signed_out_sessions: signedOut,
        revoked_tokens: revokedTokens,
        message: pickMsg({ id: 'Kata sandi berhasil diubah.', en: 'Password changed.' }, localeOf(req)),
      };
    });

    // ------------------------------------------------------------ two-factor
    const twoFaStatus = (user: UserRow) => {
      const meta = get<{ totp_enabled_at: string | null; recovery_generated_at: string | null }>('SELECT * FROM me_user_meta WHERE user_id = ?', user.id);
      const staffRequired = user.role !== 'customer' && !!getSetting<{ require_2fa_staff: boolean }>('security').require_2fa_staff;
      return {
        enabled: !!user.totp_enabled,
        pending_setup: !user.totp_enabled && !!user.totp_secret,
        enabled_at: meta?.totp_enabled_at ?? null,
        recovery_codes_remaining: user.totp_enabled ? recoveryRemaining(user) : 0,
        recovery_generated_at: meta?.recovery_generated_at ?? null,
        required_by_policy: staffRequired,
      };
    };

    app.get('/me/2fa', async (req) => twoFaStatus(userRow(requireUser(req).id)));

    app.post('/me/2fa/setup', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
      const sessionUser = requireInteractive(req);
      const user = userRow(sessionUser.id);
      if (user.totp_enabled) {
        throw httpError.conflict({ id: 'Verifikasi dua langkah sudah aktif. Nonaktifkan dulu jika ingin mengatur ulang.', en: 'Two-factor authentication is already on. Turn it off first to set it up again.' });
      }
      const secret = totpGenerateSecret();
      const issuer = getSetting<{ panel_name?: string }>('branding').panel_name || 'Krevia Panel';
      const uri = totpUri(secret, user.username, issuer);
      // The secret is kept on the user row but 2FA stays OFF until the first code is confirmed.
      run('UPDATE users SET totp_secret = ?, totp_enabled = 0, recovery_codes = NULL, updated_at = ? WHERE id = ?', secret, sqlDate(), user.id);
      const qr = await QRCode.toDataURL(uri, { errorCorrectionLevel: 'M', margin: 1, width: 240 });
      audit(req, 'me.2fa.setup', { target: user.username });
      return { secret, otpauth_uri: uri, qr_data_url: qr, issuer, account_label: user.username };
    });

    app.post('/me/2fa/enable', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
      const sessionUser = requireInteractive(req);
      const body = parse(
        z.object({
          password: zSecret,
          code: z.string().trim().regex(/^\d{3}\s?\d{3}$/, { message: 'Masukkan 6 digit kode dari aplikasi autentikator. / Enter the 6-digit code from your authenticator app.' }),
        }),
        req.body,
        req,
      );
      const user = userRow(sessionUser.id);
      if (user.totp_enabled) {
        throw httpError.conflict({ id: 'Verifikasi dua langkah sudah aktif.', en: 'Two-factor authentication is already on.' });
      }
      if (!user.totp_secret) {
        throw httpError.badRequest({ id: 'Mulai pengaturan 2FA terlebih dahulu untuk mendapatkan kode QR.', en: 'Start the 2FA setup first to get a QR code.' });
      }
      // a stolen session cookie alone must not be able to switch 2FA on and lock the owner out
      await reauthPassword(req, user, body.password, 'password');
      checkSecondFactor(req, user, body.code, false, false);
      clearFailures(user.id);
      const codes = generateRecoveryCodes();
      tx(() => {
        run('UPDATE users SET totp_enabled = 1, recovery_codes = ?, updated_at = ? WHERE id = ?', JSON.stringify(codes.hashed), sqlDate(), user.id);
        run(
          `INSERT INTO me_user_meta (user_id, totp_enabled_at, recovery_generated_at) VALUES (?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET totp_enabled_at = excluded.totp_enabled_at, recovery_generated_at = excluded.recovery_generated_at`,
          user.id,
          sqlDate(),
          sqlDate(),
        );
        // an intruder's other sessions and tokens must not outlive the moment 2FA is turned on
        revokeCredentials(user.id, { keepSessionId: req.session!.id });
      });
      audit(req, 'me.2fa.enable', { target: user.username });
      await securityAlert(
        user,
        req,
        { id: 'Verifikasi dua langkah (2FA) diaktifkan', en: 'Two-factor authentication (2FA) was turned on' },
        { id: `2FA berhasil diaktifkan untuk akun ${user.username}.`, en: `2FA was turned on for account ${user.username}.` },
        'info',
      );
      return {
        enabled: true,
        recovery_codes: codes.plain,
        message: pickMsg({ id: 'Verifikasi dua langkah aktif. Simpan kode pemulihan di tempat yang aman; kode ini tidak akan ditampilkan lagi.', en: '2FA is on. Store your recovery codes safely; they will not be shown again.' }, localeOf(req)),
      };
    });

    app.post('/me/2fa/recovery-codes', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
      const sessionUser = requireInteractive(req);
      const body = parse(z.object({ password: zSecret, code: z.string().trim().min(6).max(32) }), req.body, req);
      const user = userRow(sessionUser.id);
      if (!user.totp_enabled) {
        throw httpError.badRequest({ id: 'Aktifkan verifikasi dua langkah terlebih dahulu.', en: 'Turn on two-factor authentication first.' });
      }
      await reauthPassword(req, user, body.password, 'password');
      checkSecondFactor(req, user, body.code, true);
      clearFailures(user.id);
      const codes = generateRecoveryCodes();
      run('UPDATE users SET recovery_codes = ?, updated_at = ? WHERE id = ?', JSON.stringify(codes.hashed), sqlDate(), user.id);
      run(
        `INSERT INTO me_user_meta (user_id, recovery_generated_at) VALUES (?, ?)
         ON CONFLICT(user_id) DO UPDATE SET recovery_generated_at = excluded.recovery_generated_at`,
        user.id,
        sqlDate(),
      );
      audit(req, 'me.2fa.recovery_regenerate', { target: user.username });
      await securityAlert(
        user,
        req,
        { id: 'Kode pemulihan 2FA dibuat ulang', en: '2FA recovery codes were regenerated' },
        { id: 'Kode pemulihan lama tidak berlaku lagi. Jika bukan Anda, segera amankan akun.', en: 'The old recovery codes no longer work. If this was not you, secure your account now.' },
      );
      return { recovery_codes: codes.plain };
    });

    app.post('/me/2fa/disable', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
      const sessionUser = requireInteractive(req);
      const body = parse(z.object({ password: zSecret, code: z.string().trim().min(6).max(32) }), req.body, req);
      const user = userRow(sessionUser.id);
      if (!user.totp_enabled) {
        throw httpError.badRequest({ id: 'Verifikasi dua langkah belum aktif.', en: 'Two-factor authentication is not on.' });
      }
      if (user.role !== 'customer' && getSetting<{ require_2fa_staff: boolean }>('security').require_2fa_staff) {
        throw httpError.forbidden({ id: 'Pengaturan keamanan server mewajibkan 2FA untuk staf, sehingga tidak dapat dinonaktifkan.', en: 'The server security policy requires 2FA for staff, so it cannot be turned off.' });
      }
      await reauthPassword(req, user, body.password, 'password');
      checkSecondFactor(req, user, body.code, true);
      clearFailures(user.id);
      tx(() => {
        run('UPDATE users SET totp_secret = NULL, totp_enabled = 0, recovery_codes = NULL, updated_at = ? WHERE id = ?', sqlDate(), user.id);
        run('DELETE FROM me_user_meta WHERE user_id = ?', user.id);
        revokeCredentials(user.id, { keepSessionId: req.session!.id });
      });
      audit(req, 'me.2fa.disable', { target: user.username });
      await securityAlert(
        user,
        req,
        { id: 'Verifikasi dua langkah (2FA) dinonaktifkan', en: 'Two-factor authentication (2FA) was turned off' },
        { id: `2FA dinonaktifkan untuk akun ${user.username}. Jika bukan Anda, segera ganti kata sandi.`, en: `2FA was turned off for account ${user.username}. If this was not you, change your password now.` },
      );
      return { enabled: false };
    });

    // ------------------------------------------------------------ sessions
    app.get('/me/sessions', async (req) => {
      const user = requireUser(req);
      const rows = all(
        `SELECT * FROM sessions WHERE user_id = ? AND mfa_pending = 0 AND expires_at > ? ORDER BY last_seen_at DESC, created_at DESC`,
        user.id,
        sqlDate(),
      );
      const current = req.session?.id;
      const items = rows.map((r) => serializeSession(r, current));
      // current session first
      items.sort((a, b) => Number(b.current) - Number(a.current));
      return { items, total: items.length };
    });

    app.post('/me/sessions/revoke-others', async (req) => {
      const user = requireInteractive(req);
      const revoked = run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', user.id, req.session!.id).changes;
      audit(req, 'me.sessions.revoke_others', { target: user.username, details: { revoked } });
      return { ok: true, revoked };
    });

    app.delete('/me/sessions/:id', async (req) => {
      const user = requireInteractive(req);
      const sid = String((req.params as any).id ?? '');
      if (!/^[0-9a-f]{20}$/.test(sid)) throw httpError.notFound({ id: 'Sesi tidak ditemukan.', en: 'Session not found.' });
      const row = get<{ id: string }>('SELECT id FROM sessions WHERE user_id = ? AND substr(id, 1, ?) = ?', user.id, SESSION_ID_LEN, sid);
      if (!row) throw httpError.notFound({ id: 'Sesi tidak ditemukan.', en: 'Session not found.' });
      if (row.id === req.session!.id) {
        throw httpError.badRequest({ id: 'Ini sesi yang sedang Anda pakai. Gunakan tombol Keluar untuk mengakhirinya.', en: 'This is the session you are using. Use Sign out to end it.' });
      }
      run('DELETE FROM sessions WHERE id = ?', row.id);
      audit(req, 'me.sessions.revoke', { target: user.username, details: { session: sid } });
      return { ok: true };
    });

    // ------------------------------------------------------------ API tokens
    app.get('/me/tokens', async (req) => {
      const user = requireInteractive(req);
      const items = all(`${TOKEN_SELECT} WHERE t.user_id = ? ORDER BY t.id DESC`, user.id).map(serializeToken);
      return { items, total: items.length, max: MAX_TOKENS_PER_USER };
    });

    const zTokenBase = {
      name: z.string().trim().min(2, { message: 'Nama token minimal 2 karakter. / Token name needs at least 2 characters.' }).max(60),
      read_only: z.boolean(),
      ip_allowlist: z.array(zIpOrCidr).max(MAX_IPS_PER_TOKEN),
      account_id: z.coerce.number().int().positive().nullable(),
    };

    /** Validate + authorise the optional hosting-account restriction (404 foreign, 423 suspended). */
    function checkTokenAccount(req: FastifyRequest, accountId: number | null | undefined): AccountRow | null {
      if (!accountId) return null;
      return loadAccount(req, accountId, { write: true });
    }

    function expiryFrom(req: FastifyRequest, b: { expires_at?: string | null; expires_in_days?: number | null }): string | null | undefined {
      if (b.expires_at !== undefined && b.expires_at !== null) {
        const e = normalizeExpiry(b.expires_at);
        if (!e) throw fieldError(req, 'expires_at', { id: 'Tanggal kedaluwarsa tidak valid.', en: 'Invalid expiry date.' });
        if (e <= sqlDate()) throw fieldError(req, 'expires_at', { id: 'Tanggal kedaluwarsa harus di masa depan.', en: 'The expiry date must be in the future.' });
        if (e > sqlDate(addDays(new Date(), 365 * 5 + 2))) throw fieldError(req, 'expires_at', { id: 'Masa berlaku token maksimal 5 tahun.', en: 'A token can be valid for 5 years at most.' });
        return e;
      }
      if (b.expires_in_days) return sqlDate(addDays(new Date(), b.expires_in_days));
      if (b.expires_at === null || b.expires_in_days === null) return null;
      return undefined;
    }

    app.post('/me/tokens', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
      const user = requireInteractive(req);
      const body = parse(
        z.object({
          ...zTokenBase,
          read_only: zTokenBase.read_only.default(false),
          ip_allowlist: zTokenBase.ip_allowlist.default([]),
          account_id: zTokenBase.account_id.optional(),
          expires_at: z.string().trim().max(40).nullable().optional(),
          expires_in_days: z.coerce.number().int().min(1).max(1826).nullable().optional(),
        }),
        req.body,
        req,
      );
      const count = Number(scalar('SELECT COUNT(*) FROM api_tokens WHERE user_id = ?', user.id) ?? 0);
      if (count >= MAX_TOKENS_PER_USER) {
        throw httpError.limit({ id: `Maksimal ${MAX_TOKENS_PER_USER} token API per pengguna. Hapus token yang tidak dipakai.`, en: `At most ${MAX_TOKENS_PER_USER} API tokens per user. Revoke tokens you no longer use.` });
      }
      if (get('SELECT 1 FROM api_tokens WHERE user_id = ? AND name = ? COLLATE NOCASE', user.id, body.name)) {
        throw httpError.conflict(TOKEN_NAME_TAKEN, { fields: { name: pickMsg(TOKEN_NAME_TAKEN, localeOf(req)) } });
      }
      const account = checkTokenAccount(req, body.account_id);
      const expires = expiryFrom(req, body) ?? null;
      const ips = [...new Set(body.ip_allowlist)];
      // Format: kp_ + 43 url-safe chars (256 bit). Only sha256(token) is stored; core authenticate() hashes the Bearer value.
      const token = `kp_${randomToken(32)}`;
      const id = insert('api_tokens', {
        user_id: user.id,
        name: body.name,
        token_hash: sha256(token),
        token_prefix: token.slice(0, 11),
        account_id: account?.id ?? null,
        read_only: body.read_only,
        ip_allowlist: ips,
        expires_at: expires,
      });
      audit(req, 'me.token.create', {
        accountId: account?.id,
        target: body.name,
        details: { id, read_only: body.read_only, ips: ips.length, account: account?.username ?? null, expires_at: expires },
      });
      await securityAlert(
        userRow(user.id),
        req,
        { id: 'Token API baru dibuat', en: 'A new API token was created' },
        { id: `Token API "${body.name}" dibuat${body.read_only ? ' (hanya-baca)' : ''}. Jika bukan Anda, segera cabut di halaman Token API.`, en: `API token "${body.name}" was created${body.read_only ? ' (read-only)' : ''}. If this was not you, revoke it on the API tokens page.` },
        'info',
      );
      reply.code(201);
      return { token: serializeToken(ownToken(user.id, id)), secret: token };
    });

    app.patch('/me/tokens/:id', async (req) => {
      const user = requireInteractive(req);
      const row = ownToken(user.id, (req.params as any).id);
      const body = parse(
        z.object({
          name: zTokenBase.name.optional(),
          read_only: zTokenBase.read_only.optional(),
          ip_allowlist: zTokenBase.ip_allowlist.optional(),
          account_id: zTokenBase.account_id.optional(),
          expires_at: z.string().trim().max(40).nullable().optional(),
          expires_in_days: z.coerce.number().int().min(1).max(1826).nullable().optional(),
        }),
        req.body,
        req,
      );
      const patch: Record<string, any> = {};
      if (body.name !== undefined && body.name !== row.name) {
        if (get('SELECT 1 FROM api_tokens WHERE user_id = ? AND name = ? COLLATE NOCASE AND id <> ?', user.id, body.name, row.id)) {
          throw httpError.conflict(TOKEN_NAME_TAKEN, { fields: { name: pickMsg(TOKEN_NAME_TAKEN, localeOf(req)) } });
        }
        patch.name = body.name;
      }
      if (body.read_only !== undefined) patch.read_only = body.read_only;
      if (body.ip_allowlist !== undefined) patch.ip_allowlist = [...new Set(body.ip_allowlist)];
      if (body.account_id !== undefined) {
        const account = checkTokenAccount(req, body.account_id);
        patch.account_id = account?.id ?? null;
      }
      const expiry = expiryFrom(req, body);
      if (expiry !== undefined) patch.expires_at = expiry;
      if (!Object.keys(patch).length) {
        throw httpError.badRequest({ id: 'Tidak ada perubahan yang dikirim.', en: 'No changes were submitted.' });
      }
      const cols = Object.keys(patch);
      run(
        `UPDATE api_tokens SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`,
        ...cols.map((c) => (c === 'ip_allowlist' ? JSON.stringify(patch[c]) : typeof patch[c] === 'boolean' ? Number(patch[c]) : patch[c])),
        row.id,
      );
      audit(req, 'me.token.update', { accountId: patch.account_id ?? row.account_id ?? undefined, target: patch.name ?? row.name, details: { id: row.id, fields: cols } });
      return { token: serializeToken(ownToken(user.id, row.id)) };
    });

    app.delete('/me/tokens/:id', async (req) => {
      const user = requireInteractive(req);
      const row = ownToken(user.id, (req.params as any).id);
      run('DELETE FROM api_tokens WHERE id = ?', row.id);
      audit(req, 'me.token.revoke', { accountId: row.account_id ?? undefined, target: row.name, details: { id: row.id } });
      return { ok: true };
    });

    // ------------------------------------------------------------ notifications
    app.get('/me/notifications', async (req) => {
      const user = requireUser(req);
      const q = listQuery(req);
      const raw = (req.query ?? {}) as Record<string, string | undefined>;
      const where = ['user_id = ?'];
      const params: (string | number)[] = [user.id];
      if (truthy(raw.unread)) where.push('read_at IS NULL');
      if (['info', 'success', 'warning', 'danger'].includes(raw.level ?? '')) {
        where.push('level = ?');
        params.push(raw.level!);
      }
      if (q.search) {
        where.push(`(title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\')`);
        const t = `%${likeTerm(q.search)}%`;
        params.push(t, t);
      }
      const page = paginate<any>(`SELECT id, level, title, body, link, read_at, created_at FROM notifications WHERE ${where.join(' AND ')}`, params, {
        page: q.page,
        perPage: q.perPage,
        orderBy: 'created_at DESC, id DESC',
      });
      return {
        ...page,
        items: page.items.map((n) => ({ ...n, read: !!n.read_at })),
        unread: Number(scalar('SELECT COUNT(*) FROM notifications WHERE user_id = ? AND read_at IS NULL', user.id) ?? 0),
      };
    });

    app.get('/me/notifications/unread-count', async (req) => {
      const user = requireUser(req);
      return { unread: Number(scalar('SELECT COUNT(*) FROM notifications WHERE user_id = ? AND read_at IS NULL', user.id) ?? 0) };
    });

    const ownNotification = (userId: number, id: unknown) => {
      const row = get<{ id: number; read_at: string | null }>('SELECT id, read_at FROM notifications WHERE id = ? AND user_id = ?', Number(id) || 0, userId);
      if (!row) throw httpError.notFound({ id: 'Notifikasi tidak ditemukan.', en: 'Notification not found.' });
      return row;
    };

    // read-all must be registered before /:id/read so the static segment wins (find-my-way prefers static anyway)
    app.post('/me/notifications/read-all', async (req) => {
      const user = requireUser(req);
      const marked = run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', sqlDate(), user.id).changes;
      if (marked) audit(req, 'me.notifications.read_all', { target: user.username, details: { marked } });
      return { ok: true, marked, unread: 0 };
    });

    app.post('/me/notifications/:id/read', async (req) => {
      const user = requireUser(req);
      const row = ownNotification(user.id, (req.params as any).id);
      if (!row.read_at) run('UPDATE notifications SET read_at = ? WHERE id = ?', sqlDate(), row.id);
      return { ok: true, unread: Number(scalar('SELECT COUNT(*) FROM notifications WHERE user_id = ? AND read_at IS NULL', user.id) ?? 0) };
    });

    app.delete('/me/notifications/:id', async (req) => {
      const user = requireUser(req);
      const row = ownNotification(user.id, (req.params as any).id);
      run('DELETE FROM notifications WHERE id = ?', row.id);
      audit(req, 'me.notifications.delete', { target: user.username, details: { id: row.id } });
      return { ok: true, unread: Number(scalar('SELECT COUNT(*) FROM notifications WHERE user_id = ? AND read_at IS NULL', user.id) ?? 0) };
    });

    // clear every notification that was already read
    app.delete('/me/notifications', async (req) => {
      const user = requireUser(req);
      const deleted = run('DELETE FROM notifications WHERE user_id = ? AND read_at IS NOT NULL', user.id).changes;
      if (deleted) audit(req, 'me.notifications.clear', { target: user.username, details: { deleted } });
      return { ok: true, deleted };
    });

    const prefsOf = (userId: number) => {
      const rows = all<{ category: string; email: number }>('SELECT category, email FROM me_notification_prefs WHERE user_id = ?', userId);
      const map = new Map(rows.map((r) => [r.category, !!r.email]));
      return NOTIFICATION_CATEGORIES.map((key) => ({
        key,
        label: CATEGORY_LABELS[key].label,
        description: CATEGORY_LABELS[key].description,
        email: LOCKED_CATEGORIES.has(key) ? true : (map.get(key) ?? true),
        locked: LOCKED_CATEGORIES.has(key),
      }));
    };
    const localizePrefs = (req: FastifyRequest, list: ReturnType<typeof prefsOf>) =>
      list.map((p) => ({ ...p, label: pickMsg(p.label, localeOf(req)), description: pickMsg(p.description, localeOf(req)) }));

    app.get('/me/notification-preferences', async (req) => {
      const user = requireUser(req);
      return { categories: localizePrefs(req, prefsOf(user.id)) };
    });

    app.put('/me/notification-preferences', async (req) => {
      const user = requireUser(req);
      const shape = Object.fromEntries(NOTIFICATION_CATEGORIES.map((c) => [c, z.boolean().optional()]));
      const body = parse(z.object({ email: z.object(shape).strict() }), req.body, req);
      const changed: Record<string, boolean> = {};
      tx(() => {
        for (const [cat, value] of Object.entries(body.email) as [NotificationCategory, boolean | undefined][]) {
          if (value === undefined) continue;
          if (LOCKED_CATEGORIES.has(cat) && value === false) {
            throw fieldError(req, `email.${cat}`, { id: 'Notifikasi keamanan tidak dapat dimatikan.', en: 'Security notifications cannot be turned off.' });
          }
          run(
            `INSERT INTO me_notification_prefs (user_id, category, email, updated_at) VALUES (?, ?, ?, ?)
             ON CONFLICT(user_id, category) DO UPDATE SET email = excluded.email, updated_at = excluded.updated_at`,
            user.id,
            cat,
            value ? 1 : 0,
            sqlDate(),
          );
          changed[cat] = value;
        }
      });
      if (Object.keys(changed).length) audit(req, 'me.notification_prefs', { target: user.username, details: changed });
      return { categories: localizePrefs(req, prefsOf(user.id)) };
    });

    // ------------------------------------------------------------ login history, activity, overview
    app.get('/me/login-history', async (req) => {
      const sessionUser = requireUser(req);
      const user = userRow(sessionUser.id);
      const q = listQuery(req);
      const raw = (req.query ?? {}) as Record<string, string | undefined>;
      const where = [`(user_id = ? OR (user_id IS NULL AND username = ? COLLATE NOCASE))`];
      const params: (string | number)[] = [user.id, user.username];
      if (raw.success === '1' || raw.success === 'true') where.push('success = 1');
      if (raw.success === '0' || raw.success === 'false') where.push('success = 0');
      if (q.search) {
        where.push(`(ip LIKE ? ESCAPE '\\' OR user_agent LIKE ? ESCAPE '\\')`);
        const t = `%${likeTerm(q.search)}%`;
        params.push(t, t);
      }
      const page = paginate<any>(`SELECT id, ip, success, reason, user_agent, created_at FROM login_attempts WHERE ${where.join(' AND ')}`, params, {
        page: q.page,
        perPage: q.perPage,
        orderBy: 'created_at DESC, id DESC',
      });
      const locale = localeOf(req);
      return {
        ...page,
        items: page.items.map((r) => {
          const dev = parseUserAgent(r.user_agent);
          return {
            id: r.id,
            ip: r.ip,
            success: !!r.success,
            reason: r.reason,
            reason_label: LOGIN_REASONS[r.reason] ? pickMsg(LOGIN_REASONS[r.reason].label, locale) : (r.reason ?? ''),
            browser: dev.browser,
            os: dev.os,
            device: dev.device,
            label: dev.label,
            user_agent: r.user_agent,
            created_at: r.created_at,
          };
        }),
      };
    });

    app.get('/me/activity', async (req) => {
      const user = requireUser(req);
      const q = listQuery(req);
      const where = ['user_id = ?'];
      const params: (string | number)[] = [user.id];
      if (q.search) {
        where.push(`(action LIKE ? ESCAPE '\\' OR target LIKE ? ESCAPE '\\')`);
        const t = `%${likeTerm(q.search)}%`;
        params.push(t, t);
      }
      const page = paginate<any>(`SELECT id, action, target, account_id, details, ip, impersonator_id, created_at FROM audit_log WHERE ${where.join(' AND ')}`, params, {
        page: q.page,
        perPage: q.perPage,
        orderBy: 'created_at DESC, id DESC',
      });
      return {
        ...page,
        items: page.items.map(({ impersonator_id, ...r }) => ({ ...r, details: json(r.details, {}), impersonated: !!impersonator_id })),
      };
    });

    app.get('/me/security', async (req) => {
      const sessionUser = requireUser(req);
      const user = userRow(sessionUser.id);
      const locale = localeOf(req);
      const tfa = twoFaStatus(user);
      const now = sqlDate();
      const sessions = Number(scalar('SELECT COUNT(*) FROM sessions WHERE user_id = ? AND mfa_pending = 0 AND expires_at > ?', user.id, now) ?? 0);
      const tokens = Number(scalar('SELECT COUNT(*) FROM api_tokens WHERE user_id = ? AND (expires_at IS NULL OR expires_at > ?)', user.id, now) ?? 0);
      const since30 = sqlDate(addDays(new Date(), -30));
      const failed30 = Number(scalar('SELECT COUNT(*) FROM login_attempts WHERE (user_id = ? OR (user_id IS NULL AND username = ? COLLATE NOCASE)) AND success = 0 AND created_at > ?', user.id, user.username, since30) ?? 0);
      const changedAt = user.password_changed_at ?? user.created_at;
      const ageDays = Math.max(0, Math.floor((Date.now() - new Date(`${changedAt.replace(' ', 'T')}Z`).getTime()) / 86_400_000));
      const warnings: { code: string; level: 'info' | 'warning' | 'danger'; message: string }[] = [];
      const warn = (code: string, level: 'info' | 'warning' | 'danger', msg: Msg) => warnings.push({ code, level, message: pickMsg(msg, locale) });
      if (!tfa.enabled) {
        warn('no_2fa', user.role === 'customer' ? 'warning' : 'danger', { id: 'Verifikasi dua langkah (2FA) belum aktif. Aktifkan untuk melindungi akun Anda.', en: 'Two-factor authentication (2FA) is off. Turn it on to protect your account.' });
      } else if (tfa.recovery_codes_remaining <= 2) {
        warn('few_recovery_codes', 'warning', { id: `Sisa kode pemulihan ${tfa.recovery_codes_remaining}. Buat kode baru agar tidak terkunci.`, en: `Only ${tfa.recovery_codes_remaining} recovery code(s) left. Generate new ones so you do not get locked out.` });
      }
      if (ageDays > 365) warn('old_password', 'info', { id: `Kata sandi belum diganti selama ${ageDays} hari. Pertimbangkan untuk menggantinya.`, en: `Your password has not changed for ${ageDays} days. Consider changing it.` });
      if (failed30 >= 5) warn('failed_logins', 'warning', { id: `${failed30} percobaan login gagal dalam 30 hari terakhir. Periksa riwayat login.`, en: `${failed30} failed sign-in attempts in the last 30 days. Check your login history.` });
      if (sessions > 5) warn('many_sessions', 'info', { id: `Ada ${sessions} sesi aktif. Keluarkan sesi yang tidak Anda kenali.`, en: `You have ${sessions} active sessions. Sign out the ones you do not recognise.` });
      const lastOk = get<{ ip: string; created_at: string; user_agent: string }>(
        `SELECT ip, created_at, user_agent FROM login_attempts WHERE user_id = ? AND success = 1 AND reason = 'ok' ORDER BY created_at DESC, id DESC LIMIT 1`,
        user.id,
      );
      return {
        two_factor: tfa,
        password: { changed_at: user.password_changed_at, age_days: ageDays },
        active_sessions: sessions,
        api_tokens: tokens,
        failed_logins_30d: failed30,
        last_login: { at: user.last_login_at, ip: user.last_login_ip },
        last_successful_login: lastOk ? { at: lastOk.created_at, ip: lastOk.ip, label: parseUserAgent(lastOk.user_agent).label } : null,
        warnings,
      };
    });
  },

  hooks: {
    'user.deleting': async ({ user }) => {
      // FK cascades clear me_* tables; make sure core per-user data is gone too
      run('DELETE FROM api_tokens WHERE user_id = ?', user.id);
      run('DELETE FROM sessions WHERE user_id = ?', user.id);
    },
  },

  timers: [
    {
      name: 'cleanup',
      everyMs: 6 * 3600_000,
      run: async () => {
        run('DELETE FROM me_reauth_failures WHERE created_at < ?', sqlDate(addDays(new Date(), -1)));
        run('DELETE FROM api_tokens WHERE expires_at IS NOT NULL AND expires_at < ?', sqlDate(addDays(new Date(), -90)));
        run('DELETE FROM notifications WHERE read_at IS NOT NULL AND read_at < ?', sqlDate(addDays(new Date(), -180)));
      },
    },
  ],

  seed: seedMe,
});

