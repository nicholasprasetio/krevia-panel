/**
 * Domain security: reserved names + the admin-managed blocklist.
 * `assertDomainAllowed(name)` is exported for other modules (e.g. `accounts` when creating the primary domain).
 */
import { insert, run } from '../../core/db.ts';
import { type BlockKind } from '../../core/domain-policy.ts';
import { getSetting, patchSetting, registerSettingDefaults } from '../../core/settings.ts';

export interface DomainsSettings {
  /** the built-in blocklist is inserted once (admins may delete entries afterwards) */
  builtin_blocklist_loaded: boolean;
  /** max redirect rules per domain */
  max_redirects_per_domain: number;
}

export { assertDomainAllowed, assertDomainAssignable, assertNotUnderForeignDomain, blockedMessage, checkDomainBlocked, reservedNames } from '../../core/domain-policy.ts';
export type { BlockKind, BlockMatch } from '../../core/domain-policy.ts';

registerSettingDefaults<DomainsSettings>('domains', { builtin_blocklist_loaded: false, max_redirects_per_domain: 100 });

type Builtin = [pattern: string, kind: BlockKind, reason: string];

/** Indonesian banks / e-wallets / government + a few global brands — typical phishing targets. */
export const BUILTIN_BLOCKLIST: Builtin[] = [
  ['bca.co.id', 'domain', 'Bank BCA'],
  ['klikbca.com', 'domain', 'Bank BCA'],
  ['klikbca', 'keyword', 'Bank BCA (phishing)'],
  ['bankmandiri.co.id', 'domain', 'Bank Mandiri'],
  ['bni.co.id', 'domain', 'Bank BNI'],
  ['bri.co.id', 'domain', 'Bank BRI'],
  ['brimo', 'keyword', 'Bank BRI (phishing)'],
  ['btn.co.id', 'domain', 'Bank BTN'],
  ['cimbniaga.co.id', 'domain', 'Bank CIMB Niaga'],
  ['danamon.co.id', 'domain', 'Bank Danamon'],
  ['permatabank.com', 'domain', 'Bank Permata'],
  ['bankbsi.co.id', 'domain', 'Bank Syariah Indonesia'],
  ['ocbc.id', 'domain', 'Bank OCBC'],
  ['maybank.co.id', 'domain', 'Maybank Indonesia'],
  ['jenius.com', 'domain', 'Jenius / BTPN'],
  ['gopay.co.id', 'domain', 'GoPay'],
  ['ovo.id', 'domain', 'OVO'],
  ['dana.id', 'domain', 'DANA'],
  ['linkaja.id', 'domain', 'LinkAja'],
  ['tokopedia.com', 'domain', 'Tokopedia'],
  ['shopee.co.id', 'domain', 'Shopee'],
  ['bukalapak.com', 'domain', 'Bukalapak'],
  ['traveloka.com', 'domain', 'Traveloka'],
  ['pertamina.com', 'domain', 'Pertamina'],
  ['bpjs-kesehatan.go.id', 'domain', 'BPJS Kesehatan'],
  ['go.id', 'domain', 'Domain pemerintah / Government domains'],
  ['mil.id', 'domain', 'Domain militer / Military domains'],
  ['paypal.com', 'domain', 'PayPal'],
  ['google.com', 'domain', 'Google'],
  ['facebook.com', 'domain', 'Facebook'],
  ['instagram.com', 'domain', 'Instagram'],
  ['whatsapp.com', 'domain', 'WhatsApp'],
  ['microsoft.com', 'domain', 'Microsoft'],
  ['apple.com', 'domain', 'Apple'],
  ['amazon.com', 'domain', 'Amazon'],
];

export function domainsSettings(): DomainsSettings {
  return getSetting<DomainsSettings>('domains');
}

/** Insert the built-in blocklist once (called from the module init). */
export function loadBuiltinBlocklist() {
  if (domainsSettings().builtin_blocklist_loaded) return;
  for (const [pattern, kind, reason] of BUILTIN_BLOCKLIST) {
    run('INSERT OR IGNORE INTO domain_blocklist (pattern, kind, reason, builtin) VALUES (?, ?, ?, 1)', pattern, kind, reason);
  }
  patchSetting<DomainsSettings>('domains', { builtin_blocklist_loaded: true });
}

export function normalizePattern(pattern: string, kind: BlockKind): string {
  let p = pattern.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.$/, '');
  if (kind === 'domain' || kind === 'exact') p = p.replace(/^\*\./, '').replace(/^www\./, '');
  return p;
}

export function addBlocklistEntry(pattern: string, kind: BlockKind, reason: string, userId: number | null): number {
  return insert('domain_blocklist', { pattern, kind, reason, builtin: 0, created_by: userId });
}

