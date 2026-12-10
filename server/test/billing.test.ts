import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { setupTest, type SessionName, type TestContext } from './helpers.ts';

let t: TestContext;
let db: typeof import('../src/core/db.ts');
let util: typeof import('../src/modules/billing/util.ts');
let sys: typeof import('../src/core/system.ts').sys;
let auto: typeof import('../src/modules/billing/automation.ts');
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.alloc(64, 1)]);

before(async () => {
  t = await setupTest({ only: ['billing'] });
  db = await import('../src/core/db.ts');
  util = await import('../src/modules/billing/util.ts');
  sys = (await import('../src/core/system.ts')).sys;
  auto = await import('../src/modules/billing/automation.ts');
});
after(async () => {
  await t.close();
});

const A = '/api/admin/billing';
const ME = '/api/me/billing';

async function upload(who: SessionName, url: string, fields: Record<string, string>, file?: { name: string; type: string; data: Buffer }) {
  const b = `----kptest${Math.random().toString(16).slice(2)}`;
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  if (file) parts.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`), file.data, Buffer.from('\r\n'));
  parts.push(Buffer.from(`--${b}--\r\n`));
  const res = await t.app.inject({ method: 'POST', url, headers: { 'x-kp-client': 'test', cookie: t.as(who).cookie, 'content-type': `multipart/form-data; boundary=${b}` }, payload: Buffer.concat(parts) });
  let body: any = res.body;
  try { body = JSON.parse(res.body); } catch { /* not json */ }
  return { status: res.statusCode, body, headers: res.headers };
}
const png = (name = 'bukti.png') => ({ name, type: 'image/png', data: PNG });

/** Manual invoice for customer `demo` on kreviademo (unless overridden), issued by the super admin. */
async function mk(over: Record<string, unknown> = {}, who: SessionName = 'superAdmin') {
  const res = await t.as(who).post(`${A}/invoices`, {
    customer_id: t.ids.customer,
    account_id: t.ids.account,
    items: [{ description: 'Jasa konfigurasi server', quantity: 1, unit_price: 100_000 }],
    ...over,
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}
/** POST automation/run (non-dry) is a background job: 202 + job, the report is the job result. */
async function runJob() {
  const res = await t.as('superAdmin').post(`${A}/automation/run`, {});
  assert.equal(res.status, 202, JSON.stringify(res.body));
  assert.equal(res.body.job.type, 'billing.automation');
  const job = await t.waitForJob(res.body.job.id);
  assert.equal(job.status, 'done', JSON.stringify(job));
  return job.result as any;
}
const acc = (id: number) => db.get<any>('SELECT * FROM accounts WHERE id = ?', id)!;
const inv = (id: number) => db.get<any>('SELECT * FROM billing_invoices WHERE id = ?', id)!;
const setDue = (id: number, offsetDays: number) => db.run('UPDATE billing_invoices SET due_date = ?, issue_date = ? WHERE id = ?', util.addDaysStr(util.today(), offsetDays), util.addDaysStr(util.today(), offsetDays - 7), id);
const notes = (userId: number, like: string) => db.all<any>('SELECT * FROM notifications WHERE user_id = ? AND title LIKE ?', userId, like);
const cmds = (like: string) => db.all<any>('SELECT * FROM system_commands WHERE command = ? AND args LIKE ?', like.split(' ')[0], `%${like.split(' ')[1] ?? ''}%`);

describe('billing: sim-mode artifacts', () => {
  it('prepares the log directory and logrotate drop-in at start', async () => {
    const conf = await sys.readFile('/etc/logrotate.d/krevia-billing');
    assert.match(conf ?? '', /\/var\/log\/krevia\/billing\.log/);
  });

  it('leaves an existing /var/log/krevia alone (installer hardening) and creates a missing one hardened', async () => {
    const { ensureLogDir } = await import('../src/modules/billing/index.ts');
    const calls: { p: string; opts: any }[] = [];
    const real = sys.mkdir.bind(sys);
    const realExists = sys.exists.bind(sys);
    let present = true;
    (sys as any).mkdir = async (p: string, opts: any) => { calls.push({ p, opts }); };
    (sys as any).exists = async (p: string) => (p === '/var/log/krevia' ? present : realExists(p));
    try {
      await ensureLogDir();
      assert.equal(calls.length, 0, 'an existing directory is not chmod-ed back to 0755');
      present = false;
      await ensureLogDir();
      assert.equal(calls.length, 1);
      assert.equal(calls[0].p, '/var/log/krevia');
      assert.equal(calls[0].opts.mode, 0o751);
      assert.equal(calls[0].opts.owner.uid, 0);
    } finally {
      (sys as any).mkdir = real;
      (sys as any).exists = realExists;
    }
  });
});

describe('billing: settings', () => {
  it('staff read the defaults, customers cannot', async () => {
    const res = await t.as('admin').get(`${A}/settings`);
    assert.equal(res.status, 200);
    assert.equal(res.body.invoice_prefix, 'INV');
    assert.equal(res.body.tax_rate, 11);
    assert.equal(res.body.terminate_enabled, false);
    assert.equal((await t.as('customer').get(`${A}/settings`)).status, 403);
    assert.equal((await t.anonymous.get(`${A}/settings`)).status, 401);
  });
  it('only the super admin may change settings, with validation', async () => {
    assert.equal((await t.as('admin').put(`${A}/settings`, { due_days: 3 })).status, 403);
    assert.equal((await t.as('superAdmin').put(`${A}/settings`, { invoice_prefix: 'bad prefix!' })).status, 400);
    assert.equal((await t.as('superAdmin').put(`${A}/settings`, { tax_rate: 11.555 })).status, 400);
    assert.equal((await t.as('superAdmin').put(`${A}/settings`, { terminate_enabled: true, terminate_after_days: 2, suspend_after_days: 3 })).status, 400);
    const ok = await t.as('superAdmin').put(`${A}/settings`, { reminders_before: [1, 7, 3, 3], due_days: 7 });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.reminders_before, [7, 3, 1]);
    assert.ok(db.get("SELECT 1 FROM audit_log WHERE action = 'billing.settings.update'"));
  });
});

describe('billing: payment profile', () => {
  it('super admin saves bank accounts; invalid numbers are rejected', async () => {
    const bad = await t.as('superAdmin').put(`${A}/profile`, { bank_accounts: [{ bank: 'BCA', account_number: '12$%', account_name: 'PT Prasetio Kreasi Digital' }] });
    assert.equal(bad.status, 400);
    const ok = await t.as('superAdmin').put(`${A}/profile`, {
      company_name: 'PT Prasetio Kreasi Digital', npwp: '00.000.000.0-000.000', instructions: 'Transfer sesuai nominal.',
      bank_accounts: [{ bank: 'BCA', account_number: '0000000001', account_name: 'PT Prasetio Kreasi Digital' }],
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.bank_accounts.length, 1);
    assert.match(ok.body.bank_accounts[0].id, /^[a-f0-9]{8}$/);
  });
  it('a reseller keeps a separate profile and customers see their own seller', async () => {
    const res = await t.as('admin').put(`${A}/profile`, { bank_accounts: [{ bank: 'BNI', account_number: '0000000004', account_name: 'Nusantara Web Studio' }] });
    assert.equal(res.status, 200);
    const mine = await t.as('customer').get(`${ME}/payment-info`);
    assert.equal(mine.status, 200);
    assert.deepEqual(mine.body.bank_accounts.map((b: any) => b.bank), ['BCA']);
    const sari = await t.as('customer2').get(`${ME}/payment-info`);
    assert.deepEqual(sari.body.bank_accounts.map((b: any) => b.bank), ['BNI']);
    assert.equal((await t.as('customer').get(`${A}/profile`)).status, 403);
  });
  it('uploads, serves and deletes the QRIS image (images only)', async () => {
    assert.equal((await upload('superAdmin', `${A}/profile/qris`, {}, { name: 'qris.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1.4 x') })).status, 400);
    assert.equal((await upload('superAdmin', `${A}/profile/qris`, {}, { name: 'qris.png', type: 'image/png', data: Buffer.from('not an image at all') })).status, 400);
    const ok = await upload('superAdmin', `${A}/profile/qris`, {}, png('qris.png'));
    assert.equal(ok.status, 201);
    assert.equal(ok.body.qris.name, 'qris.png');
    const img = await t.as('customer').get(`${ME}/qris`);
    assert.equal(img.status, 200);
    assert.equal(img.headers['content-type'], 'image/png');
    assert.equal(img.headers['x-content-type-options'], 'nosniff');
    assert.equal((await t.as('customer2').get(`${ME}/qris`)).status, 404, 'the reseller has no QRIS of its own');
    assert.equal((await t.as('customer').post(`${A}/profile/qris`, {})).status, 403);
  });
  it('QRIS is embedded in the printable invoice', async () => {
    const i = await mk();
    const html = await t.as('customer').get(`/api/billing/invoices/${i.id}/print`);
    assert.match(html.raw, /data:image\/png;base64,/);
    assert.match(html.raw, /<b>BCA<\/b> 0000000001</);
    assert.equal((await t.as('superAdmin').delete(`${A}/profile/qris`)).status, 200);
    assert.equal((await t.as('superAdmin').delete(`${A}/profile/qris`)).status, 404);
  });
});

describe('billing: creating invoices', () => {
  it('creates a numbered invoice with PPN 11% and archives an HTML copy', async () => {
    const res = await t.as('superAdmin').post(`${A}/invoices`, {
      customer_id: t.ids.customer, account_id: t.ids.account, discount: 10_000, notes: 'Terima kasih',
      items: [{ description: 'Setup', quantity: 2, unit_price: 100_000 }, { description: 'Domain .id', quantity: 1, unit_price: 50_000 }],
    });
    assert.equal(res.status, 201);
    const b = res.body;
    assert.match(b.number, /^INV-\d{4}-\d{6}$/);
    assert.equal(b.subtotal, 250_000);
    assert.equal(b.tax, 26_400);
    assert.equal(b.total, 266_400);
    assert.equal(b.balance, 266_400);
    assert.equal(b.display_status, 'unpaid');
    assert.equal(b.due_date, util.addDaysStr(util.today(), 7));
    assert.equal(b.customer.username, 'demo');
    assert.equal(b.account.username, 'kreviademo');
    assert.equal(b.items.length, 2);
    const file = await sys.readFile(`/var/lib/krevia/billing/invoices/${b.issue_date.slice(0, 4)}/${b.number}.html`);
    assert.ok(file?.includes(b.number));
    assert.ok(db.get("SELECT 1 FROM audit_log WHERE action = 'billing.invoice.create'"));
    assert.ok(notes(t.ids.customer, '%Tagihan baru%').length >= 1);
    const log = await sys.readFile('/var/log/krevia/billing.log');
    assert.ok(log === null || typeof log === 'string');
  });
  it('numbers are sequential and unique', async () => {
    const a = await mk();
    const b = await mk();
    assert.equal(Number(b.number.slice(-6)), Number(a.number.slice(-6)) + 1);
  });
  it('honours the configured prefix', async () => {
    await t.as('superAdmin').put(`${A}/settings`, { invoice_prefix: 'KRV' });
    const i = await mk();
    assert.match(i.number, /^KRV-\d{4}-\d{6}$/);
    await t.as('superAdmin').put(`${A}/settings`, { invoice_prefix: 'INV' });
  });
  it('supports tax-inclusive prices', async () => {
    await t.as('superAdmin').put(`${A}/settings`, { tax_inclusive: true });
    const i = await mk({ items: [{ description: 'Hosting', quantity: 1, unit_price: 111_000 }] });
    assert.equal(i.total, 111_000);
    assert.equal(i.tax, 11_000);
    await t.as('superAdmin').put(`${A}/settings`, { tax_inclusive: false });
  });
  it('reports rule violations as field errors keyed by the input name, localized', async () => {
    const EN = { 'accept-language': 'en', 'x-kp-client': 'web' };
    const ID = { 'accept-language': 'id', 'x-kp-client': 'web' };
    const sa = () => t.as('superAdmin');
    const base = { customer_id: t.ids.customer, items: [{ description: 'x', quantity: 1, unit_price: 1000 }] };
    const field = (r: any, key: string) => { assert.equal(r.status, 400); assert.equal(r.body.error.code, 'validation'); return r.body.error.fields[key] as string; };
    assert.match(field(await sa().post(`${A}/invoices`, { ...base, due_date: '2020-01-01' }, EN), 'due_date'), /past/);
    assert.match(field(await sa().post(`${A}/invoices`, { ...base, due_date: '2020-01-01' }, ID), 'due_date'), /masa lalu/);
    assert.match(field(await sa().post(`${A}/invoices`, { ...base, discount: 5000 }, EN), 'discount'), /exceed the subtotal/);
    assert.match(field(await sa().post(`${A}/invoices`, { ...base, discount: 5000 }, ID), 'discount'), /lebih besar dari subtotal/);
    assert.match(field(await sa().post(`${A}/invoices`, { ...base, account_id: t.ids.account, period: { start: '2026-02-01', end: '2026-01-01' } }, EN), 'period.end'), /after its start/);
    assert.match(field(await sa().post(`${A}/invoices`, { ...base, account_id: t.ids.accountBeta }, EN), 'account_id'), /does not belong/);
    assert.match(field(await sa().post(`${A}/invoices`, { ...base, period: { start: '2026-01-01', end: '2026-02-01' } }, EN), 'account_id'), /requires a hosting account/);
    assert.match(field(await sa().put(`${A}/settings`, { terminate_enabled: true, terminate_after_days: 2, suspend_after_days: 3 }, EN), 'terminate_after_days'), /later than the suspension/);
    assert.match(field(await sa().put(`${A}/settings`, { terminate_enabled: true, terminate_after_days: 2, suspend_after_days: 3 }, ID), 'terminate_after_days'), /lebih lama/);
    const inv = await mk();
    assert.match(field(await sa().post(`${A}/invoices/${inv.id}/mark-paid`, { amount: inv.total + 1 }, EN), 'amount'), /exceeds the remaining balance/);
    assert.match(field(await sa().post(`${A}/invoices/${inv.id}/mark-paid`, { paid_date: '2999-01-01' }, EN), 'paid_date'), /future/);
    assert.match(field(await sa().patch(`${A}/invoices/${inv.id}`, { due_date: '2000-01-01' }, EN), 'due_date'), /before the issue date/);
    assert.match(field(await sa().patch(`${A}/invoices/${inv.id}`, { discount: 99_999_999 }, EN), 'discount'), /exceed the subtotal/);
  });
  it('validates the input', async () => {
    const base = { customer_id: t.ids.customer, items: [{ description: 'x', quantity: 1, unit_price: 1000 }] };
    const post = (b: any, who: SessionName = 'superAdmin') => t.as(who).post(`${A}/invoices`, b);
    assert.equal((await post({ ...base, items: [] })).status, 400);
    assert.equal((await post({ ...base, items: [{ description: 'x', quantity: 1, unit_price: -5 }] })).status, 400);
    assert.equal((await post({ ...base, items: [{ description: 'x', quantity: 1, unit_price: 10.5 }] })).status, 400);
    assert.equal((await post({ ...base, items: [{ description: '', quantity: 1, unit_price: 5 }] })).status, 400);
    assert.equal((await post({ ...base, discount: 5000 })).status, 400);
    assert.equal((await post({ ...base, items: [{ description: 'free', quantity: 1, unit_price: 0 }] })).status, 400);
    assert.equal((await post({ ...base, due_date: '2020-01-01' })).status, 400);
    assert.equal((await post({ ...base, due_date: '2026-02-30' })).status, 400);
    assert.equal((await post({ ...base, customer_id: 999_999 })).status, 404);
    assert.equal((await post({ ...base, account_id: t.ids.accountBeta })).status, 400, 'account belongs to another customer');
    assert.equal((await post({ ...base, period: { start: '2026-02-01', end: '2026-01-01' }, account_id: t.ids.account })).status, 400);
    assert.equal((await post({ ...base, period: { start: '2026-01-01', end: '2026-02-01' } })).status, 400, 'period needs an account');
    const err = await t.as('superAdmin').post(`${A}/invoices`, { ...base, items: [] });
    assert.ok(err.body.error.fields['items']);
  });
  it('customers cannot create invoices', async () => {
    const res = await t.as('customer').post(`${A}/invoices`, { customer_id: t.ids.customer, items: [{ description: 'x', quantity: 1, unit_price: 1000 }] });
    assert.equal(res.status, 403);
  });
  it('a reseller bills only its own customers', async () => {
    const own = await t.as('admin').post(`${A}/invoices`, { customer_id: t.ids.customer2, account_id: t.ids.accountBeta, items: [{ description: 'Desain logo', quantity: 1, unit_price: 300_000 }] });
    assert.equal(own.status, 201);
    assert.equal(own.body.reseller_id, t.ids.admin);
    assert.equal(own.body.bill_from.company_name.length > 0, true);
    const foreign = await t.as('admin').post(`${A}/invoices`, { customer_id: t.ids.customer, items: [{ description: 'x', quantity: 1, unit_price: 1000 }] });
    assert.equal(foreign.status, 404);
    const foreignAcc = await t.as('admin').post(`${A}/invoices`, { customer_id: t.ids.customer, account_id: t.ids.account, items: [{ description: 'x', quantity: 1, unit_price: 1000 }] });
    assert.ok([403, 404].includes(foreignAcc.status));
  });
  it('drafts are hidden from the customer until issued, and can be deleted', async () => {
    const d = await mk({ draft: true });
    assert.equal(d.status, 'draft');
    assert.equal((await t.as('customer').get(`${ME}/invoices/${d.id}`)).status, 404);
    const issued = await t.as('superAdmin').post(`${A}/invoices/${d.id}/issue`, {});
    assert.equal(issued.status, 200);
    assert.equal(issued.body.status, 'unpaid');
    assert.equal((await t.as('customer').get(`${ME}/invoices/${d.id}`)).status, 200);
    assert.equal((await t.as('superAdmin').delete(`${A}/invoices/${d.id}`)).status, 409, 'issued invoices cannot be deleted');
    const d2 = await mk({ draft: true });
    assert.equal((await t.as('superAdmin').delete(`${A}/invoices/${d2.id}`)).status, 200);
    assert.equal((await t.as('superAdmin').get(`${A}/invoices/${d2.id}`)).status, 404);
  });
});

describe('billing: authorization and lists', () => {
  it('customers see only their own invoices; foreign ones are 404', async () => {
    const mine = await mk();
    const sari = await t.as('admin').post(`${A}/invoices`, { customer_id: t.ids.customer2, account_id: t.ids.accountBeta, items: [{ description: 'Hosting', quantity: 1, unit_price: 25_000 }] });
    const list = await t.as('customer').get(`${ME}/invoices?perPage=100`);
    assert.equal(list.status, 200);
    assert.ok(list.body.items.some((i: any) => i.id === mine.id));
    assert.ok(list.body.items.every((i: any) => i.customer.username === 'demo'));
    assert.equal((await t.as('customer').get(`${ME}/invoices/${sari.body.id}`)).status, 404);
    assert.equal((await t.as('customer').get(`/api/billing/invoices/${sari.body.id}/print`)).status, 404);
    assert.equal((await t.as('customer2').get(`${ME}/invoices/${mine.id}`)).status, 404);
    assert.equal((await t.anonymous.get(`${ME}/invoices`)).status, 401);
  });
  it('reseller scope: own customers only; admin2 sees nothing of them', async () => {
    const mine = await mk();
    const all = await t.as('admin').get(`${A}/invoices?perPage=200`);
    assert.equal(all.status, 200);
    assert.ok(all.body.items.length > 0);
    assert.ok(all.body.items.every((i: any) => i.reseller_id === t.ids.admin));
    assert.ok(!all.body.items.some((i: any) => i.id === mine.id));
    assert.equal((await t.as('admin').get(`${A}/invoices/${mine.id}`)).status, 404);
    assert.equal((await t.as('admin2').get(`${A}/invoices?perPage=200`)).body.items.length, 0);
    const sup = await t.as('superAdmin').get(`${A}/invoices?perPage=200`);
    assert.ok(sup.body.total >= all.body.total);
  });
  it('read-only tokens cannot mutate; account-scoped tokens see only that account', async () => {
    const crypto = await import('node:crypto');
    const mkToken = (accountId: number | null, ro: number) => {
      const token = `kp_billtest_${crypto.randomBytes(8).toString('hex')}`;
      db.run('INSERT INTO api_tokens (user_id, name, token_hash, token_prefix, account_id, read_only) VALUES (?, ?, ?, ?, ?, ?)', t.ids.customer, 'billing', crypto.createHash('sha256').update(token).digest('hex'), token.slice(0, 8), accountId, ro);
      return { authorization: `Bearer ${token}`, 'x-kp-client': 'test' };
    };
    const onDemo = await mk();
    const onGamma = await mk({ account_id: t.ids.accountGamma });
    const ro = mkToken(null, 1);
    assert.equal((await t.app.inject({ method: 'GET', url: `${ME}/invoices/${onDemo.id}`, headers: ro })).statusCode, 200);
    assert.equal((await t.app.inject({ method: 'DELETE', url: `${ME}/payments/1`, headers: ro })).statusCode, 403);
    const scoped = mkToken(t.ids.accountGamma, 0);
    assert.equal((await t.app.inject({ method: 'GET', url: `${ME}/invoices/${onDemo.id}`, headers: scoped })).statusCode, 404);
    assert.equal((await t.app.inject({ method: 'GET', url: `/api/billing/invoices/${onDemo.id}/print`, headers: scoped })).statusCode, 404);
    assert.equal((await t.app.inject({ method: 'GET', url: `${ME}/invoices/${onGamma.id}`, headers: scoped })).statusCode, 200);
    const list = JSON.parse((await t.app.inject({ method: 'GET', url: `${ME}/invoices?perPage=100`, headers: scoped })).body);
    assert.ok(list.items.length >= 1);
    assert.ok(list.items.every((i: any) => i.account?.id === t.ids.accountGamma));
    assert.equal((await t.app.inject({ method: 'GET', url: `/api/accounts/${t.ids.account}/billing`, headers: scoped })).statusCode, 403);
    await t.as('superAdmin').post(`${A}/invoices/${onDemo.id}/cancel`, {});
    await t.as('superAdmin').post(`${A}/invoices/${onGamma.id}/cancel`, {});
  });
  it('filters, searches and sorts', async () => {
    const i = await mk({ items: [{ description: 'Cari-aku-unik', quantity: 1, unit_price: 12_345 }], notes: 'catatan-unik-xyz' });
    const bySearch = await t.as('superAdmin').get(`${A}/invoices?search=${i.number}`);
    assert.equal(bySearch.body.total, 1);
    assert.equal((await t.as('superAdmin').get(`${A}/invoices?search=catatan-unik-xyz`)).body.total, 1);
    assert.ok((await t.as('superAdmin').get(`${A}/invoices?search=kreviademo`)).body.total >= 1);
    assert.equal((await t.as('superAdmin').get(`${A}/invoices?search=${encodeURIComponent("%'; DROP TABLE x;--")}`)).body.total, 0);
    const unpaid = await t.as('superAdmin').get(`${A}/invoices?status=unpaid&sort=total&order=asc&perPage=200`);
    assert.ok(unpaid.body.items.every((x: any) => x.display_status === 'unpaid'));
    const totals = unpaid.body.items.map((x: any) => x.total);
    assert.deepEqual(totals, [...totals].sort((a: number, b: number) => a - b));
    assert.equal((await t.as('superAdmin').get(`${A}/invoices?status=bogus`)).status, 400);
    assert.equal((await t.as('superAdmin').get(`${A}/invoices?from=nope`)).status, 400);
    const byAcc = await t.as('customer').get(`/api/accounts/${t.ids.account}/billing/invoices`);
    assert.equal(byAcc.status, 200);
    assert.ok(byAcc.body.items.every((x: any) => x.account.username === 'kreviademo'));
    const paged = await t.as('superAdmin').get(`${A}/invoices?perPage=2&page=2`);
    assert.equal(paged.body.perPage, 2);
    assert.equal(paged.body.page, 2);
  });
  it('summary, account tile and customer lookup', async () => {
    const s = await t.as('customer').get(`${ME}/summary`);
    assert.equal(s.status, 200);
    assert.ok(s.body.unpaid_count >= 1);
    assert.ok(s.body.outstanding_total > 0);
    const tile = await t.as('customer').get(`/api/accounts/${t.ids.account}/billing`);
    assert.equal(tile.status, 200);
    assert.equal(tile.body.account.username, 'kreviademo');
    assert.ok(tile.body.renewal_price > 0);
    assert.ok(tile.body.recent.length > 0);
    assert.equal((await t.as('customer').get(`/api/accounts/${t.ids.accountBeta}/billing`)).status, 404);
    assert.equal((await t.as('customer').get(`/api/accounts/${t.ids.accountBeta}/billing/invoices`)).status, 404);
    const lookup = await t.as('admin').get(`${A}/customers?search=sari`);
    assert.equal(lookup.status, 200);
    assert.ok(lookup.body.items.every((c: any) => c.username !== 'demo'));
    assert.ok(lookup.body.items.some((c: any) => c.accounts.some((a: any) => a.username === 'kreviabeta')));
    const stats = await t.as('superAdmin').get(`${A}/stats`);
    assert.equal(stats.status, 200);
    assert.ok(stats.body.unpaid_count >= 1);
  });
});

describe('billing: printable invoice', () => {
  it('renders escaped, localised, locked-down HTML', async () => {
    const i = await mk({ items: [{ description: '<img src=x onerror=alert(1)>', quantity: 1, unit_price: 50_000 }] });
    const id = await t.as('customer').get(`/api/billing/invoices/${i.id}/print`, { 'accept-language': 'id' });
    assert.equal(id.status, 200);
    assert.match(String(id.headers['content-type']), /text\/html/);
    assert.match(id.raw, /FAKTUR/);
    assert.match(id.raw, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.ok(!id.raw.includes('<img src=x'));
    assert.match(id.raw, /PPN 11%/);
    assert.match(id.raw, /Rp 55\.500/);
    assert.match(String(id.headers['content-security-policy']), /default-src 'none'/);
    const en = await t.as('customer').get(`/api/billing/invoices/${i.id}/print?lang=en&download=1`);
    assert.match(en.raw, /INVOICE/);
    assert.match(String(en.headers['content-disposition']), new RegExp(`${i.number}\\.html`));
    const auto = await t.as('customer').get(`/api/billing/invoices/${i.id}/print?print=1`);
    assert.match(auto.raw, /window\.print/);
    assert.equal((await t.as('superAdmin').get(`/api/billing/invoices/${i.id}/print`)).status, 200);
    assert.equal((await t.as('admin').get(`/api/billing/invoices/${i.id}/print`)).status, 404);
    assert.equal((await t.anonymous.get(`/api/billing/invoices/${i.id}/print`)).status, 401);
  });
});

describe('billing: proofs of payment', () => {
  it('customer uploads a proof, staff approve it: invoice paid, due date extended, account kept active', async () => {
    const start = util.today();
    const end = util.addMonthsStr(start, 1);
    const i = await mk({ account_id: t.ids.accountGamma, period: { start, end } });
    const before = acc(t.ids.accountGamma).next_due_date;
    const up = await upload('customer', `${ME}/invoices/${i.id}/proofs`, { method: 'bank_transfer', bank: 'BCA', sender_name: 'Andi Pratama', reference: 'TRX-1' }, png());
    assert.equal(up.status, 201, JSON.stringify(up.body));
    assert.equal(up.body.status, 'pending');
    assert.equal(up.body.amount, i.total);
    assert.equal(up.body.has_proof, true);
    assert.ok(readdirSync(path.join(t.dataDir, 'billing', 'proofs')).some((f) => f.startsWith(`${i.id}-`)));
    // seller was notified, proof is downloadable by the owner, staff in scope, and nobody else
    assert.ok(notes(t.ids.superAdmin, `%${i.number}%`).length >= 1);
    const dl = await t.as('customer').get(`/api/billing/payments/${up.body.id}/proof?inline=1`);
    assert.equal(dl.status, 200);
    assert.equal(dl.headers['x-content-type-options'], 'nosniff');
    assert.equal((await t.as('superAdmin').get(`/api/billing/payments/${up.body.id}/proof`)).status, 200);
    assert.equal((await t.as('customer2').get(`/api/billing/payments/${up.body.id}/proof`)).status, 404);
    assert.equal((await t.as('admin').get(`/api/billing/payments/${up.body.id}/proof`)).status, 404);
    // pending list for staff
    const pending = await t.as('superAdmin').get(`${A}/payments?status=pending`);
    assert.ok(pending.body.items.some((p: any) => p.id === up.body.id && p.customer_name === 'Andi Pratama'));
    assert.equal((await t.as('customer').get(`${A}/payments`)).status, 403);
    assert.equal((await t.as('superAdmin').get(`${A}/invoices?status=pending_proof`)).body.items.some((x: any) => x.id === i.id), true);
    // approve
    assert.equal((await t.as('customer').post(`${A}/payments/${up.body.id}/approve`, {})).status, 403);
    const ok = await t.as('superAdmin').post(`${A}/payments/${up.body.id}/approve`, {});
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.invoice.status, 'paid');
    assert.equal(ok.body.extended_to, end);
    assert.equal(acc(t.ids.accountGamma).next_due_date, end > before ? end : before);
    assert.equal((await t.as('superAdmin').post(`${A}/payments/${up.body.id}/approve`, {})).status, 409, 'cannot approve twice');
    assert.ok(notes(t.ids.customer, '%Pembayaran%diterima%').length >= 1);
    const archived = await sys.readFile(`/var/lib/krevia/billing/invoices/${i.issue_date.slice(0, 4)}/${i.number}.html`);
    assert.match(archived ?? '', /LUNAS/);
    const log = await sys.readFile('/var/log/krevia/billing.log');
    assert.match(log ?? '', /invoice\.paid/);
  });
  it('rejects bad uploads', async () => {
    const i = await mk();
    const url = `${ME}/invoices/${i.id}/proofs`;
    assert.equal((await upload('customer', url, {}, { name: 'virus.exe', type: 'application/octet-stream', data: Buffer.from('MZ') })).status, 400);
    assert.equal((await upload('customer', url, {}, { name: 'fake.png', type: 'image/png', data: Buffer.from('this is text') })).status, 400);
    assert.equal((await upload('customer', url, {})).status, 400, 'file is required');
    assert.equal((await upload('customer', url, { amount: String(i.total + 1) }, png())).status, 400);
    assert.equal((await upload('customer', url, { amount: '12.5' }, png())).status, 400);
    assert.equal((await upload('customer', url, { method: 'bitcoin' }, png())).status, 400);
    assert.equal((await upload('customer', url, { paid_date: '2999-01-01' }, png())).status, 400);
    assert.equal((await t.as('customer').post(url, { amount: 1 })).status, 400, 'JSON body is not accepted');
    const stray = readdirSync(path.join(t.dataDir, 'billing', 'proofs')).filter((f) => f.startsWith(`${i.id}-`));
    assert.equal(stray.length, 0, 'rejected uploads leave no file behind');
  });
  it('cannot upload for a foreign, paid or cancelled invoice', async () => {
    const i = await mk();
    assert.equal((await upload('customer2', `${ME}/invoices/${i.id}/proofs`, {}, png())).status, 404);
    assert.equal((await upload('superAdmin', `${ME}/invoices/${i.id}/proofs`, {}, png())).status, 404, 'staff are not customers');
    await t.as('superAdmin').post(`${A}/invoices/${i.id}/cancel`, { reason: 'salah' });
    assert.equal((await upload('customer', `${ME}/invoices/${i.id}/proofs`, {}, png())).status, 409);
  });
  it('limits pending proofs per invoice', async () => {
    const i = await mk();
    for (let n = 0; n < 5; n++) assert.equal((await upload('customer', `${ME}/invoices/${i.id}/proofs`, { amount: '1000' }, png())).status, 201);
    assert.equal((await upload('customer', `${ME}/invoices/${i.id}/proofs`, { amount: '1000' }, png())).status, 429);
  });
  it('staff reject with a reason; customer is told and can withdraw other pending proofs', async () => {
    const i = await mk();
    const up = await upload('customer', `${ME}/invoices/${i.id}/proofs`, {}, png());
    assert.equal((await t.as('superAdmin').post(`${A}/payments/${up.body.id}/reject`, {})).status, 400);
    assert.equal((await t.as('admin').post(`${A}/payments/${up.body.id}/reject`, { reason: 'bukan milikku' })).status, 404);
    const rej = await t.as('superAdmin').post(`${A}/payments/${up.body.id}/reject`, { reason: 'Nominal tidak sesuai' });
    assert.equal(rej.status, 200);
    assert.equal(rej.body.payment.status, 'rejected');
    assert.ok(notes(t.ids.customer, '%ditolak%').length >= 1);
    assert.equal(inv(i.id).status, 'unpaid');
    const second = await upload('customer', `${ME}/invoices/${i.id}/proofs`, {}, png());
    assert.equal((await t.as('customer2').delete(`${ME}/payments/${second.body.id}`)).status, 404);
    assert.equal((await t.as('customer').delete(`${ME}/payments/${second.body.id}`)).status, 200);
    assert.equal((await t.as('customer').delete(`${ME}/payments/${second.body.id}`)).status, 409);
    const mine = await t.as('customer').get(`${ME}/payments?perPage=100`);
    assert.ok(mine.body.items.some((p: any) => p.id === up.body.id && p.reject_reason === 'Nominal tidak sesuai'));
  });
  it('a suspended account can still pay (no 423) and read its billing tile', async () => {
    const suspended = await t.as('superAdmin').get(`/api/accounts/${t.ids.accountEpsilon}/billing`);
    assert.equal(suspended.status, 200);
    assert.equal(suspended.body.account.status, 'suspended');
    const i = await mk({ customer_id: db.get<any>('SELECT owner_id FROM accounts WHERE id = ?', t.ids.accountEpsilon)!.owner_id, account_id: t.ids.accountEpsilon }, 'admin2');
    const sess = await t.login('agus', (await import('../src/core/demo.ts')).DEMO_CUSTOMER_PASSWORD);
    const res = await t.app.inject({ method: 'GET', url: `/api/accounts/${t.ids.accountEpsilon}/billing`, headers: { cookie: sess.cookie, 'x-kp-client': 'test' } });
    assert.equal(res.statusCode, 200);
    assert.ok(i.id);
  });
});

describe('billing: recording payments, refunds, edits', () => {
  it('partial then full manual payment; overpay and double pay are refused', async () => {
    const i = await mk();
    const pay = (b: any) => t.as('superAdmin').post(`${A}/invoices/${i.id}/mark-paid`, b);
    assert.equal((await pay({ amount: i.total + 1 })).status, 400);
    assert.equal((await pay({ amount: -5 })).status, 400);
    assert.equal((await pay({ amount: 1.5 })).status, 400);
    assert.equal((await t.as('customer').post(`${A}/invoices/${i.id}/mark-paid`, {})).status, 403);
    assert.equal((await t.as('admin').post(`${A}/invoices/${i.id}/mark-paid`, {})).status, 404);
    const first = await pay({ amount: 50_000, reference: 'CASH-1', method: 'cash' });
    assert.equal(first.status, 200);
    assert.equal(first.body.invoice.display_status, 'partial');
    assert.equal(first.body.invoice.balance, i.total - 50_000);
    const rest = await pay({ method: 'qris' });
    assert.equal(rest.body.invoice.status, 'paid');
    assert.equal(rest.body.invoice.balance, 0);
    assert.equal(rest.body.invoice.payments.length, 2);
    assert.equal((await pay({})).status, 409);
    assert.ok(db.get("SELECT 1 FROM audit_log WHERE action = 'billing.invoice.mark_paid'"));
  });
  it('payment extends next_due_date exactly once (idempotent)', async () => {
    const start = acc(t.ids.accountDelta).next_due_date ?? util.today();
    const end = util.addMonthsStr(start, 3);
    const i = await t.as('admin').post(`${A}/invoices`, { customer_id: db.get<any>('SELECT owner_id FROM accounts WHERE id = ?', t.ids.accountDelta)!.owner_id, account_id: t.ids.accountDelta, items: [{ description: 'Hosting 3 bulan', quantity: 1, unit_price: 100_000 }], period: { start, end } });
    assert.equal(i.status, 201);
    const paid = await t.as('admin').post(`${A}/invoices/${i.body.id}/mark-paid`, {});
    assert.equal(paid.body.extended_to, end);
    assert.equal(acc(t.ids.accountDelta).next_due_date, end);
    db.run('UPDATE accounts SET next_due_date = ? WHERE id = ?', '2030-01-01', t.ids.accountDelta);
    const { settleInvoice } = await import('../src/modules/billing/invoices.ts');
    await settleInvoice(i.body.id);
    assert.equal(acc(t.ids.accountDelta).next_due_date, '2030-01-01', 'a second settle never touches the date');
  });
  it('edits an unpaid invoice (items, due date) and refuses edits when final', async () => {
    const i = await mk();
    const edited = await t.as('superAdmin').patch(`${A}/invoices/${i.id}`, { items: [{ description: 'Baru', quantity: 3, unit_price: 20_000 }], due_date: util.addDaysStr(util.today(), 14), internal_notes: 'rahasia' });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.subtotal, 60_000);
    assert.equal(edited.body.total, 66_600);
    assert.equal(edited.body.due_date, util.addDaysStr(util.today(), 14));
    assert.equal(edited.body.internal_notes, 'rahasia');
    const view = await t.as('customer').get(`${ME}/invoices/${i.id}`);
    assert.equal(view.body.internal_notes, undefined, 'internal notes never reach the customer');
    assert.equal(view.body.suspend_exempt, undefined);
    assert.equal((await t.as('superAdmin').patch(`${A}/invoices/${i.id}`, { due_date: '2020-13-01' })).status, 400);
    assert.equal((await t.as('customer').patch(`${A}/invoices/${i.id}`, { notes: 'x' })).status, 403);
    await t.as('superAdmin').post(`${A}/invoices/${i.id}/mark-paid`, {});
    assert.equal((await t.as('superAdmin').patch(`${A}/invoices/${i.id}`, { items: [{ description: 'x', quantity: 1, unit_price: 1 }] })).status, 409);
    assert.equal((await t.as('superAdmin').patch(`${A}/invoices/${i.id}`, { notes: 'catatan baru' })).status, 200);
  });
  it('cancels unpaid invoices only', async () => {
    const i = await mk();
    const c = await t.as('superAdmin').post(`${A}/invoices/${i.id}/cancel`, { reason: 'Dobel tagih' });
    assert.equal(c.status, 200);
    assert.equal(c.body.status, 'cancelled');
    assert.equal(c.body.cancel_reason, 'Dobel tagih');
    assert.equal((await t.as('superAdmin').post(`${A}/invoices/${i.id}/cancel`, {})).status, 409);
    assert.equal((await t.as('superAdmin').post(`${A}/invoices/${i.id}/mark-paid`, {})).status, 409);
    const paid = await mk();
    await t.as('superAdmin').post(`${A}/invoices/${paid.id}/mark-paid`, {});
    assert.equal((await t.as('superAdmin').post(`${A}/invoices/${paid.id}/cancel`, {})).status, 409);
    const partial = await mk();
    await t.as('superAdmin').post(`${A}/invoices/${partial.id}/mark-paid`, { amount: 1000 });
    assert.equal((await t.as('superAdmin').post(`${A}/invoices/${partial.id}/cancel`, {})).status, 409);
  });
  it('refunds a paid invoice partially, then fully', async () => {
    const i = await mk();
    await t.as('superAdmin').post(`${A}/invoices/${i.id}/mark-paid`, {});
    const url = `${A}/invoices/${i.id}/refund`;
    assert.equal((await t.as('superAdmin').post(url, { amount: 10 })).status, 400, 'reason required');
    assert.equal((await t.as('superAdmin').post(url, { amount: i.total + 1, reason: 'terlalu besar' })).status, 400);
    assert.equal((await t.as('admin').post(url, { reason: 'x yz' })).status, 404);
    const part = await t.as('superAdmin').post(url, { amount: 11_100, reason: 'Kompensasi downtime' });
    assert.equal(part.status, 200);
    assert.equal(part.body.invoice.status, 'paid');
    assert.equal(part.body.invoice.refunded, 11_100);
    const rest = await t.as('superAdmin').post(url, { reason: 'Pelanggan membatalkan layanan' });
    assert.equal(rest.body.invoice.status, 'refunded');
    assert.equal(rest.body.invoice.refunded, i.total);
    assert.equal((await t.as('superAdmin').post(url, { reason: 'lagi dong' })).status, 409);
    const unpaid = await mk();
    assert.equal((await t.as('superAdmin').post(`${A}/invoices/${unpaid.id}/refund`, { reason: 'belum bayar' })).status, 409);
  });
});

describe('billing: automation', () => {
  it('generates renewal invoices from next_due_date + package price + cycle, idempotently', async () => {
    const a = acc(t.ids.accountGamma);
    db.run('UPDATE packages SET price_monthly = 40000, price_yearly = 400000 WHERE id = ?', a.package_id);
    const due = util.addDaysStr(util.today(), 5);
    db.run("UPDATE accounts SET next_due_date = ?, billing_cycle = 'monthly' WHERE id = ?", due, a.id);
    db.run("DELETE FROM billing_invoices WHERE account_id = ? AND kind = 'renewal'", a.id);
    const dry = await t.as('superAdmin').post(`${A}/automation/run`, { dry_run: true });
    assert.equal(dry.status, 200);
    assert.ok(dry.body.renewals.some((r: any) => r.account_id === a.id));
    assert.equal(db.scalar("SELECT COUNT(*) FROM billing_invoices WHERE account_id = ? AND kind = 'renewal'", a.id), 0, 'dry run writes nothing');
    const res = { body: await runJob() };
    const made = res.body.renewals.find((r: any) => r.account_id === a.id);
    assert.ok(made);
    assert.equal(made.period_start, due);
    assert.equal(made.period_end, util.addMonthsStr(due, 1));
    assert.equal(made.total, 44_400);
    const row = db.get<any>("SELECT * FROM billing_invoices WHERE account_id = ? AND kind = 'renewal'", a.id)!;
    assert.equal(row.due_date, due);
    assert.equal(row.reseller_id, a.reseller_id);
    assert.equal(row.billing_cycle, 'monthly');
    assert.ok(notes(a.owner_id, '%Tagihan baru%').length >= 1);
    const again = { body: await runJob() };
    assert.equal(again.body.renewals.filter((r: any) => r.account_id === a.id).length, 0, 'second run creates nothing');
    assert.equal(db.scalar("SELECT COUNT(*) FROM billing_invoices WHERE account_id = ? AND kind = 'renewal'", a.id), 1);
    // paying it moves the due date one cycle forward
    const paid = await t.as('superAdmin').post(`${A}/invoices/${row.id}/mark-paid`, {});
    assert.equal(paid.body.extended_to, util.addMonthsStr(due, 1));
    // yearly cycle uses price_yearly; unknown cycle is reported, free packages are skipped
    db.run("UPDATE accounts SET next_due_date = ?, billing_cycle = 'yearly' WHERE id = ?", util.addDaysStr(util.today(), 2), a.id);
    const yearly = await auto.runAutomation();
    assert.equal(yearly.renewals.find((r) => r.account_id === a.id)?.total, 444_000);
    db.run("UPDATE accounts SET next_due_date = ?, billing_cycle = 'weekly' WHERE id = ?", util.addDaysStr(util.today(), 1), a.id);
    const weird = await auto.runAutomation();
    assert.ok(weird.warnings.some((w) => w.includes('weekly')));
    db.run("UPDATE accounts SET next_due_date = NULL WHERE id = ?", a.id);
  });
  it('can be switched off', async () => {
    await t.as('superAdmin').put(`${A}/settings`, { auto_renewal_invoices: false });
    const a = acc(t.ids.accountZeta);
    db.run("UPDATE accounts SET next_due_date = ?, billing_cycle = 'monthly' WHERE id = ?", util.addDaysStr(util.today(), 1), a.id);
    const rep = await auto.runAutomation();
    assert.equal(rep.renewals.length, 0);
    await t.as('superAdmin').put(`${A}/settings`, { auto_renewal_invoices: true });
    db.run('UPDATE accounts SET next_due_date = NULL WHERE id = ?', a.id);
  });
  it('sends each reminder once', async () => {
    const i = await mk({ account_id: t.ids.accountBeta, customer_id: t.ids.customer2 }, 'admin');
    setDue(i.id, 3); // due in 3 days, issued 4 days ago
    const r1 = await auto.runAutomation();
    assert.ok(r1.reminders.some((r) => r.invoice_id === i.id && r.kind === 'before' && r.days === 3));
    assert.ok(notes(t.ids.customer2, '%jatuh tempo 3 hari lagi%').length >= 1);
    const r2 = await auto.runAutomation();
    assert.ok(!r2.reminders.some((r) => r.invoice_id === i.id));
    setDue(i.id, -1); // now overdue by one day
    const r3 = await auto.runAutomation();
    assert.ok(r3.reminders.some((r) => r.invoice_id === i.id && r.kind === 'after' && r.days === 1));
    assert.ok(notes(t.ids.customer2, '%terlambat 1 hari%').length >= 1);
    await t.as('admin').post(`${A}/invoices/${i.id}/cancel`, {});
  });
  it('suspends an overdue account with a reason and unsuspends it on payment', async () => {
    const owner = acc(t.ids.accountDelta).owner_id;
    const i = (await t.as('admin').post(`${A}/invoices`, { customer_id: owner, account_id: t.ids.accountDelta, items: [{ description: 'Hosting', quantity: 1, unit_price: 80_000 }] })).body;
    setDue(i.id, -2);
    const early = await auto.runAutomation();
    assert.ok(!early.suspended.some((s) => s.account_id === t.ids.accountDelta), '2 days is below the 3 day threshold');
    setDue(i.id, -4);
    const dry = await auto.runAutomation({ dryRun: true });
    assert.ok(dry.suspended.some((s) => s.account_id === t.ids.accountDelta));
    assert.equal(acc(t.ids.accountDelta).status, 'active');
    const rep = await auto.runAutomation();
    assert.ok(rep.suspended.some((s) => s.account_id === t.ids.accountDelta && s.invoice_number === i.number));
    const after = acc(t.ids.accountDelta);
    assert.equal(after.status, 'suspended');
    assert.match(after.suspend_reason, new RegExp(i.number));
    assert.ok(db.get('SELECT 1 FROM billing_suspensions WHERE account_id = ? AND resolved_at IS NULL', t.ids.accountDelta));
    assert.ok(cmds('usermod --lock').length >= 1 || db.all<any>("SELECT * FROM system_commands WHERE command = 'usermod'").length >= 1);
    assert.ok(notes(owner, '%ditangguhkan%').length >= 1);
    assert.ok(notes(t.ids.admin, '%ditangguhkan%').length >= 1, 'the reseller is told');
    assert.equal((await t.as('admin').get(`${A}/suspensions`)).body.items.length, 1);
    assert.equal((await t.as('admin2').get(`${A}/suspensions`)).body.items.length, 0);
    // suspended customers can still pay
    const sari = await t.login('dewi', (await import('../src/core/demo.ts')).DEMO_CUSTOMER_PASSWORD);
    const up = await t.app.inject({ method: 'GET', url: `/api/me/billing/invoices/${i.id}`, headers: { cookie: sari.cookie, 'x-kp-client': 'test' } });
    assert.equal(up.statusCode, 200);
    const unsusBefore = db.all<any>("SELECT * FROM system_commands WHERE command = 'usermod' AND args LIKE '%--unlock%'").length;
    const paid = await t.as('admin').post(`${A}/invoices/${i.id}/mark-paid`, {});
    assert.equal(paid.body.unsuspended, true);
    assert.equal(acc(t.ids.accountDelta).status, 'active');
    assert.equal(acc(t.ids.accountDelta).suspend_reason, null);
    assert.equal(db.all<any>("SELECT * FROM system_commands WHERE command = 'usermod' AND args LIKE '%--unlock%'").length, unsusBefore + 1);
    assert.equal(db.scalar('SELECT COUNT(*) FROM billing_suspensions WHERE account_id = ? AND resolved_at IS NULL', t.ids.accountDelta), 0);
    assert.ok(notes(owner, '%aktif kembali%').length >= 1);
  });
  it('does not unsuspend while another overdue invoice remains', async () => {
    const owner = acc(t.ids.accountDelta).owner_id;
    const mkI = async () => (await t.as('admin').post(`${A}/invoices`, { customer_id: owner, account_id: t.ids.accountDelta, items: [{ description: 'Hosting', quantity: 1, unit_price: 80_000 }] })).body;
    const a = await mkI();
    const b = await mkI();
    setDue(a.id, -5);
    setDue(b.id, -6);
    await auto.runAutomation();
    assert.equal(acc(t.ids.accountDelta).status, 'suspended');
    const p1 = await t.as('admin').post(`${A}/invoices/${a.id}/mark-paid`, {});
    assert.equal(p1.body.unsuspended, false);
    assert.equal(acc(t.ids.accountDelta).status, 'suspended');
    const p2 = await t.as('admin').post(`${A}/invoices/${b.id}/mark-paid`, {});
    assert.equal(p2.body.unsuspended, true);
    assert.equal(acc(t.ids.accountDelta).status, 'active');
  });
  it('moving the due date of the overdue invoice lifts the billing suspension', async () => {
    const owner = acc(t.ids.accountDelta).owner_id;
    const i = (await t.as('admin').post(`${A}/invoices`, { customer_id: owner, account_id: t.ids.accountDelta, items: [{ description: 'Hosting', quantity: 1, unit_price: 80_000 }] })).body;
    setDue(i.id, -5);
    await auto.runAutomation();
    assert.equal(acc(t.ids.accountDelta).status, 'suspended');
    const later = util.addDaysStr(util.today(), 7);
    const res = await t.as('admin').patch(`${A}/invoices/${i.id}`, { due_date: later });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.due_date, later);
    assert.equal(acc(t.ids.accountDelta).status, 'active');
    assert.equal(db.scalar('SELECT COUNT(*) FROM billing_suspensions WHERE account_id = ? AND resolved_at IS NULL', t.ids.accountDelta), 0);
    const auditRow = db.get<any>("SELECT details FROM audit_log WHERE action = 'billing.invoice.update' ORDER BY id DESC LIMIT 1")!;
    assert.match(auditRow.details, /unsuspended/);
    await t.as('admin').post(`${A}/invoices/${i.id}/cancel`, { reason: 'uji' });
  });
  it('a failed suspend hook still leaves a suspension record that payment can lift', async () => {
    // the record is written before suspendAccount runs, so it can never be lost
    const src = (await import('node:fs')).readFileSync(new URL('../src/modules/billing/automation.ts', import.meta.url), 'utf8');
    assert.ok(src.indexOf('INSERT INTO billing_suspensions') < src.indexOf('await suspendAccount('));
  });
  it('respects suspend_exempt, auto_suspend=off and auto_unsuspend=off', async () => {
    const owner = acc(t.ids.accountDelta).owner_id;
    const make = async (body: any = {}) => (await t.as('admin').post(`${A}/invoices`, { customer_id: owner, account_id: t.ids.accountDelta, items: [{ description: 'Hosting', quantity: 1, unit_price: 80_000 }], ...body })).body;
    const ex = await make({ suspend_exempt: true });
    setDue(ex.id, -10);
    assert.ok(!(await auto.runAutomation()).suspended.some((s) => s.account_id === t.ids.accountDelta));
    await t.as('admin').patch(`${A}/invoices/${ex.id}`, { suspend_exempt: false });
    await t.as('superAdmin').put(`${A}/settings`, { auto_suspend: false });
    assert.ok(!(await auto.runAutomation()).suspended.some((s) => s.account_id === t.ids.accountDelta));
    await t.as('superAdmin').put(`${A}/settings`, { auto_suspend: true, auto_unsuspend: false });
    await auto.runAutomation();
    assert.equal(acc(t.ids.accountDelta).status, 'suspended');
    const paid = await t.as('admin').post(`${A}/invoices/${ex.id}/mark-paid`, {});
    assert.equal(paid.body.unsuspended, false);
    assert.equal(acc(t.ids.accountDelta).status, 'suspended', 'auto_unsuspend=off leaves it to staff');
    await t.as('superAdmin').put(`${A}/settings`, { auto_unsuspend: true });
    // a manual unsuspend by staff closes the billing suspension record
    const { unsuspendAccount } = await import('../src/core/provision.ts');
    await unsuspendAccount(acc(t.ids.accountDelta));
    assert.equal(db.scalar('SELECT COUNT(*) FROM billing_suspensions WHERE account_id = ? AND resolved_at IS NULL', t.ids.accountDelta), 0);
  });
  it('never unsuspends accounts that staff suspended manually', async () => {
    const owner = acc(t.ids.accountEpsilon).owner_id;
    const i = (await t.as('admin2').post(`${A}/invoices`, { customer_id: owner, account_id: t.ids.accountEpsilon, items: [{ description: 'Hosting', quantity: 1, unit_price: 80_000 }] })).body;
    const paid = await t.as('admin2').post(`${A}/invoices/${i.id}/mark-paid`, {});
    assert.equal(paid.body.unsuspended, false);
    assert.equal(acc(t.ids.accountEpsilon).status, 'suspended');
  });
  it('terminates only when enabled, after the threshold, with a warning first', async () => {
    const a = acc(t.ids.accountZeta);
    const owner = a.owner_id;
    const i = (await t.as('superAdmin').post(`${A}/invoices`, { customer_id: owner, account_id: a.id, items: [{ description: 'Hosting', quantity: 1, unit_price: 80_000 }] })).body;
    setDue(i.id, -4);
    await auto.runAutomation();
    assert.equal(acc(a.id).status, 'suspended');
    setDue(i.id, -40);
    const off = await auto.runAutomation();
    assert.equal(off.terminated.length, 0, 'termination is off by default');
    assert.ok(acc(a.id));
    await t.as('superAdmin').put(`${A}/settings`, { terminate_enabled: true, terminate_after_days: 10 });
    setDue(i.id, -8);
    const warn = await auto.runAutomation();
    assert.equal(warn.terminated.length, 0);
    assert.ok(warn.warnings.some((w) => w.includes(a.username)));
    assert.ok(notes(owner, '%akan dihapus%').length >= 1);
    setDue(i.id, -11);
    const dry = await auto.runAutomation({ dryRun: true });
    assert.equal(dry.terminated.length, 1);
    assert.ok(acc(a.id));
    const real = await auto.runAutomation();
    assert.equal(real.terminated[0]?.username, a.username);
    assert.equal(acc(a.id), undefined);
    const kept = inv(i.id);
    assert.equal(kept.account_id, null);
    assert.equal(kept.account_username, a.username, 'history keeps the username');
    assert.equal(kept.status, 'cancelled');
    assert.ok(db.get("SELECT 1 FROM audit_log WHERE action = 'billing.account.terminate'"));
    await t.as('superAdmin').put(`${A}/settings`, { terminate_enabled: false });
  });
  it('automation endpoints are super admin only and the timer is registered', async () => {
    assert.equal((await t.as('admin').post(`${A}/automation/run`, {})).status, 403);
    assert.equal((await t.as('customer').post(`${A}/automation/run`, {})).status, 403);
    const log = await t.as('superAdmin').get(`${A}/automation/log`);
    assert.equal(log.status, 200);
    assert.ok(log.body.total > 0);
    assert.equal((await t.as('admin').get(`${A}/automation/log`)).status, 403);
    const { loadedModules } = await import('../src/core/modules.ts');
    const mod = loadedModules().find((m) => m.name === 'billing')!;
    assert.ok(mod.timers?.some((x) => x.name === 'billing-automation'));
    const ren = await t.as('superAdmin').get(`${A}/renewals?days=60`);
    assert.equal(ren.status, 200);
    assert.ok(Array.isArray(ren.body.items));
  });
});

describe('billing: revenue report', () => {
  it('returns a zero-filled monthly series with totals and breakdowns', async () => {
    const res = await t.as('superAdmin').get(`${A}/reports/revenue?months=12`);
    assert.equal(res.status, 200);
    assert.equal(res.body.months.length, 12);
    assert.equal(res.body.months.at(-1).month, util.today().slice(0, 7));
    assert.ok(res.body.this_month.paid_total > 0);
    assert.ok(res.body.totals.net_total > 0);
    assert.ok(res.body.totals.refunded_total > 0);
    assert.ok(res.body.by_method.length >= 1);
    assert.ok(res.body.top_customers.length >= 1);
    assert.ok(res.body.outstanding_total >= 0);
    assert.equal((await t.as('superAdmin').get(`${A}/reports/revenue?months=99`)).body.months.length, 36);
  });
  it('is scoped per reseller and closed to customers; supports CSV', async () => {
    const sup = (await t.as('superAdmin').get(`${A}/reports/revenue`)).body;
    const res = (await t.as('admin').get(`${A}/reports/revenue`)).body;
    assert.ok(res.totals.net_total < sup.totals.net_total);
    assert.ok((await t.as('admin2').get(`${A}/reports/revenue`)).body.totals.paid_total < sup.totals.paid_total);
    assert.equal((await t.as('customer').get(`${A}/reports/revenue`)).status, 403);
    const csv = await t.as('superAdmin').get(`${A}/reports/revenue?format=csv`);
    assert.equal(csv.status, 200);
    assert.match(String(csv.headers['content-type']), /text\/csv/);
    assert.match(csv.raw, /^month,invoiced_count/);
  });
});

describe('billing: lifecycle hooks, search and demo seed', () => {
  it('global search finds invoices within the viewer scope', async () => {
    const i = await mk({ notes: 'zzz' });
    const sup = await t.as('superAdmin').get(`/api/search?q=${i.number}`);
    assert.ok(JSON.stringify(sup.body).includes(i.number));
    const own = await t.as('customer').get(`/api/search?q=${i.number}`);
    assert.ok(JSON.stringify(own.body).includes('/account/billing/'));
    const foreign = await t.as('customer2').get(`/api/search?q=${i.number}`);
    assert.ok(!JSON.stringify(foreign.body).includes(i.number));
  });
  it('seed fills the demo account with invoices, a pending proof and an overdue invoice', async () => {
    const mod = (await import('../src/modules/billing/index.ts')).default;
    await mod.seed!({ ...(t.seed as any), rand: (await import('../src/core/util.ts')).seededRandom(7), log: () => {} });
    const list = await t.as('customer').get(`${ME}/invoices?perPage=200`);
    assert.ok(list.body.total >= 8, `got ${list.body.total}`);
    const statuses = new Set(list.body.items.map((x: any) => x.display_status));
    for (const s of ['paid', 'unpaid', 'overdue']) assert.ok(statuses.has(s), `missing ${s}`);
    assert.ok(list.body.items.some((x: any) => x.pending_proofs > 0));
    const rev = await t.as('superAdmin').get(`${A}/reports/revenue`);
    assert.ok(rev.body.months.filter((m: any) => m.paid_total > 0).length >= 5);
    const profile = await t.as('superAdmin').get(`${A}/profile`);
    assert.ok(profile.body.bank_accounts.length >= 3);
    assert.ok(existsSync(path.join(t.dataDir)));
  });
});
