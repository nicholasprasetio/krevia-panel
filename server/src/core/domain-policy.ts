/**
 * Domain registration policy (reserved names, the admin blocklist, names under another tenant's domain).
 * Lives in core so provision.createAccount / createDomain enforce it for every caller; only super-admin routes and
 * seeds skip it explicitly (`skipPolicy`). The blocklist table is created by the domains module.
 */
import { all, get } from './db.ts';
import { HttpError, type Msg } from './http.ts';
import { getSetting, type ServerSettings } from './settings.ts';

export type BlockKind = 'domain' | 'exact' | 'keyword';

export interface BlockMatch {
  source: 'blocklist' | 'reserved';
  pattern: string;
  kind: BlockKind;
  reason: string;
}

/** Special-use / non-routable suffixes that can never be hosted. */
const RESERVED_SUFFIXES = ['localhost', 'local', 'localdomain', 'internal', 'lan', 'home.arpa', 'invalid', 'onion', 'in-addr.arpa', 'ip6.arpa'];

/** Reserved names derived from the server settings (hostname, name servers) + special-use suffixes. */
export function reservedNames(): { exact: string[]; domain: string[]; suffix: string[] } {
  const s = getSetting<ServerSettings>('server');
  const exact = [s.ns1, s.ns2].filter(Boolean).map((v) => v.toLowerCase());
  const domain = [s.hostname].filter(Boolean).map((v) => v.toLowerCase());
  return { exact, domain, suffix: RESERVED_SUFFIXES };
}

export function checkDomainBlocked(rawName: string): BlockMatch | null {
  const name = rawName.trim().toLowerCase().replace(/\.$/, '');
  const reserved = reservedNames();
  const reservedReason = 'Nama domain dicadangkan untuk server ini. / Reserved for this server.';
  for (const e of reserved.exact) if (name === e) return { source: 'reserved', pattern: e, kind: 'exact', reason: reservedReason };
  for (const d of reserved.domain) if (name === d || name.endsWith(`.${d}`)) return { source: 'reserved', pattern: d, kind: 'domain', reason: reservedReason };
  for (const sfx of reserved.suffix) {
    if (name === sfx || name.endsWith(`.${sfx}`)) return { source: 'reserved', pattern: sfx, kind: 'domain', reason: 'Akhiran domain khusus (tidak dapat dipublikasikan). / Special-use suffix.' };
  }
  let rows: { pattern: string; kind: BlockKind; reason: string }[] = [];
  try {
    rows = all<{ pattern: string; kind: BlockKind; reason: string }>('SELECT pattern, kind, reason FROM domain_blocklist');
  } catch {
    /* the domains module (owner of the table) is not loaded: only the reserved names apply */
  }
  for (const r of rows) {
    const hit =
      r.kind === 'exact' ? name === r.pattern : r.kind === 'keyword' ? name.includes(r.pattern) : name === r.pattern || name.endsWith(`.${r.pattern}`);
    if (hit) return { source: 'blocklist', pattern: r.pattern, kind: r.kind, reason: r.reason };
  }
  return null;
}

export function blockedMessage(name: string, m: BlockMatch): Msg {
  return {
    id: `Domain ${name} tidak dapat ditambahkan karena termasuk daftar domain yang diblokir (${m.pattern}). Hubungi penyedia hosting jika ini keliru.`,
    en: `The domain ${name} cannot be added because it is on the blocked-domain list (${m.pattern}). Contact your hosting provider if this is a mistake.`,
  };
}

/** Throws 403 `domain_blocked` when the name is reserved/blocked. `override` is only passed for super admins. */
export function assertDomainAllowed(name: string, opts: { override?: boolean } = {}) {
  const m = checkDomainBlocked(name);
  if (m && !opts.override) throw new HttpError(403, 'domain_blocked', blockedMessage(name, m), { pattern: m.pattern, kind: m.kind });
}

/** An addon/alias must not live underneath a domain that belongs to another account. */
export function assertNotUnderForeignDomain(accountId: number, name: string) {
  const labels = name.toLowerCase().split('.');
  for (let i = 1; i < labels.length - 1; i++) {
    const ancestor = labels.slice(i).join('.');
    const row = get<{ account_id: number }>('SELECT account_id FROM domains WHERE name = ?', ancestor);
    if (row && row.account_id !== accountId) {
      throw new HttpError(409, 'domain_foreign_parent', {
        id: `Domain ${name} merupakan bagian dari ${ancestor} yang terdaftar di akun lain.`,
        en: `${name} is part of ${ancestor}, which is registered to another account.`,
      });
    }
  }
}

/**
 * Full registration policy for ANY new domain (primary of a new account, addon/alias/subdomain, restore and import):
 * reserved/blocked names and names that live under a domain of another account. `accountId` is the account the name
 * will belong to (null for a not-yet-created account). Super admins pass `override` to skip it.
 */
export function assertDomainAssignable(accountId: number | null, name: string, opts: { override?: boolean } = {}) {
  if (opts.override) return;
  assertDomainAllowed(name);
  assertNotUnderForeignDomain(accountId ?? -1, name);
}
