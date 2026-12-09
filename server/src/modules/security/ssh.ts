/** Hosting-area SSH: access info + key management (~/.ssh/authorized_keys). */
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { loadAccount } from '../../core/auth.ts';
import { all, get, insert, run, scalar } from '../../core/db.ts';
import { httpError, parse } from '../../core/http.ts';
import { getSetting, type ServerSettings } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow } from '../../core/types.ts';
import { sqlDate } from '../../core/util.ts';
import { MAX_SSH_KEYS, sshSettings } from './catalog.ts';
import { authorizeKey, deauthorizeFingerprint, deauthorizeKey, generateKeypair, parsePublicKeyLine, publicLine, readAuthorized, SSH_PRIVATE_DIR, AUTHORIZED_KEYS } from './sshkeys.ts';
import { assertSafeName } from './util.ts';

interface KeyRow {
  id: number;
  account_id: number;
  name: string;
  key_type: string;
  bits: number | null;
  fingerprint: string;
  public_key: string;
  origin: 'generated' | 'imported';
  private_available: number;
  private_created_at: string | null;
  created_at: string;
}

const privatePath = (accountId: number, keyId: number) => `${SSH_PRIVATE_DIR}/${accountId}/${keyId}`;

function shape(row: KeyRow, authorized: boolean) {
  return {
    id: row.id,
    name: row.name,
    type: row.key_type,
    bits: row.bits,
    fingerprint: row.fingerprint,
    public_key: row.public_key,
    origin: row.origin,
    authorized,
    private_available: !!row.private_available,
    created_at: row.created_at,
  };
}

function keyOf(account: AccountRow, id: unknown): KeyRow {
  const row = get<KeyRow>('SELECT * FROM sec_ssh_keys WHERE id = ? AND account_id = ?', Number(id), account.id);
  if (!row) throw httpError.notFound();
  return row;
}

/** Delete a staged private key (best effort). */
export async function dropPrivate(accountId: number, keyId: number) {
  await sys.remove(privatePath(accountId, keyId)).catch(() => undefined);
  run('UPDATE sec_ssh_keys SET private_available = 0 WHERE id = ?', keyId);
}

/** Remove staged private keys older than `hours` (timer). */
export async function purgeStalePrivateKeys(hours = 24) {
  const cutoff = sqlDate(new Date(Date.now() - hours * 3600_000));
  const rows = all<KeyRow>('SELECT * FROM sec_ssh_keys WHERE private_available = 1 AND private_created_at < ?', cutoff);
  for (const r of rows) await dropPrivate(r.account_id, r.id);
  return rows.length;
}

export async function dropAccountSshFiles(accountId: number) {
  await sys.remove(`${SSH_PRIVATE_DIR}/${accountId}`, { recursive: true }).catch(() => undefined);
}

export function registerSshRoutes(app: FastifyInstance) {
  const S = '/accounts/:accountId/security/ssh';
  const load = (req: any, write = false) => loadAccount(req, (req.params as any).accountId, { feature: 'ssh', write });

  app.get(S, async (req) => {
    const account = load(req);
    const server = getSetting<ServerSettings>('server');
    const ssh = sshSettings();
    const entries = await readAuthorized(account);
    return {
      enabled: !!account.shell_access,
      host: server.hostname,
      ip_address: account.ip_address ?? server.ip_address,
      port: ssh.port,
      username: account.username,
      password_login: ssh.password_authentication,
      authorized_keys_path: `${account.home_dir}/${AUTHORIZED_KEYS}`,
      authorized_count: entries.filter((e) => e.key).length,
      key_count: Number(scalar('SELECT COUNT(*) FROM sec_ssh_keys WHERE account_id = ?', account.id)),
      max_keys: MAX_SSH_KEYS,
      command: `ssh -p ${ssh.port} ${account.username}@${server.hostname}`,
    };
  });

  app.get(`${S}/keys`, async (req) => {
    const account = load(req);
    const entries = await readAuthorized(account);
    const authorized = new Set(entries.map((e) => e.key?.b64).filter(Boolean));
    const rows = all<KeyRow>('SELECT * FROM sec_ssh_keys WHERE account_id = ? ORDER BY name', account.id);
    const managed = new Set(rows.map((r) => r.fingerprint));
    const external = entries
      .filter((e) => e.key && !managed.has(e.key.fingerprint))
      .map((e) => ({ fingerprint: e.key!.fingerprint, type: e.key!.type, bits: e.key!.bits, comment: e.key!.comment, has_options: !!e.key!.options }));
    return {
      items: rows.map((r) => shape(r, authorized.has(r.public_key.split(/\s+/)[1]))),
      external,
      limit: MAX_SSH_KEYS,
    };
  });

  app.post(`${S}/keys/generate`, async (req, reply) => {
    const account = load(req, true);
    const body = parse(
      z.object({
        name: z.string().trim().min(1).max(40),
        type: z.enum(['ed25519', 'rsa']).default('ed25519'),
        bits: z.union([z.literal(2048), z.literal(3072), z.literal(4096)]).default(3072),
        passphrase: z.string().min(5, 'Frasa sandi minimal 5 karakter. / Passphrase must be at least 5 characters.').max(128).optional(),
        authorize: z.boolean().default(true),
      }),
      req.body,
      req,
    );
    assertSafeName(body.name, 'nama kunci');
    if (get('SELECT 1 FROM sec_ssh_keys WHERE account_id = ? AND name = ?', account.id, body.name)) {
      throw httpError.conflict({ id: `Nama kunci "${body.name}" sudah dipakai.`, en: `A key named "${body.name}" already exists.` });
    }
    if (Number(scalar('SELECT COUNT(*) FROM sec_ssh_keys WHERE account_id = ?', account.id)) >= MAX_SSH_KEYS) {
      throw httpError.limit({ id: `Batas ${MAX_SSH_KEYS} kunci SSH per akun tercapai. Hapus kunci yang tidak dipakai.`, en: `The limit of ${MAX_SSH_KEYS} SSH keys per account was reached. Delete unused keys.` });
    }
    const server = getSetting<ServerSettings>('server');
    const generated = await generateKeypair({ type: body.type, bits: body.bits, passphrase: body.passphrase ?? '', comment: `${account.username}-${body.name}@${server.hostname}`, accountId: account.id });
    const parsed = parsePublicKeyLine(generated.publicKey);
    if (!parsed) throw httpError.server({ id: 'Gagal membuat kunci SSH.', en: 'Failed to generate the SSH key.' });
    const id = insert('sec_ssh_keys', {
      account_id: account.id, name: body.name, key_type: parsed.type, bits: parsed.bits, fingerprint: parsed.fingerprint,
      public_key: publicLine(parsed), origin: 'generated', private_available: 1, private_created_at: sqlDate(),
    });
    await sys.writeFile(privatePath(account.id, id), generated.privateKey, { mode: 0o600 });
    await sys.chmod(`${SSH_PRIVATE_DIR}/${account.id}`, 0o700).catch(() => undefined);
    if (body.authorize) await authorizeKey(account, parsed ? publicLine(parsed) : generated.publicKey);
    audit(req, 'security.ssh.generate', { accountId: account.id, target: body.name, details: { type: body.type, fingerprint: parsed.fingerprint, authorized: body.authorize } });
    reply.code(201);
    return shape(get<KeyRow>('SELECT * FROM sec_ssh_keys WHERE id = ?', id)!, body.authorize);
  });

  app.post(`${S}/keys/import`, async (req, reply) => {
    const account = load(req, true);
    const body = parse(z.object({ name: z.string().trim().min(1).max(40), public_key: z.string().trim().min(20).max(8192), authorize: z.boolean().default(true) }), req.body, req);
    assertSafeName(body.name, 'nama kunci');
    const parsed = parsePublicKeyLine(body.public_key.split(/\r?\n/)[0]);
    if (!parsed || body.public_key.split(/\r?\n/).filter((l) => l.trim()).length > 1) {
      throw httpError.badRequest({ id: 'Kunci publik tidak valid. Tempel satu baris yang diawali ssh-ed25519, ssh-rsa, atau ecdsa-sha2-….', en: 'Invalid public key. Paste a single line starting with ssh-ed25519, ssh-rsa or ecdsa-sha2-….' });
    }
    if (parsed.options) throw httpError.badRequest({ id: 'Opsi di depan kunci (command=, from=, …) tidak didukung saat impor.', en: 'Leading key options (command=, from=, …) are not supported on import.' });
    if (parsed.type === 'ssh-rsa' && (parsed.bits ?? 0) < 2048) throw httpError.badRequest({ id: 'Kunci RSA minimal 2048 bit.', en: 'RSA keys must be at least 2048 bits.' });
    if (get('SELECT 1 FROM sec_ssh_keys WHERE account_id = ? AND name = ?', account.id, body.name)) {
      throw httpError.conflict({ id: `Nama kunci "${body.name}" sudah dipakai.`, en: `A key named "${body.name}" already exists.` });
    }
    if (get('SELECT 1 FROM sec_ssh_keys WHERE account_id = ? AND fingerprint = ?', account.id, parsed.fingerprint)) {
      throw httpError.conflict({ id: 'Kunci ini sudah terdaftar.', en: 'This key is already registered.' });
    }
    if (Number(scalar('SELECT COUNT(*) FROM sec_ssh_keys WHERE account_id = ?', account.id)) >= MAX_SSH_KEYS) {
      throw httpError.limit({ id: `Batas ${MAX_SSH_KEYS} kunci SSH per akun tercapai.`, en: `The limit of ${MAX_SSH_KEYS} SSH keys per account was reached.` });
    }
    const id = insert('sec_ssh_keys', { account_id: account.id, name: body.name, key_type: parsed.type, bits: parsed.bits, fingerprint: parsed.fingerprint, public_key: publicLine(parsed), origin: 'imported' });
    if (body.authorize) await authorizeKey(account, publicLine(parsed));
    audit(req, 'security.ssh.import', { accountId: account.id, target: body.name, details: { fingerprint: parsed.fingerprint, authorized: body.authorize } });
    reply.code(201);
    return shape(get<KeyRow>('SELECT * FROM sec_ssh_keys WHERE id = ?', id)!, body.authorize);
  });

  app.get(`${S}/keys/:keyId/public`, async (req) => {
    const account = load(req);
    const row = keyOf(account, (req.params as any).keyId);
    return { name: row.name, filename: `${row.name}.pub`, fingerprint: row.fingerprint, public_key: row.public_key };
  });

  /** One-time reveal of the generated private key; the staged copy is deleted right after reading. */
  app.post(`${S}/keys/:keyId/private`, async (req) => {
    const account = load(req, true);
    const row = keyOf(account, (req.params as any).keyId);
    if (!row.private_available) {
      throw httpError.notFound({ id: 'Kunci privat sudah pernah diunduh atau sudah kedaluwarsa. Buat kunci baru jika hilang.', en: 'The private key was already downloaded or has expired. Generate a new key if it was lost.' });
    }
    const content = await sys.readFile(privatePath(account.id, row.id));
    await dropPrivate(account.id, row.id);
    if (content === null) {
      throw httpError.notFound({ id: 'File kunci privat tidak ditemukan. Buat kunci baru.', en: 'The private key file was not found. Generate a new key.' });
    }
    audit(req, 'security.ssh.download_private', { accountId: account.id, target: row.name });
    return { name: row.name, filename: `${path.posix.basename(row.name)}${row.key_type === 'ssh-rsa' ? '_rsa' : '_ed25519'}`, private_key: content, warning: { id: 'Simpan kunci ini sekarang. Kunci privat tidak akan ditampilkan lagi.', en: 'Save this key now. The private key will not be shown again.' } };
  });

  app.post(`${S}/keys/:keyId/authorize`, async (req) => {
    const account = load(req, true);
    const row = keyOf(account, (req.params as any).keyId);
    const changed = await authorizeKey(account, row.public_key);
    audit(req, 'security.ssh.authorize', { accountId: account.id, target: row.name });
    return { ...shape(row, true), changed };
  });

  app.post(`${S}/keys/:keyId/deauthorize`, async (req) => {
    const account = load(req, true);
    const row = keyOf(account, (req.params as any).keyId);
    const changed = await deauthorizeKey(account, row.public_key.split(/\s+/)[1]);
    audit(req, 'security.ssh.deauthorize', { accountId: account.id, target: row.name });
    return { ...shape(row, false), changed };
  });

  app.delete(`${S}/keys/:keyId`, async (req) => {
    const account = load(req, true);
    const row = keyOf(account, (req.params as any).keyId);
    await deauthorizeKey(account, row.public_key.split(/\s+/)[1]);
    await sys.remove(privatePath(account.id, row.id)).catch(() => undefined);
    run('DELETE FROM sec_ssh_keys WHERE id = ?', row.id);
    audit(req, 'security.ssh.delete', { accountId: account.id, target: row.name, details: { fingerprint: row.fingerprint } });
    return { ok: true };
  });

  /** Remove a key that is in authorized_keys but was not created through the panel. */
  app.post(`${S}/external/remove`, async (req) => {
    const account = load(req, true);
    const body = parse(z.object({ fingerprint: z.string().trim().regex(/^SHA256:[A-Za-z0-9+/]{43}$/, 'Sidik jari tidak valid. / Invalid fingerprint.') }), req.body, req);
    const removed = await deauthorizeFingerprint(account, body.fingerprint);
    if (!removed) throw httpError.notFound();
    audit(req, 'security.ssh.remove_external', { accountId: account.id, target: body.fingerprint });
    return { ok: true };
  });
}
