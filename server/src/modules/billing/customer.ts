/** Customer-facing billing routes (/api/me/billing, /api/accounts/:id/billing) and the shared print / proof routes. */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { loadAccount, requireUser } from '../../core/auth.ts';
import { get, paginate, run } from '../../core/db.ts';
import { httpError, listQuery, localeOf, parse } from '../../core/http.ts';
import { packageOf } from '../../core/features.ts';
import type { SessionUser } from '../../core/types.ts';
import { addPayment, getPayment } from './invoices.ts';
import { notifySeller } from './mail.ts';
import { effectiveProfile } from './profile.ts';
import { MAX_PROOF_BYTES, PROOF_DIR, PROOF_EXTENSIONS, QRIS_DIR, readMultipart, removeStored, sendStored } from './files.ts';
import { invoiceSummary, listInvoices, recentInvoices } from './lists.ts';
import { renderInvoiceHtml } from './print.ts';
import { billingSettings, cyclePrice, invoiceScope, isDate, m, parseId, rp, today, tokenAccount } from './util.ts';
import { balanceOf, getInvoice, paymentView, toView, type InvoiceRow, type PaymentRow } from './view.ts';

export const MAX_PENDING_PROOFS = 5;
export const METHODS = ['bank_transfer', 'qris', 'ewallet', 'cash', 'other'] as const;

/** Invoice the viewer may see (customer: own non-draft; reseller: own customers; super admin: all) or 404. */
export function visibleInvoice(user: SessionUser, id: unknown, req?: FastifyRequest): InvoiceRow {
  const n = parseId(id);
  const scope = invoiceScope(user, 'i', req ? tokenAccount(req) : null);
  const row = n ? get<InvoiceRow>(`SELECT i.* FROM billing_invoices i WHERE i.id = ? AND ${scope.where}`, n, ...scope.params) : undefined;
  if (!row) throw httpError.notFound(m('Tagihan tidak ditemukan.', 'Invoice not found.'));
  return row;
}

export function publicPaymentInfo(resellerId: number | null, invoiceId?: number) {
  const p = effectiveProfile(resellerId);
  const qs = invoiceId ? `?invoiceId=${invoiceId}` : '';
  return {
    company_name: p.company_name,
    email: p.email,
    phone: p.phone,
    instructions: p.instructions,
    bank_accounts: p.bank_accounts.map((b) => ({ id: b.id, bank: b.bank, account_number: b.account_number, account_name: b.account_name, branch: b.branch, note: b.note })),
    has_qris: !!p.qris,
    qris_url: p.qris ? `/api/me/billing/qris${qs}` : null,
    methods: [...METHODS],
  };
}

const proofSchema = z.object({
  amount: z.coerce.number().int().min(1, 'Jumlah minimal Rp 1. / Minimum amount is Rp 1.').max(1e12).optional(),
  method: z.enum(METHODS).default('bank_transfer'),
  bank: z.string().trim().max(60).optional(),
  sender_name: z.string().trim().max(80).optional(),
  reference: z.string().trim().max(80).optional(),
  paid_date: z.string().refine(isDate, 'Tanggal tidak valid. / Invalid date.').optional(),
  note: z.string().trim().max(500).optional(),
});

export function registerCustomerRoutes(app: FastifyInstance) {
  app.get('/me/billing/summary', async (req) => invoiceSummary(requireUser(req), tokenAccount(req) ?? undefined));

  app.get('/me/billing/invoices', async (req) => listInvoices(req, requireUser(req)));

  app.get('/me/billing/invoices/:id', async (req) => {
    const user = requireUser(req);
    const inv = visibleInvoice(user, (req.params as any).id, req);
    return { ...toView(inv, { staff: false, items: true, payments: true }), payment_info: publicPaymentInfo(inv.reseller_id, inv.id), print_url: `/api/billing/invoices/${inv.id}/print` };
  });

  app.get('/me/billing/payment-info', async (req) => {
    const user = requireUser(req);
    const invoiceId = parseId((req.query as any).invoiceId);
    if (invoiceId) {
      const inv = visibleInvoice(user, invoiceId, req);
      return publicPaymentInfo(inv.reseller_id, inv.id);
    }
    return publicPaymentInfo(user.parent_id);
  });

  app.get('/me/billing/qris', async (req, reply) => {
    const user = requireUser(req);
    const invoiceId = parseId((req.query as any).invoiceId);
    const resellerId = invoiceId ? visibleInvoice(user, invoiceId, req).reseller_id : user.parent_id;
    const q = effectiveProfile(resellerId).qris;
    if (!q) throw httpError.notFound(m('QRIS belum diatur oleh penyedia layanan.', 'QRIS has not been set up by the provider.'));
    return sendStored(reply, QRIS_DIR, q.stored, q.name, q.mime, true);
  });

  app.post('/me/billing/invoices/:id/proofs', async (req, reply) => {
    const user = requireUser(req);
    const inv = visibleInvoice(user, (req.params as any).id, req);
    if (user.role !== 'customer' || inv.customer_id !== user.id) throw httpError.notFound(m('Tagihan tidak ditemukan.', 'Invoice not found.'));
    if (inv.status !== 'unpaid') throw httpError.conflict(m('Tagihan ini tidak menunggu pembayaran.', 'This invoice is not awaiting payment.'));
    const pending = get<{ n: number }>("SELECT COUNT(*) n FROM billing_payments WHERE invoice_id = ? AND status = 'pending' AND kind = 'payment'", inv.id)!.n;
    if (pending >= MAX_PENDING_PROOFS) throw httpError.tooMany(m('Terlalu banyak bukti yang masih menunggu verifikasi untuk tagihan ini.', 'Too many proofs are still awaiting verification for this invoice.'));
    const { fields, file } = await readMultipart(req, { dir: PROOF_DIR, maxBytes: MAX_PROOF_BYTES, extensions: PROOF_EXTENSIONS, prefix: `${inv.id}-` });
    try {
      if (!file) throw httpError.badRequest(m('Unggah foto atau PDF bukti transfer (kolom "file").', 'Upload a photo or PDF of the proof of transfer (field "file").'));
      const clean = Object.fromEntries(Object.entries(fields).filter(([, v]) => v.trim() !== ''));
      const body = parse(proofSchema, clean, req);
      const balance = balanceOf(inv);
      const amount = body.amount ?? balance;
      if (amount > balance) throw httpError.validation({ amount: m(`Jumlah melebihi sisa tagihan (${rp(balance)}).`, `The amount exceeds the remaining balance (${rp(balance)}).`) });
      if (body.paid_date && body.paid_date > today()) throw httpError.validation({ paid_date: m('Tanggal pembayaran tidak boleh di masa depan.', 'The payment date cannot be in the future.') });
      const id = addPayment(inv.id, { status: 'pending', amount, method: body.method, reference: body.reference, sender_name: body.sender_name, bank: body.bank, paid_date: body.paid_date, note: body.note, proof: file, submitted_by: user.id });
      audit(req, 'billing.proof.upload', { accountId: inv.account_id, target: inv.number, details: { payment_id: id, amount } });
      notifySeller(inv, `Bukti pembayaran ${inv.number}`, `${user.name} mengunggah bukti pembayaran ${rp(amount)} untuk ${inv.number}. Mohon verifikasi.`, 'info');
      reply.code(201);
      return paymentView(getPayment(id)!, false);
    } catch (e) {
      removeStored(PROOF_DIR, file?.stored);
      throw e;
    }
  });

  app.get('/me/billing/payments', async (req) => {
    const user = requireUser(req);
    const q = listQuery(req);
    const scope = invoiceScope(user, 'i', tokenAccount(req));
    const page = paginate<PaymentRow & { number: string }>(
      `SELECT p.*, i.number FROM billing_payments p JOIN billing_invoices i ON i.id = p.invoice_id WHERE ${scope.where}${q.status ? ' AND p.status = ?' : ''}`,
      [...scope.params, ...(q.status ? [q.status] : [])],
      { page: q.page, perPage: q.perPage, orderBy: 'p.id DESC' },
    );
    return { ...page, items: page.items.map((p) => ({ ...paymentView(p, false), invoice_number: p.number })) };
  });

  app.delete('/me/billing/payments/:id', async (req) => {
    const user = requireUser(req);
    const pay = getPayment(parseId((req.params as any).id));
    const inv = pay ? visibleInvoice(user, pay.invoice_id, req) : null;
    if (!pay || !inv || pay.submitted_by !== user.id || user.role !== 'customer') throw httpError.notFound(m('Pembayaran tidak ditemukan.', 'Payment not found.'));
    if (pay.status !== 'pending') throw httpError.conflict(m('Hanya bukti yang masih menunggu verifikasi yang bisa ditarik.', 'Only proofs awaiting verification can be withdrawn.'));
    run("UPDATE billing_payments SET status = 'cancelled' WHERE id = ? AND status = 'pending'", pay.id);
    removeStored(PROOF_DIR, pay.proof_stored);
    run('UPDATE billing_payments SET proof_stored = NULL WHERE id = ?', pay.id);
    audit(req, 'billing.proof.withdraw', { accountId: inv.account_id, target: inv.number, details: { payment_id: pay.id } });
    return { ok: true };
  });

  // Printable invoice (HTML). Customers: own invoices; staff: invoices in their scope.
  app.get('/billing/invoices/:id/print', async (req, reply) => {
    const user = requireUser(req);
    const inv = visibleInvoice(user, (req.params as any).id, req);
    const query = req.query as Record<string, string | undefined>;
    const lang = query.lang === 'en' || query.lang === 'id' ? query.lang : localeOf(req);
    const nonce = randomBytes(12).toString('base64url');
    const auto = query.print === '1';
    const html = renderInvoiceHtml(inv, { lang, nonce, autoPrint: auto });
    reply
      .header('content-type', 'text/html; charset=utf-8')
      .header('content-security-policy', `default-src 'none'; style-src 'unsafe-inline'; img-src data:; ${auto ? `script-src 'nonce-${nonce}'` : ''}`)
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, no-store');
    if (query.download === '1') reply.header('content-disposition', `attachment; filename="${inv.number}.html"`);
    return reply.send(html);
  });

  app.get('/billing/payments/:id/proof', async (req, reply) => {
    const user = requireUser(req);
    const pay = getPayment(parseId((req.params as any).id));
    const inv = pay ? visibleInvoice(user, pay.invoice_id, req) : null;
    if (!pay || !inv || !pay.proof_stored) throw httpError.notFound(m('Bukti pembayaran tidak ditemukan.', 'Proof of payment not found.'));
    const inline = (req.query as any).inline === '1' && /^image\//.test(pay.proof_mime ?? '');
    return sendStored(reply, PROOF_DIR, pay.proof_stored, pay.proof_name ?? 'bukti', pay.proof_mime ?? 'application/octet-stream', inline);
  });

  // Hosting tile: billing state of one account.
  app.get('/accounts/:accountId/billing', async (req: FastifyRequest) => {
    const user = requireUser(req);
    const account = loadAccount(req, (req.params as any).accountId);
    const pkg = packageOf(account);
    const s = billingSettings();
    const price = pkg ? cyclePrice(pkg, account.billing_cycle) : null;
    return {
      account: { id: account.id, username: account.username, primary_domain: account.primary_domain, status: account.status, suspend_reason: account.suspend_reason, next_due_date: account.next_due_date, billing_cycle: account.billing_cycle },
      package: pkg ? { id: pkg.id, name: pkg.name } : null,
      renewal_price: price,
      renewal_tax: price && s.tax_enabled && !s.tax_inclusive ? Math.round((price * Math.round(s.tax_rate * 100)) / 10000) : 0,
      summary: invoiceSummary(user, account.id),
      recent: recentInvoices(user, account.id),
    };
  });

  app.get('/accounts/:accountId/billing/invoices', async (req) => {
    const user = requireUser(req);
    const account = loadAccount(req, (req.params as any).accountId);
    return listInvoices(req, user, { accountId: account.id });
  });
}
