/** Row types, totals maths and JSON views of invoices/payments. */
import { all, get, json, scalar } from '../../core/db.ts';
import { httpError } from '../../core/http.ts';
import { diffDays, m, today as todayFn } from './util.ts';

export interface InvoiceRow {
  id: number;
  number: string;
  kind: 'manual' | 'renewal';
  status: 'draft' | 'unpaid' | 'paid' | 'cancelled' | 'refunded';
  customer_id: number | null;
  reseller_id: number | null;
  account_id: number | null;
  account_username: string | null;
  account_domain: string | null;
  currency: string;
  subtotal: number;
  discount: number;
  tax_rate_bp: number;
  tax_inclusive: number;
  tax_label: string;
  tax: number;
  total: number;
  amount_paid: number;
  refunded: number;
  issue_date: string;
  due_date: string;
  paid_at: string | null;
  cancelled_at: string | null;
  period_start: string | null;
  period_end: string | null;
  billing_cycle: string | null;
  applied_at: string | null;
  suspend_exempt: number;
  notes: string | null;
  internal_notes: string | null;
  cancel_reason: string | null;
  bill_from: string;
  bill_to: string;
  created_by: number | null;
  created_at: string;
  updated_at: string;
}
export interface ItemRow {
  id: number;
  invoice_id: number;
  position: number;
  description: string;
  quantity: number;
  unit_price: number;
  amount: number;
}
export interface PaymentRow {
  id: number;
  invoice_id: number;
  kind: 'payment' | 'refund';
  status: 'pending' | 'confirmed' | 'rejected' | 'cancelled';
  amount: number;
  method: string;
  reference: string | null;
  sender_name: string | null;
  bank: string | null;
  paid_date: string;
  note: string | null;
  proof_stored: string | null;
  proof_name: string | null;
  proof_mime: string | null;
  proof_size: number | null;
  submitted_by: number | null;
  reviewed_by: number | null;
  reviewed_at: string | null;
  reject_reason: string | null;
  created_at: string;
}
export interface ItemInput {
  description: string;
  quantity: number;
  unit_price: number;
}

export interface Totals {
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
}
/** Exclusive: total = base + tax. Inclusive: item prices already contain tax, tax is extracted from the base. */
export function computeTotals(items: ItemInput[], discount: number, taxRateBp: number, inclusive: boolean): Totals {
  const subtotal = items.reduce((s, i) => s + i.quantity * i.unit_price, 0);
  if (discount > subtotal) throw httpError.validation({ discount: m('Diskon tidak boleh lebih besar dari subtotal.', 'The discount cannot exceed the subtotal.') });
  const base = subtotal - discount;
  if (inclusive) {
    const tax = taxRateBp > 0 ? Math.round((base * taxRateBp) / (10000 + taxRateBp)) : 0;
    return { subtotal, discount, tax, total: base };
  }
  const tax = Math.round((base * taxRateBp) / 10000);
  return { subtotal, discount, tax, total: base + tax };
}

export const getInvoice = (id: number) => get<InvoiceRow>('SELECT * FROM billing_invoices WHERE id = ?', id);
export const invoiceItems = (id: number) => all<ItemRow>('SELECT * FROM billing_invoice_items WHERE invoice_id = ? ORDER BY position, id', id);
export const invoicePayments = (id: number) => all<PaymentRow>('SELECT * FROM billing_payments WHERE invoice_id = ? ORDER BY id', id);

export function balanceOf(inv: Pick<InvoiceRow, 'status' | 'total' | 'amount_paid'>): number {
  return inv.status === 'unpaid' ? Math.max(0, inv.total - inv.amount_paid) : 0;
}
export type DisplayStatus = 'draft' | 'unpaid' | 'partial' | 'overdue' | 'paid' | 'cancelled' | 'refunded';
export function displayStatus(inv: Pick<InvoiceRow, 'status' | 'due_date' | 'amount_paid'>, todayStr: string): DisplayStatus {
  if (inv.status !== 'unpaid') return inv.status;
  if (inv.due_date < todayStr) return 'overdue';
  return inv.amount_paid > 0 ? 'partial' : 'unpaid';
}

export function paymentView(p: PaymentRow, staff: boolean) {
  return {
    id: p.id,
    invoice_id: p.invoice_id,
    kind: p.kind,
    status: p.status,
    amount: p.amount,
    method: p.method,
    reference: p.reference,
    sender_name: p.sender_name,
    bank: p.bank,
    paid_date: p.paid_date,
    note: p.note,
    has_proof: !!p.proof_stored,
    proof_name: p.proof_name,
    proof_mime: p.proof_mime,
    proof_size: p.proof_size,
    reject_reason: p.reject_reason,
    reviewed_at: p.reviewed_at,
    created_at: p.created_at,
    ...(staff ? { submitted_by: p.submitted_by, reviewed_by: p.reviewed_by } : {}),
  };
}

export function toView(inv: InvoiceRow, opts: { staff: boolean; items?: boolean; payments?: boolean; today?: string }) {
  const todayStr = opts.today ?? todayFn();
  const billTo = json<Record<string, any>>(inv.bill_to, {});
  const status = displayStatus(inv, todayStr);
  const view: Record<string, any> = {
    id: inv.id,
    number: inv.number,
    kind: inv.kind,
    status: inv.status,
    display_status: status,
    currency: inv.currency,
    customer: { id: inv.customer_id, name: billTo.name ?? '', username: billTo.username ?? '', email: billTo.email ?? '' },
    account: inv.account_username ? { id: inv.account_id, username: inv.account_username, primary_domain: inv.account_domain } : null,
    reseller_id: inv.reseller_id,
    subtotal: inv.subtotal,
    discount: inv.discount,
    tax_rate: inv.tax_rate_bp / 100,
    tax_inclusive: !!inv.tax_inclusive,
    tax_label: inv.tax_label,
    tax: inv.tax,
    total: inv.total,
    amount_paid: inv.amount_paid,
    refunded: inv.refunded,
    balance: balanceOf(inv),
    issue_date: inv.issue_date,
    due_date: inv.due_date,
    days_overdue: status === 'overdue' ? diffDays(todayStr, inv.due_date) : 0,
    paid_at: inv.paid_at,
    cancelled_at: inv.cancelled_at,
    period_start: inv.period_start,
    period_end: inv.period_end,
    billing_cycle: inv.billing_cycle,
    notes: inv.notes,
    cancel_reason: inv.cancel_reason,
    bill_from: json(inv.bill_from, {}),
    bill_to: billTo,
    // lists pre-compute pending_count in their SELECT (no per-row query)
    pending_proofs: Number((inv as InvoiceRow & { pending_count?: number }).pending_count ?? scalar("SELECT COUNT(*) FROM billing_payments WHERE invoice_id = ? AND status = 'pending' AND kind = 'payment'", inv.id)),
    created_at: inv.created_at,
    updated_at: inv.updated_at,
  };
  if (opts.staff) {
    view.internal_notes = inv.internal_notes;
    view.suspend_exempt = !!inv.suspend_exempt;
    view.created_by = inv.created_by;
    view.applied = !!inv.applied_at;
  }
  if (opts.items) view.items = invoiceItems(inv.id).map((i) => ({ id: i.id, description: i.description, quantity: i.quantity, unit_price: i.unit_price, amount: i.amount }));
  if (opts.payments) view.payments = invoicePayments(inv.id).map((p) => paymentView(p, opts.staff));
  return view;
}
