/** Small shared helpers of the security module: IP/CIDR maths, per-key locks, validation helpers. */
import { isIP } from 'node:net';
import { z } from 'zod';
import { httpError } from '../../core/http.ts';

export interface ParsedIp {
  v: 4 | 6;
  n: bigint;
}
export interface ParsedCidr extends ParsedIp {
  prefix: number;
}

function parseV4(s: string): bigint | null {
  const parts = s.split('.');
  if (parts.length !== 4) return null;
  let n = 0n;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const x = Number(p);
    if (x > 255) return null;
    n = (n << 8n) | BigInt(x);
  }
  return n;
}

function parseV6(input: string): bigint | null {
  let s = input.toLowerCase();
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  // embedded IPv4 tail (::ffff:1.2.3.4)
  const tail = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (tail) {
    const v4 = parseV4(tail[1]);
    if (v4 === null) return null;
    s = s.slice(0, s.length - tail[1].length) + ((v4 >> 16n) & 0xffffn).toString(16) + ':' + (v4 & 0xffffn).toString(16);
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 && head.length !== 8) return null;
  if (halves.length === 2 && head.length + rest.length > 7) return null;
  const fill = halves.length === 2 ? new Array(8 - head.length - rest.length).fill('0') : [];
  const groups = [...head, ...fill, ...rest];
  if (groups.length !== 8) return null;
  let n = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    n = (n << 16n) | BigInt(parseInt(g, 16));
  }
  return n;
}

export function parseIp(input: string): ParsedIp | null {
  const s = input.trim();
  const kind = isIP(s);
  if (kind === 4) {
    const n = parseV4(s);
    return n === null ? null : { v: 4, n };
  }
  if (kind === 6 || s.includes(':')) {
    const n = parseV6(s);
    if (n === null) return null;
    // IPv4-mapped (::ffff:a.b.c.d) is treated as IPv4
    if (n >> 32n === 0xffffn) return { v: 4, n: n & 0xffffffffn };
    return { v: 6, n };
  }
  return null;
}

export function formatIp(p: ParsedIp): string {
  if (p.v === 4) return [24n, 16n, 8n, 0n].map((sh) => Number((p.n >> sh) & 0xffn)).join('.');
  const groups: number[] = [];
  for (let i = 7; i >= 0; i--) groups.push(Number((p.n >> BigInt(i * 16)) & 0xffffn));
  // compress the longest run of zero groups (length >= 2)
  let bestStart = -1;
  let bestLen = 0;
  for (let i = 0; i < 8; ) {
    if (groups[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && groups[j] === 0) j++;
    if (j - i > bestLen) {
      bestStart = i;
      bestLen = j - i;
    }
    i = j;
  }
  if (bestLen < 2) return groups.map((g) => g.toString(16)).join(':');
  const left = groups.slice(0, bestStart).map((g) => g.toString(16)).join(':');
  const right = groups.slice(bestStart + bestLen).map((g) => g.toString(16)).join(':');
  return `${left}::${right}`;
}

export function parseCidr(input: string): ParsedCidr | null {
  const s = input.trim();
  const slash = s.indexOf('/');
  if (slash < 0) {
    const ip = parseIp(s);
    return ip ? { ...ip, prefix: ip.v === 4 ? 32 : 128 } : null;
  }
  const ip = parseIp(s.slice(0, slash));
  const pStr = s.slice(slash + 1);
  if (!ip || !/^\d{1,3}$/.test(pStr)) return null;
  let prefix = Number(pStr);
  // "::ffff:1.2.3.0/120" mapped network -> IPv4 prefix
  if (ip.v === 4 && s.slice(0, slash).includes(':')) prefix -= 96;
  const max = ip.v === 4 ? 32 : 128;
  if (prefix < 0 || prefix > max) return null;
  return { ...ip, prefix };
}

function maskOf(v: 4 | 6, prefix: number): bigint {
  const bits = v === 4 ? 32 : 128;
  if (prefix === 0) return 0n;
  return ((1n << BigInt(prefix)) - 1n) << BigInt(bits - prefix);
}

/** Canonical text of an IP or CIDR: network address (host bits cleared), "/32" and "/128" dropped. */
export function normalizeIpOrCidr(input: string): string | null {
  const c = parseCidr(input);
  if (!c) return null;
  const max = c.v === 4 ? 32 : 128;
  const net = c.n & maskOf(c.v, c.prefix);
  const text = formatIp({ v: c.v, n: net });
  return c.prefix === max ? text : `${text}/${c.prefix}`;
}

export function ipInCidr(ip: string, cidr: string): boolean {
  const a = parseIp(ip);
  const c = parseCidr(cidr);
  if (!a || !c || a.v !== c.v) return false;
  const m = maskOf(c.v, c.prefix);
  return (a.n & m) === (c.n & m);
}

export function ipInAny(ip: string, entries: string[]): boolean {
  return entries.some((e) => ipInCidr(ip, e));
}

/** true when the CIDR covers (almost) the whole internet and would block everybody. */
export function isCatchAll(cidr: string): boolean {
  const c = parseCidr(cidr);
  return !!c && c.prefix <= (c.v === 4 ? 0 : 3);
}

/** Do two IP/CIDR entries overlap (one contains the other)? */
export function cidrOverlaps(a: string, b: string): boolean {
  const x = parseCidr(a);
  const y = parseCidr(b);
  if (!x || !y || x.v !== y.v) return false;
  const p = Math.min(x.prefix, y.prefix);
  const m = maskOf(x.v, p);
  return (x.n & m) === (y.n & m);
}

/** Minimal list of IPv4 CIDRs covering the inclusive range a..b. */
export function rangeToCidrs(a: string, b: string): string[] | null {
  const x = parseIp(a);
  const y = parseIp(b);
  if (!x || !y || x.v !== y.v || x.n > y.n) return null;
  const bits = x.v === 4 ? 32n : 128n;
  const out: string[] = [];
  let cur = x.n;
  const end = y.n;
  while (cur <= end) {
    let size = 1n;
    let prefix = bits;
    // grow the block while it stays aligned and inside the range
    while (prefix > 0n) {
      const next = size << 1n;
      if (cur % next !== 0n || cur + next - 1n > end) break;
      size = next;
      prefix--;
    }
    const text = formatIp({ v: x.v, n: cur });
    out.push(prefix === bits ? text : `${text}/${prefix}`);
    cur += size;
    if (out.length > 4096) return null;
  }
  return out;
}

/** zod schema: IP, CIDR (normalised). */
export const zIpEntry = z
  .string()
  .trim()
  .min(2)
  .max(64)
  .transform((v, ctx) => {
    const n = normalizeIpOrCidr(v);
    if (!n) {
      ctx.addIssue({ code: 'custom', message: 'Alamat IP atau CIDR tidak valid. / Invalid IP address or CIDR.' });
      return z.NEVER;
    }
    return n;
  });

const locks = new Map<string, Promise<unknown>>();
/** Serialise async work per key (e.g. read-modify-write of one authorized_keys file). */
export async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(fn);
  locks.set(key, run);
  try {
    return await run;
  } finally {
    if (locks.get(key) === run) locks.delete(key);
  }
}

export function assertSafeName(value: string, what = 'nama') {
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(value)) {
    throw httpError.badRequest({ id: `Gunakan huruf, angka, titik, strip atau garis bawah untuk ${what} (maks. 40 karakter).`, en: `Use letters, digits, dots, dashes or underscores for the ${what} (max 40 characters).` });
  }
}

/** Escape text for the fixed single-line nginx comments we write (strip control chars / newlines). */
export function oneLine(s: string): string {
  return s.replace(/[\r\n\0]+/g, ' ').slice(0, 200);
}
