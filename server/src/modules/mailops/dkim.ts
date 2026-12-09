/** DKIM key material: generation, files under /var/lib/rspamd/dkim, Rspamd dkim_signing rendering. */
import { generateKeyPair } from 'node:crypto';
import { promisify } from 'node:util';
import { all, get, insert, run } from '../../core/db.ts';
import { httpError } from '../../core/http.ts';
import { sys } from '../../core/system.ts';
import { sqlDate } from '../../core/util.ts';
import { DKIM_DIR, HEADER, RSPAMD_USER, q } from './common.ts';

const genKeyPair = promisify(generateKeyPair);

export interface DkimRow {
  id: number;
  account_id: number;
  domain_id: number | null;
  domain: string;
  selector: string;
  bits: number;
  public_key: string;
  dns_value: string;
  key_path: string;
  status: 'active' | 'retired' | 'pending';
  published: number;
  retire_after: string | null;
  created_at: string;
  updated_at: string;
}

export const SELECTOR_RE = /^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$/;
export const keyPathFor = (domain: string, selector: string) => `${DKIM_DIR}/${domain}.${selector}.key`;
export const dkimHost = (selector: string, domain: string) => `${selector}._domainkey.${domain}`;

export const keysOf = (domain: string) => all<DkimRow>('SELECT * FROM mailops_dkim_keys WHERE domain = ? ORDER BY id DESC', domain);
export const activeKey = (domain: string) => get<DkimRow>("SELECT * FROM mailops_dkim_keys WHERE domain = ? AND status = 'active' ORDER BY id DESC LIMIT 1", domain);

/** Next free selector: `default` for the first key, `kpYYYYMMDD` (+ letter) for rotations. */
export function nextSelector(domain: string, preferred?: string): string {
  const taken = new Set(keysOf(domain).map((k) => k.selector));
  if (preferred) {
    if (taken.has(preferred)) throw httpError.conflict({ id: `Selector "${preferred}" sudah dipakai untuk domain ini.`, en: `Selector "${preferred}" is already used for this domain.` });
    return preferred;
  }
  if (!taken.has('default') && !taken.size) return 'default';
  const base = `kp${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`;
  let sel = base;
  for (let i = 0; taken.has(sel); i++) sel = `${base}${String.fromCharCode(97 + (i % 26))}${i >= 26 ? i : ''}`;
  return sel;
}

export async function generateMaterial(bits: number): Promise<{ privatePem: string; publicB64: string }> {
  const { publicKey, privateKey } = await genKeyPair('rsa', {
    modulusLength: bits,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return { privatePem: privateKey, publicB64: publicKey.toString('base64') };
}

export const dnsValueOf = (publicB64: string) => `v=DKIM1; k=rsa; p=${publicB64}`;

/** Create the key file + DB row. Status is `pending` until the caller activates it. */
export async function createKey(
  accountId: number,
  domain: { id: number; name: string },
  opts: { selector?: string; bits?: number; status?: DkimRow['status'] } = {},
): Promise<DkimRow> {
  const bits = opts.bits ?? 2048;
  if (![1024, 2048, 4096].includes(bits)) throw httpError.badRequest({ id: 'Panjang kunci harus 1024, 2048 atau 4096 bit.', en: 'Key length must be 1024, 2048 or 4096 bits.' });
  const selector = nextSelector(domain.name, opts.selector);
  const { privatePem, publicB64 } = await generateMaterial(bits);
  const path = keyPathFor(domain.name, selector);
  await sys.mkdir(DKIM_DIR, { mode: 0o750, owner: RSPAMD_USER });
  await sys.writeFile(path, privatePem, { mode: 0o640, owner: RSPAMD_USER, mkdir: true });
  const id = insert('mailops_dkim_keys', {
    account_id: accountId,
    domain_id: domain.id,
    domain: domain.name,
    selector,
    bits,
    public_key: publicB64,
    dns_value: dnsValueOf(publicB64),
    key_path: path,
    status: opts.status ?? 'pending',
    published: 0,
  });
  return get<DkimRow>('SELECT * FROM mailops_dkim_keys WHERE id = ?', id)!;
}

export async function deleteKey(row: DkimRow) {
  await sys.remove(row.key_path).catch(() => undefined);
  run('DELETE FROM mailops_dkim_keys WHERE id = ?', row.id);
}

export function setStatus(row: DkimRow, status: DkimRow['status'], extra: { retire_after?: string | null; published?: boolean } = {}) {
  run(
    `UPDATE mailops_dkim_keys SET status = ?, retire_after = ?, published = COALESCE(?, published), updated_at = ? WHERE id = ?`,
    status,
    extra.retire_after === undefined ? row.retire_after : extra.retire_after,
    extra.published === undefined ? null : extra.published ? 1 : 0,
    sqlDate(),
    row.id,
  );
}

/** /etc/rspamd/local.d/dkim_signing.conf */
export function renderDkimConf(): string {
  const keys = all<DkimRow>("SELECT * FROM mailops_dkim_keys WHERE status = 'active' ORDER BY domain");
  const lines = [
    HEADER.trimEnd(),
    'enabled = true;',
    'sign_authenticated = true;',
    // Mail injected locally (PHP mail()/sendmail) cannot be tied to an account, so it is not signed:
    // otherwise any website on the server could obtain a valid signature for any other customer's domain.
    'sign_local = false;',
    'sign_inbound = false;',
    'use_domain = "header";',
    'use_esld = false;',
    // Only sign when the SMTP login (user@domain) belongs to the From domain: no cross-tenant signatures.
    'allow_username_mismatch = false;',
    'try_fallback = false;',
    `path = ${q(`${DKIM_DIR}/$domain.$selector.key`)};`,
    'selector = "default";',
    '',
    'domain {',
  ];
  for (const k of keys) {
    lines.push(`  ${q(k.domain)} {`, `    selector = ${q(k.selector)};`, `    path = ${q(k.key_path)};`, '  }');
  }
  lines.push('}', '');
  return lines.join('\n');
}
