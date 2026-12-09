/** Payment profile (company details, bank accounts, QRIS) of the server owner (owner 0) and of each reseller. */
import { randomBytes } from 'node:crypto';
import { get, json, run } from '../../core/db.ts';
import { getSetting } from '../../core/settings.ts';
import type { BrandingSettings } from '../../core/settings.ts';
import type { SessionUser, UserRow } from '../../core/types.ts';

export interface BankAccount {
  id: string;
  bank: string;
  account_number: string;
  account_name: string;
  branch: string;
  note: string;
  active: boolean;
}
export interface QrisInfo {
  stored: string;
  mime: string;
  name: string;
  size: number;
  uploaded_at: string;
}
export interface ProfileData {
  company_name: string;
  legal_address: string;
  npwp: string;
  email: string;
  phone: string;
  instructions: string;
  footer_note: string;
  bank_accounts: BankAccount[];
  qris: QrisInfo | null;
}
export const EMPTY_PROFILE: ProfileData = {
  company_name: '',
  legal_address: '',
  npwp: '',
  email: '',
  phone: '',
  instructions: '',
  footer_note: '',
  bank_accounts: [],
  qris: null,
};

/** 0 = server owner (every super admin), otherwise the reseller's user id. */
export const ownerKey = (user: Pick<SessionUser, 'id' | 'role'>): number => (user.role === 'admin' ? user.id : 0);

export function loadProfile(ownerId: number): ProfileData {
  const row = get<{ data: string }>('SELECT data FROM billing_profiles WHERE owner_id = ?', ownerId);
  const data = json<Partial<ProfileData>>(row?.data, {});
  return { ...EMPTY_PROFILE, ...data, bank_accounts: Array.isArray(data.bank_accounts) ? data.bank_accounts : [], qris: data.qris ?? null };
}
export function saveProfile(ownerId: number, profile: ProfileData) {
  run(
    `INSERT INTO billing_profiles (owner_id, data, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(owner_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
    ownerId,
    JSON.stringify(profile),
  );
}
export const newBankId = () => randomBytes(4).toString('hex');

export interface EffectiveProfile {
  owner_id: number;
  company_name: string;
  legal_address: string;
  npwp: string;
  email: string;
  phone: string;
  instructions: string;
  footer_note: string;
  bank_accounts: BankAccount[];
  qris: QrisInfo | null;
}

/** What a customer of `resellerId` (null = server owner) sees and what is printed on invoices. */
export function effectiveProfile(resellerId: number | null): EffectiveProfile {
  const own = loadProfile(resellerId ?? 0);
  const branding = getSetting<BrandingSettings>('branding');
  let company = own.company_name;
  let email = own.email;
  if (resellerId) {
    const r = get<Pick<UserRow, 'name' | 'company' | 'email' | 'phone' | 'address'>>('SELECT name, company, email, phone, address FROM users WHERE id = ?', resellerId);
    company ||= r?.company || r?.name || '';
    email ||= r?.email || '';
    own.phone ||= r?.phone || '';
    own.legal_address ||= r?.address || '';
  } else {
    company ||= branding.company_name;
    email ||= branding.support_email;
  }
  return {
    owner_id: resellerId ?? 0,
    company_name: company,
    legal_address: own.legal_address,
    npwp: own.npwp,
    email,
    phone: own.phone,
    instructions: own.instructions,
    footer_note: own.footer_note || (resellerId ? '' : branding.footer_text),
    bank_accounts: own.bank_accounts.filter((b) => b.active),
    qris: own.qris,
  };
}
