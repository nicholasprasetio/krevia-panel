/**
 * SHA512-CRYPT ("$6$") password hashing, compatible with glibc crypt(3) and Dovecot's
 * {SHA512-CRYPT} scheme (Ulrich Drepper's specification). Node has no built-in crypt, and
 * shelling out to `doveadm pw` would put the password on a command line.
 */
import { createHash, randomBytes } from 'node:crypto';

const B64 = './0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
export const DEFAULT_ROUNDS = 10000;

function b64from24(b2: number, b1: number, b0: number, n: number): string {
  let w = (b2 << 16) | (b1 << 8) | b0;
  let out = '';
  for (let i = 0; i < n; i++) {
    out += B64[w & 0x3f];
    w >>>= 6;
  }
  return out;
}

const sha512 = (...parts: Buffer[]) => {
  const h = createHash('sha512');
  for (const p of parts) h.update(p);
  return h.digest();
};

/** crypt(3) $6$ implementation. `rounds` is only written into the hash when it differs from 5000. */
export function sha512Crypt(password: string, salt: string, rounds = 5000): string {
  const pw = Buffer.from(password, 'utf8');
  salt = salt.slice(0, 16);
  const sb = Buffer.from(salt, 'utf8');
  const explicit = rounds !== 5000;
  rounds = Math.min(999_999_999, Math.max(1000, rounds));

  const b = sha512(pw, sb, pw);
  const ctxA: Buffer[] = [pw, sb];
  for (let n = pw.length; n > 0; n -= 64) ctxA.push(b.subarray(0, Math.min(64, n)));
  for (let n = pw.length; n > 0; n >>= 1) ctxA.push(n & 1 ? b : pw);
  let a = sha512(...ctxA);

  const dp = sha512(...Array.from({ length: pw.length }, () => pw));
  const p = Buffer.alloc(pw.length);
  for (let i = 0; i < pw.length; i++) p[i] = dp[i % 64]!;

  const ds = sha512(...Array.from({ length: 16 + a[0]! }, () => sb));
  const s = Buffer.alloc(sb.length);
  for (let i = 0; i < sb.length; i++) s[i] = ds[i % 64]!;

  for (let i = 0; i < rounds; i++) {
    const parts: Buffer[] = [];
    parts.push(i & 1 ? p : a);
    if (i % 3) parts.push(s);
    if (i % 7) parts.push(p);
    parts.push(i & 1 ? a : p);
    a = sha512(...parts);
  }

  const order = [
    [0, 21, 42], [22, 43, 1], [44, 2, 23], [3, 24, 45], [25, 46, 4], [47, 5, 26], [6, 27, 48], [28, 49, 7],
    [50, 8, 29], [9, 30, 51], [31, 52, 10], [53, 11, 32], [12, 33, 54], [34, 55, 13], [56, 14, 35], [15, 36, 57],
    [37, 58, 16], [59, 17, 38], [18, 39, 60], [40, 61, 19], [62, 20, 41],
  ] as const;
  let out = '';
  for (const [x, y, z] of order) out += b64from24(a[x]!, a[y]!, a[z]!, 4);
  out += b64from24(0, 0, a[63]!, 2);
  return `$6$${explicit ? `rounds=${rounds}$` : ''}${salt}$${out}`;
}

function randomSalt(n = 16): string {
  const bytes = randomBytes(n);
  let s = '';
  for (let i = 0; i < n; i++) s += B64[bytes[i]! & 0x3f];
  return s;
}

/** Dovecot passwd-file password field for a new password: `{SHA512-CRYPT}$6$rounds=…$salt$hash`. */
export function hashMailPassword(password: string, rounds = DEFAULT_ROUNDS): string {
  return `{SHA512-CRYPT}${sha512Crypt(password, randomSalt(), rounds)}`;
}

/** Verify a password against a `{SHA512-CRYPT}` field (used by tests). */
export function verifyMailPassword(password: string, stored: string): boolean {
  const m = /^\{SHA512-CRYPT\}\$6\$(?:rounds=(\d+)\$)?([^$]{1,16})\$([./0-9A-Za-z]{86})$/.exec(stored);
  if (!m) return false;
  const rounds = m[1] ? Number(m[1]) : 5000;
  return sha512Crypt(password, m[2]!, rounds).endsWith(`$${m[3]}`);
}
