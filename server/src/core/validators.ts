/**
 * Reusable zod schemas for hosting data. Always validate user input with these
 * (they also normalise values, e.g. lower-casing domains and converting IDN to punycode).
 */
import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';
import { z } from 'zod';

export const RESERVED_USERNAMES = new Set([
  'root', 'admin', 'administrator', 'superadmin', 'super', 'system', 'sys', 'bin', 'daemon', 'adm', 'lp', 'sync',
  'shutdown', 'halt', 'mail', 'news', 'uucp', 'operator', 'games', 'gopher', 'ftp', 'nobody', 'www', 'www-data',
  'wwwdata', 'nginx', 'apache', 'httpd', 'mysql', 'mariadb', 'postgres', 'postgresql', 'named', 'bind', 'dovecot',
  'dovenull', 'postfix', 'exim', 'vmail', 'clamav', 'redis', 'memcache', 'memcached', 'sshd', 'ssh', 'proxy',
  'backup', 'list', 'irc', 'gnats', 'man', 'messagebus', 'syslog', 'uuidd', 'tcpdump', 'landscape', 'pollinate',
  'tss', 'usbmux', 'lxd', 'krevia', 'kpanel', 'cpanel', 'whm', 'webmail', 'hostmaster', 'postmaster', 'abuse',
  'support', 'billing', 'test', 'tmp', 'temp', 'git', 'docker', 'ubuntu', 'debian', 'sudo', 'wheel', 'users',
  'staff', 'pureftpd', 'ftpuser', 'phpmyadmin', 'roundcube', 'opendkim', 'rspamd', 'fail2ban', 'systemd',
]);

/** Linux system username for a hosting account. */
export const zSystemUsername = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z][a-z0-9]{2,15}$/, {
    message: 'Gunakan 3–16 karakter: huruf kecil dan angka, diawali huruf. / Use 3–16 lowercase letters or digits, starting with a letter.',
  })
  .refine((v) => !RESERVED_USERNAMES.has(v) && !v.startsWith('systemd'), {
    message: 'Nama pengguna ini dipakai oleh sistem. / This username is reserved by the system.',
  });

/** Panel login username (super admin, admin, customer). */
export const zLoginUsername = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z][a-z0-9._-]{2,31}$/, {
    message: 'Gunakan 3–32 karakter: huruf, angka, titik, minus atau garis bawah. / Use 3–32 letters, digits, dots, dashes or underscores.',
  });

export function passwordIssues(pw: string, minLength = 8): string[] {
  const issues: string[] = [];
  if (pw.length < minLength) issues.push(`min ${minLength}`);
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
  if (classes < 3) issues.push('classes');
  if (/^(.)\1+$/.test(pw)) issues.push('repeated');
  return issues;
}

/** Strong password: >= 8 chars and at least 3 of: lowercase, uppercase, digit, symbol. */
export const zPassword = z
  .string()
  .max(128)
  .refine((v) => passwordIssues(v).length === 0, {
    message: 'Kata sandi minimal 8 karakter dan memuat minimal 3 dari: huruf kecil, huruf besar, angka, simbol. / Password needs 8+ characters and 3 of: lowercase, uppercase, digit, symbol.',
  });

export const zEmail = z.string().trim().toLowerCase().max(254).pipe(z.email());

/** Local part of an email address (before @). */
export const zEmailLocal = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/, {
    message: 'Hanya huruf, angka, titik, plus, minus dan garis bawah. / Only letters, digits, dot, plus, dash and underscore.',
  })
  .refine((v) => !v.includes('..'), { message: 'Tidak boleh ada dua titik berurutan. / No consecutive dots.' });

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

export function normalizeDomain(input: string): string | null {
  let v = input.trim().toLowerCase().replace(/\.$/, '');
  v = v.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!v) return null;
  const ascii = domainToASCII(v);
  if (!ascii || ascii.length > 253) return null;
  const labels = ascii.split('.');
  if (labels.length < 2) return null;
  if (!labels.every((l) => LABEL.test(l))) return null;
  if (/^\d+$/.test(labels[labels.length - 1])) return null;
  return ascii;
}

/** Fully-qualified domain name (normalised to lowercase punycode). */
export const zDomain = z
  .string()
  .transform((v, ctx) => {
    const n = normalizeDomain(v);
    if (!n) {
      ctx.addIssue({ code: 'custom', message: 'Nama domain tidak valid, contoh: tokosaya.com / Invalid domain name, e.g. example.com' });
      return z.NEVER;
    }
    return n;
  });

/** A single DNS label (e.g. subdomain prefix "blog"). */
export const zLabel = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(?!-)[a-z0-9-]{1,63}(?<!-)$/, { message: 'Hanya huruf, angka dan tanda minus. / Only letters, digits and dashes.' });

/** Relative path inside an account home directory (no traversal, no absolute paths). */
export const zRelPath = z
  .string()
  .trim()
  .max(1024)
  .transform((v) => v.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, ''))
  .refine((v) => !v.split('/').some((seg) => seg === '..') && !v.includes('\0'), {
    message: 'Path tidak valid. / Invalid path.',
  });

export const zPort = z.coerce.number().int().min(1).max(65535);

export const zIp = z.string().trim().refine((v) => isIP(v) !== 0, { message: 'Alamat IP tidak valid. / Invalid IP address.' });

/** IPv4/IPv6 address or CIDR range. */
export const zIpOrCidr = z
  .string()
  .trim()
  .refine(
    (v) => {
      const [ip, bits] = v.split('/');
      const ver = isIP(ip);
      if (!ver) return false;
      if (bits === undefined) return true;
      const n = Number(bits);
      return Number.isInteger(n) && n >= 0 && n <= (ver === 4 ? 32 : 128);
    },
    { message: 'Masukkan alamat IP atau rentang CIDR yang valid. / Enter a valid IP address or CIDR range.' },
  );

export const zPhpVersion = z.string().regex(/^\d\.\d$/, { message: 'Versi PHP tidak valid. / Invalid PHP version.' });

const CRON_RANGES: [number, number][] = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];
const CRON_ITEM = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/;
export function isValidCron(expr: string): boolean {
  const macros = ['@reboot', '@yearly', '@annually', '@monthly', '@weekly', '@daily', '@midnight', '@hourly'];
  if (macros.includes(expr.trim())) return true;
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return false;
  return parts.every((field, i) => {
    const [lo, hi] = CRON_RANGES[i];
    return field.split(',').every((item) => {
      const m = CRON_ITEM.exec(item);
      if (!m) return false;
      const [, , a, b, step] = m;
      if (step !== undefined && Number(step) < 1) return false;
      if (a !== undefined) {
        const start = Number(a);
        const end = b !== undefined ? Number(b) : start;
        if (start < lo || start > hi || end < lo || end > hi || end < start) return false;
      }
      return true;
    });
  });
}
export const zCron = z.string().trim().refine(isValidCron, { message: 'Jadwal cron tidak valid. / Invalid cron schedule.' });

/** Positive integer limit where 0 means unlimited. */
export const zLimit = z.coerce.number().int().min(0).max(1_000_000_000);

export const zBool = z.union([z.boolean(), z.literal(0), z.literal(1), z.literal('0'), z.literal('1'), z.literal('true'), z.literal('false')])
  .transform((v) => v === true || v === 1 || v === '1' || v === 'true');

export const zId = z.coerce.number().int().positive();
