/** Invoice list / summary queries shared by the customer and the admin routes. */
import type { FastifyRequest } from 'fastify';
import { all, get, paginate, scalar, type Param } from '../../core/db.ts';
import { httpError, likeTerm, listQuery, sortColumn } from '../../core/http.ts';
import type { SessionUser } from '../../core/types.ts';
import { invoiceScope, isDate, m, parseId, today, tokenAccount } from './util.ts';
import { toView, type InvoiceRow } from './view.ts';

const SORTS = { number: 'i.number', issue_date: 'i.issue_date', due_date: 'i.due_date', total: 'i.total', status: 'i.status', created_at: 'i.created_at', id: 'i.id' };
export const OPEN_STATUSES = ['open', 'unpaid', 'partial', 'overdue', 'draft', 'paid', 'cancelled', 'refunded', 'pending_proof'];

export function listInvoices(req: FastifyRequest, user: SessionUser, extra: { accountId?: number } = {}) {
  const q = listQuery(req);
  const query = req.query as Record<string, string | undefined>;
  const scope = invoiceScope(user, 'i', tokenAccount(req));
  const where = [scope.where];
  const params: Param[] = [...scope.params];
  const t = today();
  const staff = user.role !== 'customer';

  const status = (q.status || '').toLowerCase();
  if (status) {
    if (!OPEN_STATUSES.includes(status)) throw httpError.badRequest(m('Status tagihan tidak dikenal.', 'Unknown invoice status.'));
    if (status === 'open') where.push("i.status = 'unpaid'");
    else if (status === 'unpaid') { where.push("i.status = 'unpaid' AND i.due_date >= ? AND i.amount_paid = 0"); params.push(t); }
    else if (status === 'partial') { where.push("i.status = 'unpaid' AND i.due_date >= ? AND i.amount_paid > 0"); params.push(t); }
    else if (status === 'overdue') { where.push("i.status = 'unpaid' AND i.due_date < ?"); params.push(t); }
    else if (status === 'pending_proof') where.push("EXISTS (SELECT 1 FROM billing_payments p WHERE p.invoice_id = i.id AND p.status = 'pending' AND p.kind = 'payment')");
    else { where.push('i.status = ?'); params.push(status); }
  }
  if (query.kind === 'manual' || query.kind === 'renewal') { where.push('i.kind = ?'); params.push(query.kind); }
  const accountId = extra.accountId ?? parseId(query.accountId);
  if (accountId) { where.push('i.account_id = ?'); params.push(accountId); }
  if (staff) {
    const customerId = parseId(query.customerId);
    if (customerId) { where.push('i.customer_id = ?'); params.push(customerId); }
    const resellerId = parseId(query.resellerId);
    if (resellerId && user.role === 'super_admin') { where.push('i.reseller_id = ?'); params.push(resellerId); }
  }
  for (const [key, col] of [['from', '>='], ['to', '<=']] as const) {
    const v = query[key];
    if (v) {
      if (!isDate(v)) throw httpError.badRequest(m('Format tanggal harus YYYY-MM-DD.', 'Dates must be formatted as YYYY-MM-DD.'));
      where.push(`i.issue_date ${col} ?`);
      params.push(v);
    }
  }
  if (q.search) {
    const term = `%${likeTerm(q.search)}%`;
    where.push("(i.number LIKE ? ESCAPE '\\' OR i.bill_to LIKE ? ESCAPE '\\' OR i.account_username LIKE ? ESCAPE '\\' OR i.account_domain LIKE ? ESCAPE '\\' OR i.notes LIKE ? ESCAPE '\\')");
    params.push(term, term, term, term, term);
  }
  const orderCol = sortColumn(q.sort, SORTS, 'i.id');
  const page = paginate<InvoiceRow>(`SELECT i.*, (SELECT COUNT(*) FROM billing_payments pp WHERE pp.invoice_id = i.id AND pp.status = 'pending' AND pp.kind = 'payment') AS pending_count FROM billing_invoices i WHERE ${where.join(' AND ')}`, params, { page: q.page, perPage: q.perPage, orderBy: `${orderCol} ${q.sort ? q.order : 'DESC'}, i.id DESC` });
  return { ...page, items: page.items.map((r) => toView(r, { staff, today: t })) };
}

/** Totals of what a viewer owes / has paid, optionally limited to one account. */
export function invoiceSummary(user: SessionUser, accountId?: number) {
  const scope = invoiceScope(user, 'i');
  const where = [scope.where];
  const params: Param[] = [...scope.params];
  if (accountId) { where.push('i.account_id = ?'); params.push(accountId); }
  const t = today();
  const row = get<Record<string, number>>(
    `SELECT
       COALESCE(SUM(CASE WHEN i.status = 'unpaid' AND i.due_date >= ? THEN 1 END), 0) AS unpaid_count,
       COALESCE(SUM(CASE WHEN i.status = 'unpaid' AND i.due_date >= ? THEN i.total - i.amount_paid END), 0) AS unpaid_total,
       COALESCE(SUM(CASE WHEN i.status = 'unpaid' AND i.due_date < ? THEN 1 END), 0) AS overdue_count,
       COALESCE(SUM(CASE WHEN i.status = 'unpaid' AND i.due_date < ? THEN i.total - i.amount_paid END), 0) AS overdue_total,
       COALESCE(SUM(CASE WHEN i.status = 'paid' THEN 1 END), 0) AS paid_count,
       COALESCE(SUM(CASE WHEN i.status = 'paid' THEN i.total END), 0) AS paid_total
     FROM billing_invoices i WHERE ${where.join(' AND ')}`,
    t, t, t, t, ...params,
  )!;
  const next = get<InvoiceRow>(`SELECT i.* FROM billing_invoices i WHERE ${where.join(' AND ')} AND i.status = 'unpaid' ORDER BY i.due_date, i.id LIMIT 1`, ...params);
  const pending = Number(scalar(`SELECT COUNT(*) FROM billing_payments p JOIN billing_invoices i ON i.id = p.invoice_id WHERE ${where.join(' AND ')} AND p.status = 'pending' AND p.kind = 'payment'`, ...params));
  return {
    unpaid_count: Number(row.unpaid_count),
    unpaid_total: Number(row.unpaid_total),
    overdue_count: Number(row.overdue_count),
    overdue_total: Number(row.overdue_total),
    outstanding_total: Number(row.unpaid_total) + Number(row.overdue_total),
    paid_count: Number(row.paid_count),
    paid_total: Number(row.paid_total),
    pending_proofs: pending,
    next_invoice: next ? toView(next, { staff: user.role !== 'customer', today: t }) : null,
  };
}

export function recentInvoices(user: SessionUser, accountId: number, limit = 5) {
  const scope = invoiceScope(user, 'i');
  return all<InvoiceRow>(`SELECT i.* FROM billing_invoices i WHERE ${scope.where} AND i.account_id = ? ORDER BY i.id DESC LIMIT ${limit}`, ...scope.params, accountId).map((r) => toView(r, { staff: user.role !== 'customer' }));
}
