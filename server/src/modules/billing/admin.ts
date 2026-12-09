/** Staff billing routes (/api/admin/billing/*). Super admin sees everything, resellers only their own customers. */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { accountScope, canAccessAccount, loadManagedUser, requirePerm, requireRole } from '../../core/auth.ts';
import { all, get, paginate, run, scalar, tx, type Param } from '../../core/db.ts';
import { enqueue, getJob } from '../../core/jobs.ts';
import { httpError, likeTerm, listQuery, parse } from '../../core/http.ts';
import { patchSetting } from '../../core/settings.ts';
import type { AccountRow, PackageRow, UserRow } from '../../core/types.ts';
import { AUTOMATION_JOB, automationRunning, runAutomation } from './automation.ts';
import { METHODS, visibleInvoice } from './customer.ts';
import { MAX_QRIS_BYTES, QRIS_DIR, QRIS_EXTENSIONS, readMultipart, removeStored, sendStored } from './files.ts';
import { cancelInvoice, confirmProof, createInvoice, getPayment, issueDraft, liftSuspension, publishInvoice, recordStaffPayment, refundInvoice, rejectProof, replaceItems } from './invoices.ts';
import { invoiceSummary, listInvoices } from './lists.ts';
import { notifyCustomer } from './mail.ts';
import { loadProfile, newBankId, ownerKey, saveProfile, type BankAccount, type ProfileData } from './profile.ts';
import { revenueCsv, revenueReport } from './report.ts';
import { addDaysStr, addMonthsStr, billingSettings, cycleMonths, cyclePrice, diffDays, isDate, m, parseId, PERM_MANAGE, SETTINGS_DEFAULTS, today, type BillingSettings } from './util.ts';
import { getInvoice, paymentView, toView, type InvoiceRow, type PaymentRow } from './view.ts';

const zDate = z.string().refine(isDate, 'Tanggal tidak valid (format YYYY-MM-DD). / Invalid date (use YYYY-MM-DD).');
const zText = (max: number) => z.string().trim().max(max, `Maksimal ${max} karakter. / At most ${max} characters.`);
const zItem = z.object({
  description: z.string().trim().min(1, 'Deskripsi item wajib diisi. / Item description is required.').max(200, 'Maksimal 200 karakter. / At most 200 characters.'),
  quantity: z.number().int().min(1).max(9999).default(1),
  unit_price: z.number().int('Harga harus bilangan bulat Rupiah. / The price must be a whole number of Rupiah.').min(0).max(10_000_000_000),
});
const zItems = z.array(zItem).min(1, 'Minimal satu item. / At least one item.').max(50);
const zMoney = z.number().int('Jumlah harus bilangan bulat Rupiah. / The amount must be a whole number of Rupiah.').min(1, 'Jumlah minimal Rp 1. / Minimum amount is Rp 1.').max(10_000_000_000);
const zMethod = z.enum(METHODS);

const createSchema = z.object({
  customer_id: z.number().int().positive(),
  account_id: z.number().int().positive().nullish(),
  items: zItems,
  discount: z.number().int().min(0).default(0),
  due_date: zDate.optional(),
  draft: z.boolean().default(false),
  send: z.boolean().default(true),
  notes: zText(1000).optional(),
  internal_notes: zText(1000).optional(),
  suspend_exempt: z.boolean().default(false),
  period: z.object({ start: zDate, end: zDate }).nullish(),
});
const patchSchema = z.object({
  items: zItems.optional(),
  discount: z.number().int().min(0).optional(),
  due_date: zDate.optional(),
  notes: zText(1000).nullable().optional(),
  internal_notes: zText(1000).nullable().optional(),
  suspend_exempt: z.boolean().optional(),
});
const markPaidSchema = z.object({
  amount: zMoney.optional(),
  method: zMethod.default('bank_transfer'),
  reference: zText(80).optional(),
  sender_name: zText(80).optional(),
  bank: zText(60).optional(),
  paid_date: zDate.optional(),
  note: zText(500).optional(),
});

const intList = (min: number, max: number) =>
  z.array(z.number().int().min(min).max(max)).max(10, 'Maksimal 10 nilai. / At most 10 values.').transform((a) => [...new Set(a)].sort((x, y) => y - x));
const settingsSchema = z.object({
  invoice_prefix: z.string().trim().regex(/^[A-Za-z0-9]{1,10}$/, 'Awalan 1-10 huruf/angka tanpa spasi. / Prefix of 1-10 letters/digits, no spaces.').optional(),
  number_padding: z.number().int().min(3).max(10).optional(),
  tax_enabled: z.boolean().optional(),
  tax_rate: z.number().min(0).max(100).refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'Maksimal 2 angka desimal. / At most 2 decimals.').optional(),
  tax_label: z.string().trim().min(1).max(10).optional(),
  tax_inclusive: z.boolean().optional(),
  due_days: z.number().int().min(0).max(90).optional(),
  auto_renewal_invoices: z.boolean().optional(),
  renewal_days_before: z.number().int().min(0).max(90).optional(),
  send_emails: z.boolean().optional(),
  reminders_before: intList(0, 60).optional(),
  reminders_after: intList(1, 365).optional(),
  auto_suspend: z.boolean().optional(),
  suspend_after_days: z.number().int().min(1).max(365).optional(),
  auto_unsuspend: z.boolean().optional(),
  terminate_enabled: z.boolean().optional(),
  terminate_after_days: z.number().int().min(1).max(730).optional(),
});
const profileSchema = z.object({
  company_name: zText(120).optional(),
  legal_address: zText(400).optional(),
  npwp: z.string().trim().max(30).regex(/^[0-9.\-]*$/, 'NPWP hanya angka, titik, dan strip. / Tax ID: digits, dots and dashes only.').optional(),
  email: z.union([z.literal(''), z.string().trim().email('Email tidak valid. / Invalid email.').max(120)]).optional(),
  phone: zText(30).optional(),
  instructions: zText(1500).optional(),
  footer_note: zText(500).optional(),
  bank_accounts: z
    .array(
      z.object({
        id: z.string().regex(/^[a-f0-9]{8}$/).optional(),
        bank: z.string().trim().min(2, 'Nama bank wajib diisi. / Bank name is required.').max(40),
        account_number: z.string().trim().regex(/^[0-9A-Za-z .\-]{3,34}$/, 'Nomor rekening tidak valid. / Invalid account number.'),
        account_name: z.string().trim().min(2, 'Nama pemilik rekening wajib diisi. / Account holder name is required.').max(80),
        branch: zText(60).default(''),
        note: zText(200).default(''),
        active: z.boolean().default(true),
      }),
    )
    .max(10, 'Maksimal 10 rekening. / At most 10 bank accounts.')
    .optional(),
});

function customerFor(req: FastifyRequest, id: number): UserRow {
  const c = loadManagedUser(req, id);
  if (c.role !== 'customer') throw httpError.badRequest(m('Tagihan hanya bisa dibuat untuk pelanggan.', 'Invoices can only be created for customers.'));
  return c;
}

function profileView(ownerId: number) {
  const p = loadProfile(ownerId);
  return { owner_id: ownerId, ...p, qris: p.qris ? { name: p.qris.name, mime: p.qris.mime, size: p.qris.size, uploaded_at: p.qris.uploaded_at, url: '/api/admin/billing/profile/qris' } : null };
}

const full = (inv: InvoiceRow) => toView(inv, { staff: true, items: true, payments: true });

export function registerAdminRoutes(app: FastifyInstance) {
  // ---- dashboard -----------------------------------------------------------------------------------------------
  app.get('/admin/billing/stats', async (req) => {
    const user = requirePerm(req, PERM_MANAGE);
    const report = revenueReport(user, 2);
    const summary = invoiceSummary(user);
    const isSuper = user.role === 'super_admin';
    const drafts = Number(scalar(`SELECT COUNT(*) FROM billing_invoices WHERE status = 'draft' AND ${isSuper ? '1=1' : 'reseller_id = ?'}`, ...(isSuper ? [] : [user.id])));
    const s = accountScope(user, 'a');
    const suspended = Number(scalar(`SELECT COUNT(DISTINCT a.id) FROM billing_suspensions b JOIN accounts a ON a.id = b.account_id WHERE b.resolved_at IS NULL AND a.status = 'suspended' AND ${s.where}`, ...s.params));
    return { ...summary, draft_count: drafts, suspended_for_billing: suspended, this_month: report.this_month, last_month: report.last_month, growth_pct: report.growth_pct };
  });

  // ---- invoices ------------------------------------------------------------------------------------------------
  app.get('/admin/billing/invoices', async (req) => listInvoices(req, requirePerm(req, PERM_MANAGE)));

  app.post('/admin/billing/invoices', async (req, reply) => {
    const user = requirePerm(req, PERM_MANAGE);
    const body = parse(createSchema, req.body, req);
    const customer = customerFor(req, body.customer_id);
    let account: AccountRow | null = null;
    if (body.account_id) {
      account = get<AccountRow>('SELECT * FROM accounts WHERE id = ?', body.account_id) ?? null;
      if (!account || !canAccessAccount(user, account)) throw httpError.notFound(m('Akun hosting tidak ditemukan.', 'Hosting account not found.'));
      if (account.owner_id !== customer.id) throw httpError.validation({ account_id: m('Akun hosting ini bukan milik pelanggan yang dipilih.', 'This hosting account does not belong to the selected customer.') });
    } else if (user.role === 'admin' && customer.parent_id !== user.id) {
      throw httpError.notFound();
    }
    if (body.period && !account) throw httpError.validation({ account_id: m('Periode layanan hanya untuk tagihan yang terhubung ke akun hosting.', 'A service period requires a hosting account.') });
    if (body.period && body.period.end <= body.period.start) throw httpError.validation({ 'period.end': m('Akhir periode harus setelah awal periode.', 'The period end must be after its start.') });
    const t = today();
    const due = body.due_date ?? addDaysStr(t, billingSettings().due_days);
    if (due < t && !body.draft) throw httpError.validation({ due_date: m('Jatuh tempo tidak boleh di masa lalu.', 'The due date cannot be in the past.') });
    const id = createInvoice({
      customer, account, items: body.items, discount: body.discount, due_date: due, draft: body.draft, period: body.period,
      cycle: body.period ? account?.billing_cycle : null, notes: body.notes, internal_notes: body.internal_notes, suspend_exempt: body.suspend_exempt, createdBy: user.id,
    });
    const inv = getInvoice(id)!;
    audit(req, 'billing.invoice.create', { accountId: inv.account_id, target: inv.number, details: { total: inv.total, draft: body.draft, customer: customer.username } });
    if (!body.draft) await publishInvoice(id, { notify: body.send });
    reply.code(201);
    return full(inv);
  });

  app.get('/admin/billing/invoices/:id', async (req) => {
    const user = requirePerm(req, PERM_MANAGE);
    const inv = visibleInvoice(user, (req.params as any).id, req);
    return {
      ...full(inv),
      reminders: all('SELECT kind, threshold, sent_at FROM billing_reminders WHERE invoice_id = ? AND threshold < 9000 ORDER BY sent_at', inv.id),
      log: all('SELECT action, message, created_at FROM billing_log WHERE invoice_id = ? ORDER BY id DESC LIMIT 30', inv.id),
    };
  });

  app.patch('/admin/billing/invoices/:id', async (req) => {
    const user = requirePerm(req, PERM_MANAGE);
    const inv = visibleInvoice(user, (req.params as any).id, req);
    const body = parse(patchSchema, req.body, req);
    if (inv.status === 'cancelled' || inv.status === 'refunded') throw httpError.conflict(m('Tagihan yang dibatalkan atau dikembalikan tidak bisa diubah.', 'Cancelled or refunded invoices cannot be edited.'));
    const editable = inv.status === 'draft' || inv.status === 'unpaid';
    if (!editable && (body.items || body.discount !== undefined || body.due_date)) {
      throw httpError.conflict(m('Item, diskon, dan jatuh tempo hanya bisa diubah pada tagihan draf atau belum dibayar.', 'Items, discount and due date can only be changed on draft or unpaid invoices.'));
    }
    if (body.due_date && body.due_date !== inv.due_date && body.due_date < inv.issue_date) {
      throw httpError.validation({ due_date: m('Jatuh tempo tidak boleh sebelum tanggal terbit.', 'The due date cannot be before the issue date.') });
    }
    const changes: Record<string, unknown> = {};
    tx(() => {
      if (body.items || body.discount !== undefined) {
        const items = body.items ?? all<{ description: string; quantity: number; unit_price: number }>('SELECT description, quantity, unit_price FROM billing_invoice_items WHERE invoice_id = ? ORDER BY position, id', inv.id);
        replaceItems(inv, items, body.discount ?? inv.discount);
        changes.items = true;
      }
      if (body.due_date && body.due_date !== inv.due_date) {
        run('UPDATE billing_invoices SET due_date = ? WHERE id = ?', body.due_date, inv.id);
        run('DELETE FROM billing_reminders WHERE invoice_id = ?', inv.id); // reminders restart relative to the new date
        changes.due_date = { from: inv.due_date, to: body.due_date };
      }
      for (const k of ['notes', 'internal_notes'] as const) {
        if (body[k] !== undefined) {
          run(`UPDATE billing_invoices SET ${k} = ? WHERE id = ?`, body[k] || null, inv.id);
          changes[k] = true;
        }
      }
      if (body.suspend_exempt !== undefined) {
        run('UPDATE billing_invoices SET suspend_exempt = ? WHERE id = ?', body.suspend_exempt ? 1 : 0, inv.id);
        changes.suspend_exempt = body.suspend_exempt;
      }
      run("UPDATE billing_invoices SET updated_at = datetime('now') WHERE id = ?", inv.id);
    });
    // a later due date or an exemption can remove the reason for a billing suspension
    if (inv.account_id && inv.status === 'unpaid' && (changes.due_date || body.suspend_exempt === true)) {
      changes.unsuspended = await liftSuspension(inv.account_id, null, req);
    }
    audit(req, 'billing.invoice.update', { accountId: inv.account_id, target: inv.number, details: changes });
    return full(getInvoice(inv.id)!);
  });

  app.delete('/admin/billing/invoices/:id', async (req) => {
    const user = requirePerm(req, PERM_MANAGE);
    const inv = visibleInvoice(user, (req.params as any).id, req);
    if (inv.status !== 'draft') throw httpError.conflict(m('Hanya draf yang bisa dihapus. Batalkan tagihan yang sudah terbit.', 'Only drafts can be deleted. Cancel issued invoices instead.'));
    run('DELETE FROM billing_invoices WHERE id = ?', inv.id);
    audit(req, 'billing.invoice.delete', { accountId: inv.account_id, target: inv.number });
    return { ok: true };
  });

  app.post('/admin/billing/invoices/:id/issue', async (req) => {
    const user = requirePerm(req, PERM_MANAGE);
    const inv = visibleInvoice(user, (req.params as any).id, req);
    const body = parse(z.object({ send: z.boolean().default(true) }), req.body ?? {}, req);
    issueDraft(inv);
    audit(req, 'billing.invoice.issue', { accountId: inv.account_id, target: inv.number });
    await publishInvoice(inv.id, { notify: body.send });
    return full(getInvoice(inv.id)!);
  });

  app.post('/admin/billing/invoices/:id/send', async (req) => {
    const user = requirePerm(req, PERM_MANAGE);
    const inv = visibleInvoice(user, (req.params as any).id, req);
    if (inv.status !== 'unpaid') throw httpError.conflict(m('Hanya tagihan yang belum dibayar yang bisa dikirim ulang.', 'Only unpaid invoices can be re-sent.'));
    const d = diffDays(inv.due_date, today());
    await notifyCustomer(inv, d >= 0 ? 'reminder_before' : 'reminder_after', { days: Math.abs(d) });
    audit(req, 'billing.invoice.send', { accountId: inv.account_id, target: inv.number });
    return { ok: true };
  });

  app.post('/admin/billing/invoices/:id/mark-paid', async (req) => {
    const user = requirePerm(req, PERM_MANAGE);
    const inv = visibleInvoice(user, (req.params as any).id, req);
    const body = parse(markPaidSchema, req.body ?? {}, req);
    if (body.paid_date && body.paid_date > today()) throw httpError.validation({ paid_date: m('Tanggal pembayaran tidak boleh di masa depan.', 'The payment date cannot be in the future.') });
    const amount = body.amount ?? Math.max(0, inv.total - inv.amount_paid);
    if (amount <= 0) throw httpError.conflict(m('Tagihan ini tidak memiliki sisa yang harus dibayar.', 'This invoice has nothing left to pay.'));
    const { payment, result } = await recordStaffPayment(inv, { amount, method: body.method, reference: body.reference, sender_name: body.sender_name, bank: body.bank, paid_date: body.paid_date, note: body.note }, user.id, req);
    audit(req, 'billing.invoice.mark_paid', { accountId: inv.account_id, target: inv.number, details: { amount, method: body.method, paid: result.paid, extended_to: result.extended_to, unsuspended: result.unsuspended } });
    return { invoice: full(getInvoice(inv.id)!), payment: paymentView(payment, true), extended_to: result.extended_to, unsuspended: result.unsuspended };
  });

  app.post('/admin/billing/invoices/:id/cancel', async (req) => {
    const user = requirePerm(req, PERM_MANAGE);
    const inv = visibleInvoice(user, (req.params as any).id, req);
    const body = parse(z.object({ reason: zText(300).optional() }), req.body ?? {}, req);
    await cancelInvoice(inv, body.reason ?? null, req);
    return full(getInvoice(inv.id)!);
  });

  app.post('/admin/billing/invoices/:id/refund', async (req) => {
    const user = requirePerm(req, PERM_MANAGE);
    const inv = visibleInvoice(user, (req.params as any).id, req);
    const body = parse(
      z.object({ amount: zMoney.optional(), reason: z.string().trim().min(3, 'Alasan pengembalian wajib diisi. / A refund reason is required.').max(300), method: zMethod.default('bank_transfer'), reference: zText(80).optional() }),
      req.body,
      req,
    );
    const { payment, invoice } = await refundInvoice(inv, { amount: body.amount ?? inv.amount_paid - inv.refunded, reason: body.reason, method: body.method, reference: body.reference }, user.id, req);
    return { invoice: full(invoice), payment: paymentView(payment, true) };
  });

  // ---- payments / proofs ---------------------------------------------------------------------------------------
  app.get('/admin/billing/payments', async (req) => {
    const user = requirePerm(req, PERM_MANAGE);
    const q = listQuery(req);
    const query = req.query as Record<string, string | undefined>;
    const where = [user.role === 'super_admin' ? '1=1' : 'i.reseller_id = ?'];
    const params: Param[] = user.role === 'super_admin' ? [] : [user.id];
    if (q.status) {
      where.push('p.status = ?');
      params.push(q.status);
    }
    if (query.kind === 'payment' || query.kind === 'refund') {
      where.push('p.kind = ?');
      params.push(query.kind);
    }
    const invoiceId = parseId(query.invoiceId);
    if (invoiceId) {
      where.push('p.invoice_id = ?');
      params.push(invoiceId);
    }
    if (q.search) {
      const term = `%${likeTerm(q.search)}%`;
      where.push("(i.number LIKE ? ESCAPE '\\' OR i.bill_to LIKE ? ESCAPE '\\' OR p.reference LIKE ? ESCAPE '\\' OR p.sender_name LIKE ? ESCAPE '\\')");
      params.push(term, term, term, term);
    }
    const page = paginate<PaymentRow & { number: string; bill_to: string; account_id: number | null; invoice_total: number }>(
      `SELECT p.*, i.number, i.bill_to, i.account_id, i.total AS invoice_total FROM billing_payments p JOIN billing_invoices i ON i.id = p.invoice_id WHERE ${where.join(' AND ')}`,
      params,
      { page: q.page, perPage: q.perPage, orderBy: "CASE p.status WHEN 'pending' THEN 0 ELSE 1 END, p.id DESC" },
    );
    return {
      ...page,
      items: page.items.map((p) => {
        let customer = '';
        try {
          customer = JSON.parse(p.bill_to).name ?? '';
        } catch {
          /* snapshot unreadable */
        }
        return { ...paymentView(p, true), invoice_number: p.number, invoice_total: p.invoice_total, customer_name: customer, account_id: p.account_id };
      }),
    };
  });

  function loadPaymentFor(req: FastifyRequest) {
    const user = requirePerm(req, PERM_MANAGE);
    const pay = getPayment(parseId((req.params as any).id));
    const inv = pay ? visibleInvoice(user, pay.invoice_id, req) : null;
    if (!pay || !inv) throw httpError.notFound(m('Pembayaran tidak ditemukan.', 'Payment not found.'));
    return { user, pay, inv };
  }

  app.post('/admin/billing/payments/:id/approve', async (req) => {
    const { user, pay, inv } = loadPaymentFor(req);
    if (pay.kind !== 'payment') throw httpError.badRequest(m('Hanya bukti pembayaran yang bisa disetujui.', 'Only payment proofs can be approved.'));
    const body = parse(z.object({ amount: zMoney.optional(), note: zText(500).optional() }), req.body ?? {}, req);
    const result = await confirmProof(pay, inv, body.amount ?? pay.amount, user.id, body.note, req);
    audit(req, 'billing.payment.approve', { accountId: inv.account_id, target: inv.number, details: { payment_id: pay.id, amount: body.amount ?? pay.amount, paid: result.paid, extended_to: result.extended_to, unsuspended: result.unsuspended } });
    return { payment: paymentView(getPayment(pay.id)!, true), invoice: full(getInvoice(inv.id)!), extended_to: result.extended_to, unsuspended: result.unsuspended };
  });

  app.post('/admin/billing/payments/:id/reject', async (req) => {
    const { user, pay, inv } = loadPaymentFor(req);
    const body = parse(z.object({ reason: z.string().trim().min(3, 'Alasan penolakan wajib diisi. / A rejection reason is required.').max(300) }), req.body, req);
    await rejectProof(pay, inv, body.reason, user.id);
    audit(req, 'billing.payment.reject', { accountId: inv.account_id, target: inv.number, details: { payment_id: pay.id, reason: body.reason } });
    return { payment: paymentView(getPayment(pay.id)!, true) };
  });

  // ---- customers lookup & upcoming renewals -------------------------------------------------------------------
  app.get('/admin/billing/customers', async (req) => {
    const user = requirePerm(req, PERM_MANAGE);
    const q = listQuery(req);
    const where = ["u.role = 'customer'"];
    const params: Param[] = [];
    if (user.role === 'admin') {
      where.push('u.parent_id = ?');
      params.push(user.id);
    }
    if (q.search) {
      const term = `%${likeTerm(q.search)}%`;
      where.push("(u.name LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\' OR u.company LIKE ? ESCAPE '\\')");
      params.push(term, term, term, term);
    }
    const users = all<UserRow>(`SELECT u.* FROM users u WHERE ${where.join(' AND ')} ORDER BY u.name LIMIT 30`, ...params);
    const scope = accountScope(user, 'a');
    const byOwner = new Map<number, unknown[]>();
    if (users.length) {
      const rows = all<{ owner_id: number }>(
        `SELECT a.id, a.owner_id, a.username, a.primary_domain, a.status, a.billing_cycle, a.next_due_date, p.name AS package FROM accounts a LEFT JOIN packages p ON p.id = a.package_id
         WHERE ${scope.where} AND a.owner_id IN (${users.map(() => '?').join(',')}) ORDER BY a.username`,
        ...scope.params, ...users.map((u) => u.id),
      );
      for (const { owner_id, ...r } of rows) byOwner.set(owner_id, [...(byOwner.get(owner_id) ?? []), r]);
    }
    const items = users.map((u) => ({
      id: u.id,
      name: u.name,
      username: u.username,
      email: u.email,
      company: u.company,
      accounts: byOwner.get(u.id) ?? [],
    }));
    return { items };
  });

  app.get('/admin/billing/renewals', async (req) => {
    const user = requirePerm(req, PERM_MANAGE);
    const days = Math.min(365, Math.max(1, Number((req.query as any).days) || 30));
    const s = accountScope(user, 'a');
    const t = today();
    type Row = AccountRow & { owner_name: string; pkg_id: number | null; pkg_name: string | null; pkg_monthly: number | null; pkg_yearly: number | null; inv_id: number | null; inv_number: string | null; inv_status: string | null };
    const rows = all<Row>(
      `SELECT a.*, u.name AS owner_name, p.id AS pkg_id, p.name AS pkg_name, p.price_monthly AS pkg_monthly, p.price_yearly AS pkg_yearly,
              i.id AS inv_id, i.number AS inv_number, i.status AS inv_status
       FROM accounts a JOIN users u ON u.id = a.owner_id
       LEFT JOIN packages p ON p.id = a.package_id
       LEFT JOIN billing_invoices i ON i.account_id = a.id AND i.kind = 'renewal' AND i.period_start = a.next_due_date
       WHERE ${s.where} AND a.status = 'active' AND a.next_due_date IS NOT NULL AND a.next_due_date <= ? ORDER BY a.next_due_date, a.id LIMIT 300`,
      ...s.params,
      addDaysStr(t, days),
    );
    const settings = billingSettings();
    return {
      items: rows.map((a) => {
        const price = a.pkg_id ? cyclePrice({ price_monthly: a.pkg_monthly ?? 0, price_yearly: a.pkg_yearly ?? 0 }, a.billing_cycle) : null;
        const inv = a.inv_id ? { id: a.inv_id, number: a.inv_number, status: a.inv_status } : null;
        const months = cycleMonths(a.billing_cycle);
        return {
          account_id: a.id,
          username: a.username,
          primary_domain: a.primary_domain,
          owner_name: a.owner_name,
          package: a.pkg_name ?? null,
          billing_cycle: a.billing_cycle,
          next_due_date: a.next_due_date,
          days_until_due: diffDays(a.next_due_date!, t),
          price,
          period_end: months ? addMonthsStr(a.next_due_date!, months) : null,
          invoice: inv,
          will_invoice_on: inv || !price ? null : addDaysStr(a.next_due_date!, -settings.renewal_days_before),
        };
      }),
    };
  });

  // ---- automation ----------------------------------------------------------------------------------------------
  app.post('/admin/billing/automation/run', async (req, reply) => {
    const user = requireRole(req, 'super_admin');
    const body = parse(z.object({ dry_run: z.boolean().default(false) }), req.body ?? {}, req);
    const busy = () => httpError.conflict(m('Otomatisasi tagihan sedang berjalan. Coba lagi sebentar lagi.', 'Billing automation is already running. Try again shortly.'));
    if (automationRunning()) throw busy();
    if (body.dry_run) {
      // read-only preview: fast, answered directly
      const report = await runAutomation({ dryRun: true });
      audit(req, 'billing.automation.preview', { details: { renewals: report.renewals.length, reminders: report.reminders.length, suspended: report.suspended.length, terminated: report.terminated.length } });
      return report;
    }
    if (get("SELECT 1 FROM jobs WHERE type = ? AND status IN ('queued', 'running')", AUTOMATION_JOB)) throw busy();
    const jobId = enqueue(AUTOMATION_JOB, {}, { title: 'Otomatisasi tagihan / Billing automation', userId: user.id });
    audit(req, 'billing.automation.run', { details: { job_id: jobId } });
    reply.code(202);
    return { job: getJob(jobId) };
  });

  app.get('/admin/billing/automation/log', async (req) => {
    requireRole(req, 'super_admin');
    const q = listQuery(req);
    return paginate('SELECT * FROM billing_log', [], { page: q.page, perPage: q.perPage, orderBy: 'id DESC' });
  });

  app.get('/admin/billing/suspensions', async (req) => {
    const user = requirePerm(req, PERM_MANAGE);
    const s = accountScope(user, 'a');
    const items = all(
      `SELECT b.id, b.account_id, a.username, a.primary_domain, a.status AS account_status, b.invoice_id, i.number AS invoice_number, b.suspended_at
       FROM billing_suspensions b JOIN accounts a ON a.id = b.account_id LEFT JOIN billing_invoices i ON i.id = b.invoice_id
       WHERE b.resolved_at IS NULL AND ${s.where} ORDER BY b.id DESC LIMIT 200`,
      ...s.params,
    );
    return { items };
  });

  // ---- settings ------------------------------------------------------------------------------------------------
  app.get('/admin/billing/settings', async (req) => {
    requirePerm(req, PERM_MANAGE);
    return { ...billingSettings(), defaults: SETTINGS_DEFAULTS };
  });

  app.put('/admin/billing/settings', async (req) => {
    requireRole(req, 'super_admin');
    const body = parse(settingsSchema, req.body, req);
    const before = billingSettings();
    const next = { ...before, ...body };
    if (next.terminate_enabled && next.terminate_after_days <= Math.max(1, next.suspend_after_days)) {
      throw httpError.validation({ terminate_after_days: m('Penghapusan otomatis harus lebih lama dari batas penangguhan.', 'Auto-termination must come later than the suspension threshold.') });
    }
    const changed = Object.fromEntries(Object.entries(body).filter(([k, v]) => JSON.stringify((before as any)[k]) !== JSON.stringify(v)));
    patchSetting<BillingSettings>('billing', body as Partial<BillingSettings>);
    audit(req, 'billing.settings.update', { details: changed });
    return { ...billingSettings(), defaults: SETTINGS_DEFAULTS };
  });

  // ---- payment profile (bank accounts, QRIS) ------------------------------------------------------------------
  app.get('/admin/billing/profile', async (req) => profileView(ownerKey(requirePerm(req, PERM_MANAGE))));

  app.put('/admin/billing/profile', async (req) => {
    const user = requirePerm(req, PERM_MANAGE);
    const owner = ownerKey(user);
    const body = parse(profileSchema, req.body, req);
    const cur = loadProfile(owner);
    const { bank_accounts, ...rest } = body;
    const next: ProfileData = { ...cur, ...rest };
    if (bank_accounts) {
      const known = new Set(cur.bank_accounts.map((b) => b.id));
      next.bank_accounts = bank_accounts.map((b): BankAccount => ({ ...b, id: b.id && known.has(b.id) ? b.id : newBankId(), branch: b.branch ?? '', note: b.note ?? '', active: b.active ?? true }));
    }
    saveProfile(owner, next);
    audit(req, 'billing.profile.update', { details: { owner, banks: next.bank_accounts.length } });
    return profileView(owner);
  });

  app.get('/admin/billing/profile/qris', async (req, reply) => {
    const user = requirePerm(req, PERM_MANAGE);
    const q = loadProfile(ownerKey(user)).qris;
    if (!q) throw httpError.notFound(m('QRIS belum diunggah.', 'No QRIS image uploaded.'));
    return sendStored(reply, QRIS_DIR, q.stored, q.name, q.mime, true);
  });

  app.post('/admin/billing/profile/qris', async (req, reply) => {
    const user = requirePerm(req, PERM_MANAGE);
    const owner = ownerKey(user);
    const { file } = await readMultipart(req, { dir: QRIS_DIR, maxBytes: MAX_QRIS_BYTES, extensions: QRIS_EXTENSIONS, prefix: `${owner}-` });
    if (!file) throw httpError.badRequest(m('Unggah gambar QRIS (PNG, JPG, atau WebP) pada kolom "file".', 'Upload the QRIS image (PNG, JPG or WebP) in field "file".'));
    const cur = loadProfile(owner);
    const old = cur.qris?.stored;
    saveProfile(owner, { ...cur, qris: { stored: file.stored, mime: file.mime, name: file.name, size: file.size, uploaded_at: new Date().toISOString().slice(0, 19).replace('T', ' ') } });
    removeStored(QRIS_DIR, old);
    audit(req, 'billing.profile.qris_upload', { details: { owner, name: file.name, size: file.size } });
    reply.code(201);
    return profileView(owner);
  });

  app.delete('/admin/billing/profile/qris', async (req) => {
    const user = requirePerm(req, PERM_MANAGE);
    const owner = ownerKey(user);
    const cur = loadProfile(owner);
    if (!cur.qris) throw httpError.notFound(m('QRIS belum diunggah.', 'No QRIS image uploaded.'));
    removeStored(QRIS_DIR, cur.qris.stored);
    saveProfile(owner, { ...cur, qris: null });
    audit(req, 'billing.profile.qris_delete', { details: { owner } });
    return { ok: true };
  });

  // ---- reports -------------------------------------------------------------------------------------------------
  app.get('/admin/billing/reports/revenue', async (req, reply) => {
    const user = requirePerm(req, PERM_MANAGE);
    const query = req.query as Record<string, string | undefined>;
    const months = Math.min(36, Math.max(1, Number(query.months) || 12));
    const report = revenueReport(user, months);
    if (query.format === 'csv') {
      reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="pendapatan-${today().slice(0, 7)}.csv"`);
      return reply.send(revenueCsv(report));
    }
    return report;
  });
}
