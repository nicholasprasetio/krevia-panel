/** Shared helpers of the billing module: messages, settings, money, dates, scoping. */
import type { FastifyRequest } from 'fastify';
import type { Msg } from '../../core/http.ts';
import { getSetting, registerSettingDefaults } from '../../core/settings.ts';
import type { PackageRow, SessionUser } from '../../core/types.ts';
import type { Param } from '../../core/db.ts';

export const m = (id: string, en: string): Msg => ({ id, en });
export const PERM_MANAGE = 'billing.manage';

export interface BillingSettings {
  invoice_prefix: string;
  number_padding: number;
  currency: 'IDR';
  tax_enabled: boolean;
  /** percent, up to 2 decimals (PPN 11) */
  tax_rate: number;
  tax_label: string;
  /** prices already include tax (tax is extracted from the total instead of added) */
  tax_inclusive: boolean;
  /** days between issue date and due date for manual invoices */
  due_days: number;
  auto_renewal_invoices: boolean;
  /** create the renewal invoice N days before accounts.next_due_date */
  renewal_days_before: number;
  send_emails: boolean;
  reminders_before: number[];
  reminders_after: number[];
  auto_suspend: boolean;
  /** suspend when an invoice is N days past its due date */
  suspend_after_days: number;
  auto_unsuspend: boolean;
  /** OFF by default: really deletes the account */
  terminate_enabled: boolean;
  terminate_after_days: number;
}

export const SETTINGS_DEFAULTS: BillingSettings = {
  invoice_prefix: 'INV',
  number_padding: 6,
  currency: 'IDR',
  tax_enabled: true,
  tax_rate: 11,
  tax_label: 'PPN',
  tax_inclusive: false,
  due_days: 7,
  auto_renewal_invoices: true,
  renewal_days_before: 14,
  send_emails: true,
  reminders_before: [7, 3, 1],
  reminders_after: [1, 3, 7],
  auto_suspend: true,
  suspend_after_days: 3,
  auto_unsuspend: true,
  terminate_enabled: false,
  terminate_after_days: 30,
};
registerSettingDefaults<BillingSettings>('billing', SETTINGS_DEFAULTS);
export const billingSettings = (): BillingSettings => ({ ...SETTINGS_DEFAULTS, ...getSetting<Partial<BillingSettings>>('billing', {}) });

/** Panel-local calendar date (YYYY-MM-DD) in the configured server timezone. */
export function today(now: Date = new Date()): string {
  const tz = getSetting<{ timezone?: string }>('server', {}).timezone || 'Asia/Jakarta';
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}
const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
export const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(ms(v)) && new Date(ms(v)).toISOString().slice(0, 10) === v;
export const addDaysStr = (d: string, n: number) => new Date(ms(d) + n * 86_400_000).toISOString().slice(0, 10);
/** a - b in whole days */
export const diffDays = (a: string, b: string) => Math.round((ms(a) - ms(b)) / 86_400_000);
export function addMonthsStr(d: string, n: number): string {
  const [y, mo, day] = d.split('-').map(Number) as [number, number, number];
  const total = y * 12 + (mo - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = total % 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return `${ny}-${String(nm + 1).padStart(2, '0')}-${String(Math.min(day, last)).padStart(2, '0')}`;
}

const lab = (id: string, en: string) => ({ id, en });
export const CYCLES: Record<string, { months: number; label: { id: string; en: string } }> = {
  monthly: { months: 1, label: lab('Bulanan', 'Monthly') },
  quarterly: { months: 3, label: lab('3 bulan', 'Quarterly') },
  semiannually: { months: 6, label: lab('6 bulan', 'Semi-annually') },
  semiannual: { months: 6, label: lab('6 bulan', 'Semi-annually') },
  semi_annually: { months: 6, label: lab('6 bulan', 'Semi-annually') },
  yearly: { months: 12, label: lab('Tahunan', 'Yearly') },
  annually: { months: 12, label: lab('Tahunan', 'Yearly') },
  biennially: { months: 24, label: lab('2 tahun', 'Biennially') },
};
export function cycleMonths(cycle: string): number | null {
  return CYCLES[String(cycle).toLowerCase()]?.months ?? null;
}
/** Price of one billing cycle: yearly uses price_yearly when set; other cycles scale the monthly price. */
export function cyclePrice(pkg: Pick<PackageRow, 'price_monthly' | 'price_yearly'>, cycle: string): number | null {
  const months = cycleMonths(cycle);
  if (!months) return null;
  const monthly = Number(pkg.price_monthly) || 0;
  const yearly = Number(pkg.price_yearly) || 0;
  if (months === 12 && yearly > 0) return yearly;
  if (months === 24 && yearly > 0) return yearly * 2;
  if (monthly > 0) return monthly * months;
  if (yearly > 0) return Math.round((yearly / 12) * months);
  return 0;
}

/** Rp 1.500.000 */
export function rp(n: number): string {
  const v = Math.trunc(Number(n) || 0);
  return `${v < 0 ? '-' : ''}Rp ${Math.abs(v).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
}

/**
 * Invoice visibility: super admin all, reseller own customers, customer own non-draft invoices.
 * `accountId` narrows the scope to one hosting account (used for account-scoped API tokens).
 */
export function invoiceScope(user: SessionUser, alias = 'i', accountId: number | null = null): { where: string; params: Param[] } {
  let base: { where: string; params: Param[] };
  if (user.role === 'super_admin') base = { where: '1=1', params: [] };
  else if (user.role === 'admin') base = { where: `${alias}.reseller_id = ?`, params: [user.id] };
  else base = { where: `${alias}.customer_id = ? AND ${alias}.status <> 'draft'`, params: [user.id] };
  if (accountId) return { where: `${base.where} AND ${alias}.account_id = ?`, params: [...base.params, accountId] };
  return base;
}

/** Hosting account an API token is restricted to (null for sessions and unrestricted tokens). */
export const tokenAccount = (req: FastifyRequest): number | null => req.apiToken?.account_id ?? null;

export const parseId = (v: unknown): number => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
};
