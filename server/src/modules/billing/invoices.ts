/** Invoice lifecycle: numbering, creation, payments, settlement (extend due date, unsuspend), cancel, refund, archive. */
import type { FastifyRequest } from 'fastify';
import { audit, auditSystem } from '../../core/audit.ts';
import { all, get, insert, run, scalar, tx } from '../../core/db.ts';
import { httpError } from '../../core/http.ts';
import { getAccount, unsuspendAccount } from '../../core/provision.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow, UserRow } from '../../core/types.ts';
import { sqlDate } from '../../core/util.ts';
import { notifyCustomer, notifySeller } from './mail.ts';
import { renderInvoiceHtml } from './print.ts';
import { effectiveProfile } from './profile.ts';
import { billingSettings, diffDays, m, today } from './util.ts';
import { computeTotals, getInvoice, type InvoiceRow, type ItemInput, type PaymentRow } from './view.ts';

export const ARCHIVE_DIR = '/var/lib/krevia/billing/invoices';
export const BILLING_LOG = '/var/log/krevia/billing.log';

/** Append to billing_log (UI "automation log") and /var/log/krevia/billing.log. */
export async function logEvent(action: string, o: { invoice_id?: number | null; account_id?: number | null; message?: string } = {}) {
  const message = o.message ?? '';
  run('INSERT INTO billing_log (action, invoice_id, account_id, message) VALUES (?, ?, ?, ?)', action, o.invoice_id ?? null, o.account_id ?? null, message);
  run("DELETE FROM billing_log WHERE created_at < datetime('now', '-180 days')");
  try {
    await sys.appendFile(BILLING_LOG, `${sqlDate()} ${action} invoice=${o.invoice_id ?? '-'} account=${o.account_id ?? '-'} ${message.replace(/[\r\n]+/g, ' ')}\n`);
  } catch {
    /* log file is best effort */
  }
}

const auditAny = (req: FastifyRequest | null | undefined, action: string, o: { accountId?: number | null; target?: string; details?: Record<string, unknown> }) =>
  req ? audit(req, action, o) : auditSystem(action, o);

export function nextNumber(issueDate: string): string {
  const s = billingSettings();
  const year = Number(issueDate.slice(0, 4));
  return tx(() => {
    run('INSERT INTO billing_counters (year, seq) VALUES (?, 1) ON CONFLICT(year) DO UPDATE SET seq = seq + 1', year);
    const seq = Number(scalar('SELECT seq FROM billing_counters WHERE year = ?', year));
    return `${s.invoice_prefix}-${year}-${String(seq).padStart(s.number_padding, '0')}`;
  });
}

export interface NewInvoice {
  customer: UserRow;
  account?: AccountRow | null;
  kind?: 'manual' | 'renewal';
  items: ItemInput[];
  discount?: number;
  issue_date?: string;
  due_date: string;
  draft?: boolean;
  period?: { start: string; end: string } | null;
  cycle?: string | null;
  notes?: string | null;
  internal_notes?: string | null;
  suspend_exempt?: boolean;
  createdBy: number | null;
}

export function createInvoice(input: NewInvoice): number {
  const s = billingSettings();
  const issue = input.issue_date ?? today();
  const rateBp = s.tax_enabled ? Math.round(s.tax_rate * 100) : 0;
  const totals = computeTotals(input.items, input.discount ?? 0, rateBp, s.tax_inclusive);
  if (!input.items.length) throw httpError.badRequest(m('Tagihan harus memiliki minimal satu item.', 'An invoice needs at least one line item.'));
  if (totals.total <= 0) throw httpError.badRequest(m('Total tagihan harus lebih dari Rp 0.', 'The invoice total must be more than Rp 0.'));
  const resellerId = input.account ? input.account.reseller_id : input.customer.parent_id;
  const from = effectiveProfile(resellerId);
  const c = input.customer;
  return tx(() => {
    const id = insert('billing_invoices', {
      number: nextNumber(issue),
      kind: input.kind ?? 'manual',
      status: input.draft ? 'draft' : 'unpaid',
      customer_id: c.id,
      reseller_id: resellerId,
      account_id: input.account?.id ?? null,
      account_username: input.account?.username ?? null,
      account_domain: input.account?.primary_domain ?? null,
      currency: 'IDR',
      subtotal: totals.subtotal,
      discount: totals.discount,
      tax_rate_bp: rateBp,
      tax_inclusive: s.tax_inclusive,
      tax_label: s.tax_label || 'PPN',
      tax: totals.tax,
      total: totals.total,
      issue_date: issue,
      due_date: input.due_date,
      period_start: input.period?.start ?? null,
      period_end: input.period?.end ?? null,
      billing_cycle: input.cycle ?? null,
      suspend_exempt: input.suspend_exempt ?? false,
      notes: input.notes || null,
      internal_notes: input.internal_notes || null,
      bill_from: { company_name: from.company_name, legal_address: from.legal_address, npwp: from.npwp, email: from.email, phone: from.phone },
      bill_to: { name: c.name, username: c.username, email: c.email, company: c.company ?? '', address: c.address ?? '', phone: c.phone ?? '' },
      created_by: input.createdBy,
    });
    input.items.forEach((it, i) =>
      insert('billing_invoice_items', { invoice_id: id, position: i, description: it.description, quantity: it.quantity, unit_price: it.unit_price, amount: it.quantity * it.unit_price }),
    );
    return id;
  });
}

/** Replace items/totals of a draft or unpaid invoice without payments. */
export function replaceItems(inv: InvoiceRow, items: ItemInput[], discount: number) {
  const totals = computeTotals(items, discount, inv.tax_rate_bp, !!inv.tax_inclusive);
  if (totals.total <= 0) throw httpError.badRequest(m('Total tagihan harus lebih dari Rp 0.', 'The invoice total must be more than Rp 0.'));
  if (totals.total < inv.amount_paid) throw httpError.badRequest(m('Total baru lebih kecil dari jumlah yang sudah dibayar.', 'The new total is lower than the amount already paid.'));
  tx(() => {
    run('DELETE FROM billing_invoice_items WHERE invoice_id = ?', inv.id);
    items.forEach((it, i) =>
      insert('billing_invoice_items', { invoice_id: inv.id, position: i, description: it.description, quantity: it.quantity, unit_price: it.unit_price, amount: it.quantity * it.unit_price }),
    );
    run("UPDATE billing_invoices SET subtotal = ?, discount = ?, tax = ?, total = ?, updated_at = datetime('now') WHERE id = ?", totals.subtotal, totals.discount, totals.tax, totals.total, inv.id);
  });
}

/** Write the immutable HTML copy (/var/lib/krevia/billing/invoices/<year>/<number>.html). Best effort. */
export async function archiveInvoice(id: number) {
  const inv = getInvoice(id);
  if (!inv || inv.status === 'draft') return;
  try {
    const html = renderInvoiceHtml(inv, { lang: 'id' });
    await sys.writeFile(`${ARCHIVE_DIR}/${inv.issue_date.slice(0, 4)}/${inv.number}.html`, html, { mode: 0o640 });
  } catch (e) {
    await logEvent('archive.failed', { invoice_id: id, message: (e as Error).message });
  }
}

/** Announce a freshly issued invoice (archive copy + notification/email). */
export async function publishInvoice(id: number, opts: { notify: boolean }) {
  await archiveInvoice(id);
  const inv = getInvoice(id);
  if (inv && opts.notify) await notifyCustomer(inv, 'issued');
}

export function issueDraft(inv: InvoiceRow) {
  if (inv.status !== 'draft') throw httpError.conflict(m('Hanya tagihan berstatus draf yang bisa diterbitkan.', 'Only draft invoices can be issued.'));
  const issue = today();
  const span = Math.max(0, diffDays(inv.due_date, inv.issue_date));
  const due = inv.due_date < issue ? new Date(Date.parse(`${issue}T00:00:00Z`) + span * 86_400_000).toISOString().slice(0, 10) : inv.due_date;
  run("UPDATE billing_invoices SET status = 'unpaid', issue_date = ?, due_date = ?, updated_at = datetime('now') WHERE id = ?", issue, due, inv.id);
}

export interface PaymentInput {
  kind?: 'payment' | 'refund';
  status: 'pending' | 'confirmed';
  amount: number;
  method: string;
  reference?: string | null;
  sender_name?: string | null;
  bank?: string | null;
  paid_date?: string;
  note?: string | null;
  proof?: { stored: string; name: string; mime: string; size: number } | null;
  submitted_by?: number | null;
  reviewed_by?: number | null;
}
export function addPayment(invoiceId: number, p: PaymentInput): number {
  return insert('billing_payments', {
    invoice_id: invoiceId,
    kind: p.kind ?? 'payment',
    status: p.status,
    amount: p.amount,
    method: p.method,
    reference: p.reference || null,
    sender_name: p.sender_name || null,
    bank: p.bank || null,
    paid_date: p.paid_date ?? today(),
    note: p.note || null,
    proof_stored: p.proof?.stored ?? null,
    proof_name: p.proof?.name ?? null,
    proof_mime: p.proof?.mime ?? null,
    proof_size: p.proof?.size ?? null,
    submitted_by: p.submitted_by ?? null,
    reviewed_by: p.reviewed_by ?? (p.status === 'confirmed' ? p.submitted_by ?? null : null),
    reviewed_at: p.status === 'confirmed' ? sqlDate() : null,
  });
}
export const getPayment = (id: number) => get<PaymentRow>('SELECT * FROM billing_payments WHERE id = ?', id);

/** Recompute amount_paid / refunded from confirmed payment rows. */
export function recompute(invoiceId: number): InvoiceRow | undefined {
  run(
    `UPDATE billing_invoices SET
       amount_paid = COALESCE((SELECT SUM(amount) FROM billing_payments WHERE invoice_id = ? AND kind = 'payment' AND status = 'confirmed'), 0),
       refunded    = COALESCE((SELECT SUM(amount) FROM billing_payments WHERE invoice_id = ? AND kind = 'refund' AND status = 'confirmed'), 0),
       updated_at = datetime('now')
     WHERE id = ?`,
    invoiceId, invoiceId, invoiceId,
  );
  return getInvoice(invoiceId);
}

export interface SettleResult {
  paid: boolean;
  extended_to: string | null;
  unsuspended: boolean;
}

/**
 * After a payment changed: mark the invoice paid when fully covered; the first time it becomes paid, extend
 * accounts.next_due_date (period_end), lift a billing-caused suspension, notify and archive. Idempotent.
 */
export async function settleInvoice(invoiceId: number, req?: FastifyRequest | null): Promise<SettleResult> {
  const res: SettleResult = { paid: false, extended_to: null, unsuspended: false };
  let inv = recompute(invoiceId);
  if (!inv) return res;
  if (inv.status === 'unpaid' && inv.amount_paid >= inv.total) {
    run("UPDATE billing_invoices SET status = 'paid', paid_at = ?, updated_at = datetime('now') WHERE id = ? AND status = 'unpaid'", sqlDate(), inv.id);
    inv = getInvoice(inv.id)!;
  }
  if (inv.status !== 'paid') return res;
  res.paid = true;
  const claimed = run("UPDATE billing_invoices SET applied_at = datetime('now') WHERE id = ? AND applied_at IS NULL", inv.id).changes;
  if (claimed) {
    const account = inv.account_id ? getAccount(inv.account_id) : undefined;
    if (account && inv.period_end && (!account.next_due_date || inv.period_end > account.next_due_date)) {
      run("UPDATE accounts SET next_due_date = ?, updated_at = datetime('now') WHERE id = ?", inv.period_end, account.id);
      res.extended_to = inv.period_end;
      auditAny(req, 'billing.account.extend', { accountId: account.id, target: inv.number, details: { from: account.next_due_date, to: inv.period_end } });
    }
    if (account) res.unsuspended = await liftSuspension(account.id, inv.id, req);
    await notifyCustomer(inv, 'paid');
    await logEvent('invoice.paid', { invoice_id: inv.id, account_id: inv.account_id, message: `${inv.number} lunas${res.extended_to ? `, jatuh tempo -> ${res.extended_to}` : ''}` });
  }
  await archiveInvoice(inv.id);
  return res;
}

/** Overdue unpaid invoices of an account that still justify the suspension. */
export function blockingInvoices(accountId: number, exceptInvoiceId: number | null, todayStr = today()): number {
  const s = billingSettings();
  const threshold = Math.max(1, s.suspend_after_days);
  const cutoff = new Date(Date.parse(`${todayStr}T00:00:00Z`) - threshold * 86_400_000).toISOString().slice(0, 10);
  return Number(
    scalar("SELECT COUNT(*) FROM billing_invoices WHERE account_id = ? AND status = 'unpaid' AND suspend_exempt = 0 AND due_date <= ? AND id <> ?", accountId, cutoff, exceptInvoiceId ?? 0),
  );
}

/** Accounts currently being unsuspended by us (so the account.unsuspended hook does not log them as manual). */
export const lifting = new Set<number>();

/** Unsuspend an account that the billing automation suspended, once nothing overdue blocks it any more. */
export async function liftSuspension(accountId: number, invoiceId: number | null, req?: FastifyRequest | null): Promise<boolean> {
  const open = all<{ id: number }>('SELECT id FROM billing_suspensions WHERE account_id = ? AND resolved_at IS NULL', accountId);
  if (!open.length || !billingSettings().auto_unsuspend) return false;
  if (blockingInvoices(accountId, invoiceId) > 0) return false;
  const account = getAccount(accountId);
  let lifted = false;
  if (account && account.status === 'suspended') {
    lifting.add(accountId);
    try {
      await unsuspendAccount(account);
    } finally {
      lifting.delete(accountId);
    }
    lifted = true;
    auditAny(req, 'billing.account.unsuspend', { accountId, target: account.username, details: { invoice_id: invoiceId } });
    await logEvent('account.unsuspended', { invoice_id: invoiceId, account_id: accountId, message: `${account.username} diaktifkan kembali setelah pembayaran` });
    const inv = invoiceId ? getInvoice(invoiceId) : undefined;
    if (inv) await notifyCustomer(inv, 'unsuspended');
  }
  run("UPDATE billing_suspensions SET resolved_at = datetime('now'), resolution = ? WHERE account_id = ? AND resolved_at IS NULL", lifted ? 'payment' : 'already-active', accountId);
  return lifted;
}

/** Staff confirms money received (full or partial) for an unpaid invoice. */
export async function recordStaffPayment(inv: InvoiceRow, p: Omit<PaymentInput, 'status' | 'kind'>, staffId: number, req: FastifyRequest) {
  if (inv.status !== 'unpaid') throw httpError.conflict(m('Pembayaran hanya bisa dicatat untuk tagihan yang belum dibayar.', 'Payments can only be recorded for unpaid invoices.'));
  const balance = Math.max(0, inv.total - inv.amount_paid);
  if (p.amount > balance) throw httpError.validation({ amount: m(`Jumlah melebihi sisa tagihan (Rp ${balance.toLocaleString('id-ID')}).`, `The amount exceeds the remaining balance (Rp ${balance.toLocaleString('en-US')}).`) });
  const id = addPayment(inv.id, { ...p, status: 'confirmed', submitted_by: staffId, reviewed_by: staffId });
  const result = await settleInvoice(inv.id, req);
  return { payment: getPayment(id)!, result };
}

export async function confirmProof(pay: PaymentRow, inv: InvoiceRow, amount: number, staffId: number, note: string | null | undefined, req: FastifyRequest) {
  if (pay.status !== 'pending') throw httpError.conflict(m('Bukti pembayaran ini sudah diproses.', 'This proof of payment was already processed.'));
  if (inv.status !== 'unpaid') throw httpError.conflict(m('Tagihan ini sudah tidak menunggu pembayaran.', 'This invoice is no longer awaiting payment.'));
  const balance = Math.max(0, inv.total - inv.amount_paid);
  if (amount > balance) throw httpError.validation({ amount: m(`Jumlah melebihi sisa tagihan (Rp ${balance.toLocaleString('id-ID')}).`, `The amount exceeds the remaining balance (Rp ${balance.toLocaleString('en-US')}).`) });
  run("UPDATE billing_payments SET status = 'confirmed', amount = ?, reviewed_by = ?, reviewed_at = datetime('now'), note = COALESCE(?, note) WHERE id = ? AND status = 'pending'", amount, staffId, note || null, pay.id);
  return settleInvoice(inv.id, req);
}

export async function rejectProof(pay: PaymentRow, inv: InvoiceRow, reason: string, staffId: number) {
  if (pay.status !== 'pending') throw httpError.conflict(m('Bukti pembayaran ini sudah diproses.', 'This proof of payment was already processed.'));
  run("UPDATE billing_payments SET status = 'rejected', reviewed_by = ?, reviewed_at = datetime('now'), reject_reason = ? WHERE id = ? AND status = 'pending'", staffId, reason, pay.id);
  await notifyCustomer(inv, 'proof_rejected', { reason });
}

export async function cancelInvoice(inv: InvoiceRow, reason: string | null, req: FastifyRequest | null) {
  if (inv.status !== 'draft' && inv.status !== 'unpaid') throw httpError.conflict(m('Hanya tagihan draf atau belum dibayar yang bisa dibatalkan. Untuk tagihan lunas gunakan pengembalian dana.', 'Only draft or unpaid invoices can be cancelled. Use a refund for paid invoices.'));
  if (inv.amount_paid > 0) throw httpError.conflict(m('Tagihan ini sudah menerima pembayaran sebagian dan tidak bisa dibatalkan.', 'This invoice already received a partial payment and cannot be cancelled.'));
  run("UPDATE billing_payments SET status = 'rejected', reject_reason = ?, reviewed_at = datetime('now') WHERE invoice_id = ? AND status = 'pending'", 'Tagihan dibatalkan / Invoice cancelled', inv.id);
  run("UPDATE billing_invoices SET status = 'cancelled', cancelled_at = datetime('now'), cancel_reason = ?, updated_at = datetime('now') WHERE id = ?", reason || null, inv.id);
  const fresh = getInvoice(inv.id)!;
  auditAny(req, 'billing.invoice.cancel', { accountId: inv.account_id, target: inv.number, details: { reason } });
  if (inv.status === 'unpaid') {
    await notifyCustomer(fresh, 'cancelled', { reason: reason ?? undefined });
    if (inv.account_id) await liftSuspension(inv.account_id, inv.id, req);
  }
  await logEvent('invoice.cancelled', { invoice_id: inv.id, account_id: inv.account_id, message: reason ?? '' });
  await archiveInvoice(inv.id);
}

export async function refundInvoice(inv: InvoiceRow, o: { amount: number; reason: string; method: string; reference?: string | null }, staffId: number, req: FastifyRequest) {
  if (inv.status !== 'paid') throw httpError.conflict(m('Pengembalian dana hanya untuk tagihan yang sudah lunas.', 'Refunds are only possible for paid invoices.'));
  const refundable = inv.amount_paid - inv.refunded;
  if (o.amount > refundable) throw httpError.validation({ amount: m(`Jumlah pengembalian melebihi dana yang bisa dikembalikan (Rp ${refundable.toLocaleString('id-ID')}).`, `The refund exceeds the refundable amount (Rp ${refundable.toLocaleString('en-US')}).`) });
  const id = addPayment(inv.id, { kind: 'refund', status: 'confirmed', amount: o.amount, method: o.method, reference: o.reference, note: o.reason, submitted_by: staffId, reviewed_by: staffId });
  const fresh = recompute(inv.id)!;
  if (fresh.refunded >= fresh.amount_paid) run("UPDATE billing_invoices SET status = 'refunded', updated_at = datetime('now') WHERE id = ?", inv.id);
  const after = getInvoice(inv.id)!;
  audit(req, 'billing.invoice.refund', { accountId: inv.account_id, target: inv.number, details: { amount: o.amount, reason: o.reason } });
  await notifyCustomer(after, 'refunded', { amount: o.amount, reason: o.reason });
  await logEvent('invoice.refunded', { invoice_id: inv.id, account_id: inv.account_id, message: `${o.amount} - ${o.reason}` });
  await archiveInvoice(inv.id);
  return { payment: getPayment(id)!, invoice: after };
}

export { notifySeller };
