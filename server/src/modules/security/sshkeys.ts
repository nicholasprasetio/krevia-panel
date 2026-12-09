/** OpenSSH public-key parsing, key generation (ssh-keygen, Node fallback in sim) and authorized_keys editing. */
import { createHash, generateKeyPairSync, createPublicKey } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { httpError } from '../../core/http.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow } from '../../core/types.ts';
import { randomToken } from '../../core/util.ts';
import { readUserFile, writeUserFile } from './userfs.ts';
import { withLock } from './util.ts';

export const AUTHORIZED_KEYS = '.ssh/authorized_keys';
export const SSH_PRIVATE_DIR = '/var/lib/krevia/ssh-private';
const TYPES = ['ssh-ed25519', 'ssh-rsa', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'sk-ssh-ed25519@openssh.com', 'sk-ecdsa-sha2-nistp256@openssh.com'];
const KEY_RE = /(?:^|\s)(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com)\s+([A-Za-z0-9+/]+={0,3})(?:\s+(.*))?$/;

export interface ParsedKey {
  type: string;
  b64: string;
  comment: string;
  fingerprint: string;
  bits: number | null;
  /** options before the key type (authorized_keys lines only) */
  options: string;
}

function readString(buf: Buffer, offset: number): { value: Buffer; next: number } | null {
  if (offset + 4 > buf.length) return null;
  const len = buf.readUInt32BE(offset);
  if (offset + 4 + len > buf.length) return null;
  return { value: buf.subarray(offset + 4, offset + 4 + len), next: offset + 4 + len };
}

export function fingerprintOfBlob(blob: Buffer): string {
  return 'SHA256:' + createHash('sha256').update(blob).digest('base64').replace(/=+$/, '');
}

/** Parse one authorized_keys / .pub line. Returns null when it is not a valid public key. */
export function parsePublicKeyLine(line: string): ParsedKey | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.length > 8192) return null;
  const m = KEY_RE.exec(trimmed);
  if (!m) return null;
  const blob = Buffer.from(m[2], 'base64');
  const t = readString(blob, 0);
  if (!t || t.value.toString('latin1') !== m[1] || !TYPES.includes(m[1])) return null;
  let bits: number | null = null;
  if (m[1] === 'ssh-rsa') {
    const e = readString(blob, t.next);
    const n = e && readString(blob, e.next);
    if (!n) return null;
    const hex = n.value.toString('hex').replace(/^(00)+/, '');
    bits = hex ? (hex.length - 1) * 4 + (4 - Math.clz32(parseInt(hex[0], 16)) + 28) : 0;
  } else if (m[1] === 'ssh-ed25519') bits = 256;
  else if (m[1].startsWith('ecdsa-sha2-nistp')) bits = Number(m[1].slice(-3));
  const options = trimmed.slice(0, trimmed.length - m[0].trimStart().length).trim();
  return { type: m[1], b64: m[2], comment: (m[3] ?? '').trim(), fingerprint: fingerprintOfBlob(blob), bits, options };
}

export function publicLine(k: Pick<ParsedKey, 'type' | 'b64' | 'comment'>): string {
  return `${k.type} ${k.b64}${k.comment ? ` ${k.comment}` : ''}`;
}

// ---------------------------------------------------------------- generation

function sshString(b: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(b.length);
  return Buffer.concat([len, b]);
}
function sshMpint(b: Buffer): Buffer {
  let v = b;
  while (v.length > 1 && v[0] === 0) v = v.subarray(1);
  return sshString(v[0] & 0x80 ? Buffer.concat([Buffer.from([0]), v]) : v);
}

function nodeKeypair(type: 'ed25519' | 'rsa', bits: number, passphrase: string, comment: string): { privatePem: string; publicLine: string } {
  const enc = passphrase ? { cipher: 'aes-256-cbc', passphrase } : {};
  let pub: KeyObject;
  let priv: string;
  let blob: Buffer;
  let keyType: string;
  if (type === 'ed25519') {
    const kp = generateKeyPairSync('ed25519');
    pub = kp.publicKey;
    priv = kp.privateKey.export({ type: 'pkcs8', format: 'pem', ...enc } as any).toString();
    const x = Buffer.from(String(pub.export({ format: 'jwk' }).x), 'base64url');
    keyType = 'ssh-ed25519';
    blob = Buffer.concat([sshString(Buffer.from(keyType)), sshString(x)]);
  } else {
    const kp = generateKeyPairSync('rsa', { modulusLength: bits });
    pub = createPublicKey(kp.publicKey);
    priv = kp.privateKey.export({ type: 'pkcs8', format: 'pem', ...enc } as any).toString();
    const jwk = pub.export({ format: 'jwk' });
    keyType = 'ssh-rsa';
    blob = Buffer.concat([sshString(Buffer.from(keyType)), sshMpint(Buffer.from(String(jwk.e), 'base64url')), sshMpint(Buffer.from(String(jwk.n), 'base64url'))]);
  }
  return { privatePem: priv, publicLine: `${keyType} ${blob.toString('base64')} ${comment}` };
}

/** Generate a key pair. Real ssh-keygen (also in sim mode); pure-Node fallback in sim when ssh-keygen is missing. */
export async function generateKeypair(opts: { type: 'ed25519' | 'rsa'; bits: number; passphrase: string; comment: string; accountId: number }): Promise<{ privateKey: string; publicKey: string }> {
  const dir = `/var/lib/krevia/tmp/sshgen-${randomToken(8)}`;
  await sys.mkdir(dir, { mode: 0o700 });
  try {
    const args = ['-q', '-t', opts.type, ...(opts.type === 'rsa' ? ['-b', String(opts.bits)] : []), '-N', opts.passphrase, '-C', opts.comment, '-f', 'id'];
    try {
      await sys.runLocal('ssh-keygen', args, { cwd: dir, accountId: opts.accountId, sensitive: true, timeoutMs: 60_000 });
      const priv = await sys.readFile(`${dir}/id`);
      const pub = await sys.readFile(`${dir}/id.pub`);
      if (!priv || !pub) throw new Error('ssh-keygen produced no output');
      return { privateKey: priv.endsWith('\n') ? priv : priv + '\n', publicKey: pub.trim() };
    } catch (e) {
      if (!sys.isSim) throw e;
      const k = nodeKeypair(opts.type, opts.bits, opts.passphrase, opts.comment);
      return { privateKey: k.privatePem, publicKey: k.publicLine };
    }
  } finally {
    await sys.remove(dir, { recursive: true }).catch(() => undefined);
  }
}

// ---------------------------------------------------------------- authorized_keys

export interface AuthorizedEntry {
  raw: string;
  key: ParsedKey | null;
}

export async function readAuthorized(account: AccountRow): Promise<AuthorizedEntry[]> {
  const text = (await readUserFile(account, AUTHORIZED_KEYS)) ?? '';
  return text
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '')
    .map((raw) => ({ raw, key: parsePublicKeyLine(raw) }));
}

async function writeAuthorized(account: AccountRow, entries: AuthorizedEntry[]) {
  const body = entries.map((e) => e.raw).join('\n');
  await writeUserFile(account, AUTHORIZED_KEYS, body ? body + '\n' : '', { mode: 0o600, dirMode: 0o700 });
}

/** Add the key when its blob is not present yet. Returns true when the file changed. */
export async function authorizeKey(account: AccountRow, line: string): Promise<boolean> {
  const k = parsePublicKeyLine(line);
  if (!k) throw httpError.badRequest({ id: 'Format kunci publik tidak valid.', en: 'Invalid public key format.' });
  return withLock(`ssh:${account.id}`, async () => {
    const entries = await readAuthorized(account);
    if (entries.some((e) => e.key?.b64 === k.b64)) return false;
    entries.push({ raw: publicLine(k), key: k });
    await writeAuthorized(account, entries);
    return true;
  });
}

/** Remove every line carrying this key blob. Returns true when something was removed. */
export async function deauthorizeKey(account: AccountRow, b64: string): Promise<boolean> {
  return withLock(`ssh:${account.id}`, async () => {
    const entries = await readAuthorized(account);
    const left = entries.filter((e) => e.key?.b64 !== b64);
    if (left.length === entries.length) return false;
    await writeAuthorized(account, left);
    return true;
  });
}

export async function deauthorizeFingerprint(account: AccountRow, fingerprint: string): Promise<boolean> {
  return withLock(`ssh:${account.id}`, async () => {
    const entries = await readAuthorized(account);
    const left = entries.filter((e) => e.key?.fingerprint !== fingerprint);
    if (left.length === entries.length) return false;
    await writeAuthorized(account, left);
    return true;
  });
}
