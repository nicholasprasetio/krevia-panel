import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { setupTest, type Client, type TestContext } from './helpers.ts';

let t: TestContext;
let dbm: typeof import('../src/core/db.ts');
let demoPw: string;
let ticketsMod: typeof import('../src/modules/support/tickets.ts');
let attachMod: typeof import('../src/modules/support/attachments.ts');
let seedMod: typeof import('../src/modules/support/seed.ts');
let agus: Client;

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

before(async () => {
  t = await setupTest({ only: ['support'] });
  dbm = await import('../src/core/db.ts');
  ticketsMod = await import('../src/modules/support/tickets.ts');
  attachMod = await import('../src/modules/support/attachments.ts');
  seedMod = await import('../src/modules/support/seed.ts');
  demoPw = (await import('../src/core/demo.ts')).DEMO_CUSTOMER_PASSWORD;
  agus = await t.login('agus', demoPw);
});
after(async () => {
  await t.close();
});

const q = {
  all: (sql: string, ...p: any[]) => dbm.all(sql, ...p),
  get: (sql: string, ...p: any[]) => dbm.get(sql, ...p),
  run: (sql: string, ...p: any[]) => dbm.run(sql, ...p),
  n: (sql: string, ...p: any[]) => Number(dbm.scalar(sql, ...p)),
};

async function upload(client: Client, filename: string, content: Buffer) {
  const boundary = `----kptest${Math.random().toString(16).slice(2)}`;
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`);
  const payload = Buffer.concat([head, content, Buffer.from(`\r\n--${boundary}--\r\n`)]);
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/support/attachments',
    headers: { 'x-kp-client': 'test', cookie: client.cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload,
  });
  let body: any = res.body;
  try { body = JSON.parse(res.body); } catch { /* binary */ }
  return { status: res.statusCode, body };
}

async function download(client: Client, id: number, query = '') {
  const res = await t.app.inject({ method: 'GET', url: `/api/support/attachments/${id}/download${query}`, headers: { 'x-kp-client': 'test', cookie: client.cookie } });
  return { status: res.statusCode, headers: res.headers, rawBody: res.rawPayload };
}

const body = (over: Record<string, unknown> = {}) => ({ subject: 'Website tidak bisa dibuka', message: 'Halo, website saya menampilkan error 502 sejak pagi.', ...over });
async function open(client: Client, over: Record<string, unknown> = {}) {
  const res = await client.post('/api/support/tickets', body(over));
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}

describe('departments', () => {
  it('a fresh install has default departments, visible to every user', async () => {
    const res = await t.as('customer').get('/api/support/departments');
    assert.equal(res.status, 200);
    assert.ok(res.body.items.length >= 4);
    assert.equal(res.body.items.filter((d: any) => d.is_default).length, 1);
    assert.equal((await t.anonymous.get('/api/support/departments')).status, 401);
  });

  it('only the super admin manages departments', async () => {
    assert.equal((await t.as('customer').get('/api/admin/support/departments')).status, 403);
    assert.equal((await t.as('admin').post('/api/admin/support/departments', { name: 'X Dept' })).status, 403);
    const list = await t.as('superAdmin').get('/api/admin/support/departments');
    assert.equal(list.status, 200);
    assert.ok('ticket_count' in list.body.items[0]);
  });

  it('creates, updates, validates and protects departments', async () => {
    const su = t.as('superAdmin');
    const c = await su.post('/api/admin/support/departments', { name: 'Migrasi Website', description: 'Bantuan pindah hosting', email: 'migrasi@krevia.example', sort_order: 9 });
    assert.equal(c.status, 201);
    assert.equal(c.body.email, 'migrasi@krevia.example');
    assert.equal((await su.post('/api/admin/support/departments', { name: 'migrasi website' })).status, 409);
    const bad = await su.post('/api/admin/support/departments', { name: 'M', email: 'bukan-email' });
    assert.equal(bad.status, 400);
    assert.ok(bad.body.error.fields.name && bad.body.error.fields.email);
    const u = await su.patch(`/api/admin/support/departments/${c.body.id}`, { description: 'Baru' });
    assert.equal(u.body.description, 'Baru');
    assert.equal(u.body.sort_order, 9, 'PATCH must not reset omitted fields');
    // becoming the default moves the flag
    const d = await su.patch(`/api/admin/support/departments/${c.body.id}`, { is_default: true });
    assert.equal(d.body.is_default, true);
    assert.equal(q.n('SELECT COUNT(*) FROM support_departments WHERE is_default = 1'), 1);
    await su.patch(`/api/admin/support/departments/${q.get('SELECT id FROM support_departments ORDER BY id LIMIT 1')!.id}`, { is_default: true });
    // delete: tickets must be moved first
    const tk = await open(t.as('customer'), { department_id: c.body.id });
    const del = await su.delete(`/api/admin/support/departments/${c.body.id}`);
    assert.equal(del.status, 409);
    const first = q.get('SELECT id FROM support_departments ORDER BY id LIMIT 1')!.id;
    const del2 = await su.delete(`/api/admin/support/departments/${c.body.id}?move_to=${first}`);
    assert.equal(del2.body.moved, 1);
    assert.equal((await su.get(`/api/support/tickets/${tk.id}`)).body.department.id, first);
    assert.equal((await su.get(`/api/admin/support/departments`)).body.items.find((x: any) => x.id === c.body.id), undefined);
  });

  it('an inactive department cannot receive tickets', async () => {
    const su = t.as('superAdmin');
    const d = await su.post('/api/admin/support/departments', { name: 'Arsip Lama', is_active: false });
    const res = await t.as('customer').post('/api/support/tickets', body({ department_id: d.body.id }));
    assert.equal(res.status, 400);
    assert.equal((await t.as('customer').get('/api/support/departments')).body.items.some((x: any) => x.id === d.body.id), false);
  });
});

describe('tickets: create, validation, limits', () => {
  it('customer opens a ticket on their own account (hosting route) and staff are notified', async () => {
    const res = await t.as('customer').post(`/api/accounts/${t.ids.account}/support/tickets`, body({ priority: 'high' }));
    assert.equal(res.status, 201);
    assert.equal(res.body.status, 'open');
    assert.equal(res.body.priority, 'high');
    assert.equal(res.body.account.id, t.ids.account);
    assert.match(res.body.number, /^KP-\d{6}$/);
    assert.equal(res.body.messages.length, 1);
    assert.equal(res.body.requester.id, t.ids.customer);
    assert.equal(res.body.events, undefined, 'activity log is staff only');
    // demo has no reseller -> every super admin is told, in-app and by email
    const n = q.get('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 1', t.ids.superAdmin)!;
    assert.match(n.title, /Tiket baru KP-/);
    assert.equal(n.link, `/admin/support/tickets/${res.body.id}`);
    assert.ok(q.n(`SELECT COUNT(*) FROM mail_outbox WHERE subject LIKE '%' || ? || '%'`, res.body.number) >= 1);
    assert.ok(q.get(`SELECT id FROM audit_log WHERE action = 'support.ticket.create' AND target = ?`, res.body.number));
    const list = await t.as('customer').get(`/api/accounts/${t.ids.account}/support/tickets`);
    assert.ok(list.body.items.some((x: any) => x.id === res.body.id));
  });

  it('validates the input with per-field messages', async () => {
    const c = t.as('customer');
    const r = await c.post('/api/support/tickets', { subject: 'ab', message: '   ', priority: 'mendesak', attachments: [1, 2, 3, 4, 5, 6] });
    assert.equal(r.status, 400);
    for (const f of ['subject', 'message', 'priority', 'attachments']) assert.ok(r.body.error.fields[f], `field ${f}`);
    assert.equal((await c.post('/api/support/tickets', body({ department_id: 99999 }))).status, 400);
    assert.equal((await c.post('/api/support/tickets', body({ attachments: [99999] }))).status, 400);
    assert.equal((await c.post('/api/support/tickets', body({ user_id: t.ids.customer2 }))).status, 403, 'customers cannot open on behalf of others');
  });

  it("a customer cannot use another customer's account (404), staff scope follows ownership", async () => {
    assert.equal((await t.as('customer').post(`/api/accounts/${t.ids.accountBeta}/support/tickets`, body())).status, 404);
    assert.equal((await t.as('customer').post('/api/support/tickets', body({ account_id: t.ids.accountBeta }))).status, 404);
    assert.equal((await t.as('customer').get(`/api/accounts/${t.ids.accountBeta}/support/tickets`)).status, 404);
    assert.equal((await t.as('admin2').get(`/api/accounts/${t.ids.accountBeta}/support/tickets`)).status, 404);
    assert.equal((await t.as('admin').get(`/api/accounts/${t.ids.accountBeta}/support/tickets`)).status, 200);
  });

  it('a suspended account cannot write through the hosting route (423) but can still reach support', async () => {
    assert.equal((await agus.post(`/api/accounts/${t.ids.accountEpsilon}/support/tickets`, body())).status, 423);
    assert.equal((await agus.get(`/api/accounts/${t.ids.accountEpsilon}/support/tickets`)).status, 200);
    const res = await agus.post('/api/support/tickets', body({ subject: 'Akun saya ditangguhkan', account_id: t.ids.accountEpsilon }));
    assert.equal(res.status, 201, 'suspended customers must be able to contact support');
  });

  it('respects the package feature switch', async () => {
    const pkg = q.get('SELECT p.id, p.disabled_features FROM packages p JOIN accounts a ON a.package_id = p.id WHERE a.id = ?', t.ids.accountGamma)!;
    q.run('UPDATE packages SET disabled_features = ? WHERE id = ?', '["support"]', pkg.id);
    try {
      assert.equal((await t.as('customer').post(`/api/accounts/${t.ids.accountGamma}/support/tickets`, body())).status, 403);
      assert.equal((await t.as('customer').post('/api/support/tickets', body({ account_id: t.ids.accountGamma }))).status, 403);
      assert.equal((await t.as('customer').post('/api/support/tickets', body())).status, 201, 'tickets without an account stay possible');
    } finally {
      q.run('UPDATE packages SET disabled_features = ? WHERE id = ?', pkg.disabled_features, pkg.id);
    }
  });

  it('limits the number of active tickets per user (admin setting)', async () => {
    const su = t.as('superAdmin');
    assert.equal((await t.as('customer').get('/api/admin/support/settings')).status, 403);
    const before = (await su.get('/api/admin/support/settings')).body;
    const toko = await t.login('toko', demoPw);
    await su.put('/api/admin/support/settings', { max_open_tickets: 2 });
    try {
      await open(toko);
      await open(toko);
      const r = await toko.post('/api/support/tickets', body());
      assert.equal(r.status, 403);
      assert.equal(r.body.error.code, 'limit_reached');
    } finally {
      await su.put('/api/admin/support/settings', before);
    }
    assert.equal((await su.put('/api/admin/support/settings', { reopen_days: -5 })).status, 400);
    assert.equal((await su.get('/api/admin/support/settings')).body.max_open_tickets, before.max_open_tickets);
  });

  it('staff can open a ticket on behalf of a customer in their scope', async () => {
    const r = await t.as('admin').post('/api/support/tickets', body({ user_id: t.ids.customer2, subject: 'Tindak lanjut migrasi' }));
    assert.equal(r.status, 201);
    assert.equal(r.body.status, 'answered');
    assert.equal(r.body.requester.id, t.ids.customer2);
    assert.equal(r.body.assignee.id, t.ids.admin);
    assert.equal((await t.as('customer2').get(`/api/support/tickets/${r.body.id}`)).status, 200);
    // out of scope: reseller2 cannot act for sari, nor can a reseller pick another reseller's account
    assert.equal((await t.as('admin2').post('/api/support/tickets', body({ user_id: t.ids.customer2 }))).status, 404);
    assert.equal((await t.as('admin').post('/api/support/tickets', body({ user_id: t.ids.customer2, account_id: t.ids.accountDelta }))).status, 400);
  });
});

describe('tickets: visibility and scoping', () => {
  it('customer sees only own tickets; reseller sees own customers; super admin sees all', async () => {
    const mine = await open(t.as('customer2'), { subject: 'Backup tidak berjalan', account_id: t.ids.accountBeta });
    const other = await open(t.as('customer'), { subject: 'Pertanyaan paket' });
    const demoList = (await t.as('customer').get('/api/support/tickets?perPage=200')).body;
    assert.ok(demoList.items.every((x: any) => x.requester.id === t.ids.customer));
    assert.ok(demoList.items.some((x: any) => x.id === other.id));
    assert.ok(!demoList.items.some((x: any) => x.id === mine.id));
    assert.equal((await t.as('customer').get(`/api/support/tickets/${mine.id}`)).status, 404);
    // the reseller of sari sees it, the other reseller does not
    assert.equal((await t.as('admin').get(`/api/support/tickets/${mine.id}`)).status, 200);
    assert.equal((await t.as('admin2').get(`/api/support/tickets/${mine.id}`)).status, 404);
    assert.ok(!(await t.as('admin').get('/api/support/tickets?perPage=200')).body.items.some((x: any) => x.id === other.id), 'reseller must not see non-customers');
    assert.equal((await t.as('superAdmin').get(`/api/support/tickets/${mine.id}`)).status, 200);
    assert.ok((await t.as('superAdmin').get('/api/support/tickets?perPage=200')).body.total >= 4);
    // reseller is notified (not the super admin) for his own customer
    const nBefore = q.n('SELECT COUNT(*) FROM notifications WHERE user_id = ? AND title LIKE ?', t.ids.superAdmin, `%${mine.number}%`);
    assert.equal(nBefore, 0);
    assert.equal(q.n('SELECT COUNT(*) FROM notifications WHERE user_id = ? AND title LIKE ?', t.ids.admin, `%${mine.number}%`), 1);
  });

  it('a reseller without support.manage only sees tickets he opened himself', async () => {
    const t2 = await open(agus, { subject: 'Tiket agus untuk reseller dua' });
    assert.equal((await t.as('admin2').get(`/api/support/tickets/${t2.id}`)).status, 200);
    const row = q.get('SELECT permissions FROM users WHERE id = ?', t.ids.admin2)!;
    const perms = JSON.parse(row.permissions).filter((p: string) => p !== 'support.manage');
    q.run('UPDATE users SET permissions = ? WHERE id = ?', JSON.stringify(perms), t.ids.admin2);
    try {
      assert.equal((await t.as('admin2').get(`/api/support/tickets/${t2.id}`)).status, 404);
      assert.equal((await t.as('admin2').get('/api/admin/support/canned-replies')).status, 403);
      assert.equal((await t.as('admin2').get('/api/admin/support/announcements')).status, 403);
      const own = await open(t.as('admin2'), { subject: 'Pertanyaan dari reseller' });
      assert.equal((await t.as('superAdmin').get(`/api/support/tickets/${own.id}`)).status, 200);
      assert.equal((await t.as('admin2').patch(`/api/support/tickets/${own.id}`, { priority: 'low' })).status, 403);
    } finally {
      q.run('UPDATE users SET permissions = ? WHERE id = ?', row.permissions, t.ids.admin2);
    }
  });

  it('filters, searches, sorts and paginates', async () => {
    const su = t.as('superAdmin');
    const a = await open(t.as('customer'), { subject: 'Cari-saya-unik-ZXQ', priority: 'urgent' });
    const r1 = await su.get('/api/support/tickets?search=ZXQ');
    assert.deepEqual(r1.body.items.map((x: any) => x.id), [a.id]);
    assert.equal((await su.get(`/api/support/tickets?search=${a.number}`)).body.items[0].id, a.id);
    assert.equal((await su.get('/api/support/tickets?search=100%25')).body.total, 0, 'LIKE wildcards are escaped');
    assert.ok((await su.get('/api/support/tickets?priority=urgent')).body.items.every((x: any) => x.priority === 'urgent'));
    assert.ok((await su.get('/api/support/tickets?status=awaiting')).body.items.every((x: any) => ['open', 'customer-reply'].includes(x.status)));
    assert.equal((await su.get('/api/support/tickets?status=aneh')).status, 400);
    assert.equal((await su.get('/api/support/tickets?priority=aneh')).status, 400);
    const p = await su.get('/api/support/tickets?perPage=2&page=2&sort=priority&order=desc');
    assert.equal(p.body.perPage, 2);
    assert.equal(p.body.page, 2);
    assert.ok(p.body.pages >= 2);
    assert.equal(p.body.counts.total, p.body.total);
    assert.equal((await su.get('/api/support/tickets?assignee=none')).status, 200);
  });

  it('summary counters are scoped', async () => {
    const su = (await t.as('superAdmin').get('/api/support/summary')).body;
    const cu = (await t.as('customer').get('/api/support/summary')).body;
    assert.ok(su.total > cu.total);
    assert.ok('unassigned' in su && 'satisfaction' in su);
    assert.ok(!('unassigned' in cu));
    assert.equal(cu.total, q.n('SELECT COUNT(*) FROM support_tickets WHERE user_id = ?', t.ids.customer));
  });
});

describe('tickets: replies, notes, status machine', () => {
  it('staff reply answers the ticket, assigns the replier and notifies the customer', async () => {
    const tk = await open(t.as('customer'), { subject: 'Error 500 di WordPress' });
    const r = await t.as('superAdmin').post(`/api/support/tickets/${tk.id}/replies`, { message: 'Kami sudah memperbaiki permission folder wp-content.' });
    assert.equal(r.status, 201);
    assert.equal(r.body.status, 'answered');
    assert.equal(r.body.assignee.id, t.ids.superAdmin);
    assert.equal(r.body.reply_count, 1);
    assert.equal(r.body.last_reply_by, 'staff');
    assert.equal(r.body.messages[1].author_role, 'staff');
    const n = q.get('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 1', t.ids.customer)!;
    assert.match(n.title, /Balasan baru/);
    assert.match(n.link, new RegExp(`^/hosting/[0-9]+/support/tickets/${tk.id}$`));
    assert.ok(q.get(`SELECT id FROM mail_outbox WHERE to_address = ? AND subject LIKE ?`, q.get('SELECT email FROM users WHERE id = ?', t.ids.customer)!.email, `%${tk.number}%`));
    // customer answers -> customer-reply, super admin (assignee) is told
    const c = await t.as('customer').post(`/api/support/tickets/${tk.id}/replies`, { message: 'Sudah normal, terima kasih!' });
    assert.equal(c.body.status, 'customer-reply');
    assert.equal(c.body.messages[2].author_role, 'customer');
    assert.equal(c.body.can.rate, false);
  });

  it('internal notes are invisible to customers and never change the status', async () => {
    const tk = await open(t.as('customer'), { subject: 'Catatan internal' });
    const note = await t.as('superAdmin').post(`/api/support/tickets/${tk.id}/replies`, { message: 'Pelanggan ini sering salah konfigurasi DNS.', internal: true });
    assert.equal(note.status, 201);
    assert.equal(note.body.status, 'open');
    assert.equal(note.body.reply_count, 0);
    assert.equal(note.body.messages.at(-1).internal, true);
    const asCustomer = await t.as('customer').get(`/api/support/tickets/${tk.id}`);
    assert.equal(asCustomer.body.messages.length, 1);
    assert.equal(q.n(`SELECT COUNT(*) FROM notifications WHERE user_id = ? AND link LIKE ? AND title LIKE 'Balasan%'`, t.ids.customer, `/hosting/%/support/tickets/${tk.id}`), 0);
    assert.equal((await t.as('customer').post(`/api/support/tickets/${tk.id}/replies`, { message: 'tes', internal: true })).status, 403);
    assert.equal((await t.as('customer').post(`/api/support/tickets/${tk.id}/replies`, { message: 'tes', status: 'on-hold' })).status, 403);
    assert.equal((await t.as('customer').post(`/api/support/tickets/${tk.id}/replies`, { message: '' })).status, 400);
    assert.equal((await t.as('customer2').post(`/api/support/tickets/${tk.id}/replies`, { message: 'intip' })).status, 404);
  });

  it('staff can reply and put the ticket on hold or close it in one step', async () => {
    const tk = await open(t.as('customer'), { subject: 'Menunggu vendor' });
    const hold = await t.as('superAdmin').post(`/api/support/tickets/${tk.id}/replies`, { message: 'Kami menunggu konfirmasi dari data center.', status: 'on-hold' });
    assert.equal(hold.body.status, 'on-hold');
    const closed = await t.as('superAdmin').post(`/api/support/tickets/${tk.id}/replies`, { message: 'Masalah selesai.', status: 'closed' });
    assert.equal(closed.body.status, 'closed');
    assert.ok(closed.body.closed_at);
    assert.ok(closed.body.events.some((e: any) => e.type === 'status' && e.detail.to === 'closed'));
  });

  it('staff edit priority, department, assignee and status; customers and foreign resellers cannot', async () => {
    const tk = await open(t.as('customer2'), { subject: 'Ubah pengaturan tiket' });
    const dept = q.get('SELECT id FROM support_departments WHERE name LIKE ?', '%Tagihan%')!.id;
    const r = await t.as('admin').patch(`/api/support/tickets/${tk.id}`, { priority: 'urgent', department_id: dept, assignee_id: t.ids.admin, status: 'on-hold' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.priority, 'urgent');
    assert.equal(r.body.department.id, dept);
    assert.equal(r.body.assignee.id, t.ids.admin);
    assert.equal(r.body.status, 'on-hold');
    for (const type of ['priority', 'department', 'assign', 'status']) assert.ok(r.body.events.some((e: any) => e.type === type), type);
    assert.equal((await t.as('admin').patch(`/api/support/tickets/${tk.id}`, { assignee_id: t.ids.admin2 })).status, 400);
    assert.equal((await t.as('admin').patch(`/api/support/tickets/${tk.id}`, { assignee_id: t.ids.customer })).status, 400);
    assert.equal((await t.as('admin').patch(`/api/support/tickets/${tk.id}`, { department_id: 99999 })).status, 400);
    assert.equal((await t.as('customer2').patch(`/api/support/tickets/${tk.id}`, { priority: 'low' })).status, 403);
    assert.equal((await t.as('admin2').patch(`/api/support/tickets/${tk.id}`, { priority: 'low' })).status, 404);
    // super admin can hand it to the reseller; unassign works too
    assert.equal((await t.as('superAdmin').patch(`/api/support/tickets/${tk.id}`, { assignee_id: t.ids.superAdmin })).body.assignee.id, t.ids.superAdmin);
    assert.equal((await t.as('superAdmin').patch(`/api/support/tickets/${tk.id}`, { assignee_id: null })).body.assignee, null);
    const staff = await t.as('superAdmin').get('/api/support/staff');
    assert.ok(staff.body.items.some((s: any) => s.id === t.ids.superAdmin));
    assert.deepEqual((await t.as('admin').get('/api/support/staff')).body.items.map((s: any) => s.id), [t.ids.admin]);
    assert.equal((await t.as('customer').get('/api/support/staff')).status, 403);
  });

  it('close, reopen, reopen window and rating', async () => {
    const c = t.as('customer');
    const tk = await open(c, { subject: 'Siklus hidup tiket' });
    assert.equal((await c.post(`/api/support/tickets/${tk.id}/rating`, { rating: 5 })).status, 409, 'cannot rate an unanswered ticket');
    await t.as('superAdmin').post(`/api/support/tickets/${tk.id}/replies`, { message: 'Sudah kami tangani.' });
    assert.equal((await c.post(`/api/support/tickets/${tk.id}/rating`, { rating: 9 })).status, 400);
    assert.equal((await t.as('superAdmin').post(`/api/support/tickets/${tk.id}/rating`, { rating: 5 })).status, 403);
    const rated = await c.post(`/api/support/tickets/${tk.id}/rating`, { rating: 2, comment: 'Agak lama' });
    assert.equal(rated.body.rating, 2);
    assert.equal(q.n(`SELECT COUNT(*) FROM notifications WHERE user_id = ? AND title LIKE 'Penilaian rendah%'`, t.ids.superAdmin) >= 1, true);
    const closed = await c.post(`/api/support/tickets/${tk.id}/close`);
    assert.equal(closed.body.status, 'closed');
    assert.equal((await c.post(`/api/support/tickets/${tk.id}/close`)).status, 409);
    const reopened = await c.post(`/api/support/tickets/${tk.id}/reopen`);
    assert.equal(reopened.body.status, 'customer-reply');
    assert.equal((await c.post(`/api/support/tickets/${tk.id}/reopen`)).status, 409);
    // after the window the customer needs a new ticket, staff still can answer
    await c.post(`/api/support/tickets/${tk.id}/close`);
    q.run(`UPDATE support_tickets SET closed_at = datetime('now', '-30 days') WHERE id = ?`, tk.id);
    assert.equal((await c.post(`/api/support/tickets/${tk.id}/replies`, { message: 'Masih ada masalah' })).status, 409);
    assert.equal((await c.post(`/api/support/tickets/${tk.id}/reopen`)).status, 409);
    assert.equal((await c.get(`/api/support/tickets/${tk.id}`)).body.can.reply, false);
    assert.equal((await t.as('superAdmin').post(`/api/support/tickets/${tk.id}/replies`, { message: 'Kami buka kembali.' })).body.status, 'answered');
  });

  it('a reseller escalates a customer ticket to the administrator', async () => {
    const tk = await open(t.as('customer2'), { subject: 'Perlu bantuan admin' });
    assert.equal((await t.as('customer2').post(`/api/support/tickets/${tk.id}/escalate`)).status, 403);
    assert.equal((await t.as('superAdmin').post(`/api/support/tickets/${tk.id}/escalate`)).status, 403);
    const r = await t.as('admin').post(`/api/support/tickets/${tk.id}/escalate`, { note: 'Butuh akses root untuk memeriksa konfigurasi.' });
    assert.equal(r.status, 200);
    assert.equal(r.body.escalated, true);
    assert.equal(r.body.can.escalate, false);
    assert.equal((await t.as('admin').post(`/api/support/tickets/${tk.id}/escalate`)).status, 409);
    assert.equal(q.n(`SELECT COUNT(*) FROM notifications WHERE user_id = ? AND title LIKE ?`, t.ids.superAdmin, `%${tk.number}%dieskalasi%`), 1);
    assert.ok((await t.as('superAdmin').get('/api/support/tickets?escalated=1')).body.items.some((x: any) => x.id === tk.id));
    assert.equal((await t.as('customer2').get(`/api/support/tickets/${tk.id}`)).body.messages.length, 1, 'escalation note is internal');
  });

  it('auto-closes answered tickets without a customer reply', async () => {
    const tk = await open(t.as('customer'), { subject: 'Tutup otomatis' });
    await t.as('superAdmin').post(`/api/support/tickets/${tk.id}/replies`, { message: 'Silakan dicek kembali.' });
    assert.equal(ticketsMod.autoCloseTickets(), 0);
    q.run(`UPDATE support_tickets SET last_reply_at = datetime('now', '-10 days') WHERE id = ?`, tk.id);
    assert.ok(ticketsMod.autoCloseTickets() >= 1);
    const d = (await t.as('customer').get(`/api/support/tickets/${tk.id}`)).body;
    assert.equal(d.status, 'closed');
    assert.equal(d.messages.at(-1).author_role, 'system');
    await t.as('superAdmin').put('/api/admin/support/settings', { auto_close_days: 0 });
    q.run(`UPDATE support_tickets SET status = 'answered', last_reply_by = 'staff' WHERE id = ?`, tk.id);
    assert.equal(ticketsMod.autoCloseTickets(), 0, '0 disables auto-close');
    await t.as('superAdmin').put('/api/admin/support/settings', { auto_close_days: 7 });
  });

  it('only the super admin deletes tickets, files included', async () => {
    const tk = await open(t.as('customer'), { subject: 'Akan dihapus' });
    assert.equal((await t.as('customer').delete(`/api/support/tickets/${tk.id}`)).status, 403);
    assert.equal((await t.as('admin').delete(`/api/support/tickets/${tk.id}`)).status, 403);
    assert.equal((await t.as('superAdmin').delete(`/api/support/tickets/${tk.id}`)).body.ok, true);
    assert.equal((await t.as('superAdmin').get(`/api/support/tickets/${tk.id}`)).status, 404);
    assert.ok(q.get(`SELECT id FROM audit_log WHERE action = 'support.ticket.delete' AND target = ?`, tk.number));
  });
});

describe('attachments', () => {
  it('uploads, attaches to a ticket, and downloads through the authorised route only', async () => {
    const c = t.as('customer');
    const up = await upload(c, 'tangkapan layar.png', PNG);
    assert.equal(up.status, 201, JSON.stringify(up.body));
    assert.equal(up.body.size, PNG.length);
    assert.equal(up.body.mime, 'image/png');
    // stored privately, under random name, not web-served
    const row = q.get('SELECT * FROM support_attachments WHERE id = ?', up.body.id)!;
    assert.ok(existsSync(path.join(attachMod.ATTACH_DIR, row.stored_name)));
    assert.ok(!row.stored_name.includes('.'));
    assert.ok(attachMod.ATTACH_DIR.startsWith(t.dataDir));
    // sim-mode artifact: the virus scan was recorded as a system command
    const cmd = q.get(`SELECT * FROM system_commands WHERE command = 'clamdscan' ORDER BY id DESC LIMIT 1`)!;
    assert.equal(cmd.simulated, 1);
    assert.ok(cmd.args.includes(row.stored_name));
    // unsent upload: only the uploader can fetch it
    assert.equal((await download(c, up.body.id)).status, 200);
    assert.equal((await download(t.as('superAdmin'), up.body.id)).status, 404);
    const tk = await open(c, { subject: 'Ada lampiran', attachments: [up.body.id] });
    assert.equal(tk.messages[0].attachments[0].filename, 'tangkapan layar.png');
    assert.equal((await c.post('/api/support/tickets', body({ attachments: [up.body.id] }))).status, 400, 'an attachment can only be used once');
    for (const client of [c, t.as('superAdmin')]) {
      const d = await download(client, up.body.id);
      assert.equal(d.status, 200);
      assert.equal(d.headers['content-type'], 'application/octet-stream');
      assert.match(String(d.headers['content-disposition']), /^attachment; filename="tangkapan layar.png"/);
      assert.equal(d.headers['x-content-type-options'], 'nosniff');
      assert.equal(Buffer.compare(d.rawBody, PNG), 0);
    }
    const inline = await download(c, up.body.id, '?inline=1');
    assert.equal(inline.headers['content-type'], 'image/png');
    assert.match(String(inline.headers['content-disposition']), /^inline/);
    assert.equal((await download(t.as('customer2'), up.body.id)).status, 404);
    assert.equal((await download(t.as('admin'), up.body.id)).status, 404, 'reseller of other customers');
    assert.equal((await download(t.anonymous, up.body.id)).status, 401);
    assert.equal((await download(c, 99999)).status, 404);
  });

  it('rejects dangerous, mismatching, empty and oversized files', async () => {
    const c = t.as('customer');
    for (const name of ['shell.php', 'x.html', 'x.svg', 'run.exe', 'noext', '.htaccess', 'a.png.sh']) {
      assert.equal((await upload(c, name, Buffer.from('<?php echo 1;'))).status, 400, name);
    }
    assert.equal((await upload(c, 'palsu.png', Buffer.from('ini bukan gambar'))).status, 400);
    assert.equal((await upload(c, 'palsu.pdf', Buffer.from('MZ-binary'))).status, 400);
    assert.equal((await upload(c, 'binary.txt', Buffer.from([0x61, 0x00, 0x62]))).status, 400);
    assert.equal((await upload(c, 'kosong.txt', Buffer.alloc(0))).status, 400);
    const big = await upload(c, 'besar.zip', Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(attachMod.MAX_ATTACHMENT_BYTES + 10)]));
    assert.equal(big.status, 400);
    assert.match(big.body.error.message, /10 MB/);
    const before = readdirSync(attachMod.ATTACH_DIR).length;
    await upload(c, 'palsu.png', Buffer.from('ini bukan gambar'));
    assert.equal(readdirSync(attachMod.ATTACH_DIR).length, before, 'rejected uploads leave no files behind');
    const ok = await upload(c, 'catatan.txt', Buffer.from('Halo dunia\n'));
    assert.equal(ok.status, 201);
    assert.equal((await upload(c, 'LAPORAN.PDF', Buffer.from('%PDF-1.4\n1 0 obj\n'))).status, 201, 'extension is case-insensitive');
    const rules = await c.get('/api/support/attachment-rules');
    assert.equal(rules.body.max_bytes, 10 * 1024 * 1024);
    assert.ok(rules.body.extensions.includes('png') && !rules.body.extensions.includes('php'));
  });

  it('a multipart request without a file or a non-multipart request fails cleanly', async () => {
    assert.equal((await t.as('customer').post('/api/support/attachments', {})).status, 400);
  });

  it('internal-note attachments are hidden from the customer; staff attachments are visible', async () => {
    const tk = await open(t.as('customer'), { subject: 'Lampiran staf' });
    const f1 = await upload(t.as('superAdmin'), 'log-internal.log', Buffer.from('error line\n'));
    const f2 = await upload(t.as('superAdmin'), 'panduan.pdf', Buffer.from('%PDF-1.7\n'));
    await t.as('superAdmin').post(`/api/support/tickets/${tk.id}/replies`, { message: 'Catatan', internal: true, attachments: [f1.body.id] });
    await t.as('superAdmin').post(`/api/support/tickets/${tk.id}/replies`, { message: 'Panduan terlampir', attachments: [f2.body.id] });
    assert.equal((await download(t.as('customer'), f1.body.id)).status, 404);
    assert.equal((await download(t.as('customer'), f2.body.id)).status, 200);
    const view = (await t.as('customer').get(`/api/support/tickets/${tk.id}`)).body;
    assert.deepEqual(view.messages.flatMap((m: any) => m.attachments.map((a: any) => a.filename)), ['panduan.pdf']);
    // other people's uploads cannot be claimed
    const mine = await upload(t.as('customer'), 'milik-saya.txt', Buffer.from('x'));
    assert.equal((await t.as('superAdmin').post(`/api/support/tickets/${tk.id}/replies`, { message: 'curi', attachments: [mine.body.id] })).status, 400);
    // delete an unsent upload
    assert.equal((await t.as('customer').delete(`/api/support/attachments/${mine.body.id}`)).body.ok, true);
    assert.equal((await t.as('customer').delete(`/api/support/attachments/${mine.body.id}`)).status, 404);
    assert.equal((await t.as('customer').delete(`/api/support/attachments/${f2.body.id}`)).status, 404, 'sent attachments cannot be removed by deleting the upload');
  });

  it('cleans up stale uploads and removes files with the ticket and the user', async () => {
    const c = t.as('customer');
    const stale = await upload(c, 'lama.txt', Buffer.from('lama'));
    const staleRow = q.get('SELECT * FROM support_attachments WHERE id = ?', stale.body.id)!;
    q.run(`UPDATE support_attachments SET created_at = datetime('now', '-3 days') WHERE id = ?`, stale.body.id);
    assert.ok(attachMod.cleanupOrphans(24) >= 1);
    assert.equal(existsSync(path.join(attachMod.ATTACH_DIR, staleRow.stored_name)), false);
    // ticket deletion removes the files
    const f = await upload(c, 'sementara.txt', Buffer.from('sementara'));
    const tk = await open(c, { subject: 'Dengan lampiran sementara', attachments: [f.body.id] });
    const stored = q.get('SELECT stored_name FROM support_attachments WHERE id = ?', f.body.id)!.stored_name;
    assert.equal((await t.as('superAdmin').delete(`/api/support/tickets/${tk.id}`)).status, 200);
    assert.equal(existsSync(path.join(attachMod.ATTACH_DIR, stored)), false);
    // user.deleting hook removes the files of that user's tickets
    const g = await upload(t.as('customer2'), 'dewi.txt', Buffer.from('dewi'));
    await open(t.as('customer2'), { subject: 'Akan hilang bersama pengguna', attachments: [g.body.id] });
    const gStored = q.get('SELECT stored_name FROM support_attachments WHERE id = ?', g.body.id)!.stored_name;
    const mod = (await import('../src/modules/support/index.ts')).default;
    const user = q.get('SELECT * FROM users WHERE id = ?', t.ids.customer2)!;
    await mod.hooks!['user.deleting']!({ user: user as any });
    assert.equal(existsSync(path.join(attachMod.ATTACH_DIR, gStored)), false);
  });

  it('flood protection: too many unsent uploads', async () => {
    const toko = await t.login('toko', demoPw);
    for (let i = 0; i < 20; i++) assert.equal((await upload(toko, `f${i}.txt`, Buffer.from('x'))).status, 201);
    assert.equal((await upload(toko, 'f21.txt', Buffer.from('x'))).status, 429);
    attachMod.cleanupOrphans(0);
  });
});

describe('announcements', () => {
  it('filters by audience, schedule and publication; pinned first; dismissible', async () => {
    const su = t.as('superAdmin');
    const mk = async (b: Record<string, unknown>) => {
      const r = await su.post('/api/admin/support/announcements', { body: 'Isi **pengumuman**', ...b });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return r.body;
    };
    const all = await mk({ title: 'Untuk semua', audience: 'all' });
    const cust = await mk({ title: 'Untuk pelanggan', audience: 'customers' });
    const adm = await mk({ title: 'Untuk admin', audience: 'admins' });
    const pinned = await mk({ title: 'Penting tersemat', audience: 'all', pinned: true, level: 'danger' });
    const draft = await mk({ title: 'Draf', is_published: false });
    const future = await mk({ title: 'Nanti', starts_at: '2099-01-01T00:00:00Z' });
    const expired = await mk({ title: 'Kedaluwarsa', ends_at: '2020-01-01' });
    assert.equal(draft.status, 'draft');
    assert.equal(future.status, 'scheduled');
    assert.equal(expired.status, 'expired');
    const titles = async (c: Client) => (await c.get('/api/announcements')).body.items.map((x: any) => x.title);
    const cu = await titles(t.as('customer'));
    assert.ok(cu.includes('Untuk semua') && cu.includes('Untuk pelanggan'));
    for (const hidden of ['Untuk admin', 'Draf', 'Nanti', 'Kedaluwarsa']) assert.ok(!cu.includes(hidden), hidden);
    assert.equal(cu[0], 'Penting tersemat');
    const ad = await titles(t.as('admin'));
    assert.ok(ad.includes('Untuk admin') && ad.includes('Untuk semua') && !ad.includes('Untuk pelanggan'));
    assert.ok((await titles(su)).includes('Untuk admin'));
    assert.equal((await t.anonymous.get('/api/announcements')).status, 401);
    // dismiss hides it for that user only (pinned stay but are flagged)
    assert.equal((await t.as('customer').post(`/api/announcements/${all.id}/dismiss`)).body.ok, true);
    assert.ok(!(await titles(t.as('customer'))).includes('Untuk semua'));
    assert.ok((await titles(t.as('customer2'))).includes('Untuk semua'));
    assert.ok((await t.as('customer').get('/api/announcements?include_dismissed=1')).body.items.some((x: any) => x.id === all.id && x.dismissed));
    await t.as('customer').post(`/api/announcements/${pinned.id}/dismiss`);
    assert.equal((await t.as('customer').get('/api/announcements')).body.items.find((x: any) => x.id === pinned.id).dismissed, true);
    assert.equal((await t.as('customer').post(`/api/announcements/${adm.id}/dismiss`)).status, 404, 'cannot dismiss what you cannot see');
    // body is stored raw (markdown) for the web to escape/render
    assert.equal((await t.as('customer').get('/api/announcements')).body.items.find((x: any) => x.id === cust.id).body, 'Isi **pengumuman**');
  });

  it("a reseller announces to his own customers only; others never see it", async () => {
    const r = await t.as('admin').post('/api/admin/support/announcements', { title: 'Promo pelanggan setia', body: 'Diskon 20%', audience: 'reseller_customers', pinned: true, notify: true });
    assert.equal(r.status, 201);
    assert.equal(r.body.reseller.id, t.ids.admin);
    const sees = async (c: Client) => (await c.get('/api/announcements')).body.items.some((x: any) => x.id === r.body.id);
    assert.equal(await sees(t.as('customer2')), true);
    assert.equal(await sees(t.as('customer')), false);
    assert.equal(await sees(agus), false);
    assert.equal(await sees(t.as('admin2')), false);
    assert.equal(q.n(`SELECT COUNT(*) FROM notifications WHERE user_id = ? AND title = 'Promo pelanggan setia'`, t.ids.customer2), 1);
    assert.equal(q.n(`SELECT COUNT(*) FROM notifications WHERE user_id = ? AND title = 'Promo pelanggan setia'`, t.ids.customer), 0);
    // a reseller cannot target administrators, and sees/edits only his own
    assert.equal((await t.as('admin').post('/api/admin/support/announcements', { title: 'Untuk admin saja', body: 'x', audience: 'admins' })).status, 403);
    const own = (await t.as('admin').get('/api/admin/support/announcements')).body;
    assert.ok(own.items.every((x: any) => x.author.id === t.ids.admin));
    assert.equal((await t.as('admin2').patch(`/api/admin/support/announcements/${r.body.id}`, { title: 'dibajak' })).status, 404);
    assert.equal((await t.as('admin2').delete(`/api/admin/support/announcements/${r.body.id}`)).status, 404);
    assert.equal((await t.as('customer').get('/api/admin/support/announcements')).status, 403);
    assert.equal((await t.as('customer').post('/api/admin/support/announcements', { title: 'abc', body: 'x' })).status, 403);
  });

  it('super admin targets a reseller, validates dates, edits and deletes', async () => {
    const su = t.as('superAdmin');
    assert.equal((await su.post('/api/admin/support/announcements', { title: 'Tanpa reseller', body: 'x', audience: 'reseller_customers' })).status, 400);
    assert.equal((await su.post('/api/admin/support/announcements', { title: 'Reseller salah', body: 'x', audience: 'reseller_customers', reseller_id: t.ids.customer })).status, 400);
    assert.equal((await su.post('/api/admin/support/announcements', { title: 'Tanggal terbalik', body: 'x', starts_at: '2030-02-01', ends_at: '2030-01-01' })).status, 400);
    assert.equal((await su.post('/api/admin/support/announcements', { title: 'Tanggal rusak', body: 'x', starts_at: 'besok' })).status, 400);
    const bad = await su.post('/api/admin/support/announcements', { title: 'ab', body: '', level: 'merah' });
    assert.equal(bad.status, 400);
    assert.ok(bad.body.error.fields.title && bad.body.error.fields.body && bad.body.error.fields.level);
    const r = await su.post('/api/admin/support/announcements', { title: 'Khusus pelanggan reseller', body: 'x', audience: 'reseller_customers', reseller_id: t.ids.admin2 });
    assert.equal(r.status, 201);
    assert.equal((await agus.get('/api/announcements')).body.items.some((x: any) => x.id === r.body.id), true);
    const u = await su.patch(`/api/admin/support/announcements/${r.body.id}`, { title: 'Judul baru', pinned: true });
    assert.equal(u.body.title, 'Judul baru');
    assert.equal(u.body.audience, 'reseller_customers', 'PATCH keeps omitted fields');
    assert.equal(u.body.pinned, true);
    const list = await su.get('/api/admin/support/announcements?status=active&search=baru');
    assert.deepEqual(list.body.items.map((x: any) => x.id), [r.body.id]);
    assert.equal((await su.delete(`/api/admin/support/announcements/${r.body.id}`)).body.ok, true);
    assert.equal((await su.get(`/api/admin/support/announcements/${r.body.id}`)).status, 404);
    assert.ok(q.get(`SELECT id FROM audit_log WHERE action = 'support.announcement.delete'`));
  });
});

describe('knowledge base', () => {
  let catId = 0;
  let artId = 0;
  it('only the super admin manages categories and articles', async () => {
    for (const c of ['customer', 'admin'] as const) {
      assert.equal((await t.as(c).post('/api/admin/support/kb/categories', { name: 'Hack' })).status, 403);
      assert.equal((await t.as(c).post('/api/admin/support/kb/articles', { title: 'Hack', body: 'x' })).status, 403);
      assert.equal((await t.as(c).get('/api/admin/support/kb/articles')).status, 403);
    }
    const su = t.as('superAdmin');
    const c = await su.post('/api/admin/support/kb/categories', { name: 'Panduan Email', description: 'Semua tentang email', sort_order: 1 });
    assert.equal(c.status, 201);
    assert.equal(c.body.slug, 'panduan-email');
    catId = c.body.id;
    assert.equal((await su.post('/api/admin/support/kb/categories', { name: 'Panduan Email' })).body.slug, 'panduan-email-2');
    assert.equal((await su.post('/api/admin/support/kb/categories', { name: 'Lain', slug: 'panduan-email' })).status, 409);
    assert.equal((await su.post('/api/admin/support/kb/categories', { name: 'x' })).status, 400);
    const a = await su.post('/api/admin/support/kb/articles', {
      title: 'Cara mengatur email di ponsel', category_id: catId, summary: 'Pasang akun email di Android dan iPhone.', tags: ['Email', 'IMAP', 'email'],
      body: '# Langkah\n1. Buka aplikasi email\n2. Masukkan <script>alert(1)</script> server IMAP',
    });
    assert.equal(a.status, 201, JSON.stringify(a.body));
    artId = a.body.id;
    assert.equal(a.body.slug, 'cara-mengatur-email-di-ponsel');
    assert.deepEqual(a.body.tags, ['email', 'imap']);
    assert.match(a.body.body, /<script>/, 'markdown is stored raw; the web escapes it');
    assert.equal((await su.post('/api/admin/support/kb/articles', { title: 'Cara mengatur email di ponsel', body: 'dup' })).body.slug, 'cara-mengatur-email-di-ponsel-2');
    assert.equal((await su.post('/api/admin/support/kb/articles', { title: 'Bad cat', body: 'x', category_id: 99999 })).status, 400);
    assert.equal((await su.post('/api/admin/support/kb/articles', { title: 'Slug dobel', body: 'x', slug: 'cara-mengatur-email-di-ponsel' })).status, 409);
    assert.equal((await su.post('/api/admin/support/kb/articles', { title: 'Slug angka', body: 'x', slug: '123' })).status, 400);
  });

  it('readers get published articles only, with search, views and feedback', async () => {
    const su = t.as('superAdmin');
    const c = t.as('customer');
    const draft = await su.post('/api/admin/support/kb/articles', { title: 'Draf rahasia', body: 'belum terbit', is_published: false, category_id: catId });
    assert.equal(draft.body.is_published, false);
    assert.equal((await c.get(`/api/kb/articles/${draft.body.slug}`)).status, 404);
    assert.equal((await c.get(`/api/kb/articles/${draft.body.id}`)).status, 404);
    assert.equal((await su.get(`/api/kb/articles/${draft.body.id}`)).status, 404, 'drafts are only reachable through the admin route');
    assert.equal((await su.get(`/api/admin/support/kb/articles/${draft.body.id}`)).status, 200);
    const home = (await c.get('/api/kb')).body;
    assert.equal(home.categories.find((x: any) => x.id === catId).article_count, 1, 'drafts are not counted');
    // search: all terms, title ranks first, wildcard-safe
    const s = await c.get('/api/kb/articles?search=email ponsel');
    assert.ok(s.body.items.some((x: any) => x.id === artId));
    assert.ok(!s.body.items.some((x: any) => x.title === 'Draf rahasia'));
    assert.equal(s.body.items[0].body, undefined, 'list items carry no body');
    assert.equal((await c.get('/api/kb/articles?search=100%25')).body.total, 0);
    assert.equal((await c.get(`/api/kb/articles?category=panduan-email`)).body.total, 1);
    assert.equal((await c.get(`/api/kb/articles?category=${catId}&tag=imap`)).body.total, 1);
    // reading counts a view; feedback is one vote per user and can change
    const a1 = await c.get(`/api/kb/articles/${artId}`);
    const a2 = await c.get('/api/kb/articles/cara-mengatur-email-di-ponsel');
    assert.equal(a2.body.views, a1.body.views + 1);
    assert.equal(a2.body.my_vote, null);
    assert.equal((await c.post(`/api/kb/articles/${artId}/feedback`, { helpful: true })).body.helpful_yes, 1);
    assert.equal((await c.post(`/api/kb/articles/${artId}/feedback`, { helpful: true })).body.helpful_yes, 1, 'no double voting');
    await t.as('customer2').post(`/api/kb/articles/${artId}/feedback`, { helpful: false });
    const flip = await c.post(`/api/kb/articles/${artId}/feedback`, { helpful: false });
    assert.deepEqual([flip.body.helpful_yes, flip.body.helpful_no], [0, 2]);
    assert.equal((await c.post(`/api/kb/articles/${artId}/feedback`, { helpful: 'mungkin' })).status, 400);
    assert.equal((await c.post(`/api/kb/articles/${draft.body.id}/feedback`, { helpful: true })).status, 404);
    assert.equal((await t.anonymous.get('/api/kb')).status, 401);
    // updates keep omitted fields and can publish a draft
    const pub = await su.patch(`/api/admin/support/kb/articles/${draft.body.id}`, { is_published: true });
    assert.equal(pub.body.title, 'Draf rahasia');
    assert.ok(pub.body.published_at);
    assert.equal((await c.get(`/api/kb/articles/${draft.body.id}`)).status, 200);
  });

  it('deleting a category needs a destination for its articles', async () => {
    const su = t.as('superAdmin');
    const other = await su.post('/api/admin/support/kb/categories', { name: 'Arsip' });
    assert.equal((await su.delete(`/api/admin/support/kb/categories/${catId}`)).status, 409);
    const moved = await su.delete(`/api/admin/support/kb/categories/${catId}?move_to=${other.body.id}`);
    assert.equal(moved.body.moved, 2);
    assert.equal((await su.get(`/api/admin/support/kb/articles/${artId}`)).body.category.id, other.body.id);
    assert.equal((await su.delete(`/api/admin/support/kb/articles/${artId}`)).body.ok, true);
    assert.equal((await su.get(`/api/admin/support/kb/articles/${artId}`)).status, 404);
  });
});

describe('canned replies and search', () => {
  it('staff keep canned replies; resellers cannot touch shared ones; customers have no access', async () => {
    const su = t.as('superAdmin');
    const shared = await su.post('/api/admin/support/canned-replies', { title: 'Salam pembuka', body: 'Halo, terima kasih telah menghubungi kami.', shared: true });
    assert.equal(shared.status, 201);
    assert.equal(shared.body.shared, true);
    const own = await t.as('admin').post('/api/admin/support/canned-replies', { title: 'Reset sandi', body: 'Silakan buka menu Profil.' });
    assert.equal(own.status, 201);
    assert.equal(own.body.mine, true);
    assert.equal((await t.as('admin').post('/api/admin/support/canned-replies', { title: 'Bersama', body: 'x', shared: true })).status, 403);
    assert.equal((await t.as('admin').post('/api/admin/support/canned-replies', { title: 'x', body: '' })).status, 400);
    const adminList = (await t.as('admin').get('/api/admin/support/canned-replies')).body.items;
    assert.deepEqual(adminList.map((x: any) => x.title).sort(), ['Reset sandi', 'Salam pembuka']);
    assert.ok(!(await su.get('/api/admin/support/canned-replies')).body.items.some((x: any) => x.title === 'Reset sandi'), 'personal replies stay personal');
    assert.equal((await t.as('admin').patch(`/api/admin/support/canned-replies/${shared.body.id}`, { title: 'diubah' })).status, 403);
    assert.equal((await t.as('admin').delete(`/api/admin/support/canned-replies/${shared.body.id}`)).status, 403);
    assert.equal((await t.as('admin2').patch(`/api/admin/support/canned-replies/${own.body.id}`, { title: 'curi' })).status, 404);
    assert.equal((await t.as('admin').patch(`/api/admin/support/canned-replies/${own.body.id}`, { body: 'Baru' })).body.body, 'Baru');
    assert.equal((await t.as('admin').delete(`/api/admin/support/canned-replies/${own.body.id}`)).body.ok, true);
    assert.equal((await t.as('customer').get('/api/admin/support/canned-replies')).status, 403);
  });

  it('global search returns only tickets the user may see', async () => {
    const tk = await open(t.as('customer'), { subject: 'Kata-kunci-langka-QWV' });
    const own = await t.as('customer').get('/api/search?q=langka-QWV');
    assert.ok(own.body.items.some((i: any) => i.type === 'ticket' && new RegExp(`^/hosting/[0-9]+/support/tickets/${tk.id}$`).test(i.url)));
    assert.ok((await t.as('superAdmin').get('/api/search?q=langka-QWV')).body.items.some((i: any) => i.url === `/admin/support/tickets/${tk.id}`));
    assert.ok(!(await t.as('customer2').get('/api/search?q=langka-QWV')).body.items.some((i: any) => i.type === 'ticket'));
    assert.ok(!(await t.as('admin').get('/api/search?q=langka-QWV')).body.items.some((i: any) => i.type === 'ticket'));
  });
});

describe('review hardening', () => {
  async function withToken(userId: number, opts: { readOnly?: boolean; accountId?: number } = {}) {
    const { createHash, randomBytes } = await import('node:crypto');
    const token = `kp_${randomBytes(20).toString('hex')}`;
    q.run(
      'INSERT INTO api_tokens (user_id, name, token_hash, token_prefix, account_id, read_only) VALUES (?, ?, ?, ?, ?, ?)',
      userId, `t-${Math.random()}`, createHash('sha256').update(token).digest('hex'), token.slice(0, 8), opts.accountId ?? null, opts.readOnly ? 1 : 0,
    );
    const call = async (method: string, url: string, payload?: unknown) => {
      const res = await t.app.inject({ method: method as any, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload: payload as any } : {}) });
      let b: any = res.body;
      try { b = JSON.parse(res.body); } catch { /* raw */ }
      return { status: res.statusCode, body: b };
    };
    return call;
  }

  it('read-only API tokens can read but never mutate', async () => {
    const call = await withToken(t.ids.customer, { readOnly: true });
    assert.equal((await call('GET', '/api/support/tickets')).status, 200);
    assert.equal((await call('POST', '/api/support/tickets', body())).status, 403);
    const tk = await open(t.as('customer'), { subject: 'Token baca saja' });
    assert.equal((await call('POST', `/api/support/tickets/${tk.id}/replies`, { message: 'hai' })).status, 403);
    assert.equal((await call('POST', `/api/support/tickets/${tk.id}/close`)).status, 403);
    assert.equal((await call('POST', '/api/announcements/1/dismiss')).status, 403);
  });

  it('a token bound to one hosting account only reaches tickets of that account', async () => {
    const unlinked = await open(t.as('customer'), { subject: 'Tiket tanpa akun' });
    const linked = await open(t.as('customer'), { subject: 'Tiket akun demo', account_id: t.ids.account });
    const call = await withToken(t.ids.customer, { accountId: t.ids.account });
    const list = await call('GET', '/api/support/tickets?perPage=200');
    assert.equal(list.status, 200);
    assert.ok(list.body.items.length >= 1 && list.body.items.every((x: any) => x.account?.id === t.ids.account));
    assert.equal((await call('GET', `/api/support/tickets/${unlinked.id}`)).status, 404);
    assert.equal((await call('GET', `/api/support/tickets/${linked.id}`)).status, 200);
    const created = await call('POST', '/api/support/tickets', body({ subject: 'Dibuat lewat token' }));
    assert.equal(created.status, 201);
    assert.equal(created.body.account.id, t.ids.account, 'the account is forced from the token');
    assert.equal((await call('POST', '/api/support/tickets', body({ account_id: t.ids.accountGamma }))).status, 403);
  });

  it('a reseller who is the requester never gets internal-note files of his own ticket', async () => {
    const own = await open(t.as('admin'), { subject: 'Pertanyaan reseller ke admin' });
    const f = await upload(t.as('superAdmin'), 'catatan-internal.txt', Buffer.from('rahasia staf\n'));
    assert.equal((await t.as('superAdmin').post(`/api/support/tickets/${own.id}/replies`, { message: 'Catatan internal', internal: true, attachments: [f.body.id] })).status, 201);
    const view = (await t.as('admin').get(`/api/support/tickets/${own.id}`)).body;
    assert.ok(view.messages.every((x: any) => !x.internal));
    assert.equal((await download(t.as('admin'), f.body.id)).status, 404);
    assert.equal((await download(t.as('superAdmin'), f.body.id)).status, 200);
  });

  it('validates list filters and refuses an inactive default department', async () => {
    const su = t.as('superAdmin');
    assert.equal((await su.get('/api/support/tickets?department_id=abc')).status, 400);
    assert.equal((await su.get('/api/support/tickets?assignee=siapa')).status, 400);
    assert.equal((await su.get('/api/support/tickets?escalated=ya')).status, 400);
    assert.equal((await su.get('/api/support/tickets?assignee=me&escalated=1&department_id=')).status, 200);
    const d = await su.post('/api/admin/support/departments', { name: 'Departemen Uji Default' });
    assert.equal(d.status, 201);
    const bad = await su.patch(`/api/admin/support/departments/${d.body.id}`, { is_default: true, is_active: false });
    assert.equal(bad.status, 400);
    assert.equal((await su.delete(`/api/admin/support/departments/${d.body.id}`)).status, 200);
  });
});

describe('demo seed', () => {
  it('seeds tickets in every status, announcements, canned replies and a knowledge base (idempotent)', async () => {
    for (const tbl of ['support_tickets', 'support_announcements', 'support_canned_replies', 'support_kb_articles', 'support_kb_categories']) q.run(`DELETE FROM ${tbl}`);
    const ctx = { ...t.seed, rand: Math.random, log: () => {} } as any;
    await seedMod.seedSupport(ctx);
    const statuses = q.all('SELECT DISTINCT status FROM support_tickets').map((r: any) => r.status).sort();
    assert.deepEqual(statuses, ['answered', 'closed', 'customer-reply', 'on-hold', 'open']);
    assert.ok(q.n('SELECT COUNT(*) FROM support_tickets WHERE user_id = ?', t.ids.customer) >= 5);
    assert.ok(q.n('SELECT COUNT(*) FROM support_kb_articles') >= 8);
    const n = q.n('SELECT COUNT(*) FROM support_tickets');
    await seedMod.seedSupport(ctx);
    assert.equal(q.n('SELECT COUNT(*) FROM support_tickets'), n);
    const demo = await t.as('customer').get('/api/support/tickets');
    assert.ok(demo.body.counts.answered >= 1 && demo.body.counts.closed >= 1);
    const ann = (await t.as('customer').get('/api/announcements')).body.items;
    assert.ok(ann.length >= 3 && ann[0].pinned);
    assert.ok((await t.as('admin').get('/api/support/tickets')).body.total >= 3, 'the reseller sees seeded customer tickets');
    assert.ok((await t.as('customer').get('/api/kb')).body.categories.length >= 5);
    // closed seeded ticket carries a rating
    assert.ok((await t.as('superAdmin').get('/api/support/summary')).body.satisfaction.count >= 1);
  });
});
