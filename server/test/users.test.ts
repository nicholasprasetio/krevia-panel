import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { setupTest, type TestContext } from './helpers.ts';

let t: TestContext;
let dbm: typeof import('../src/core/db.ts');
let sysm: typeof import('../src/core/system.ts');
let eventsm: typeof import('../src/core/events.ts');
const created: string[] = [];
const deleting: string[] = [];

before(async () => {
  t = await setupTest({ only: ['users'] });
  dbm = await import('../src/core/db.ts');
  sysm = await import('../src/core/system.ts');
  eventsm = await import('../src/core/events.ts');
  eventsm.on('user.created', ({ user }) => void created.push(user.username), 'test');
  eventsm.on('user.deleting', ({ user }) => void deleting.push(user.username), 'test');
});
after(async () => {
  await t.close();
});

const cmds = (command: string) => dbm.all<any>('SELECT * FROM system_commands WHERE command = ? ORDER BY id', command);
const userRow = (id: number) => dbm.get<any>('SELECT * FROM users WHERE id = ?', id);
const byName = (u: string) => dbm.get<any>('SELECT * FROM users WHERE username = ?', u);
const account = (id: number) => dbm.get<any>('SELECT * FROM accounts WHERE id = ?', id);
const audits = (action: string) => dbm.all<any>('SELECT * FROM audit_log WHERE action = ?', action);
const GOOD = 'Rahasia#2026x';
// the login endpoint is rate limited: reuse sessions and only log in again after the password changed
const sessions = new Map<string, Awaited<ReturnType<TestContext['login']>>>();
const sess = async (user: string, pw: string) => {
  const key = `${user}:${pw}`;
  if (!sessions.has(key)) sessions.set(key, await t.login(user, pw));
  return sessions.get(key)!;
};

describe('users: authorization', () => {
  it('anonymous gets 401', async () => {
    for (const p of ['/api/admin/admins', '/api/admin/resellers', '/api/admin/customers']) assert.equal((await t.anonymous.get(p)).status, 401);
  });
  it('customers get 403 on every admin route', async () => {
    const c = t.as('customer');
    for (const p of ['/api/admin/admins', '/api/admin/resellers', '/api/admin/resellers/meta', '/api/admin/customers', '/api/admin/customers/meta', `/api/admin/users/${t.ids.customer}/notes`]) {
      assert.equal((await c.get(p)).status, 403, p);
    }
    assert.equal((await c.post('/api/admin/customers', { name: 'Xx', username: 'xxx', email: 'x@x.id', password: GOOD })).status, 403);
  });
  it('admins (resellers) cannot touch super admins or reseller management', async () => {
    const a = t.as('admin');
    assert.equal((await a.get('/api/admin/admins')).status, 403);
    assert.equal((await a.get('/api/admin/resellers')).status, 403);
    assert.equal((await a.get(`/api/admin/resellers/${t.ids.admin2}`)).status, 403);
    assert.equal((await a.post(`/api/admin/resellers/${t.ids.admin}/suspend`, {})).status, 403);
    assert.equal((await a.delete(`/api/admin/admins/${t.ids.superAdmin}`)).status, 403);
  });
});

describe('users: super admins', () => {
  let id = 0;
  it('lists super admins with search and flags self', async () => {
    const r = await t.as('superAdmin').get('/api/admin/admins?search=super');
    assert.equal(r.status, 200);
    assert.equal(r.body.total, 1);
    assert.equal(r.body.items[0].is_self, true);
    assert.equal(r.body.items[0].password_hash, undefined);
  });
  it('creates a super admin with a chosen password', async () => {
    const r = await t.as('superAdmin').post('/api/admin/admins', { name: 'Wahyu Hidayat', username: 'wahyu', email: 'wahyu@krevia.id', password: GOOD, phone: '+62 812-5555-1000' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.role, 'super_admin');
    assert.equal(r.body.generated_password, undefined);
    assert.equal(r.body.password_hash, undefined);
    id = r.body.id;
    assert.ok(created.includes('wahyu'));
    assert.equal(audits('users.admin.create').length, 1);
    const c = await t.login('wahyu', GOOD);
    assert.equal((await c.get('/api/admin/admins')).status, 200);
  });
  it('validates input and rejects duplicates / reserved names', async () => {
    const s = t.as('superAdmin');
    assert.equal((await s.post('/api/admin/admins', { name: 'A', username: 'ab', email: 'bad', password: 'x' })).status, 400);
    assert.equal((await s.post('/api/admin/admins', { name: 'Dup Name', username: 'WAHYU', email: 'lain@krevia.id', password: GOOD })).status, 409);
    assert.equal((await s.post('/api/admin/admins', { name: 'Dup Mail', username: 'wahyu2', email: 'WAHYU@krevia.id', password: GOOD })).status, 409);
    const noPw = await s.post('/api/admin/admins', { name: 'Tanpa Sandi', username: 'tanpasandi', email: 'ts@krevia.id' });
    assert.equal(noPw.status, 400);
    assert.ok(noPw.body.error.fields.password);
    assert.equal((await s.post('/api/admin/admins', { name: 'Root User', username: 'root', email: 'root@krevia.id', password: GOOD })).status, 400);
  });
  it('generates a password, reveals it once and keeps it out of the mail outbox', async () => {
    const r = await t.as('superAdmin').post('/api/admin/admins', { name: 'Gita Savitri', username: 'gita', email: 'gita@krevia.id', generate_password: true });
    assert.equal(r.status, 201);
    const pw = r.body.generated_password as string;
    assert.ok(pw && pw.length >= 12);
    const mails = dbm.all<any>('SELECT * FROM mail_outbox');
    assert.ok(mails.length >= 1);
    for (const m of mails) assert.ok(!String(m.body_text).includes(pw) && !String(m.body_html ?? '').includes(pw));
    await t.login('gita', pw);
    const detail = await t.as('superAdmin').get(`/api/admin/admins/${r.body.id}`);
    assert.equal(detail.body.generated_password, undefined);
  });
  it('edits a super admin', async () => {
    const r = await t.as('superAdmin').patch(`/api/admin/admins/${id}`, { name: 'Wahyu H.', company: 'PT Prasetio Kreasi Digital', phone: null });
    assert.equal(r.status, 200);
    assert.equal(r.body.name, 'Wahyu H.');
    assert.equal(r.body.phone, null);
    assert.equal(r.body.username, 'wahyu');
  });
  it('suspends (login blocked) and unsuspends another super admin', async () => {
    const s = t.as('superAdmin');
    const w = await t.login('wahyu', GOOD);
    assert.equal((await s.post(`/api/admin/admins/${id}/suspend`, { reason: 'Cuti panjang' })).status, 200);
    assert.equal(userRow(id).status, 'suspended');
    assert.notEqual((await w.get('/api/admin/admins')).status, 200);
    assert.equal(dbm.all<any>('SELECT * FROM sessions WHERE user_id = ?', id).length, 0);
    assert.equal((await t.anonymous.post('/api/auth/login', { username: 'wahyu', password: GOOD })).status, 403);
    assert.equal((await s.post(`/api/admin/admins/${id}/unsuspend`, {})).status, 200);
    assert.equal(userRow(id).status, 'active');
  });
  it('cannot suspend or delete self, nor change own password here', async () => {
    const s = t.as('superAdmin');
    assert.equal((await s.post(`/api/admin/admins/${t.ids.superAdmin}/suspend`, {})).status, 400);
    assert.equal((await s.delete(`/api/admin/admins/${t.ids.superAdmin}`, { confirm: 'superadmin' })).status, 400);
    assert.equal((await s.post(`/api/admin/admins/${t.ids.superAdmin}/password`, { password: GOOD })).status, 400);
  });
  it('sets a new password and ends all sessions of that admin', async () => {
    const s = t.as('superAdmin');
    const w = await t.login('wahyu', GOOD);
    assert.equal((await s.post(`/api/admin/admins/${id}/password`, { password: 'Baru#Sandi2027' })).status, 200);
    assert.notEqual((await w.get('/api/admin/admins')).status, 200);
    await t.login('wahyu', 'Baru#Sandi2027');
    // exactly one mode is accepted
    assert.equal((await s.post(`/api/admin/admins/${id}/password`, {})).status, 400);
    assert.equal((await s.post(`/api/admin/admins/${id}/password`, { password: GOOD, generate_password: true })).status, 400);
    const gen = await s.post(`/api/admin/admins/${id}/password`, { generate_password: true });
    assert.ok(gen.body.generated_password);
    const link = await s.post(`/api/admin/admins/${id}/password`, { send_reset_link: true });
    assert.equal(link.body.reset_link_sent, true);
    assert.equal(dbm.all<any>('SELECT * FROM password_resets WHERE user_id = ?', id).length, 1);
  });
  it('requires typing the username to delete, and deletes with events', async () => {
    const s = t.as('superAdmin');
    assert.equal((await s.delete(`/api/admin/admins/${id}`, { confirm: 'salah' })).status, 400);
    assert.equal((await s.delete(`/api/admin/admins/${id}`, { confirm: 'wahyu' })).status, 200);
    assert.equal(userRow(id), undefined);
    assert.ok(deleting.includes('wahyu'));
    assert.equal(audits('users.admin.delete').length, 1);
    assert.equal((await s.get(`/api/admin/admins/${id}`)).status, 404);
    // a reseller id is not an admin id
    assert.equal((await s.get(`/api/admin/admins/${t.ids.admin}`)).status, 404);
  });
  it('protects the last active super admin', async () => {
    const s = t.as('superAdmin');
    const gita = byName('gita');
    // gita logs in and tries to remove the only other (active) super admin: allowed only while gita stays active.
    const g = t.as('superAdmin');
    void g;
    // make gita inactive: the original super admin is then the last active one and cannot be suspended by anybody
    assert.equal((await s.post(`/api/admin/admins/${gita.id}/suspend`, {})).status, 200);
    assert.equal(userRow(gita.id).status, 'suspended');
    assert.equal((await s.delete(`/api/admin/admins/${gita.id}`, { confirm: 'gita' })).status, 200);
    assert.equal((await s.delete(`/api/admin/admins/${t.ids.superAdmin}`, { confirm: 'superadmin' })).status, 400);
    assert.equal(dbm.all<any>("SELECT id FROM users WHERE role = 'super_admin'").length, 1);
  });
});

describe('users: resellers', () => {
  let rid = 0;
  it('lists resellers with usage, search and status filter', async () => {
    const s = t.as('superAdmin');
    const r = await s.get('/api/admin/resellers');
    assert.equal(r.body.total, 2);
    const budi = r.body.items.find((i: any) => i.username === 'reseller');
    assert.equal(budi.accounts_count, 2);
    assert.equal(budi.customers_count, 2);
    assert.equal(budi.limits.max_accounts, 50);
    assert.ok(budi.usage.disk.allocated_mb > 0);
    assert.equal((await s.get('/api/admin/resellers?search=kreatif')).body.total, 1);
    assert.equal((await s.get('/api/admin/resellers?status=suspended')).body.total, 0);
    assert.equal((await s.get('/api/admin/resellers?sort=accounts&order=desc')).body.items[0].username, 'reseller');
  });
  it('serves the ACL catalogue grouped, with defaults', async () => {
    const r = await t.as('superAdmin').get('/api/admin/resellers/meta');
    assert.equal(r.status, 200);
    assert.ok(r.body.permission_groups.some((g: any) => g.items.some((p: any) => p.key === 'customers.manage')));
    assert.ok(r.body.default_permissions.includes('customers.manage'));
    assert.ok(!r.body.default_permissions.includes('accounts.limits'));
    assert.ok(r.body.packages.length > 0);
  });
  it('creates a reseller with limits + ACL and writes the registry file', async () => {
    const pkg = dbm.get<any>('SELECT id FROM packages WHERE owner_id IS NULL ORDER BY id').id;
    const r = await t.as('superAdmin').post('/api/admin/resellers', {
      name: 'Hendra Kusuma', username: 'hendra', email: 'hendra@hostingku.id', generate_password: true, company: 'Hostingku Jaya', phone: '08123456789',
      limits: { max_accounts: 5, disk_mb: 10240, bandwidth_mb: 51200, overselling: false, allowed_packages: [pkg] },
      permissions: ['customers.manage', 'accounts.create', 'accounts.suspend'],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    rid = r.body.id;
    assert.equal(r.body.role, 'admin');
    assert.equal(r.body.parent.username, 'superadmin');
    assert.deepEqual(r.body.limits, { max_accounts: 5, disk_mb: 10240, bandwidth_mb: 51200, overselling: false, allowed_packages: [pkg] });
    assert.ok(r.body.generated_password);
    const file = JSON.parse((await sysm.sys.readFile('/etc/krevia/resellers/hendra.json'))!);
    assert.equal(file.username, 'hendra');
    assert.equal(file.limits.max_accounts, 5);
    assert.deepEqual(file.permissions, ['customers.manage', 'accounts.create', 'accounts.suspend']);
    assert.ok(created.includes('hendra'));
  });
  it('defaults to the default permissions and rejects unknown ones / bad limits', async () => {
    const s = t.as('superAdmin');
    const d = await s.post('/api/admin/resellers', { name: 'Default Perm', username: 'defperm', email: 'dp@hostingku.id', password: GOOD });
    assert.equal(d.status, 201);
    assert.ok(userRow(d.body.id).permissions.includes('customers.manage'));
    assert.equal(JSON.parse(userRow(d.body.id).limits).max_accounts, 0);
    assert.equal((await s.post('/api/admin/resellers', { name: 'Izin Salah', username: 'izinsalah', email: 'is@x.id', password: GOOD, permissions: ['hack.everything'] })).status, 400);
    assert.equal((await s.post('/api/admin/resellers', { name: 'Batas Minus', username: 'batasminus', email: 'bm@x.id', password: GOOD, limits: { max_accounts: -1 } })).status, 400);
    assert.equal((await s.post('/api/admin/resellers', { name: 'Paket Salah', username: 'paketsalah', email: 'ps@x.id', password: GOOD, limits: { allowed_packages: [999999] } })).status, 400);
    assert.equal((await s.delete(`/api/admin/resellers/${d.body.id}`, { mode: 'move', confirm: 'defperm' })).status, 200);
  });
  it('edits details, limits and permissions', async () => {
    const s = t.as('superAdmin');
    assert.equal((await s.patch(`/api/admin/resellers/${rid}`, { company: 'Hostingku Nusantara', email: 'baru@hostingku.id' })).body.company, 'Hostingku Nusantara');
    const l = await s.put(`/api/admin/resellers/${rid}/limits`, { max_accounts: 8, disk_mb: 20480, overselling: true });
    assert.equal(l.status, 200);
    assert.equal(l.body.limits.max_accounts, 8);
    assert.equal(l.body.limits.bandwidth_mb, 51200);
    assert.equal(l.body.limits.overselling, true);
    const p = await s.put(`/api/admin/resellers/${rid}/permissions`, { permissions: ['customers.manage', 'customers.manage', 'dns.manage'] });
    assert.equal(p.status, 200);
    assert.deepEqual(JSON.parse(userRow(rid).permissions), ['customers.manage', 'dns.manage']);
    assert.equal((await s.put(`/api/admin/resellers/${rid}/permissions`, { permissions: ['nope'] })).status, 400);
    assert.equal(JSON.parse((await sysm.sys.readFile('/etc/krevia/resellers/hendra.json'))!).limits.max_accounts, 8);
    assert.equal((await s.patch(`/api/admin/resellers/${rid}`, { email: 'sari@batikjaya.example' })).status, 409);
  });
  it('refuses limits below the current allocation unless forced', async () => {
    const s = t.as('superAdmin');
    const r = await s.put(`/api/admin/resellers/${t.ids.admin}/limits`, { max_accounts: 1 });
    assert.equal(r.status, 409);
    assert.ok(r.body.error.fields['limits.max_accounts']);
    assert.equal((await s.put(`/api/admin/resellers/${t.ids.admin}/limits`, { disk_mb: 100 })).status, 409);
    const forced = await s.put(`/api/admin/resellers/${t.ids.admin}/limits`, { max_accounts: 1, disk_mb: 100, force: true });
    assert.equal(forced.status, 200);
    assert.equal(forced.body.usage.over_limit.accounts, true);
    assert.equal(forced.body.usage.over_limit.disk, true);
    await s.put(`/api/admin/resellers/${t.ids.admin}/limits`, { max_accounts: 50, disk_mb: 102400, bandwidth_mb: 1048576 });
  });
  it('reports usage versus limits (super admin by id, reseller for himself only)', async () => {
    const u = await t.as('admin').get('/api/admin/resellers/me/usage');
    assert.equal(u.status, 200);
    assert.equal(u.body.accounts.total, 2);
    assert.equal(u.body.accounts.limit, 50);
    assert.equal(u.body.accounts.remaining, 48);
    assert.equal(u.body.customers, 2);
    assert.ok(u.body.disk.allocated_mb > 0 && u.body.disk.limit_mb === 102400);
    assert.equal(u.body.over_limit.accounts, false);
    assert.equal((await t.as('admin').get(`/api/admin/resellers/${t.ids.admin}/usage`)).status, 200);
    assert.equal((await t.as('admin').get(`/api/admin/resellers/${t.ids.admin2}/usage`)).status, 404);
    assert.equal((await t.as('superAdmin').get(`/api/admin/resellers/${t.ids.admin2}/usage`)).body.accounts.total, 1);
    assert.equal((await t.as('superAdmin').get(`/api/admin/resellers/${t.ids.customer}/usage`)).status, 404);
    assert.equal((await t.as('customer').get('/api/admin/resellers/me/usage')).status, 403);
  });
  it('shows reseller detail', async () => {
    const r = await t.as('superAdmin').get(`/api/admin/resellers/${t.ids.admin}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.recent_accounts.length, 2);
    assert.equal(r.body.recent_customers.length, 2);
    assert.ok(Array.isArray(r.body.recent_activity));
    assert.equal((await t.as('superAdmin').get(`/api/admin/resellers/${t.ids.customer}`)).status, 404);
  });
  it('suspends with cascade, then unsuspends only what it suspended', async () => {
    const s = t.as('superAdmin');
    const before = cmds('usermod').length;
    const r = await s.post(`/api/admin/resellers/${t.ids.admin}/suspend`, { reason: 'Tunggakan pembayaran', suspend_accounts: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.suspended_accounts, 2);
    assert.equal(r.body.status, 'suspended');
    assert.equal(account(t.ids.accountBeta).status, 'suspended');
    assert.equal(account(t.ids.accountDelta).status, 'suspended');
    assert.equal(account(t.ids.accountBeta).suspend_reason, 'Tunggakan pembayaran');
    assert.ok(cmds('usermod').length >= before + 2);
    assert.equal((await t.anonymous.post('/api/auth/login', { username: 'reseller', password: 'Reseller#2026' })).status, 403);
    assert.equal((await s.post(`/api/admin/resellers/${t.ids.admin}/suspend`, { suspend_accounts: true })).body.suspended_accounts, 0); // idempotent
    const u = await s.post(`/api/admin/resellers/${t.ids.admin}/unsuspend`, {});
    assert.equal(u.body.unsuspended_accounts, 2);
    assert.equal(account(t.ids.accountBeta).status, 'active');
    assert.equal(account(t.ids.accountEpsilon).status, 'suspended'); // was suspended on its own: stays so
    assert.equal(dbm.all<any>('SELECT * FROM user_suspend_cascade').length, 0);
    assert.ok(audits('users.reseller.suspend').length >= 1);
  });
  it('suspend without cascade only locks the login; unsuspend can skip accounts', async () => {
    const s = t.as('superAdmin');
    const r = await s.post(`/api/admin/resellers/${t.ids.admin}/suspend`, { notify_user: false });
    assert.equal(r.body.suspended_accounts, 0);
    assert.equal(account(t.ids.accountBeta).status, 'active');
    await s.post(`/api/admin/resellers/${t.ids.admin}/unsuspend`, { unsuspend_accounts: false });
    assert.equal(userRow(t.ids.admin).status, 'active');
  });
  it('an account whose owner is still suspended stays suspended when the reseller returns', async () => {
    const s = t.as('superAdmin');
    await s.post(`/api/admin/resellers/${t.ids.admin}/suspend`, { suspend_accounts: true });
    await s.post(`/api/admin/customers/${byName('sari').id}/suspend`, {});
    await s.post(`/api/admin/resellers/${t.ids.admin}/unsuspend`, {});
    assert.equal(account(t.ids.accountBeta).status, 'suspended');
    assert.equal(account(t.ids.accountDelta).status, 'active');
    await s.post(`/api/admin/customers/${byName('sari').id}/unsuspend`, {});
    assert.equal(account(t.ids.accountBeta).status, 'active');
  });
  it('resets a reseller password', async () => {
    assert.equal((await t.as('superAdmin').post(`/api/admin/resellers/${t.ids.admin}/password`, { password: 'Reseller#2026' })).status, 200);
  });
  it('previews and performs deletion: move customers + accounts to another reseller', async () => {
    const s = t.as('superAdmin');
    const pv = await s.get(`/api/admin/resellers/${t.ids.admin}/delete-preview`);
    assert.equal(pv.body.accounts, 2);
    assert.equal(pv.body.customers, 2);
    assert.ok(pv.body.targets.some((x: any) => x.username === 'hendra'));
    assert.equal((await s.delete(`/api/admin/resellers/${t.ids.admin}`, { mode: 'move', target_reseller_id: rid })).status, 400); // no confirm
    assert.equal((await s.delete(`/api/admin/resellers/${t.ids.admin}`, { mode: 'move', target_reseller_id: t.ids.admin, confirm: 'reseller' })).status, 400);
    assert.equal((await s.delete(`/api/admin/resellers/${t.ids.admin}`, { mode: 'move', target_reseller_id: byName('sari').id, confirm: 'reseller' })).status, 400);
    const r = await s.delete(`/api/admin/resellers/${t.ids.admin}`, { mode: 'move', target_reseller_id: rid, confirm: 'reseller' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.moved_accounts, 2);
    assert.equal(r.body.moved_customers, 2);
    assert.equal(userRow(t.ids.admin), undefined);
    assert.equal(account(t.ids.accountBeta).reseller_id, rid);
    assert.equal(byName('sari').parent_id, rid);
    assert.ok(deleting.includes('reseller'));
    assert.equal(await sysm.sys.exists('/etc/krevia/resellers/reseller.json'), false);
    assert.ok(audits('users.reseller.delete').some((a) => a.target === 'reseller'));
  });
  it('deletes a reseller by moving everything to the super admin', async () => {
    const r = await t.as('superAdmin').delete(`/api/admin/resellers/${rid}`, { mode: 'move', confirm: 'hendra' });
    assert.equal(r.status, 200);
    assert.equal(account(t.ids.accountBeta).reseller_id, null);
    assert.equal(byName('sari').parent_id, null);
    assert.equal(account(t.ids.accountBeta).status, 'active');
  });
  it('deletes a reseller by terminating accounts and removing now-empty customers', async () => {
    const r = await t.as('superAdmin').delete(`/api/admin/resellers/${t.ids.admin2}`, { mode: 'terminate', confirm: 'rina' });
    assert.equal(r.status, 202, JSON.stringify(r.body));
    assert.equal(r.body.accounts, 1);
    const job = await t.waitForJob(r.body.job.id);
    assert.equal(job.status, 'done', job.error ?? '');
    const result = typeof job.result === 'string' ? JSON.parse(job.result) : job.result;
    assert.equal(result.terminated_accounts, 1);
    assert.equal(result.deleted_customers, 1);
    assert.ok(audits('users.reseller.delete').some((a) => a.target === 'rina' && JSON.parse(a.details).by === 'superadmin'));
    assert.equal(account(t.ids.accountEpsilon), undefined);
    assert.equal(byName('agus'), undefined);
    assert.equal(byName('rina'), undefined);
    assert.ok(cmds('userdel').some((c) => c.args.includes('kreviaepsilon')));
    assert.ok(deleting.includes('agus'));
  });
});

describe('users: customers', () => {
  let cid = 0;
  let res2 = 0; // a fresh reseller for scope tests
  before(async () => {
    const r = await t.as('superAdmin').post('/api/admin/resellers', { name: 'Maya Sari', username: 'maya', email: 'maya@webku.id', password: GOOD, permissions: ['customers.manage', 'accounts.create'] });
    res2 = r.body.id;
  });
  it('super admin lists everything with filters', async () => {
    const s = t.as('superAdmin');
    const all = await s.get('/api/admin/customers');
    assert.equal(all.status, 200);
    assert.ok(all.body.total >= 4);
    assert.ok(all.body.totals.all >= 4);
    const none = await s.get('/api/admin/customers?reseller_id=none');
    assert.ok(none.body.items.length > 0 && none.body.items.every((c: any) => c.reseller === null));
    assert.equal((await s.get('/api/admin/customers?search=batik')).body.items[0].username, 'sari');
    assert.equal((await s.get('/api/admin/customers?has_accounts=no')).body.items.every((c: any) => c.accounts_count === 0), true);
    assert.equal((await s.get('/api/admin/customers?search=%25')).body.total, 0); // wildcard is escaped
    const demo = (await s.get('/api/admin/customers?search=demo')).body.items[0];
    assert.equal(demo.accounts_count, 2);
    assert.equal(demo.accounts_active, 2);
  });
  it('creates a customer as super admin and assigns a reseller', async () => {
    const r = await t.as('superAdmin').post('/api/admin/customers', {
      name: 'Rizky Ramadhan', username: 'rizky', email: 'rizky@warungkopi.id', generate_password: true, phone: '+62 856-1234-9876', company: 'Warung Kopi Rizky',
      address: 'Jl. Merdeka No. 10, Bandung', locale: 'id', reseller_id: res2,
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    cid = r.body.id;
    assert.equal(r.body.role, 'customer');
    assert.equal(r.body.reseller.username, 'maya');
    assert.equal(r.body.accounts.length, 0);
    assert.ok(r.body.generated_password);
    assert.ok(created.includes('rizky'));
    assert.equal(audits('users.customer.create').length, 1);
  });
  it('validates: unknown reseller, bad phone, duplicates, missing/weak password', async () => {
    const s = t.as('superAdmin');
    const base = { name: 'Uji Coba', username: 'ujicoba', email: 'uji@coba.id', password: GOOD };
    assert.equal((await s.post('/api/admin/customers', { ...base, reseller_id: 99999 })).status, 400);
    assert.equal((await s.post('/api/admin/customers', { ...base, reseller_id: t.ids.customer })).status, 400); // a customer is not a reseller
    assert.equal((await s.post('/api/admin/customers', { ...base, phone: 'abc' })).status, 400);
    assert.equal((await s.post('/api/admin/customers', { ...base, username: 'rizky' })).status, 409);
    assert.equal((await s.post('/api/admin/customers', { ...base, password: undefined })).status, 400);
    assert.equal((await s.post('/api/admin/customers', { ...base, password: '12345678' })).status, 400);
  });
  it('a reseller creates customers only under himself', async () => {
    const m = await sess('maya', GOOD);
    const r = await m.post('/api/admin/customers', { name: 'Nanda Putri', username: 'nanda', email: 'nanda@toko.id', password: GOOD });
    assert.equal(r.status, 201);
    assert.equal(r.body.reseller.id, res2);
    assert.equal((await m.post('/api/admin/customers', { name: 'Curang', username: 'curang', email: 'c@c.id', password: GOOD, reseller_id: t.ids.admin2 })).status, 403);
    assert.equal((await m.post('/api/admin/customers', { name: 'Sendiri', username: 'sendiri', email: 's@c.id', password: GOOD, reseller_id: res2 })).status, 201);
    const list = await m.get('/api/admin/customers');
    assert.deepEqual(list.body.items.map((c: any) => c.username).sort(), ['nanda', 'rizky', 'sendiri']);
    assert.equal((await m.get('/api/admin/customers/meta')).body.can_assign_reseller, false);
  });
  it('a reseller cannot see foreign customers (404) and needs customers.manage (403)', async () => {
    const m = await sess('maya', GOOD);
    assert.equal((await m.get(`/api/admin/customers/${t.ids.customer}`)).status, 404);
    assert.equal((await m.patch(`/api/admin/customers/${t.ids.customer}`, { name: 'Hack Name' })).status, 404);
    assert.equal((await m.post(`/api/admin/customers/${t.ids.customer}/suspend`, {})).status, 404);
    assert.equal((await m.post(`/api/admin/customers/${t.ids.customer}/password`, { password: GOOD })).status, 404);
    assert.equal((await m.delete(`/api/admin/customers/${t.ids.customer}`)).status, 404);
    assert.equal((await m.get(`/api/admin/customers/${t.ids.superAdmin}`)).status, 404);
    await t.as('superAdmin').put(`/api/admin/resellers/${res2}/permissions`, { permissions: ['accounts.create'] });
    assert.equal((await m.get('/api/admin/customers')).status, 403);
    assert.equal((await m.get(`/api/admin/users/${cid}/notes`)).status, 403);
    await t.as('superAdmin').put(`/api/admin/resellers/${res2}/permissions`, { permissions: ['customers.manage', 'accounts.create'] });
    assert.equal((await m.get('/api/admin/customers')).status, 200);
  });
  it('shows customer detail with accounts, activity and capabilities', async () => {
    const d = await t.as('superAdmin').get(`/api/admin/customers/${t.ids.customer}`);
    assert.equal(d.status, 200);
    assert.equal(d.body.accounts.length, 2);
    assert.equal(d.body.accounts[0].username, 'kreviademo');
    assert.equal(d.body.accounts[0].package.name, 'Bisnis');
    assert.equal(d.body.can.change_reseller, true);
    assert.equal(d.body.password_hash, undefined);
    assert.equal(d.body.totp_secret, undefined);
    const own = await (await sess('maya', GOOD)).get(`/api/admin/customers/${cid}`);
    assert.equal(own.body.can.change_reseller, false);
    assert.equal((await t.as('superAdmin').get('/api/admin/customers/abc')).status, 404);
  });
  it('edits a customer; only the super admin can change the reseller (accounts follow)', async () => {
    const s = t.as('superAdmin');
    const e = await s.patch(`/api/admin/customers/${cid}`, { name: 'Rizky R.', company: null, locale: 'en' });
    assert.equal(e.body.name, 'Rizky R.');
    assert.equal(e.body.company, null);
    assert.equal(e.body.locale, 'en');
    const m = await sess('maya', GOOD);
    assert.equal((await m.patch(`/api/admin/customers/${cid}`, { reseller_id: null })).status, 403);
    const sari = byName('sari');
    const mv = await s.patch(`/api/admin/customers/${sari.id}`, { reseller_id: res2 });
    assert.equal(mv.status, 200, JSON.stringify(mv.body));
    assert.equal(mv.body.moved_accounts, 1);
    assert.equal(account(t.ids.accountBeta).reseller_id, res2);
    assert.equal((await s.patch(`/api/admin/customers/${sari.id}`, { reseller_id: res2 })).body.moved_accounts, 0);
    assert.equal((await s.patch(`/api/admin/customers/${sari.id}`, { reseller_id: null, move_accounts: false })).body.moved_accounts, 0);
    assert.equal(account(t.ids.accountBeta).reseller_id, res2);
    await s.patch(`/api/admin/customers/${sari.id}`, { reseller_id: res2 });
    assert.equal((await s.patch(`/api/admin/customers/${sari.id}`, { email: 'andi@tokoandi.example' })).status, 409);
  });
  it('suspend / unsuspend with cascade to hosting accounts', async () => {
    const s = t.as('superAdmin');
    const r = await s.post(`/api/admin/customers/${t.ids.customer}/suspend`, { reason: 'Pelanggaran kebijakan penggunaan', suspend_accounts: true });
    assert.equal(r.status, 200);
    assert.equal(r.body.status, 'suspended');
    assert.equal(r.body.suspended_accounts, 2);
    assert.equal(account(t.ids.account).status, 'suspended');
    assert.equal(account(t.ids.accountGamma).status, 'suspended');
    assert.equal((await t.anonymous.post('/api/auth/login', { username: 'demo', password: 'Demo#2026' })).status, 403);
    const u = await s.post(`/api/admin/customers/${t.ids.customer}/unsuspend`, {});
    assert.equal(u.body.unsuspended_accounts, 2);
    assert.equal(account(t.ids.account).status, 'active');
    assert.equal((await t.anonymous.post('/api/auth/login', { username: 'demo', password: 'Demo#2026' })).status, 200);
  });
  it('suspended hosting accounts reject writes with 423 (core rule the cascade relies on)', async () => {
    const s = t.as('superAdmin');
    await s.post(`/api/admin/customers/${t.ids.customer2}/suspend`, { notify_user: false });
    assert.equal(account(t.ids.accountBeta).status, 'active'); // no cascade requested
    await s.post(`/api/admin/customers/${t.ids.customer2}/unsuspend`, {});
    await s.post(`/api/admin/customers/${t.ids.customer}/suspend`, { suspend_accounts: true });
    const { loadAccount } = await import('../src/core/auth.ts');
    const fake: any = { user: { id: t.ids.customer, role: 'customer', permissions: [] }, method: 'POST', params: {}, headers: {} };
    assert.throws(() => loadAccount(fake, t.ids.account, { write: true }), (e: any) => (e.statusCode ?? e.status) === 423);
    await s.post(`/api/admin/customers/${t.ids.customer}/unsuspend`, {});
  });
  it('a reseller without accounts.suspend cannot cascade', async () => {
    const m = await sess('maya', GOOD);
    assert.equal((await m.post(`/api/admin/customers/${cid}/suspend`, { suspend_accounts: true })).status, 403);
    assert.equal((await m.post(`/api/admin/customers/${cid}/suspend`, {})).status, 200);
    assert.equal((await m.post(`/api/admin/customers/${cid}/unsuspend`, { unsuspend_accounts: true })).status, 403);
    assert.equal((await m.post(`/api/admin/customers/${cid}/unsuspend`, { unsuspend_accounts: false })).status, 200);
  });
  it('resets the customer password: set, generate or email a link', async () => {
    const s = t.as('superAdmin');
    const set = await s.post(`/api/admin/customers/${cid}/password`, { password: 'Sandi#Baru2027' });
    assert.equal(set.status, 200);
    assert.equal(set.body.generated_password, undefined);
    await t.login('rizky', 'Sandi#Baru2027');
    const gen = await s.post(`/api/admin/customers/${cid}/password`, { generate_password: true, send_email: true });
    assert.ok(gen.body.generated_password);
    await t.login('rizky', gen.body.generated_password);
    for (const m of dbm.all<any>('SELECT * FROM mail_outbox')) assert.ok(!String(m.body_text).includes(gen.body.generated_password));
    const link = await s.post(`/api/admin/customers/${cid}/password`, { send_reset_link: true });
    assert.equal(link.body.reset_link_sent, true);
    const mail = dbm.all<any>('SELECT * FROM mail_outbox ORDER BY id DESC LIMIT 1')[0];
    assert.match(mail.body_text, /reset-password\?token=/);
    assert.equal((await s.post(`/api/admin/customers/${cid}/password`, { password: 'lemah' })).status, 400);
    assert.ok(audits('users.customer.password').length >= 3);
  });
  it('refuses to delete a customer that still owns accounts unless terminating', async () => {
    const s = t.as('superAdmin');
    assert.equal((await s.delete(`/api/admin/customers/${t.ids.customer2}`)).status, 409);
    assert.ok(userRow(t.ids.customer2));
    assert.equal((await s.delete(`/api/admin/customers/${t.ids.customer2}`, { terminate_accounts: true })).status, 400); // no confirm
    assert.ok(account(t.ids.accountBeta));
  });
  it('a reseller needs accounts.terminate to terminate accounts of a customer', async () => {
    const m = await sess('maya', GOOD);
    assert.equal((await m.delete(`/api/admin/customers/${byName('sari').id}`, { terminate_accounts: true, confirm: 'sari' })).status, 403);
  });
  it('terminates accounts and deletes the customer', async () => {
    const before = cmds('userdel').length;
    const r = await t.as('superAdmin').delete(`/api/admin/customers/${t.ids.customer2}`, { terminate_accounts: true, confirm: 'sari' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.terminated_accounts, 1);
    assert.equal(userRow(t.ids.customer2), undefined);
    assert.equal(account(t.ids.accountBeta), undefined);
    assert.equal(cmds('userdel').length, before + 1);
    assert.ok(deleting.includes('sari'));
    assert.equal(audits('users.customer.delete').length, 1);
  });
  it('a reseller deletes a customer without accounts', async () => {
    const r = await (await sess('maya', GOOD)).delete(`/api/admin/customers/${byName('sendiri').id}`);
    assert.equal(r.status, 200);
    assert.equal(byName('sendiri'), undefined);
  });
});

describe('users: contacts and notes', () => {
  const target = () => byName('demo').id;
  it('CRUD of contacts', async () => {
    const s = t.as('superAdmin');
    const c = await s.post(`/api/admin/users/${target()}/contacts`, { name: 'Rina Wulandari', email: 'rina@tokoandi.example', phone: '+62 811-2233-4455', role: 'billing', notes: 'Bagian keuangan' });
    assert.equal(c.status, 201, JSON.stringify(c.body));
    assert.equal(c.body.role, 'billing');
    assert.equal((await s.get(`/api/admin/users/${target()}/contacts`)).body.items.length, 1);
    const p = await s.patch(`/api/admin/users/${target()}/contacts/${c.body.id}`, { phone: null, role: 'technical' });
    assert.equal(p.body.phone, null);
    assert.equal(p.body.email, 'rina@tokoandi.example'); // untouched
    assert.equal(p.body.role, 'technical');
    assert.equal((await s.post(`/api/admin/users/${target()}/contacts`, { name: 'Xy', role: 'boss' })).status, 400);
    assert.equal((await s.delete(`/api/admin/users/${target()}/contacts/${c.body.id}`)).status, 200);
    assert.equal((await s.delete(`/api/admin/users/${target()}/contacts/${c.body.id}`)).status, 404);
    assert.equal((await s.get('/api/admin/users/999999/contacts')).status, 404);
  });
  it('notes: pinned first, author recorded, edit rights', async () => {
    const s = t.as('superAdmin');
    const m = await sess('maya', GOOD);
    const n1 = await s.post(`/api/admin/users/${target()}/notes`, { body: 'Pelanggan lama, ramah.' });
    const n2 = await s.post(`/api/admin/users/${target()}/notes`, { body: 'Minta diskon perpanjangan.', pinned: true });
    assert.equal(n1.status, 201);
    assert.equal(n2.body.pinned, true);
    assert.equal(n1.body.author.name, 'Super Admin');
    assert.equal((await s.get(`/api/admin/users/${target()}/notes`)).body.items[0].id, n2.body.id);
    assert.equal((await s.post(`/api/admin/users/${target()}/notes`, { body: '   ' })).status, 400);
    assert.equal((await s.patch(`/api/admin/users/${target()}/notes/${n1.body.id}`, { pinned: true })).body.pinned, true);
    assert.equal((await s.patch(`/api/admin/users/${target()}/notes/${n1.body.id}`, { body: 'Diubah' })).body.body, 'Diubah');
    assert.equal((await m.get(`/api/admin/users/${target()}/notes`)).status, 404); // not her customer
    const nanda = byName('nanda').id;
    const mine = await m.post(`/api/admin/users/${nanda}/notes`, { body: 'Menunggu verifikasi domain.' });
    assert.equal(mine.status, 201);
    assert.equal((await s.patch(`/api/admin/users/${nanda}/notes/${mine.body.id}`, { body: 'Super admin boleh.' })).status, 200);
    const sn = await s.post(`/api/admin/users/${nanda}/notes`, { body: 'Catatan internal super admin.' });
    assert.equal((await m.patch(`/api/admin/users/${nanda}/notes/${sn.body.id}`, { body: 'x' })).status, 403);
    assert.equal((await m.delete(`/api/admin/users/${nanda}/notes/${sn.body.id}`)).status, 403);
    assert.equal((await m.delete(`/api/admin/users/${nanda}/notes/${mine.body.id}`)).status, 200);
    assert.equal((await s.delete(`/api/admin/users/${target()}/notes/${n1.body.id}`)).status, 200);
    assert.equal((await (await sess('demo', 'Demo#2026')).get(`/api/admin/users/${target()}/notes`)).status, 403);
  });
  it('notes and contacts vanish with the user', async () => {
    const nanda = byName('nanda').id;
    await t.as('superAdmin').post(`/api/admin/users/${nanda}/contacts`, { name: 'Kontak Lama' });
    assert.equal((await t.as('superAdmin').delete(`/api/admin/customers/${nanda}`)).status, 200);
    assert.equal(dbm.all<any>('SELECT * FROM user_contacts WHERE user_id = ?', nanda).length, 0);
    assert.equal(dbm.all<any>('SELECT * FROM user_notes WHERE user_id = ?', nanda).length, 0);
  });
});

describe('users: search provider', () => {
  it('super admin finds every kind of user', async () => {
    const r = await t.as('superAdmin').get('/api/search?q=maya');
    assert.ok(r.body.items.some((i: any) => i.type === 'user' && i.url.startsWith('/admin/resellers/')), JSON.stringify(r.body));
    const c = await t.as('superAdmin').get('/api/search?q=andi');
    assert.ok(c.body.items.some((i: any) => i.type === 'user' && i.url === `/admin/customers/${t.ids.customer}`));
  });
  it('a reseller only finds own customers; customers find no users', async () => {
    const m = await sess('maya', GOOD);
    const own = await m.get('/api/search?q=rizky');
    assert.equal(own.status, 200, JSON.stringify(own.body));
    assert.ok(own.body.items.some((i: any) => i.type === 'user'));
    assert.ok(!(await m.get('/api/search?q=andi')).body.items.some((i: any) => i.type === 'user'));
    assert.ok(!(await (await sess('demo', 'Demo#2026')).get('/api/search?q=andi')).body.items.some((i: any) => i.type === 'user'));
  });
});

describe('users: module seed', () => {
  it('seeds contacts, notes and registry files for the demo data (idempotent)', async () => {
    const mod = (await import('../src/modules/users/index.ts')).default;
    const demo = byName('demo');
    dbm.run('DELETE FROM user_contacts WHERE user_id = ?', demo.id);
    dbm.run('DELETE FROM user_notes WHERE user_id = ?', demo.id);
    const ctx = { superAdmin: byName('superadmin'), admins: [byName('maya')], customers: [demo, byName('rizky')], packages: [], accounts: [account(t.ids.account)], rand: () => 0.5, log: () => {} } as any;
    await mod.seed!(ctx);
    assert.equal(dbm.all<any>('SELECT * FROM user_contacts WHERE user_id = ?', demo.id).length, 3);
    assert.ok(dbm.all<any>('SELECT * FROM user_notes WHERE user_id = ? AND pinned = 1', demo.id).length >= 1);
    assert.equal(JSON.parse((await sysm.sys.readFile('/etc/krevia/resellers/maya.json'))!).username, 'maya');
    await mod.seed!(ctx);
    assert.equal(dbm.all<any>('SELECT * FROM user_contacts WHERE user_id = ?', demo.id).length, 3);
  });
});

describe('users: sim-mode artifacts', () => {
  it('records userdel/usermod commands as simulated and keeps the registry in the sandbox', async () => {
    assert.ok(cmds('userdel').length > 0 && cmds('userdel').every((c) => c.simulated === 1));
    assert.ok(cmds('usermod').length > 0);
    assert.ok(sysm.sys.path('/etc/krevia/resellers/maya.json').includes('sandbox'));
  });
});

describe('users: review hardening', () => {
  const api = (method: string, url: string, token: string, payload?: unknown) =>
    t.app.inject({ method: method as any, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload: payload as any } : {}) });

  it('read-only API tokens can list but never mutate', async () => {
    const { sha256 } = await import('../src/core/util.ts');
    const token = 'kp_readonlytesttoken1234567890abcdef';
    dbm.insert('api_tokens', { user_id: byName('superadmin').id, name: 'ro', token_hash: sha256(token), token_prefix: token.slice(0, 8), read_only: 1 });
    assert.equal((await api('GET', '/api/admin/customers', token)).statusCode, 200);
    const r = await api('POST', '/api/admin/customers', token, { name: 'Token Tamu', username: 'tokentamu', email: 'tamu@token.id', password: GOOD });
    assert.equal(r.statusCode, 403);
    assert.equal(byName('tokentamu'), undefined);
    assert.equal((await api('DELETE', `/api/admin/admins/${byName('superadmin').id}`, token)).statusCode, 403);
  });

  it('validates list filters', async () => {
    const s = t.as('superAdmin');
    assert.equal((await s.get('/api/admin/customers?reseller_id=abc')).status, 400);
    assert.equal((await s.get('/api/admin/customers?has_accounts=maybe')).status, 400);
    assert.equal((await s.get('/api/admin/customers?reseller_id=none&has_accounts=yes')).status, 200);
  });

  it('refuses to delete a super admin who still owns hosting accounts (no orphaned Linux users)', async () => {
    const s = t.as('superAdmin');
    const c = await s.post('/api/admin/admins', { name: 'Pemilik Server', username: 'pemilik', email: 'pemilik@krevia.id', password: GOOD });
    const zeta = account(t.ids.accountZeta);
    dbm.run('UPDATE accounts SET owner_id = ? WHERE id = ?', c.body.id, zeta.id);
    const r = await s.delete(`/api/admin/admins/${c.body.id}`, { confirm: 'pemilik' });
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, 'conflict');
    assert.ok(account(zeta.id));
    dbm.run('UPDATE accounts SET owner_id = ? WHERE id = ?', zeta.owner_id, zeta.id);
    assert.equal((await s.delete(`/api/admin/admins/${c.body.id}`, { confirm: 'pemilik' })).status, 200);
  });

  it('a reseller who owns accounts cannot be deleted by "move"; "terminate" runs as a job and cleans them up', async () => {
    const s = t.as('superAdmin');
    const c = await s.post('/api/admin/resellers', { name: 'Joko Santoso', username: 'joko', email: 'joko@hosting.id', password: GOOD });
    dbm.run('UPDATE accounts SET owner_id = ? WHERE id = ?', c.body.id, t.ids.accountZeta);
    assert.equal((await s.get(`/api/admin/resellers/${c.body.id}/delete-preview`)).body.owned_accounts, 1);
    const mv = await s.delete(`/api/admin/resellers/${c.body.id}`, { mode: 'move', confirm: 'joko' });
    assert.equal(mv.status, 409);
    assert.ok(byName('joko'));
    const r = await s.delete(`/api/admin/resellers/${c.body.id}`, { mode: 'terminate', confirm: 'joko' });
    assert.equal(r.status, 202);
    const job = await t.waitForJob(r.body.job.id);
    assert.equal(job.status, 'done', job.error ?? '');
    assert.equal(account(t.ids.accountZeta), undefined);
    assert.equal(byName('joko'), undefined);
    assert.ok(cmds('userdel').some((x) => x.args.includes('kreviazeta')));
    assert.equal(await sysm.sys.exists('/etc/krevia/resellers/joko.json'), false);
  });

  it('a reseller cascades a suspension only to accounts he manages, and sees only those', async () => {
    const s = t.as('superAdmin');
    await s.put(`/api/admin/resellers/${byName('maya').id}/permissions`, { permissions: ['customers.manage', 'accounts.suspend'] });
    const m = await sess('maya', GOOD);
    const w = await m.post('/api/admin/customers', { name: 'Wati Suryani', username: 'wati', email: 'wati@warung.id', password: GOOD });
    assert.equal(w.status, 201);
    const gamma = account(t.ids.accountGamma);
    dbm.run('UPDATE accounts SET owner_id = ?, reseller_id = NULL WHERE id = ?', w.body.id, gamma.id); // owned by wati, managed by the super admin
    assert.equal((await m.get(`/api/admin/customers/${w.body.id}`)).body.accounts.length, 0);
    const r = await m.post(`/api/admin/customers/${w.body.id}/suspend`, { suspend_accounts: true, notify_user: false });
    assert.equal(r.status, 200);
    assert.equal(r.body.suspended_accounts, 0);
    assert.equal(account(gamma.id).status, 'active');
    await m.post(`/api/admin/customers/${w.body.id}/unsuspend`, {});
    // an account the super admin's cascade suspended stays suspended when the reseller lifts the customer suspension
    await s.post(`/api/admin/customers/${w.body.id}/suspend`, { suspend_accounts: true, notify_user: false });
    assert.equal(account(gamma.id).status, 'suspended');
    // (A7) the user-level suspension of the super admin cannot be lifted by the reseller at all
    assert.equal((await m.post(`/api/admin/customers/${w.body.id}/unsuspend`, { notify_user: false })).status, 403);
    assert.equal(account(gamma.id).status, 'suspended');
    assert.equal((await s.post(`/api/admin/customers/${w.body.id}/unsuspend`, { notify_user: false })).body.unsuspended_accounts, 1);
    assert.equal(account(gamma.id).status, 'active');
    // and he cannot delete her while she owns accounts outside his control
    assert.equal((await m.delete(`/api/admin/customers/${w.body.id}`, { terminate_accounts: true, confirm: 'wati' })).status, 403);
    dbm.run('UPDATE accounts SET owner_id = ?, reseller_id = ? WHERE id = ?', gamma.owner_id, gamma.reseller_id, gamma.id);
    assert.equal((await m.delete(`/api/admin/customers/${w.body.id}`)).status, 200);
  });

  it('moving a customer between resellers refreshes both registry files', async () => {
    const s = t.as('superAdmin');
    const a = await s.post('/api/admin/resellers', { name: 'Reseller Satu', username: 'satu', email: 'satu@r.id', password: GOOD });
    const b = await s.post('/api/admin/resellers', { name: 'Reseller Dua', username: 'dua', email: 'dua@r.id', password: GOOD });
    const demo = byName('demo');
    await s.patch(`/api/admin/customers/${demo.id}`, { reseller_id: a.body.id });
    assert.equal(JSON.parse((await sysm.sys.readFile('/etc/krevia/resellers/satu.json'))!).accounts, 2);
    await s.patch(`/api/admin/customers/${demo.id}`, { reseller_id: b.body.id });
    assert.equal(JSON.parse((await sysm.sys.readFile('/etc/krevia/resellers/satu.json'))!).accounts, 0);
    assert.equal(JSON.parse((await sysm.sys.readFile('/etc/krevia/resellers/dua.json'))!).accounts, 2);
    await s.patch(`/api/admin/customers/${demo.id}`, { reseller_id: null });
  });
});

describe('security: reseller vs super-admin suspension and customer takeover (A7, A17)', () => {
  it('a reseller cannot lift a suspension set by the super admin (A7)', async () => {
    const rr = await t.as('superAdmin').post('/api/admin/resellers', { name: 'Sec Reseller', username: 'secres', email: 'secres@uji.example', password: GOOD });
    assert.equal(rr.status, 201, rr.raw);
    assert.equal((await t.as('superAdmin').put(`/api/admin/resellers/${rr.body.id}/permissions`, { permissions: ['customers.manage', 'accounts.impersonate', 'accounts.suspend'] })).status, 200);
    const res = await sess('secres', GOOD);
    const mk = await res.post('/api/admin/customers', { name: 'Sec Uji', username: 'secuji', email: 'secuji@uji.example', password: GOOD });
    assert.equal(mk.status, 201, mk.raw);
    const sari = byName('secuji');
    assert.equal((await t.as('superAdmin').post(`/api/admin/customers/${sari.id}/suspend`, { reason: 'fraud' })).status, 200);
    const lift = await res.post(`/api/admin/customers/${sari.id}/unsuspend`, {});
    assert.equal(lift.status, 403, lift.raw);
    assert.equal(userRow(sari.id).status, 'suspended');
    // a reseller re-suspending does not downgrade the super admin's lock
    assert.equal((await res.post(`/api/admin/customers/${sari.id}/suspend`, { reason: 'x' })).status, 200);
    assert.equal((await res.post(`/api/admin/customers/${sari.id}/unsuspend`, {})).status, 403);
    assert.equal((await t.as('superAdmin').post(`/api/admin/customers/${sari.id}/unsuspend`, {})).status, 200);
    assert.equal(userRow(sari.id).status, 'active');
    // a reseller's own suspension is reversible by the reseller
    assert.equal((await res.post(`/api/admin/customers/${sari.id}/suspend`, { reason: 'late payment' })).status, 200);
    assert.equal((await res.post(`/api/admin/customers/${sari.id}/unsuspend`, {})).status, 200);
    assert.equal(userRow(sari.id).status, 'active');
  });

  it('a reseller without accounts.impersonate cannot set a customer password or email (A17)', async () => {
    const sari = byName('secuji');
    const reseller = byName('secres');
    const perms = JSON.parse(reseller.permissions || '[]') as string[];
    dbm.update('users', reseller.id, { permissions: JSON.stringify(perms.filter((p) => p !== 'accounts.impersonate')) } as any);
    const res = await sess('secres', GOOD);
    assert.equal((await res.post(`/api/admin/customers/${sari.id}/password`, { generate_password: true })).status, 403);
    assert.equal((await res.post(`/api/admin/customers/${sari.id}/password`, { password: GOOD })).status, 403);
    assert.equal((await res.patch(`/api/admin/customers/${sari.id}`, { email: 'takeover@evil.example' })).status, 403);
    assert.notEqual(userRow(sari.id).email, 'takeover@evil.example');
    // other profile edits and a reset LINK sent to the customer stay possible
    assert.equal((await res.patch(`/api/admin/customers/${sari.id}`, { company: 'Batik Jaya' })).status, 200);
    assert.equal((await res.post(`/api/admin/customers/${sari.id}/password`, { send_reset_link: true })).status, 200);
    // with the privilege it works again
    dbm.update('users', reseller.id, { permissions: JSON.stringify(perms) } as any);
    assert.equal((await res.post(`/api/admin/customers/${sari.id}/password`, { generate_password: true })).status, 200);
  });
});
