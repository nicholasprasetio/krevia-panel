/**
 * Authentication, sessions, 2FA (TOTP) and authorization guards.
 *
 * Guards to call at the top of route handlers:
 *   const user = requireUser(req)                       // any signed-in user
 *   requireRole(req, 'super_admin')                     // role check
 *   requirePerm(req, 'accounts.create')                 // super admin, or admin with that reseller privilege
 *   const account = loadAccount(req, id, { feature: 'email', write: true })  // hosting-account scoped access
 *   const { where, params } = accountScope(user, 'a')   // SQL filter for listing accounts
 */
import { createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { BlockList, isIP } from 'node:net';
import { promisify } from 'node:util';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.ts';
import { db, ensureColumn, get, json, run } from './db.ts';
import { accountHasFeature, listAdminPermissions } from './features.ts';
import type { ServerSettings } from './settings.ts';
import { HttpError, httpError } from './http.ts';
import { getSetting, type SecuritySettings } from './settings.ts';
import type { AccountRow, Role, SessionUser, UserRow } from './types.ts';
import { addHours, randomToken, sha256, sqlDate } from './util.ts';

declare module 'fastify' {
  interface FastifyRequest {
    user?: SessionUser;
    session?: SessionRow;
    apiToken?: ApiTokenRow;
  }
}

export interface SessionRow {
  id: string;
  user_id: number;
  impersonator_id: number | null;
  mfa_pending: number;
  ip: string | null;
  user_agent: string | null;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
}

export interface ApiTokenRow {
  id: number;
  user_id: number;
  name: string;
  token_hash: string;
  token_prefix: string;
  account_id: number | null;
  read_only: number;
  ip_allowlist: string;
  last_used_at: string | null;
  expires_at: string | null;
  created_at: string;
}

export const SESSION_COOKIE = 'kp_sid';
export const ORIGINAL_SESSION_COOKIE = 'kp_sid_orig';

// ---------------------------------------------------------------- passwords
const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, keylen: number, opts: object) => Promise<Buffer>;
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 64, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length, {
    N: Number(N),
    r: Number(r),
    p: Number(p),
    maxmem: 64 * 1024 * 1024,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// ---------------------------------------------------------------- TOTP (RFC 6238)
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function hotp(secret: Buffer, counter: number): string {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', secret).update(buf).digest();
  const offset = h[h.length - 1] & 0xf;
  const code = ((h[offset] & 0x7f) << 24) | (h[offset + 1] << 16) | (h[offset + 2] << 8) | h[offset + 3];
  return String(code % 1_000_000).padStart(6, '0');
}

export function totpGenerateSecret(): string {
  return base32Encode(randomBytes(20));
}

export function totpCode(secret: string, at = Date.now()): string {
  return hotp(base32Decode(secret), Math.floor(at / 30_000));
}

/** The accepted TOTP time step (counter) for `code`, or null. Window is in 30 s steps either side of now. */
export function totpMatchStep(secret: string, code: string, window = 1): number | null {
  const clean = String(code).replace(/\s/g, '');
  if (!/^\d{6}$/.test(clean)) return null;
  const counter = Math.floor(Date.now() / 30_000);
  const key = base32Decode(secret);
  let found: number | null = null;
  for (let i = -window; i <= window; i++) {
    const candidate = hotp(key, counter + i);
    if (timingSafeEqual(Buffer.from(candidate), Buffer.from(clean))) found = counter + i; // no early exit: constant work
  }
  return found;
}

export function totpVerify(secret: string, code: string, window = 1): boolean {
  return totpMatchStep(secret, code, window) !== null;
}

let authTablesReady = false;
/** Lazily adds the columns/tables the auth helpers need (idempotent; every module may call the helpers). */
function ensureAuthTables() {
  if (authTablesReady) return;
  ensureColumn('users', 'totp_last_step', 'INTEGER');
  db.exec(`CREATE TABLE IF NOT EXISTS auth_throttle (
    key TEXT PRIMARY KEY,
    fails INTEGER NOT NULL DEFAULT 0,
    locked_until TEXT,
    updated_at TEXT NOT NULL
  )`);
  authTablesReady = true;
}

/**
 * Verify a TOTP code and consume its time step: a code (or an older one) that was already accepted for this user is
 * rejected, so a shoulder-surfed or proxied code cannot be replayed. The check-and-set is one atomic UPDATE.
 */
export function totpConsume(userId: number, secret: string, code: string): boolean {
  const step = totpMatchStep(secret, code);
  if (step === null) return false;
  ensureAuthTables();
  return run('UPDATE users SET totp_last_step = ? WHERE id = ? AND (totp_last_step IS NULL OR totp_last_step < ?)', step, userId, step).changes === 1;
}

// ---------------------------------------------------------------- failure throttle (atomic counters)
export interface ThrottleState {
  fails: number;
  locked: boolean;
  lockedUntil: string | null;
}

/** Current state of a counter (a stale window counts as zero). */
export function throttleState(key: string, windowMinutes: number): ThrottleState {
  ensureAuthTables();
  const row = get<{ fails: number; locked_until: string | null; updated_at: string }>('SELECT * FROM auth_throttle WHERE key = ?', key);
  if (!row) return { fails: 0, locked: false, lockedUntil: null };
  const now = sqlDate();
  const locked = !!row.locked_until && row.locked_until > now;
  const stale = row.updated_at < sqlDate(addHours(new Date(), -windowMinutes / 60));
  return { fails: stale && !locked ? 0 : row.fails, locked, lockedUntil: locked ? row.locked_until : null };
}

/**
 * Count one failure atomically (UPDATE ... RETURNING semantics via upsert) and lock the key for `lockMinutes`
 * when the count reaches `max`. Returns the new state.
 */
export function throttleFail(key: string, max: number, lockMinutes: number, windowMinutes = lockMinutes): ThrottleState {
  ensureAuthTables();
  const now = sqlDate();
  const staleBefore = sqlDate(addHours(new Date(), -windowMinutes / 60));
  const row = get<{ fails: number }>(
    `INSERT INTO auth_throttle (key, fails, updated_at) VALUES (?, 1, ?)
     ON CONFLICT(key) DO UPDATE SET
       fails = CASE WHEN auth_throttle.updated_at < ? AND (auth_throttle.locked_until IS NULL OR auth_throttle.locked_until <= ?) THEN 1 ELSE auth_throttle.fails + 1 END,
       updated_at = excluded.updated_at
     RETURNING fails`,
    key, now, staleBefore, now,
  )!;
  if (row.fails >= max) {
    const until = sqlDate(addHours(new Date(), lockMinutes / 60));
    run('UPDATE auth_throttle SET locked_until = ?, fails = 0 WHERE key = ?', until, key);
    return { fails: row.fails, locked: true, lockedUntil: until };
  }
  return { fails: row.fails, locked: false, lockedUntil: null };
}

export function throttleClear(...keys: string[]) {
  ensureAuthTables();
  for (const k of keys) run('DELETE FROM auth_throttle WHERE key = ?', k);
}

/** Remove expired throttle rows (called from the login path now and then). */
export function throttlePrune() {
  ensureAuthTables();
  run('DELETE FROM auth_throttle WHERE updated_at < ? AND (locked_until IS NULL OR locked_until < ?)', sqlDate(addHours(new Date(), -48)), sqlDate());
}

/**
 * End every credential of a user after a password change/reset or a 2FA change: sessions (except `keepSessionId`)
 * and API tokens. A stolen session or token must not survive the remediation.
 */
export function revokeCredentials(userId: number, opts: { keepSessionId?: string; tokens?: boolean } = {}): { sessions: number; tokens: number } {
  const sessions = opts.keepSessionId
    ? run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', userId, opts.keepSessionId).changes
    : run('DELETE FROM sessions WHERE user_id = ?', userId).changes;
  const tokens = opts.tokens === false ? 0 : run('DELETE FROM api_tokens WHERE user_id = ?', userId).changes;
  // sessions where this user is the impersonator die with the credentials too
  run('DELETE FROM sessions WHERE impersonator_id = ?', userId);
  return { sessions, tokens };
}

export function totpUri(secret: string, label: string, issuer: string): string {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(label)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

// ---------------------------------------------------------------- sessions
export function toSessionUser(u: UserRow): SessionUser {
  return {
    id: u.id,
    role: u.role,
    username: u.username,
    email: u.email,
    name: u.name,
    parent_id: u.parent_id,
    locale: u.locale === 'en' ? 'en' : 'id',
    theme: u.theme,
    status: u.status,
    totp_enabled: !!u.totp_enabled,
    permissions: json<string[]>(u.permissions, []),
    limits: json(u.limits, {}),
  };
}

export function createSession(
  userId: number,
  req: FastifyRequest,
  opts: { impersonatorId?: number | null; mfaPending?: boolean } = {},
): string {
  const token = randomToken(32);
  const ttl = getSetting<SecuritySettings>('security').session_ttl_hours || config.sessionTtlHours;
  run(
    `INSERT INTO sessions (id, user_id, impersonator_id, mfa_pending, ip, user_agent, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    sha256(token),
    userId,
    opts.impersonatorId ?? null,
    opts.mfaPending ? 1 : 0,
    req.ip,
    String(req.headers['user-agent'] ?? '').slice(0, 300),
    sqlDate(addHours(new Date(), opts.mfaPending ? 0.25 : ttl)),
  );
  return token;
}

export function destroySessionByToken(token: string | undefined) {
  if (token) run('DELETE FROM sessions WHERE id = ?', sha256(token));
}

export function setSessionCookie(reply: FastifyReply, token: string, name = SESSION_COOKIE) {
  const ttl = getSetting<SecuritySettings>('security').session_ttl_hours || config.sessionTtlHours;
  reply.setCookie(name, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: !!(config.tlsCert || config.trustProxy) && config.isProd,
    maxAge: ttl * 3600,
  });
}

export function clearSessionCookie(reply: FastifyReply, name = SESSION_COOKIE) {
  reply.clearCookie(name, { path: '/' });
}

/** True when `ip` equals one of the entries or falls inside a CIDR entry (IPv4/IPv6; ::ffff:a.b.c.d is treated as IPv4). */
export function ipAllowed(ip: string, allow: string[]): boolean {
  const addr = ip.toLowerCase().startsWith('::ffff:') && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip;
  const family = isIP(addr);
  if (!family) return false;
  for (const raw of allow) {
    const entry = String(raw).trim();
    const [base, bits] = entry.split('/');
    const baseFamily = isIP(base);
    if (!baseFamily || baseFamily !== family) continue;
    if (bits === undefined) {
      if (base.toLowerCase() === addr.toLowerCase()) return true;
      continue;
    }
    const n = Number(bits);
    if (!Number.isInteger(n) || n < 0 || n > (family === 4 ? 32 : 128)) continue;
    const list = new BlockList();
    list.addSubnet(base, n, family === 4 ? 'ipv4' : 'ipv6');
    if (list.check(addr, family === 4 ? 'ipv4' : 'ipv6')) return true;
  }
  return false;
}

/** Panel security policy (settings module): staff (super admin / reseller) may only use the panel from the allowlisted IPs. */
export function staffIpBlocked(user: Pick<UserRow, 'role'>, ip: string): boolean {
  if (user.role === 'customer') return false;
  const list = getSetting<SecuritySettings>('security').admin_ip_allowlist;
  return Array.isArray(list) && list.length > 0 && !ipAllowed(ip, list);
}

/**
 * Paths a user without 2FA may still call while the "require 2FA" policy is on (login, enrolment, branding).
 * API tokens get no exemption at all, and /api/me/tokens is never exempt: a session that still owes 2FA must not be
 * able to mint a token that skips the policy.
 */
const TWO_FACTOR_EXEMPT = /^\/api\/(auth|me|meta|branding)(\/|\?|$)/;
const TWO_FACTOR_EXEMPT_TOKEN = /^\/api\/(meta|branding)(\/|\?|$)/;
const TOKENS_PATH = /^\/api\/me\/tokens(\/|\?|$)/;

/** Panel security policy (settings module): does `user` still owe 2FA (require_2fa_staff / require_2fa_customers)? */
export function owesTwoFactor(user: Pick<SessionUser, 'role' | 'totp_enabled'>): boolean {
  if (user.totp_enabled) return false;
  const sec = getSetting<SecuritySettings & { require_2fa_customers?: boolean }>('security');
  return user.role === 'customer' ? !!sec.require_2fa_customers : !!sec.require_2fa_staff;
}

/**
 * An impersonation session is judged by its impersonator (checked in authenticate), so it is not blocked here: a
 * staff member who owes 2FA can neither start an impersonation nor keep one alive.
 */
function twoFactorMissing(req: FastifyRequest, user: SessionUser): boolean {
  if (req.session?.impersonator_id) return false;
  return owesTwoFactor(user);
}

export function twoFactorRequiredError(): HttpError {
  return new HttpError(403, 'two_factor_required', {
    id: 'Kebijakan keamanan panel mewajibkan verifikasi dua langkah (2FA). Aktifkan 2FA di menu Keamanan Akun terlebih dahulu.',
    en: 'The panel security policy requires two-factor authentication. Enable 2FA under Account Security first.',
  });
}

/** Longest a session may live regardless of activity (sliding expiry otherwise keeps a stolen cookie alive forever). */
function sessionMaxHours(role: Role, impersonated: boolean): number {
  const sec = getSetting<SecuritySettings & { session_max_hours?: number; staff_session_max_hours?: number }>('security');
  if (impersonated) return IMPERSONATION_MAX_HOURS;
  const configured = role === 'customer' ? Number(sec.session_max_hours) : Number(sec.staff_session_max_hours);
  if (Number.isFinite(configured) && configured > 0) return configured;
  return role === 'customer' ? 30 * 24 : 7 * 24;
}
export const IMPERSONATION_MAX_HOURS = 2;

/**
 * onRequest hook: resolves req.user from the session cookie or an API token
 * ("Authorization: Bearer kp_..."). Never throws; guards decide.
 */
export async function authenticate(req: FastifyRequest) {
  const header = String(req.headers.authorization ?? '');
  if (header.startsWith('Bearer ')) {
    const token = header.slice(7).trim();
    const row = get<ApiTokenRow>('SELECT * FROM api_tokens WHERE token_hash = ?', sha256(token));
    if (!row) return;
    if (row.expires_at && row.expires_at < sqlDate()) return;
    const allow = json<string[]>(row.ip_allowlist, []);
    if (allow.length && !ipAllowed(req.ip, allow)) return;
    const user = get<UserRow>('SELECT * FROM users WHERE id = ?', row.user_id);
    if (!user || user.status !== 'active') return;
    if (staffIpBlocked(user, req.ip)) return;
    req.user = toSessionUser(user);
    req.apiToken = row;
    run('UPDATE api_tokens SET last_used_at = ? WHERE id = ?', sqlDate(), row.id);
    return;
  }
  const token = (req.cookies as Record<string, string | undefined> | undefined)?.[SESSION_COOKIE];
  if (!token) return;
  const session = get<SessionRow>('SELECT * FROM sessions WHERE id = ?', sha256(token));
  if (!session) return;
  if (session.expires_at < sqlDate()) {
    run('DELETE FROM sessions WHERE id = ?', session.id);
    return;
  }
  req.session = session;
  if (session.mfa_pending) return; // only /api/auth/2fa may continue
  const user = get<UserRow>('SELECT * FROM users WHERE id = ?', session.user_id);
  if (!user || user.status !== 'active') return;
  // absolute lifetime: activity keeps a session alive, but never beyond this age
  if (session.created_at < sqlDate(addHours(new Date(), -sessionMaxHours(user.role, !!session.impersonator_id)))) {
    run('DELETE FROM sessions WHERE id = ?', session.id);
    req.session = undefined;
    return;
  }
  if (staffIpBlocked(user, req.ip)) return;
  if (session.impersonator_id) {
    // an impersonation only lives as long as the impersonator is an active staff member who may still do it
    const imp = get<UserRow>('SELECT * FROM users WHERE id = ?', session.impersonator_id);
    const impUser = imp ? toSessionUser(imp) : undefined;
    if (!imp || imp.status !== 'active' || !impUser || staffIpBlocked(imp, req.ip) || !hasPerm(impUser, 'accounts.impersonate') || !canManageUser(impUser, user) || owesTwoFactor(impUser)) {
      run('DELETE FROM sessions WHERE id = ?', session.id);
      req.session = undefined;
      return;
    }
  }
  req.user = toSessionUser(user);
  // sliding expiration, throttled to once a minute
  const now = sqlDate();
  if (session.last_seen_at.slice(0, 16) !== now.slice(0, 16)) {
    const ttl = getSetting<SecuritySettings>('security').session_ttl_hours || config.sessionTtlHours;
    run('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?', now, sqlDate(addHours(new Date(), ttl)), session.id);
  }
}

// ---------------------------------------------------------------- guards
export function requireUser(req: FastifyRequest): SessionUser {
  if (!req.user) throw httpError.unauthorized();
  // judge the ROUTE PATTERN (percent-encoding in the raw URL cannot change it); the raw path only when no route matched
  const path = String(req.routeOptions?.url || String(req.url ?? '').split('?')[0]);
  const exempt = req.apiToken ? TWO_FACTOR_EXEMPT_TOKEN.test(path) : TWO_FACTOR_EXEMPT.test(path) && !TOKENS_PATH.test(path);
  if (!exempt && twoFactorMissing(req, req.user)) throw twoFactorRequiredError();
  if (req.apiToken?.read_only && req.method !== 'GET' && req.method !== 'HEAD') {
    throw httpError.forbidden({ id: 'Token API ini hanya untuk membaca.', en: 'This API token is read-only.' });
  }
  return req.user;
}

export function requireRole(req: FastifyRequest, ...roles: Role[]): SessionUser {
  const user = requireUser(req);
  if (!roles.includes(user.role)) throw httpError.forbidden();
  return user;
}

export function isStaff(user: SessionUser | undefined): boolean {
  return user?.role === 'super_admin' || user?.role === 'admin';
}

export function hasPerm(user: SessionUser, perm: string): boolean {
  if (user.role === 'super_admin') return true;
  if (user.role === 'admin') return user.permissions.includes(perm);
  return false;
}

/** Super admin always passes; admins need the reseller privilege; customers never. */
export function requirePerm(req: FastifyRequest, perm: string): SessionUser {
  const user = requireUser(req);
  if (!hasPerm(user, perm)) throw httpError.forbidden();
  return user;
}

/** Can `actor` manage panel user `target`? */
export function canManageUser(actor: SessionUser, target: Pick<UserRow, 'id' | 'role' | 'parent_id'>): boolean {
  if (actor.role === 'super_admin') return true;
  if (actor.role === 'admin') return target.role === 'customer' && target.parent_id === actor.id;
  return false;
}

/** SQL filter restricting accounts (alias `a`) to what the user may see. */
export function accountScope(user: SessionUser, alias = 'a'): { where: string; params: number[] } {
  if (user.role === 'super_admin') return { where: '1=1', params: [] };
  if (user.role === 'admin') return { where: `${alias}.reseller_id = ?`, params: [user.id] };
  return { where: `${alias}.owner_id = ?`, params: [user.id] };
}

export function canAccessAccount(user: SessionUser, account: Pick<AccountRow, 'owner_id' | 'reseller_id'>): boolean {
  if (user.role === 'super_admin') return true;
  if (user.role === 'admin') return account.reseller_id === user.id;
  return account.owner_id === user.id;
}

/**
 * Reseller (role admin) privileges that gate the hosting areas of /api/accounts/:id/**. Super admins are unrestricted
 * and customers are limited by their package instead. The area comes from the ROUTE PATTERN (not the raw URL, so
 * encoding tricks cannot dodge it); `feature` and `opts.perm` refine it.
 */
const GROUP_PERM: Record<string, string> = {
  password: 'accounts.password',
  php: 'domains.manage', domains: 'domains.manage', redirects: 'domains.manage',
  dns: 'dns.manage',
  email: 'email.manage',
  deliverability: 'mailops.manage', spam: 'mailops.manage', 'track-delivery': 'mailops.manage',
  databases: 'databases.manage',
  files: 'files.ftp', ftp: 'files.ftp', privacy: 'files.ftp', indexes: 'files.ftp', hotlink: 'files.ftp', 'error-pages': 'files.ftp', ip: 'files.ftp',
  ssl: 'ssl.manage',
  security: 'security.malware',
  apps: 'apps.manage',
  redis: 'devtools.manage', devtools: 'devtools.manage',
  cron: 'devtools.manage', git: 'devtools.manage',
  terminal: 'devtools.terminal',
  backups: 'backups.manage',
  metrics: 'metrics.view',
  support: 'customers.manage', billing: 'customers.manage',
};
/** Features whose write operations run code as the customer's system user: staff need the shell-level permission. */
const CODE_EXEC_FEATURES = new Set(['cron', 'git', 'nodeapps', 'terminal']);
const FEATURE_PERM: Record<string, string> = {
  email: 'email.manage', email_forwarders: 'email.manage', autoresponders: 'email.manage', email_filters: 'email.manage',
  databases: 'databases.manage', postgresql: 'databases.manage', remote_mysql: 'databases.manage', db_manager: 'databases.manage',
  dns: 'dns.manage', dns_ddns: 'dns.manage',
  domains: 'domains.manage', subdomains: 'domains.manage', aliases: 'domains.manage', redirects: 'domains.manage', php: 'domains.manage',
  ssl: 'ssl.manage', autossl: 'ssl.manage',
  backups: 'backups.manage',
  file_manager: 'files.ftp', ftp: 'files.ftp', directory_privacy: 'files.ftp', indexes: 'files.ftp', hotlink: 'files.ftp', error_pages: 'files.ftp',
  email_deliverability: 'mailops.manage', spam_filter: 'mailops.manage', track_delivery: 'mailops.manage',
  security: 'security.malware', ssh: 'accounts.shell',
  app_installer: 'apps.manage', wordpress_manager: 'apps.manage',
  nodeapps: 'devtools.manage', git: 'devtools.manage', cron: 'devtools.manage', redis: 'devtools.manage', terminal: 'devtools.terminal',
  logs: 'metrics.view', visitors: 'metrics.view', bandwidth: 'metrics.view', disk_usage: 'metrics.view', resource_usage: 'metrics.view',
};

/** Permission a reseller needs for this request, or undefined when the route is not a hosting area. */
function resellerPermRaw(req: FastifyRequest, opts: { feature?: string; write?: boolean; perm?: string }): string | undefined {
  if (opts.perm) return opts.perm;
  if (opts.feature && CODE_EXEC_FEATURES.has(opts.feature) && (opts.write || opts.feature === 'terminal')) return 'devtools.terminal';
  const pattern = String(req.routeOptions?.url ?? '');
  const m = /^\/(?:api\/)?accounts\/:[A-Za-z]+\/([^/]+)/.exec(pattern);
  if (opts.feature && FEATURE_PERM[opts.feature] && !(m && m[1] in GROUP_PERM && !CODE_EXEC_FEATURES.has(opts.feature))) return FEATURE_PERM[opts.feature];
  if (m) return GROUP_PERM[m[1]] ?? 'customers.manage'; // an unmapped hosting area stays closed to zero-permission staff
  return opts.feature ? FEATURE_PERM[opts.feature] : undefined;
}

/** A privilege of a module that is not loaded is not in the catalog: staff then need the core 'customers.manage' instead of nothing. */
function resellerPermFor(req: FastifyRequest, opts: { feature?: string; write?: boolean; perm?: string }): string | undefined {
  const perm = resellerPermRaw(req, opts);
  if (perm && !listAdminPermissions().some((p) => p.key === perm)) return 'customers.manage';
  return perm;
}

/**
 * Load a hosting account the current user may access.
 *  - feature: package feature key that must be enabled (customers only; staff are not limited by packages)
 *  - write:   true for mutations. Suspended accounts are read-only for customers AND resellers; only a super admin
 *             keeps working on them (support, abuse handling).
 *  - perm:    reseller privilege required for staff of role admin (derived from the route/feature when omitted)
 */
export function loadAccount(req: FastifyRequest, accountId: number | string, opts: { feature?: string; write?: boolean; perm?: string } = {}): AccountRow {
  const user = requireUser(req);
  const id = Number(accountId);
  if (!Number.isInteger(id) || id <= 0) throw httpError.notFound();
  const account = get<AccountRow>('SELECT * FROM accounts WHERE id = ?', id);
  if (!account || !canAccessAccount(user, account)) {
    throw httpError.notFound({ id: 'Akun hosting tidak ditemukan.', en: 'Hosting account not found.' });
  }
  if (req.apiToken?.account_id && req.apiToken.account_id !== account.id) throw httpError.forbidden();
  if (user.role === 'admin') {
    const perm = resellerPermFor(req, opts);
    if (perm && !hasPerm(user, perm)) throw httpError.forbidden();
  }
  if (user.role === 'customer' && opts.feature && !accountHasFeature(account, opts.feature)) throw httpError.featureDisabled();
  if (opts.write && account.status === 'suspended' && user.role !== 'super_admin') throw httpError.suspended();
  return account;
}

/** Placeholder hostname of a fresh install: it is not a configured public address. */
const PLACEHOLDER_HOSTNAME = 'server1.krevia.id';

/** Public URL of the panel (no trailing slash) from configuration only: settings panel.panel_url, else the server hostname. */
export function configuredPanelUrl(): string | null {
  const panel = String(getSetting<{ panel_url?: string }>('panel', { panel_url: '' })?.panel_url ?? '').trim().replace(/\/+$/, '');
  if (/^https?:\/\/[^\s/]+$/i.test(panel)) return panel;
  const host = String(getSetting<ServerSettings>('server').hostname ?? '').trim().toLowerCase();
  if (host && host !== PLACEHOLDER_HOSTNAME && /^[a-z0-9.-]+$/.test(host)) {
    const port = publicPanelPort();
    return `https://${host}${port === 443 ? '' : `:${port}`}`;
  }
  return null;
}

/**
 * Public HTTPS port of the panel. Behind nginx (unix socket) KP_PORT is only the loopback webhook listener, so it
 * must not end up in links: KP_PANEL_PORT when set, else the installer's default 2087.
 */
function publicPanelPort(): number {
  return config.publicPort;
}

/**
 * Base URL for links in password-reset and credential mails. NEVER built from Origin/Host/X-Forwarded-Host in linux
 * mode (host-header injection would send the reset token to an attacker); in sim mode, with nothing configured, the
 * request origin is the fallback. Throws 409 panel_url_not_configured when no link may be built.
 */
export function panelBaseUrl(req?: FastifyRequest): string {
  const configured = configuredPanelUrl();
  if (configured) return configured;
  if (config.mode !== 'linux' && req) {
    const h = req.headers as Record<string, string | undefined>;
    const candidate = String(h.origin ?? `${req.protocol}://${h.host ?? 'localhost'}`);
    try {
      const u = new URL(candidate);
      if ((u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password) return u.origin;
    } catch {
      /* fall through */
    }
    return 'http://localhost';
  }
  throw new HttpError(409, 'panel_url_not_configured', {
    id: 'URL panel belum diatur. Isi "URL panel" di Pengaturan umum sebelum mengirim tautan lewat email.',
    en: 'The panel URL is not configured. Set "Panel URL" in the general settings before emailing links.',
  });
}

/** Load a panel user that the current user may manage. */
export function loadManagedUser(req: FastifyRequest, userId: number | string): UserRow {
  const actor = requireUser(req);
  const target = get<UserRow>('SELECT * FROM users WHERE id = ?', Number(userId));
  if (!target || !canManageUser(actor, target)) throw httpError.notFound({ id: 'Pengguna tidak ditemukan.', en: 'User not found.' });
  return target;
}

/** Public shape of a user (never leaks hashes/secrets). */
export function publicUser(u: UserRow) {
  return {
    id: u.id,
    role: u.role,
    username: u.username,
    email: u.email,
    name: u.name,
    parent_id: u.parent_id,
    status: u.status,
    locale: u.locale,
    theme: u.theme,
    phone: u.phone,
    company: u.company,
    address: u.address,
    totp_enabled: !!u.totp_enabled,
    limits: json(u.limits, {}),
    permissions: json<string[]>(u.permissions, []),
    notes: u.notes,
    last_login_at: u.last_login_at,
    last_login_ip: u.last_login_ip,
    created_at: u.created_at,
    updated_at: u.updated_at,
  };
}
