/** Revenue report (cash basis for payments, accrual for invoiced totals). */
import { all } from '../../core/db.ts';
import type { SessionUser } from '../../core/types.ts';
import { invoiceSummary } from './lists.ts';
import { addMonthsStr, invoiceScope, today } from './util.ts';

export interface MonthRow {
  month: string;
  invoiced_count: number;
  invoiced_total: number;
  paid_total: number;
  refunded_total: number;
  net_total: number;
  tax_total: number;
}

export function revenueReport(user: SessionUser, monthsBack: number) {
  const scope = invoiceScope(user, 'i');
  const t = today();
  const firstThis = `${t.slice(0, 7)}-01`;
  const start = addMonthsStr(firstThis, -(monthsBack - 1));
  const rows = new Map<string, MonthRow>();
  for (let i = 0; i < monthsBack; i++) {
    const month = addMonthsStr(start, i).slice(0, 7);
    rows.set(month, { month, invoiced_count: 0, invoiced_total: 0, paid_total: 0, refunded_total: 0, net_total: 0, tax_total: 0 });
  }
  for (const r of all<{ m: string; n: number; total: number }>(
    `SELECT substr(i.issue_date, 1, 7) m, COUNT(*) n, SUM(i.total) total FROM billing_invoices i
     WHERE ${scope.where} AND i.status IN ('unpaid', 'paid', 'refunded') AND i.issue_date >= ? GROUP BY m`,
    ...scope.params, start,
  )) {
    const row = rows.get(r.m);
    if (row) { row.invoiced_count = Number(r.n); row.invoiced_total = Number(r.total); }
  }
  for (const r of all<{ m: string; kind: string; total: number }>(
    `SELECT substr(p.paid_date, 1, 7) m, p.kind, SUM(p.amount) total FROM billing_payments p JOIN billing_invoices i ON i.id = p.invoice_id
     WHERE ${scope.where} AND p.status = 'confirmed' AND p.paid_date >= ? GROUP BY m, p.kind`,
    ...scope.params, start,
  )) {
    const row = rows.get(r.m);
    if (!row) continue;
    if (r.kind === 'payment') row.paid_total = Number(r.total);
    else row.refunded_total = Number(r.total);
  }
  for (const r of all<{ m: string; tax: number }>(
    `SELECT substr(i.paid_at, 1, 7) m, SUM(i.tax) tax FROM billing_invoices i WHERE ${scope.where} AND i.status = 'paid' AND i.paid_at >= ? GROUP BY m`,
    ...scope.params, start,
  )) {
    const row = rows.get(r.m);
    if (row) row.tax_total = Number(r.tax);
  }
  const months = [...rows.values()].map((r) => ({ ...r, net_total: r.paid_total - r.refunded_total }));
  const sum = (k: keyof MonthRow) => months.reduce((s, r) => s + (r[k] as number), 0);
  const by_method = all<{ method: string; total: number; n: number }>(
    `SELECT p.method, SUM(p.amount) total, COUNT(*) n FROM billing_payments p JOIN billing_invoices i ON i.id = p.invoice_id
     WHERE ${scope.where} AND p.status = 'confirmed' AND p.kind = 'payment' AND p.paid_date >= ? GROUP BY p.method ORDER BY total DESC`,
    ...scope.params, start,
  ).map((r) => ({ method: r.method, total: Number(r.total), count: Number(r.n) }));
  const top_customers = all<{ customer_id: number | null; bill_to: string; total: number }>(
    `SELECT i.customer_id, MAX(i.bill_to) bill_to, SUM(p.amount) total FROM billing_payments p JOIN billing_invoices i ON i.id = p.invoice_id
     WHERE ${scope.where} AND p.status = 'confirmed' AND p.kind = 'payment' AND p.paid_date >= ? GROUP BY i.customer_id ORDER BY total DESC LIMIT 5`,
    ...scope.params, start,
  ).map((r) => {
    let name = '';
    try { name = JSON.parse(r.bill_to).name ?? ''; } catch { /* snapshot unreadable */ }
    return { customer_id: r.customer_id, name, total: Number(r.total) };
  });
  const cur = months[months.length - 1];
  const prev = months.length > 1 ? months[months.length - 2] : undefined;
  const summary = invoiceSummary(user);
  return {
    from: start,
    months,
    totals: { invoiced_total: sum('invoiced_total'), invoiced_count: sum('invoiced_count'), paid_total: sum('paid_total'), refunded_total: sum('refunded_total'), net_total: sum('net_total'), tax_total: sum('tax_total') },
    this_month: cur ?? null,
    last_month: prev ?? null,
    growth_pct: prev && prev.net_total > 0 && cur ? Math.round(((cur.net_total - prev.net_total) / prev.net_total) * 1000) / 10 : null,
    by_method,
    top_customers,
    outstanding_total: summary.outstanding_total,
    overdue_total: summary.overdue_total,
    overdue_count: summary.overdue_count,
  };
}

export function revenueCsv(report: ReturnType<typeof revenueReport>): string {
  const lines = ['month,invoiced_count,invoiced_total,paid_total,refunded_total,net_total,tax_total'];
  for (const r of report.months) lines.push([r.month, r.invoiced_count, r.invoiced_total, r.paid_total, r.refunded_total, r.net_total, r.tax_total].join(','));
  return `${lines.join('\r\n')}\r\n`;
}
