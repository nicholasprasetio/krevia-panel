import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { setupTest, type TestContext } from './helpers.ts';

let t: TestContext;
// core modules are imported after setupTest() (the helper must set the data dir first)
let dbm: typeof import('../src/core/db.ts');
let sysm: typeof import('../src/core/system.ts');
let webm: typeof import('../src/core/webserver.ts');

const STRONG = 'Sandi#Kuat2026';
const A = (p = '') => `/api/admin/accounts${p}`;

before(async () => {
  t = await setupTest({ only: ['accounts', 'domains'] });
  dbm = await import('../src/core/db.ts');
  sysm = await import('../src/core/system.ts');
  webm = await import('../src/core/webserver.ts');
  const features = await import('../src/core/features.ts');
  features.registerFeature({ key: 'testfeat', group: 'tests', label: { id: 'Fitur uji', en: 'Test feature' } });
  features.registerFeature({ key: 'otherfeat', group: 'tests', label: { id: 'Fitur lain', en: 'Other feature' } });
});
after(async () => {
  await t.close();
});

const cmds = (accountId: number | null, command?: string) =>
  dbm.all<any>(`SELECT * FROM system_commands WHERE account_id ${accountId === null ? 'IS NULL' : '= ?'}${command ? ' AND command = ?' : ''} ORDER BY id`, ...(accountId === null ? [] : [accountId]), ...(command ? [command] : []));
const setUser = (id: number, patch: Record<string, unknown>) => dbm.update('users', id, patch as any);
const userRow = (id: number) => dbm.get<any>('SELECT * FROM users WHERE id = ?', id)!;

let seq = 0;
/** Create a throw-away account as super admin (existing owner = customer2 `sari`, which belongs to reseller `reseller`). */
async function makeAccount(opts: { packageId?: number; owner?: number; as?: 'superAdmin' | 'admin' | 'admin2'; body?: Record<string, unknown> } = {}) {
  seq++;
  const as = opts.as ?? 'superAdmin';
  const pkg = opts.packageId ?? (dbm.get<any>("SELECT id FROM packages WHERE name = 'Starter'")!.id as number);
  const res = await t.as(as).post(A(), {
    domain: `tes${seq}-krevia.id`,
    username: `tes${seq}acc`,
    package_id: pkg,
    owner_id: opts.owner ?? (as === 'admin2' ? t.seed.customers.find((c: any) => c.username === 'agus')!.id : t.ids.customer2),
    ...(opts.body ?? {}),
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.account as any;
}

describe('GET /api/accounts (customer)', () => {
  it('lists only the accounts of the logged-in customer', async () => {
    const res = await t.as('customer').get('/api/accounts');
    assert.equal(res.status, 200);
    assert.equal(res.body.total, 2);
    assert.deepEqual(res.body.items.map((a: any) => a.username).sort(), ['kreviademo', 'kreviagamma']);
    const demo = res.body.items.find((a: any) => a.username === 'kreviademo');
    assert.equal(demo.package.name, 'Bisnis');
    assert.equal(typeof demo.disk_limit_mb, 'number');
    assert.equal(demo.shell_access, true);
    assert.equal(res.body.pages, 1);
  });

  it('supports search, status filter and pagination', async () => {
    const c = t.as('customer');
    assert.equal((await c.get('/api/accounts?search=gamma')).body.total, 1);
    assert.equal((await c.get('/api/accounts?search=tidak-ada-xyz')).body.total, 0);
    assert.equal((await c.get('/api/accounts?status=suspended')).body.total, 0);
    const page = await c.get('/api/accounts?perPage=1&page=2');
    assert.equal(page.body.items.length, 1);
    assert.equal(page.body.pages, 2);
  });

  it('escapes LIKE wildcards in the search term', async () => {
    assert.equal((await t.as('customer').get('/api/accounts?search=%25')).body.total, 0);
  });

  it('requires login', async () => {
    assert.equal((await t.anonymous.get('/api/accounts')).status, 401);
  });
});

describe('GET /api/accounts/:accountId (contract)', () => {
  it('returns the documented shape', async () => {
    const res = await t.as('customer').get(`/api/accounts/${t.ids.account}`);
    assert.equal(res.status, 200);
    const a = res.body;
    assert.equal(a.username, 'kreviademo');
    assert.equal(a.primary_domain, 'krevia-demo.id');
    assert.equal(a.status, 'active');
    assert.equal(a.owner.username, 'demo');
    assert.equal(a.owner.email, 'andi@tokoandi.example');
    assert.equal(a.reseller, null);
    assert.equal(a.package.name, 'Bisnis');
    assert.equal(a.home_dir, '/home/kreviademo');
    assert.equal(a.shell_access, true);
    assert.equal(a.limits.disk_mb, 10240);
    assert.equal(a.limits.max_email_accounts, 50);
    for (const k of ['disk_mb', 'inodes', 'bandwidth_mb', 'domains', 'subdomains', 'aliases']) assert.equal(typeof a.usage[k], 'number', k);
    assert.ok(Array.isArray(a.features));
    assert.ok(a.features.includes('testfeat'));
    assert.ok(a.server.hostname && a.server.ns1 && a.server.ns2);
    assert.ok(Array.isArray(a.allowed_php_versions));
    assert.equal('password' in a, false);
    assert.equal('overrides' in a, false, 'admin-only data must not leak to customers');
  });

  it('shows the reseller of a reseller-managed account', async () => {
    const res = await t.as('customer2').get(`/api/accounts/${t.ids.accountBeta}`);
    assert.equal(res.body.reseller.username, 'reseller');
  });

  it('features = registered keys minus the ones disabled by the package', async () => {
    const pkg = await t.as('superAdmin').post('/api/admin/packages', { name: 'Tanpa Fitur Uji', disabled_features: ['testfeat'] });
    assert.equal(pkg.status, 201);
    const acc = await makeAccount({ packageId: pkg.body.id });
    const res = await t.as('customer2').get(`/api/accounts/${acc.id}`);
    assert.ok(!res.body.features.includes('testfeat'));
    assert.ok(res.body.features.includes('otherfeat'));
  });

  it('answers 404 for foreign and unknown accounts, 401 when anonymous', async () => {
    assert.equal((await t.as('customer').get(`/api/accounts/${t.ids.accountBeta}`)).status, 404);
    assert.equal((await t.as('customer').get('/api/accounts/999999')).status, 404);
    assert.equal((await t.as('customer').get('/api/accounts/abc')).status, 404);
    assert.equal((await t.as('admin').get(`/api/accounts/${t.ids.account}`)).status, 404, 'a reseller cannot read a direct customer of the super admin');
    assert.equal((await t.anonymous.get(`/api/accounts/${t.ids.account}`)).status, 401);
  });

  it('reflects per-account overrides in limits', async () => {
    const saved = dbm.get<any>('SELECT overrides FROM accounts WHERE id = ?', t.ids.accountGamma)!.overrides;
    dbm.update('accounts', t.ids.accountGamma, { overrides: { disk_mb: 7777 } });
    const res = await t.as('customer').get(`/api/accounts/${t.ids.accountGamma}`);
    assert.equal(res.body.limits.disk_mb, 7777);
    dbm.update('accounts', t.ids.accountGamma, { overrides: JSON.parse(saved) });
  });
});

describe('authorization of admin routes', () => {
  it('customers get 403 on every admin route', async () => {
    const c = t.as('customer');
    const id = t.ids.account;
    for (const [m, url] of [
      ['get', A()], ['get', A('/stats')], ['get', A('/meta')], ['get', A('/owners')], ['get', A(`/${id}`)], ['get', A(`/${id}/activity`)],
      ['get', A(`/${id}/commands`)], ['get', A(`/${id}/domains`)], ['get', A(`/${id}/limits`)], ['get', '/api/admin/packages'], ['get', '/api/admin/packages/features'],
    ] as const) {
      assert.equal((await c[m](url)).status, 403, `${m} ${url}`);
    }
    for (const [m, url] of [
      ['post', A()], ['post', A('/bulk')], ['patch', A(`/${id}`)], ['delete', A(`/${id}`)], ['post', A(`/${id}/suspend`)], ['post', A(`/${id}/unsuspend`)],
      ['post', A(`/${id}/package`)], ['post', A(`/${id}/password`)], ['post', A(`/${id}/shell`)], ['put', A(`/${id}/limits`)], ['post', A(`/${id}/rebuild`)],
      ['post', '/api/admin/packages'], ['patch', '/api/admin/packages/1'], ['delete', '/api/admin/packages/1'], ['post', '/api/admin/packages/1/clone'],
    ] as const) {
      assert.equal((await c[m](url, {})).status, 403, `${m} ${url}`);
    }
  });

  it('anonymous users get 401', async () => {
    assert.equal((await t.anonymous.get(A())).status, 401);
    assert.equal((await t.anonymous.get('/api/admin/packages')).status, 401);
  });

  it('a reseller only sees and reaches own customers accounts', async () => {
    const res = await t.as('admin').get(A('?perPage=100'));
    assert.equal(res.status, 200);
    const names = res.body.items.map((a: any) => a.username);
    assert.ok(names.includes('kreviabeta') && names.includes('kreviadelta'));
    assert.ok(!names.includes('kreviademo') && !names.includes('kreviaepsilon'));
    assert.equal((await t.as('admin').get(A(`/${t.ids.account}`))).status, 404);
    assert.equal((await t.as('admin').get(A(`/${t.ids.accountEpsilon}`))).status, 404);
    assert.equal((await t.as('admin').post(A(`/${t.ids.accountEpsilon}/suspend`), {})).status, 404);
    assert.equal((await t.as('admin').delete(A(`/${t.ids.accountEpsilon}`), { confirm: 'kreviaepsilon' })).status, 404);
  });
});

describe('admin account list', () => {
  it('super admin sees everything with owner, reseller and package', async () => {
    const res = await t.as('superAdmin').get(A('?perPage=100'));
    assert.ok(res.body.total >= 6);
    const beta = res.body.items.find((a: any) => a.username === 'kreviabeta');
    assert.equal(beta.owner.username, 'sari');
    assert.equal(beta.reseller.username, 'reseller');
    assert.equal(beta.package.name, 'Nusantara Basic');
    assert.equal(typeof beta.disk_limit_mb, 'number');
  });

  it('filters by status, package, reseller, owner and search', async () => {
    const s = t.as('superAdmin');
    const suspended = await s.get(A('?status=suspended'));
    assert.ok(suspended.body.items.some((a: any) => a.username === 'kreviaepsilon'));
    assert.ok(suspended.body.items.every((a: any) => a.status === 'suspended'));
    const pro = dbm.get<any>("SELECT id FROM packages WHERE name = 'Pro'")!.id;
    assert.deepEqual((await s.get(A(`?package_id=${pro}`))).body.items.map((a: any) => a.username), ['kreviazeta']);
    const direct = await s.get(A('?reseller_id=none&perPage=100'));
    assert.ok(direct.body.items.every((a: any) => a.reseller === null));
    const byReseller = await s.get(A(`?reseller_id=${t.ids.admin}&perPage=100`));
    assert.ok(byReseller.body.items.every((a: any) => a.reseller?.id === t.ids.admin));
    assert.equal((await s.get(A(`?owner_id=${t.ids.customer}`))).body.total, 2);
    assert.equal((await s.get(A('?search=krevia-delta'))).body.total, 1);
    assert.equal((await s.get(A('?search=tokoandi.id'))).body.items[0]?.username, 'kreviademo', 'search also matches addon domains');
    assert.equal((await s.get(A('?search=andi%40tokoandi'))).body.items.length >= 1, true, 'owner email');
  });

  it('sorts by disk usage in both directions and paginates', async () => {
    const asc = await t.as('superAdmin').get(A('?sort=disk&order=asc&perPage=100'));
    const desc = await t.as('superAdmin').get(A('?sort=disk&order=desc&perPage=100'));
    const a = asc.body.items.map((x: any) => x.disk_used_mb);
    assert.deepEqual(a, [...a].sort((x, y) => x - y));
    assert.deepEqual(desc.body.items.map((x: any) => x.disk_used_mb), [...a].reverse());
    const p1 = await t.as('superAdmin').get(A('?perPage=2&page=1&sort=username'));
    assert.equal(p1.body.items.length, 2);
    assert.ok(p1.body.pages >= 3);
    assert.equal((await t.as('superAdmin').get(A('?sort=drop%20table&order=asc'))).status, 200, 'unknown sort keys fall back');
  });

  it('stats reflect the scope', async () => {
    const s = await t.as('superAdmin').get(A('/stats'));
    assert.ok(s.body.total >= 6);
    assert.ok(s.body.by_status.suspended >= 1);
    const r = await t.as('admin').get(A('/stats'));
    assert.ok(r.body.total >= 2 && r.body.total < s.body.total);
    assert.equal(r.body.reseller.limits.max_accounts, 50);
  });

  it('wizard meta: packages are limited for a reseller, resellers listed for super admin', async () => {
    const s = await t.as('superAdmin').get(A('/meta'));
    assert.ok(s.body.packages.some((p: any) => p.name === 'Bisnis'));
    assert.ok(!s.body.packages.some((p: any) => p.name === 'Nusantara Basic'), 'reseller packages are not offered for direct accounts');
    assert.ok(s.body.resellers.some((r: any) => r.username === 'reseller' && r.capacity.limits.max_accounts === 50));
    assert.equal(s.body.can.change_reseller, true);
    const r = await t.as('admin').get(A('/meta'));
    assert.ok(r.body.packages.some((p: any) => p.name === 'Nusantara Basic'));
    assert.ok(r.body.packages.some((p: any) => p.name === 'Starter'));
    assert.equal(r.body.reseller.limits.disk_mb, 102400);
    assert.equal(r.body.can.change_reseller, false);
    assert.ok(r.body.ips.length >= 1);
    const s2 = await t.as('superAdmin').get(A(`/meta?reseller_id=${t.ids.admin}`));
    assert.ok(s2.body.packages.some((p: any) => p.name === 'Nusantara Basic'));
  });

  it('owners picker is scoped', async () => {
    const r = await t.as('admin').get(A('/owners'));
    assert.deepEqual(r.body.items.map((o: any) => o.username).sort(), ['dewi', 'sari']);
    const s = await t.as('superAdmin').get(A('/owners?search=andi'));
    assert.equal(s.body.items[0].username, 'demo');
    assert.equal(s.body.items[0].account_count, 2);
  });

  it('suggest-username derives a free, valid name from the domain', async () => {
    const res = await t.as('superAdmin').get(A('/suggest-username?domain=Toko-Sinar-Jaya.co.id'));
    assert.equal(res.body.username, 'tokosinarjay');
    const taken = await t.as('superAdmin').get(A('/suggest-username?domain=kreviademo.com'));
    assert.equal(taken.body.username, 'kreviademo2');
    assert.equal((await t.as('superAdmin').get(A('/suggest-username?domain=123.id'))).body.username.match(/^[a-z][a-z0-9]{2,15}$/) !== null, true);
    const chk = await t.as('superAdmin').get(A('/suggest-username?username=kreviademo'));
    assert.equal(chk.body.available, false);
    assert.equal((await t.as('superAdmin').get(A('/suggest-username?username=root'))).body.valid, false);
    assert.equal((await t.as('superAdmin').get(A('/suggest-username?username=freshname'))).body.available, true);
    assert.equal((await t.as('superAdmin').get(A('/suggest-username'))).status, 400);
  });
});

describe('create account', () => {
  it('provisions an account for an existing customer (sim artifacts)', async () => {
    const pkgId = dbm.get<any>("SELECT id FROM packages WHERE name = 'Bisnis'")!.id;
    const res = await t.as('superAdmin').post(A(), {
      domain: 'Warung-Sate.ID',
      username: 'warungsate',
      owner_id: t.ids.customer,
      package_id: pkgId,
      notes: 'Pelanggan baru dari kampanye Instagram.',
      next_due_date: '2027-01-15',
      billing_cycle: 'yearly',
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const a = res.body.account;
    assert.equal(a.primary_domain, 'warung-sate.id');
    assert.equal(a.username, 'warungsate');
    assert.equal(a.status, 'active');
    assert.equal(a.owner.username, 'demo');
    assert.equal(a.reseller, null);
    assert.equal(a.package.name, 'Bisnis');
    assert.equal(a.notes, 'Pelanggan baru dari kampanye Instagram.');
    assert.equal(a.next_due_date, '2027-01-15');
    assert.equal(a.billing_cycle, 'yearly');
    assert.equal(a.shell_access, true, 'inherits shell access from the package');
    assert.equal(a.domains.length, 1);
    assert.equal(typeof res.body.password, 'string', 'generated password is revealed once');
    assert.ok(res.body.password.length >= 16);
    assert.equal(res.body.owner_created, null);
    assert.ok(a.links.hosting.endsWith(`/${a.id}`));
    assert.equal(a.links.impersonate, `/api/auth/impersonate/${t.ids.customer}`);

    // sim artifacts: commands + files
    const names = cmds(a.id).map((c) => c.command);
    assert.ok(names.includes('useradd'));
    assert.ok(names.includes('chpasswd'));
    assert.ok(names.includes('setquota'));
    const chpasswd = cmds(a.id, 'chpasswd')[0];
    assert.deepEqual(JSON.parse(chpasswd.args), ['[redacted]']);
    assert.ok(!JSON.stringify(cmds(a.id)).includes(res.body.password), 'password never lands in the command log');
    assert.match((await sysm.sys.readFile('/home/warungsate/public_html/index.html')) ?? '', /warung-sate\.id/);
    assert.match((await sysm.sys.readFile(webm.siteConfPath('warung-sate.id'))) ?? '', /server_name/);
    assert.ok(await sysm.sys.exists('/home/warungsate/logs'));
    // customer sees it immediately
    assert.equal((await t.as('customer').get(`/api/accounts/${a.id}`)).status, 200);
    // audit
    const audit = dbm.get<any>("SELECT * FROM audit_log WHERE action = 'accounts.create' AND account_id = ?", a.id);
    assert.equal(audit.username, 'superadmin');
    assert.ok(!audit.details.includes(res.body.password));
  });

  it('uses a supplied password (not echoed back) and a welcome email is queued', async () => {
    const res = await t.as('superAdmin').post(A(), { domain: 'sandi-sendiri.id', owner_id: t.ids.customer2, package_id: dbm.get<any>("SELECT id FROM packages WHERE name = 'Starter'")!.id, password: STRONG });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.password, null);
    assert.equal(res.body.account.username, 'sandisendiri', 'username suggested from the domain');
    assert.equal(res.body.account.reseller.username, 'reseller', 'reseller follows the customer');
    const mail = dbm.get<any>("SELECT * FROM mail_outbox WHERE to_address = 'sari@batikjaya.example' ORDER BY id DESC");
    assert.ok(mail, 'welcome mail queued');
    assert.ok(mail.body_text.includes('sandi-sendiri.id'));
    assert.ok(!mail.body_text.includes(STRONG), 'credentials are not emailed unless asked');
  });

  it('reseller creates an account with a brand new customer', async () => {
    const pkgId = dbm.get<any>("SELECT id FROM packages WHERE name = 'Nusantara Basic'")!.id;
    const res = await t.as('admin').post(A(), {
      domain: 'bakso-pak-kumis.id',
      package_id: pkgId,
      php_version: '8.3',
      new_owner: { username: 'pakkumis', email: 'kumis@bakso.example', name: 'Pak Kumis', company: 'Bakso Pak Kumis' },
      send_credentials: true,
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.account.reseller.id, t.ids.admin);
    assert.equal(res.body.account.php_version, '8.3');
    assert.equal(res.body.owner_created.username, 'pakkumis');
    assert.ok(res.body.owner_created.password, 'generated panel password is revealed once');
    const user = userRow(res.body.owner_created.id);
    assert.equal(user.role, 'customer');
    assert.equal(user.parent_id, t.ids.admin);
    assert.ok(user.password_hash.length > 20 && user.password_hash !== res.body.owner_created.password);
    const mail = dbm.get<any>("SELECT * FROM mail_outbox WHERE to_address = 'kumis@bakso.example'");
    assert.ok(mail.body_text.includes(res.body.owner_created.password), 'send_credentials includes the panel password');
    // the new customer can log in and sees only the new account
    const login = await t.login('pakkumis', res.body.owner_created.password);
    const mine = await login.get('/api/accounts');
    assert.equal(mine.body.total, 1);
    // the reseller can manage it
    assert.equal((await t.as('admin').get(A(`/${res.body.account.id}`))).status, 200);
  });

  it('super admin can create an account directly for a reseller (new customer under that reseller)', async () => {
    const res = await t.as('superAdmin').post(A(), {
      domain: 'toko-batik-solo.id',
      package_id: dbm.get<any>("SELECT id FROM packages WHERE name = 'Nusantara Basic'")!.id,
      reseller_id: t.ids.admin,
      new_owner: { username: 'batiksolo', email: 'solo@batik.example', name: 'Batik Solo', password: STRONG },
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.account.reseller.id, t.ids.admin);
    assert.equal(res.body.owner_created.password, null, 'supplied panel password is not echoed');
    assert.equal(userRow(res.body.owner_created.id).parent_id, t.ids.admin);
  });

  it('validates the input', async () => {
    const s = t.as('superAdmin');
    const pkg = dbm.get<any>("SELECT id FROM packages WHERE name = 'Starter'")!.id;
    const bad = async (body: any, field: string, status = 400) => {
      const res = await s.post(A(), body);
      assert.equal(res.status, status, JSON.stringify(body) + JSON.stringify(res.body));
      if (status === 400 && field) assert.ok(res.body.error.fields?.[field], `${field} in ${JSON.stringify(res.body.error)}`);
      return res;
    };
    await bad({ package_id: pkg, owner_id: t.ids.customer }, 'domain');
    await bad({ domain: 'not a domain', package_id: pkg, owner_id: t.ids.customer }, 'domain');
    await bad({ domain: 'valid-test.id', owner_id: t.ids.customer }, 'package_id');
    await bad({ domain: 'valid-test.id', package_id: pkg }, 'owner_id');
    await bad({ domain: 'valid-test.id', package_id: pkg, owner_id: t.ids.customer, new_owner: { username: 'x', email: 'a@b.id', name: 'A' } }, 'owner_id');
    await bad({ domain: 'valid-test.id', package_id: pkg, owner_id: t.ids.customer, username: 'root' }, 'username');
    await bad({ domain: 'valid-test.id', package_id: pkg, owner_id: t.ids.customer, username: 'Ab' }, 'username');
    await bad({ domain: 'valid-test.id', package_id: pkg, owner_id: t.ids.customer, password: 'pendek' }, 'password');
    await bad({ domain: 'valid-test.id', package_id: pkg, owner_id: t.ids.customer, php_version: '9.9' }, 'php_version');
    await bad({ domain: 'valid-test.id', package_id: pkg, owner_id: t.ids.customer, php_version: '7.1' }, 'php_version');
    await bad({ domain: 'valid-test.id', package_id: pkg, owner_id: t.ids.customer, ip_address: 'abc' }, 'ip_address');
    await bad({ domain: 'valid-test.id', package_id: pkg, owner_id: t.ids.customer, ip_address: '8.8.8.8' }, 'ip_address');
    await bad({ domain: 'valid-test.id', package_id: pkg, owner_id: t.ids.customer, next_due_date: '2027-13-45' }, 'next_due_date');
    await bad({ domain: 'valid-test.id', package_id: 999999, owner_id: t.ids.customer }, 'package_id');
    await bad({ domain: 'valid-test.id', package_id: pkg, owner_id: 999999 }, 'owner_id');
    await bad({ domain: 'valid-test.id', package_id: pkg, owner_id: t.ids.admin }, 'owner_id'); // a reseller is not a customer
    await bad({ domain: 'valid-test.id', package_id: pkg, new_owner: { username: 'demo', email: 'x@y.id', name: 'Dup' } }, 'new_owner.username');
    await bad({ domain: 'valid-test.id', package_id: pkg, new_owner: { username: 'okname', email: 'bukan-email', name: 'Dup' } }, 'new_owner.email');
    await bad({ domain: 'valid-test.id', package_id: pkg, owner_id: t.ids.customer, reseller_id: t.ids.admin }, 'reseller_id');
    assert.ok(!dbm.get('SELECT id FROM domains WHERE name = ?', 'valid-test.id'), 'nothing was created');
    assert.ok(!dbm.get("SELECT id FROM users WHERE username = 'okname'"), 'failed validation leaves no customer behind');
  });

  it('rejects duplicates with 409 (domain, username, domain as zone) and leaves no half-created customer', async () => {
    const s = t.as('superAdmin');
    const pkg = dbm.get<any>("SELECT id FROM packages WHERE name = 'Starter'")!.id;
    assert.equal((await s.post(A(), { domain: 'krevia-demo.id', package_id: pkg, owner_id: t.ids.customer })).status, 409);
    assert.equal((await s.post(A(), { domain: 'tokoandi.id', package_id: pkg, owner_id: t.ids.customer })).status, 409, 'addon domain of another account');
    assert.equal((await s.post(A(), { domain: 'baru-sekali.id', username: 'kreviademo', package_id: pkg, owner_id: t.ids.customer })).status, 409);
    const dup = await s.post(A(), { domain: 'krevia-demo.id', package_id: pkg, new_owner: { username: 'tidakjadi', email: 'tj@x.id', name: 'Tidak Jadi' } });
    assert.equal(dup.status, 409);
    assert.ok(!dbm.get("SELECT id FROM users WHERE username = 'tidakjadi'"));
  });

  it('enforces package assignment rules', async () => {
    const reseller = t.as('admin');
    const basic = dbm.get<any>("SELECT id FROM packages WHERE name = 'Nusantara Basic'")!.id;
    // super admin cannot hand a reseller package to a direct customer
    const res = await t.as('superAdmin').post(A(), { domain: 'salah-paket.id', package_id: basic, owner_id: t.ids.customer });
    assert.equal(res.status, 400);
    assert.ok(res.body.error.fields.package_id);
    // another reseller cannot use it either
    const rina = await t.as('admin2').post(A(), { domain: 'salah-paket2.id', package_id: basic, owner_id: t.seed.customers.find((c: any) => c.username === 'agus')!.id });
    assert.equal(rina.status, 400);
    // a reseller cannot create for a foreign customer (404-style field error)
    const foreign = await reseller.post(A(), { domain: 'pelanggan-asing.id', package_id: basic, owner_id: t.ids.customer });
    assert.equal(foreign.status, 400);
    assert.ok(foreign.body.error.fields.owner_id);
    // hidden (non public) global packages are not assignable by resellers
    const hidden = await t.as('superAdmin').post('/api/admin/packages', { name: 'Internal Saja', is_public: false });
    const r = await reseller.post(A(), { domain: 'paket-tersembunyi.id', package_id: hidden.body.id, owner_id: t.ids.customer2 });
    assert.equal(r.status, 400);
  });

  it('permissions: a reseller without accounts.create or customers.manage is refused', async () => {
    const before = userRow(t.ids.admin2).permissions;
    const perms: string[] = JSON.parse(before);
    const starter = dbm.get<any>("SELECT id FROM packages WHERE name = 'Starter'")!.id;
    const agus = t.seed.customers.find((c: any) => c.username === 'agus')!.id;
    try {
      setUser(t.ids.admin2, { permissions: perms.filter((p) => p !== 'accounts.create') });
      assert.equal((await t.as('admin2').post(A(), { domain: 'tanpa-izin.id', package_id: starter, owner_id: agus })).status, 403);
      setUser(t.ids.admin2, { permissions: perms.filter((p) => p !== 'customers.manage') });
      const res = await t.as('admin2').post(A(), { domain: 'tanpa-izin.id', package_id: starter, new_owner: { username: 'tanpaizin', email: 'ti@x.id', name: 'Tanpa Izin' } });
      assert.equal(res.status, 403);
      assert.ok(!dbm.get("SELECT id FROM users WHERE username = 'tanpaizin'"));
    } finally {
      setUser(t.ids.admin2, { permissions: perms });
    }
  });

  it('enforces reseller max_accounts, disk and bandwidth (unless overselling)', async () => {
    const rina = t.ids.admin2;
    const agus = t.seed.customers.find((c: any) => c.username === 'agus')!.id;
    const starter = dbm.get<any>("SELECT id, disk_mb FROM packages WHERE name = 'Starter'")!;
    const pro = dbm.get<any>("SELECT id FROM packages WHERE name = 'Pro'")!.id;
    const saved = userRow(rina).limits;
    const create = (i: number, packageId = starter.id, as: 'admin2' | 'superAdmin' = 'admin2', extra: any = {}) =>
      t.as(as).post(A(), { domain: `batas-reseller${i}.id`, package_id: packageId, owner_id: agus, ...extra });
    try {
      // max accounts (rina already has kreviaepsilon)
      setUser(rina, { limits: { max_accounts: 1, disk_mb: 0, bandwidth_mb: 0 } });
      const full = await create(1);
      assert.equal(full.status, 403);
      assert.equal(full.body.error.code, 'limit_reached');
      assert.match(full.body.error.message, /maksimal 1|hanya boleh memiliki 1/);
      // super admin is bound by reseller limits too unless explicitly ignored
      assert.equal((await create(2, starter.id, 'superAdmin')).status, 403);
      const forced = await create(3, starter.id, 'superAdmin', { ignore_reseller_limits: true });
      assert.equal(forced.status, 201, JSON.stringify(forced.body));
      // disk allocation: epsilon + batas-reseller3 use 2 x 2048
      setUser(rina, { limits: { max_accounts: 0, disk_mb: 6000, bandwidth_mb: 0, overselling: false } });
      assert.equal((await create(4)).status, 403, 'would exceed 6000 MB');
      setUser(rina, { limits: { max_accounts: 0, disk_mb: 6200, bandwidth_mb: 0, overselling: false } });
      const fits = await create(5);
      assert.equal(fits.status, 201, JSON.stringify(fits.body));
      // a big package under a disk limit
      const big = await create(6, pro, 'superAdmin');
      assert.equal(big.status, 403);
      assert.match(big.body.error.message, /disk/);
    } finally {
      setUser(rina, { limits: JSON.parse(saved) });
    }
    // Pro has unlimited bandwidth => rejected for rina (bandwidth limit set) — set both limits and test explicitly
    setUser(rina, { limits: { max_accounts: 0, disk_mb: 0, bandwidth_mb: 100000, overselling: false } });
    const unlimitedBw = await create(7, pro, 'superAdmin');
    assert.equal(unlimitedBw.status, 403);
    assert.match(unlimitedBw.body.error.message, /bandwidth/);
    // overselling lifts the disk / bandwidth checks
    setUser(rina, { limits: { max_accounts: 0, disk_mb: 100, bandwidth_mb: 100, overselling: true } });
    assert.equal((await create(8)).status, 201);
    setUser(rina, { limits: JSON.parse(saved) });
  });
});

describe('suspend / unsuspend', () => {
  it('suspends, blocks customer writes with 423, and unsuspends', async () => {
    const acc = await makeAccount();
    const sari = t.as('customer2');
    const res = await t.as('superAdmin').post(A(`/${acc.id}/suspend`), { reason: 'Penyalahgunaan email massal' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.account.status, 'suspended');
    assert.equal(res.body.account.suspend_reason, 'Penyalahgunaan email massal');
    assert.ok(cmds(acc.id, 'usermod').some((c) => JSON.parse(c.args).includes('--lock')));
    assert.ok(cmds(acc.id, 'usermod').some((c) => JSON.parse(c.args).includes('--expiredate')), 'account must also expire so ssh keys stop working');
    assert.ok(cmds(acc.id, 'pkill').length >= 1);
    // customer can still read, but not write
    assert.equal((await sari.get(`/api/accounts/${acc.id}`)).body.status, 'suspended');
    const w = await sari.post(`/api/accounts/${acc.id}/password`, { password: STRONG, current_password: 'Demo#2026' });
    assert.equal(w.status, 423);
    // the owner was notified
    const n = dbm.get<any>("SELECT * FROM notifications WHERE user_id = ? AND title LIKE '%ditangguhkan%' ORDER BY id DESC", t.ids.customer2);
    assert.ok(n);
    // the web config marks the site suspended (nginx is rebuilt)
    assert.ok(cmds(acc.id, 'nginx').length >= 1 || cmds(null, 'nginx').length >= 1);
    const un = await t.as('superAdmin').post(A(`/${acc.id}/unsuspend`), {});
    assert.equal(un.status, 200);
    assert.equal(un.body.account.status, 'active');
    assert.equal(un.body.account.suspend_reason, null);
    assert.ok(cmds(acc.id, 'usermod').some((c) => JSON.parse(c.args).includes('--unlock')));
    assert.ok(cmds(acc.id, 'usermod').some((c) => JSON.parse(c.args).includes('--expiredate') && JSON.parse(c.args).includes('')));
    assert.equal((await sari.post(`/api/accounts/${acc.id}/password`, { password: STRONG, current_password: 'Demo#2026' })).status, 200);
  });

  it('uses a default reason and re-suspending is harmless', async () => {
    const acc = await makeAccount();
    const a = await t.as('superAdmin').post(A(`/${acc.id}/suspend`), {});
    assert.match(a.body.account.suspend_reason, /administrator/i);
    const b = await t.as('superAdmin').post(A(`/${acc.id}/suspend`), { reason: 'Alasan baru' });
    assert.equal(b.status, 200);
    assert.equal(b.body.account.suspend_reason, 'Alasan baru');
    assert.equal((await t.as('superAdmin').post(A(`/${acc.id}/suspend`), { reason: 'x'.repeat(501) })).status, 400);
  });

  it('a reseller can suspend own accounts only, and needs the privilege', async () => {
    const acc = await makeAccount({ as: 'admin', owner: t.ids.customer2, packageId: dbm.get<any>("SELECT id FROM packages WHERE name = 'Starter'")!.id });
    const perms: string[] = JSON.parse(userRow(t.ids.admin).permissions);
    try {
      setUser(t.ids.admin, { permissions: perms.filter((p) => p !== 'accounts.suspend') });
      assert.equal((await t.as('admin').post(A(`/${acc.id}/suspend`), {})).status, 403);
    } finally {
      setUser(t.ids.admin, { permissions: perms });
    }
    assert.equal((await t.as('admin').post(A(`/${acc.id}/suspend`), { reason: 'Uji' })).status, 200);
    assert.equal((await t.as('admin2').post(A(`/${acc.id}/unsuspend`), {})).status, 404);
    assert.equal((await t.as('admin').post(A(`/${acc.id}/unsuspend`), {})).status, 200);
  });
});

describe('change package', () => {
  const pkgId = (name: string) => dbm.get<any>('SELECT id FROM packages WHERE name = ?', name)!.id as number;

  it('package-check reports violations and direction', async () => {
    const acc = await makeAccount({ owner: t.ids.customer,  packageId: pkgId('Bisnis') });
    dbm.update('accounts', acc.id, { disk_used_mb: 5000 });
    const res = await t.as('superAdmin').get(A(`/${acc.id}/package-check?package_id=${pkgId('Starter')}`));
    assert.equal(res.status, 200);
    assert.equal(res.body.direction, 'downgrade');
    assert.equal(res.body.ok, false);
    assert.deepEqual(res.body.violations.map((v: any) => v.key), ['disk_mb']);
    assert.equal(res.body.violations[0].limit, 2048);
    const up = await t.as('superAdmin').get(A(`/${acc.id}/package-check?package_id=${pkgId('Pro')}`));
    assert.equal(up.body.direction, 'upgrade');
    assert.equal(up.body.ok, true);
    assert.equal((await t.as('superAdmin').get(A(`/${acc.id}/package-check?package_id=99999`))).status, 400);
  });

  it('blocks a downgrade that does not fit unless forced; upgrade applies limits (sim artifacts)', async () => {
    const acc = await makeAccount({ owner: t.ids.customer,  packageId: pkgId('Bisnis') });
    dbm.update('accounts', acc.id, { disk_used_mb: 5000 });
    const s = t.as('superAdmin');
    const blocked = await s.post(A(`/${acc.id}/package`), { package_id: pkgId('Starter') });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.error.violations[0].usage, 5000);
    assert.equal((await s.get(A(`/${acc.id}`))).body.package.name, 'Bisnis');
    const forced = await s.post(A(`/${acc.id}/package`), { package_id: pkgId('Starter'), force: true });
    assert.equal(forced.status, 200);
    assert.equal(forced.body.account.package.name, 'Starter');
    assert.equal(forced.body.account.limits.disk_mb, 2048);
    const sq = cmds(acc.id, 'setquota').pop();
    assert.ok(JSON.parse(sq.args).includes(String(2048 * 1024)), 'quota was re-applied');
    const slice = await sysm.sys.readFile(`/etc/systemd/system/user-${dbm.get<any>('SELECT uid FROM accounts WHERE id = ?', acc.id)!.uid}.slice.d/50-krevia.conf`);
    assert.match(slice ?? '', /MemoryMax=1024M/);
    const up = await s.post(A(`/${acc.id}/package`), { package_id: pkgId('Pro') });
    assert.equal(up.status, 200);
    assert.equal(up.body.account.limits.disk_mb, 51200);
    const same = await s.post(A(`/${acc.id}/package`), { package_id: pkgId('Pro') });
    assert.equal(same.body.unchanged, true);
    const log = dbm.get<any>("SELECT * FROM audit_log WHERE action = 'accounts.package' AND account_id = ? ORDER BY id", acc.id);
    assert.equal(JSON.parse(log.details).from, 'Bisnis');
  });

  it('keeps overrides unless asked to clear them', async () => {
    const acc = await makeAccount({ owner: t.ids.customer,  packageId: pkgId('Starter') });
    await t.as('superAdmin').put(A(`/${acc.id}/limits`), { overrides: { disk_mb: 9000 } });
    const kept = await t.as('superAdmin').post(A(`/${acc.id}/package`), { package_id: pkgId('Bisnis') });
    assert.equal(kept.body.account.limits.disk_mb, 9000);
    const cleared = await t.as('superAdmin').post(A(`/${acc.id}/package`), { package_id: pkgId('Starter'), clear_overrides: true });
    assert.equal(cleared.body.account.limits.disk_mb, 2048);
    assert.deepEqual(cleared.body.account.overrides, {});
  });

  it('falls back to an allowed PHP version when the new package restricts versions', async () => {
    const acc = await makeAccount({ owner: t.ids.customer,  packageId: pkgId('Starter'), body: { php_version: '8.1' } });
    assert.equal(acc.php_version, '8.1');
    const restricted = await t.as('superAdmin').post('/api/admin/packages', { name: 'PHP Modern', php_versions: ['8.4', '8.5'] });
    assert.equal(restricted.status, 201, JSON.stringify(restricted.body));
    const res = await t.as('superAdmin').post(A(`/${acc.id}/package`), { package_id: restricted.body.id });
    assert.equal(res.status, 200);
    assert.ok(['8.4', '8.5'].includes(res.body.account.php_version));
    assert.equal(res.body.php_version_changed, res.body.account.php_version);
    const pools = cmds(acc.id).length;
    assert.ok(pools > 0);
  });

  it('enforces reseller capacity and package ownership', async () => {
    const rina = t.ids.admin2;
    const saved = userRow(rina).limits;
    const agus = t.seed.customers.find((c: any) => c.username === 'agus')!.id;
    try {
      const acc = await makeAccount({ as: 'admin2', owner: agus, packageId: pkgId('Starter') });
      // disk limit: epsilon (2048) + this (2048) = 4096; Bisnis would need 10240
      setUser(rina, { limits: { max_accounts: 0, disk_mb: 8000, bandwidth_mb: 0, overselling: false } });
      const res = await t.as('admin2').post(A(`/${acc.id}/package`), { package_id: pkgId('Bisnis') });
      assert.equal(res.status, 403);
      assert.equal(res.body.error.code, 'limit_reached');
      const check = await t.as('admin2').get(A(`/${acc.id}/package-check?package_id=${pkgId('Bisnis')}`));
      assert.equal(check.body.reseller.ok, false);
      setUser(rina, { limits: { max_accounts: 0, disk_mb: 20000, bandwidth_mb: 0, overselling: false } });
      assert.equal((await t.as('admin2').post(A(`/${acc.id}/package`), { package_id: pkgId('Bisnis') })).status, 200);
      // a reseller package of another reseller is never assignable
      const foreign = await t.as('admin2').post(A(`/${acc.id}/package`), { package_id: pkgId('Nusantara Basic') });
      assert.equal(foreign.status, 400);
      assert.ok(foreign.body.error.fields.package_id);
      // super admin may exceed reseller limits only when asked to ignore them
      setUser(rina, { limits: { max_accounts: 0, disk_mb: 5000, bandwidth_mb: 0, overselling: false } });
      assert.equal((await t.as('superAdmin').post(A(`/${acc.id}/package`), { package_id: pkgId('Pro') })).status, 403);
      assert.equal((await t.as('superAdmin').post(A(`/${acc.id}/package`), { package_id: pkgId('Pro'), ignore_reseller_limits: true })).status, 200);
    } finally {
      setUser(rina, { limits: JSON.parse(saved) });
    }
  });

  it('requires accounts.package', async () => {
    const perms: string[] = JSON.parse(userRow(t.ids.admin).permissions);
    try {
      setUser(t.ids.admin, { permissions: perms.filter((p) => p !== 'accounts.package') });
      assert.equal((await t.as('admin').post(A(`/${t.ids.accountBeta}/package`), { package_id: pkgId('Starter') })).status, 403);
    } finally {
      setUser(t.ids.admin, { permissions: perms });
    }
  });
});

describe('passwords', () => {
  it('customer must confirm with the panel password; success reaches chpasswd without logging the secret', async () => {
    const c = t.as('customer');
    const url = `/api/accounts/${t.ids.account}/password`;
    assert.equal((await c.post(url, { password: STRONG })).status, 400);
    const wrong = await c.post(url, { password: STRONG, current_password: 'salah-sekali' });
    assert.equal(wrong.status, 400);
    assert.ok(wrong.body.error.fields.current_password);
    assert.equal((await c.post(url, { password: 'pendek', current_password: 'Demo#2026' })).status, 400);
    assert.equal((await c.post(url, { current_password: 'Demo#2026' })).status, 400, 'a password or generate is required');
    const before = cmds(t.ids.account, 'chpasswd').length;
    const ok = await c.post(url, { password: STRONG, current_password: 'Demo#2026' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.ok, true);
    assert.equal(ok.body.password, undefined, 'the password is not echoed');
    const rows = cmds(t.ids.account, 'chpasswd');
    assert.equal(rows.length, before + 1);
    assert.ok(!JSON.stringify(rows).includes(STRONG));
    const log = dbm.get<any>("SELECT details FROM audit_log WHERE action = 'accounts.password' AND account_id = ? ORDER BY id DESC", t.ids.account)!;
    assert.ok(!log.details.includes(STRONG));
  });

  it('can generate a strong password and reveals it exactly once', async () => {
    const res = await t.as('customer').post(`/api/accounts/${t.ids.accountGamma}/password`, { generate: true, current_password: 'Demo#2026' });
    assert.equal(res.status, 200);
    assert.ok(res.body.password.length >= 16);
  });

  it('a foreign customer gets 404, staff need accounts.password and need no confirmation', async () => {
    assert.equal((await t.as('customer2').post(`/api/accounts/${t.ids.account}/password`, { password: STRONG, current_password: 'Demo#2026' })).status, 404);
    const staff = await t.as('superAdmin').post(A(`/${t.ids.account}/password`), { password: STRONG });
    assert.equal(staff.status, 200);
    assert.equal((await t.as('superAdmin').post(`/api/accounts/${t.ids.account}/password`, { password: STRONG })).status, 200, 'shared route works for staff too');
    assert.equal((await t.as('admin').post(A(`/${t.ids.accountEpsilon}/password`), { password: STRONG })).status, 404);
    const perms: string[] = JSON.parse(userRow(t.ids.admin).permissions);
    try {
      setUser(t.ids.admin, { permissions: perms.filter((p) => p !== 'accounts.password') });
      assert.equal((await t.as('admin').post(A(`/${t.ids.accountBeta}/password`), { password: STRONG })).status, 403);
    } finally {
      setUser(t.ids.admin, { permissions: perms });
    }
    assert.equal((await t.as('admin').post(A(`/${t.ids.accountBeta}/password`), { password: STRONG })).status, 200);
  });
});

describe('shell access, limits, rebuild', () => {
  it('toggles shell access through usermod', async () => {
    const acc = await makeAccount();
    assert.equal(acc.shell_access, false);
    const on = await t.as('superAdmin').post(A(`/${acc.id}/shell`), { enabled: true });
    assert.equal(on.body.account.shell_access, true);
    assert.ok(cmds(acc.id, 'usermod').some((c) => JSON.parse(c.args).includes('/bin/bash')));
    const off = await t.as('superAdmin').post(A(`/${acc.id}/shell`), { enabled: false });
    assert.equal(off.body.account.shell_access, false);
    assert.ok(cmds(acc.id, 'usermod').some((c) => JSON.parse(c.args).includes('/usr/sbin/nologin')));
    assert.equal((await t.as('superAdmin').post(A(`/${acc.id}/shell`), {})).status, 400);
  });

  it('per-account limit overrides: set, read back, validate, clear', async () => {
    const acc = await makeAccount();
    const s = t.as('superAdmin');
    const put = await s.put(A(`/${acc.id}/limits`), { overrides: { disk_mb: 4096, max_databases: 0, memory_mb: 2048 } });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    assert.equal(put.body.account.limits.disk_mb, 4096);
    assert.equal(put.body.account.limits.max_databases, 0);
    assert.equal(put.body.account.limit_sources.disk_mb, 'override');
    assert.equal(put.body.account.limit_sources.max_domains, 'package');
    const get = await s.get(A(`/${acc.id}/limits`));
    assert.equal(get.body.effective.disk_mb, 4096);
    assert.equal(get.body.package.disk_mb, 2048);
    assert.ok(JSON.parse(cmds(acc.id, 'setquota').pop().args).includes(String(4096 * 1024)));
    assert.match((await sysm.sys.readFile(`/etc/systemd/system/user-${dbm.get<any>('SELECT uid FROM accounts WHERE id = ?', acc.id)!.uid}.slice.d/50-krevia.conf`)) ?? '', /MemoryMax=2048M/);
    assert.equal((await s.put(A(`/${acc.id}/limits`), { overrides: { bogus: 1 } })).status, 400);
    assert.equal((await s.put(A(`/${acc.id}/limits`), { overrides: { disk_mb: -5 } })).status, 400);
    assert.equal((await s.put(A(`/${acc.id}/limits`), { overrides: { disk_mb: 'abc' } })).status, 400);
    const cleared = await s.put(A(`/${acc.id}/limits`), { overrides: { disk_mb: null } });
    assert.equal(cleared.body.account.limits.disk_mb, 2048);
    assert.deepEqual(cleared.body.account.overrides, {});
  });

  it('limit overrides need accounts.limits and respect reseller capacity', async () => {
    // rina has no accounts.limits by default
    const eps = t.ids.accountEpsilon;
    assert.equal((await t.as('admin2').put(A(`/${eps}/limits`), { overrides: { disk_mb: 5000 } })).status, 403);
    // the reseller has it; his capacity limits apply
    const saved = userRow(t.ids.admin).limits;
    try {
      const acc = await makeAccount({ as: 'admin', owner: t.ids.customer2 });
      setUser(t.ids.admin, { limits: { max_accounts: 0, disk_mb: 1_000_000, bandwidth_mb: 0, overselling: false } });
      const used = dbm.all<any>('SELECT id FROM accounts WHERE reseller_id = ?', t.ids.admin).length;
      assert.ok(used >= 3);
      const res = await t.as('admin').put(A(`/${acc.id}/limits`), { overrides: { disk_mb: 2_000_000 } });
      assert.equal(res.status, 403);
      assert.equal(res.body.error.code, 'limit_reached');
    } finally {
      setUser(t.ids.admin, { limits: JSON.parse(saved) });
    }
  });

  it('rebuild re-applies the configuration and heals error status', async () => {
    const acc = await makeAccount();
    dbm.update('accounts', acc.id, { status: 'error' });
    const res = await t.as('superAdmin').post(A(`/${acc.id}/rebuild`), {});
    assert.equal(res.status, 200);
    assert.equal(res.body.account.status, 'active');
    assert.match((await sysm.sys.readFile(webm.siteConfPath(acc.primary_domain))) ?? '', /server_name/);
  });
});

describe('modify account', () => {
  it('updates notes, billing and validates dates', async () => {
    const acc = await makeAccount();
    const s = t.as('superAdmin');
    const res = await s.patch(A(`/${acc.id}`), { notes: 'Catatan internal', next_due_date: '2027-02-01', billing_cycle: 'quarterly' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.account.notes, 'Catatan internal');
    assert.equal(res.body.account.next_due_date, '2027-02-01');
    assert.equal(res.body.account.billing_cycle, 'quarterly');
    assert.equal((await s.patch(A(`/${acc.id}`), { next_due_date: 'besok' })).status, 400);
    assert.equal((await s.patch(A(`/${acc.id}`), {})).status, 400);
    const cleared = await s.patch(A(`/${acc.id}`), { notes: null });
    assert.equal(cleared.body.account.notes, null);
    const audit = dbm.get<any>("SELECT * FROM audit_log WHERE action = 'accounts.update' AND account_id = ?", acc.id);
    assert.ok(audit);
  });

  it('changes the PHP version only to allowed values and rewrites the pool', async () => {
    const acc = await makeAccount({ body: { php_version: '8.2' } });
    const s = t.as('superAdmin');
    const bad = await s.patch(A(`/${acc.id}`), { php_version: '5.6' });
    assert.equal(bad.status, 400);
    const ok = await s.patch(A(`/${acc.id}`), { php_version: '8.4' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.account.php_version, '8.4');
    const pool = await sysm.sys.readFile(webm.poolConfPath(acc.username, '8.4'));
    assert.ok((pool ?? '').includes(`[kp-${acc.username}]`));
  });

  it('IP address: must be registered; dedicated IPs are exclusive', async () => {
    const acc = await makeAccount();
    const acc2 = await makeAccount();
    const s = t.as('superAdmin');
    assert.equal((await s.patch(A(`/${acc.id}`), { ip_address: '10.9.9.9' })).status, 400);
    dbm.insert('ip_addresses', { address: '103.150.10.77', version: 4, is_shared: 0, note: 'IP khusus toko' });
    const ok = await s.patch(A(`/${acc.id}`), { ip_address: '103.150.10.77' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.account.ip_address, '103.150.10.77');
    assert.equal(dbm.get<any>('SELECT account_id FROM ip_addresses WHERE address = ?', '103.150.10.77')!.account_id, acc.id);
    assert.equal((await s.patch(A(`/${acc2.id}`), { ip_address: '103.150.10.77' })).status, 400, 'already used');
    assert.match((await sysm.sys.readFile(webm.siteConfPath(acc.primary_domain))) ?? '', /server_name/);
    // moving back to the shared IP frees the dedicated one
    const server = (await s.get(A(`/${acc.id}`))).body.server;
    assert.ok(server.hostname);
    const shared = (await s.get(A('/meta'))).body.server.ip_address;
    assert.equal((await s.patch(A(`/${acc.id}`), { ip_address: shared })).status, 200);
    assert.equal(dbm.get<any>('SELECT account_id FROM ip_addresses WHERE address = ?', '103.150.10.77')!.account_id, null);
  });

  it('changes the primary domain: db, DNS zone, subdomains and nginx follow; conflicts are refused', async () => {
    const acc = await makeAccount({ body: { domain: 'lama-sekali.id', username: 'lamasekali' } });
    const primary = dbm.get<any>("SELECT id FROM domains WHERE account_id = ? AND type = 'primary'", acc.id)!;
    const { createDomain } = await import('../src/core/provision.ts');
    const { getAccount } = await import('../src/core/provision.ts');
    await createDomain(getAccount(acc.id)!, { type: 'subdomain', name: 'blog.lama-sekali.id', parentId: primary.id });
    assert.match((await sysm.sys.readFile(webm.siteConfPath('lama-sekali.id'))) ?? '', /server_name/);
    const s = t.as('superAdmin');
    assert.equal((await s.patch(A(`/${acc.id}`), { primary_domain: 'krevia-demo.id' })).status, 409);
    assert.equal((await s.patch(A(`/${acc.id}`), { primary_domain: 'bukan domain' })).status, 400);
    const res = await s.patch(A(`/${acc.id}`), { primary_domain: 'Baru-Sekali.ID' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.account.primary_domain, 'baru-sekali.id');
    assert.deepEqual(res.body.account.domains.map((d: any) => d.name).sort(), ['baru-sekali.id', 'blog.baru-sekali.id']);
    assert.equal(await sysm.sys.exists(webm.siteConfPath('lama-sekali.id')), false, 'old nginx site removed');
    assert.equal(await sysm.sys.exists(webm.siteConfPath('blog.lama-sekali.id')), false);
    assert.match((await sysm.sys.readFile(webm.siteConfPath('baru-sekali.id'))) ?? '', /baru-sekali\.id/);
    assert.match((await sysm.sys.readFile(webm.siteConfPath('blog.baru-sekali.id'))) ?? '', /blog\.baru-sekali\.id/);
    const dns = await import('../src/core/dns.ts');
    assert.equal(dns.getZoneByName('lama-sekali.id'), undefined);
    const zone = dns.getZoneByName('baru-sekali.id')!;
    assert.ok(zone);
    assert.ok(!dns.listRecords(zone.id).some((r) => r.content.includes('lama-sekali')), 'record contents were renamed');
    assert.equal(await sysm.sys.exists(dns.zoneFilePath('lama-sekali.id')), false);
    assert.match((await sysm.sys.readFile(dns.zoneFilePath('baru-sekali.id'))) ?? '', /baru-sekali\.id|SOA/);
    assert.equal(dbm.get<any>('SELECT primary_domain FROM accounts WHERE id = ?', acc.id)!.primary_domain, 'baru-sekali.id');
  });

  it('owner and reseller moves keep the owner/reseller relation consistent', async () => {
    const s = t.as('superAdmin');
    const dewi = t.seed.customers.find((c: any) => c.username === 'dewi')!.id;
    const acc = await makeAccount({ owner: t.ids.customer2 }); // sari, reseller `reseller`
    // same reseller: moving to dewi is fine for the reseller himself
    const moved = await t.as('admin').patch(A(`/${acc.id}`), { owner_id: dewi });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal(moved.body.account.owner.username, 'dewi');
    // a reseller cannot give an account to a foreign customer
    assert.equal((await t.as('admin').patch(A(`/${acc.id}`), { owner_id: t.ids.customer })).status, 400);
    // a reseller cannot change the reseller
    assert.equal((await t.as('admin').patch(A(`/${acc.id}`), { reseller_id: null })).status, 403);
    // super admin moves a one-account customer plus account to another reseller (customer follows)
    const solo = await s.post(A(), {
      domain: 'pindah-reseller.id',
      package_id: dbm.get<any>("SELECT id FROM packages WHERE name = 'Starter'")!.id,
      reseller_id: t.ids.admin,
      new_owner: { username: 'pindahreseller', email: 'pr@x.id', name: 'Pindah Reseller' },
    });
    assert.equal(solo.status, 201, JSON.stringify(solo.body));
    const id = solo.body.account.id;
    const ownerId = solo.body.account.owner.id;
    const mv = await s.patch(A(`/${id}`), { reseller_id: t.ids.admin2, ignore_reseller_limits: true });
    assert.equal(mv.status, 200, JSON.stringify(mv.body));
    assert.equal(mv.body.account.reseller.id, t.ids.admin2);
    assert.equal(userRow(ownerId).parent_id, t.ids.admin2);
    assert.equal((await t.as('admin').get(A(`/${id}`))).status, 404, 'the old reseller lost access');
    assert.equal((await t.as('admin2').get(A(`/${id}`))).status, 200);
    // an account whose package belongs to another reseller must not move
    const own = await makeAccount({ as: 'admin', owner: t.ids.customer2, packageId: dbm.get<any>("SELECT id FROM packages WHERE name = 'Nusantara Basic'")!.id });
    const blocked = await s.patch(A(`/${own.id}`), { reseller_id: t.ids.admin2 });
    assert.equal(blocked.status, 409);
    // moving to the direct customer of the super admin (no reseller) is refused for resellers
    assert.equal((await s.patch(A(`/${id}`), { reseller_id: 999999 })).status, 400);
    // detaching from any reseller
    const detach = await s.patch(A(`/${id}`), { reseller_id: null });
    assert.equal(detach.status, 200);
    assert.equal(detach.body.account.reseller, null);
    assert.equal(userRow(ownerId).parent_id, null);
  });

  it('requires accounts.edit and 404s for foreign accounts', async () => {
    assert.equal((await t.as('admin').patch(A(`/${t.ids.account}`), { notes: 'x' })).status, 404);
    const perms: string[] = JSON.parse(userRow(t.ids.admin).permissions);
    try {
      setUser(t.ids.admin, { permissions: perms.filter((p) => p !== 'accounts.edit') });
      assert.equal((await t.as('admin').patch(A(`/${t.ids.accountBeta}`), { notes: 'x' })).status, 403);
      assert.equal((await t.as('admin').post(A(`/${t.ids.accountBeta}/shell`), { enabled: true })).status, 403);
    } finally {
      setUser(t.ids.admin, { permissions: perms });
    }
  });
});

describe('terminate', () => {
  it('requires the exact username and removes everything', async () => {
    const acc = await makeAccount();
    const s = t.as('superAdmin');
    assert.equal((await s.delete(A(`/${acc.id}`), {})).status, 400);
    const wrong = await s.delete(A(`/${acc.id}`), { confirm: 'salahketik' });
    assert.equal(wrong.status, 400);
    assert.ok(wrong.body.error.fields.confirm);
    assert.equal((await s.get(A(`/${acc.id}`))).status, 200, 'still there');
    assert.ok(await sysm.sys.exists(`/home/${acc.username}/public_html/index.html`));
    const ok = await s.delete(A(`/${acc.id}`), { confirm: acc.username });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.ok, true);
    assert.equal((await s.get(A(`/${acc.id}`))).status, 404);
    assert.equal(await sysm.sys.exists(`/home/${acc.username}`), false);
    assert.equal(await sysm.sys.exists(webm.siteConfPath(acc.primary_domain)), false);
    assert.equal(dbm.get('SELECT id FROM domains WHERE account_id = ?', acc.id), undefined);
    assert.equal(dbm.get('SELECT id FROM dns_zones WHERE name = ?', acc.primary_domain), undefined);
    assert.ok(cmds(acc.id, 'userdel').length >= 1);
    const log = dbm.get<any>("SELECT * FROM audit_log WHERE action = 'accounts.terminate' ORDER BY id DESC");
    assert.equal(log.target, acc.username);
    // the username and domain are reusable
    const again = await s.post(A(), { domain: acc.primary_domain, username: acc.username, owner_id: t.ids.customer2, package_id: acc.package.id });
    assert.equal(again.status, 201);
  });

  it('frees a dedicated IP, accepts ?confirm= and honours scope and privilege', async () => {
    const acc = await makeAccount();
    dbm.insert('ip_addresses', { address: '103.150.10.88', version: 4, is_shared: 0 });
    await t.as('superAdmin').patch(A(`/${acc.id}`), { ip_address: '103.150.10.88' });
    assert.equal(dbm.get<any>('SELECT account_id FROM ip_addresses WHERE address = ?', '103.150.10.88')!.account_id, acc.id);
    // resellers cannot terminate foreign accounts; super admin only via correct scope
    assert.equal((await t.as('admin2').delete(A(`/${acc.id}?confirm=${acc.username}`))).status, 404);
    const perms: string[] = JSON.parse(userRow(t.ids.admin).permissions);
    try {
      setUser(t.ids.admin, { permissions: perms.filter((p) => p !== 'accounts.terminate') });
      assert.equal((await t.as('admin').delete(A(`/${acc.id}?confirm=${acc.username}`))).status, 403);
    } finally {
      setUser(t.ids.admin, { permissions: perms });
    }
    assert.equal((await t.as('superAdmin').delete(A(`/${acc.id}?confirm=${acc.username}`))).status, 200);
    assert.equal(dbm.get<any>('SELECT account_id FROM ip_addresses WHERE address = ?', '103.150.10.88')!.account_id, null);
  });
});

describe('bulk actions', () => {
  it('suspends, unsuspends and changes package for many, reporting per account', async () => {
    const a = await makeAccount();
    const b = await makeAccount();
    const s = t.as('superAdmin');
    const res = await s.post(A('/bulk'), { action: 'suspend', ids: [a.id, b.id, 999999, a.id], reason: 'Audit keamanan' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.succeeded, 2);
    assert.equal(res.body.failed, 1);
    assert.equal(res.body.results.length, 3, 'duplicate ids are processed once');
    assert.equal(res.body.results.find((r: any) => r.id === 999999).ok, false);
    assert.equal((await s.get(A(`/${a.id}`))).body.status, 'suspended');
    assert.equal((await s.get(A(`/${b.id}`))).body.suspend_reason, 'Audit keamanan');
    const un = await s.post(A('/bulk'), { action: 'unsuspend', ids: [a.id, b.id] });
    assert.equal(un.body.succeeded, 2);
    const bisnis = dbm.get<any>("SELECT id FROM packages WHERE name = 'Bisnis'")!.id;
    const pk = await s.post(A('/bulk'), { action: 'change_package', ids: [a.id, b.id], package_id: bisnis });
    assert.equal(pk.body.succeeded, 2);
    assert.equal((await s.get(A(`/${a.id}`))).body.package.name, 'Bisnis');
    const violation = dbm.update('accounts', b.id, { disk_used_mb: 9000 });
    assert.ok(violation >= 0);
    const starter = dbm.get<any>("SELECT id FROM packages WHERE name = 'Starter'")!.id;
    const down = await s.post(A('/bulk'), { action: 'change_package', ids: [a.id, b.id], package_id: starter });
    assert.equal(down.body.succeeded, 1);
    assert.equal(down.body.results.find((r: any) => r.id === b.id).ok, false);
    assert.match(down.body.results.find((r: any) => r.id === b.id).error, /melebihi/);
    assert.equal(dbm.all('SELECT id FROM audit_log WHERE action LIKE ?', 'accounts.bulk.%').length >= 4, true);
  });

  it('validates input, honours scope and privileges', async () => {
    const s = t.as('superAdmin');
    assert.equal((await s.post(A('/bulk'), { action: 'explode', ids: [1] })).status, 400);
    assert.equal((await s.post(A('/bulk'), { action: 'suspend', ids: [] })).status, 400);
    assert.equal((await s.post(A('/bulk'), { action: 'change_package', ids: [1] })).status, 400);
    assert.equal((await s.post(A('/bulk'), { action: 'suspend', ids: Array.from({ length: 101 }, (_, i) => i + 1) })).status, 400);
    const res = await t.as('admin').post(A('/bulk'), { action: 'suspend', ids: [t.ids.account, t.ids.accountBeta] });
    assert.equal(res.body.succeeded, 1);
    assert.equal(res.body.results.find((r: any) => r.id === t.ids.account).ok, false);
    await t.as('admin').post(A('/bulk'), { action: 'unsuspend', ids: [t.ids.accountBeta] });
    const perms: string[] = JSON.parse(userRow(t.ids.admin).permissions);
    try {
      setUser(t.ids.admin, { permissions: perms.filter((p) => p !== 'accounts.suspend') });
      assert.equal((await t.as('admin').post(A('/bulk'), { action: 'suspend', ids: [t.ids.accountBeta] })).status, 403);
    } finally {
      setUser(t.ids.admin, { permissions: perms });
    }
  });
});

describe('detail, activity, commands, domains', () => {
  it('admin detail extends the contract with management data', async () => {
    const res = await t.as('superAdmin').get(A(`/${t.ids.account}`));
    assert.equal(res.status, 200);
    assert.equal(res.body.username, 'kreviademo');
    assert.ok(Array.isArray(res.body.domains) && res.body.domains.some((d: any) => d.type === 'primary'));
    assert.equal(res.body.package_detail.name, 'Bisnis');
    assert.equal(res.body.limit_sources.disk_mb, 'package');
    assert.ok('notes' in res.body && 'overrides' in res.body && 'uid' in res.body);
    assert.equal(res.body.links.hosting, `/hosting/${t.ids.account}`);
    assert.equal(res.body.links.impersonate, `/api/auth/impersonate/${t.ids.customer}`);
    const r = await t.as('admin2').get(A(`/${t.ids.accountEpsilon}`));
    assert.equal(r.body.status, 'suspended');
    assert.ok(r.body.suspend_reason);
    const domains = await t.as('superAdmin').get(A(`/${t.ids.account}/domains`));
    assert.ok(domains.body.items.length >= 1);
  });

  it('shows the activity trail, paginated and newest first', async () => {
    const res = await t.as('superAdmin').get(A(`/${t.ids.account}/activity?perPage=2`));
    assert.equal(res.status, 200);
    assert.ok(res.body.total >= 2);
    assert.equal(res.body.items.length, 2);
    assert.ok(res.body.items[0].id > res.body.items[1].id);
    assert.equal(typeof res.body.items[0].details, 'object');
    assert.equal((await t.as('admin').get(A(`/${t.ids.account}/activity`))).status, 404);
  });

  it('system commands are visible to the super admin only', async () => {
    const res = await t.as('superAdmin').get(A(`/${t.ids.accountBeta}/commands`));
    assert.equal(res.status, 200);
    assert.ok(res.body.items.some((c: any) => c.command === 'useradd'));
    assert.equal(typeof res.body.items[0].simulated, 'boolean');
    assert.ok(Array.isArray(res.body.items[0].args));
    assert.equal((await t.as('admin').get(A(`/${t.ids.accountBeta}/commands`))).status, 403);
  });
});

describe('global search', () => {
  it('finds accounts within scope only and links to the right area', async () => {
    const mine = await t.as('customer').get('/api/search?q=krevia');
    const accounts = mine.body.items.filter((i: any) => i.type === 'account');
    assert.ok(accounts.length >= 1);
    assert.ok(accounts.every((i: any) => /^\/hosting\/\d+$/.test(i.url)));
    assert.ok(!JSON.stringify(accounts).includes('beta'));
    const staff = await t.as('admin').get('/api/search?q=krevia-beta');
    assert.equal(staff.body.items.find((i: any) => i.type === 'account').url, `/admin/accounts/${t.ids.accountBeta}`);
    assert.equal((await t.as('admin').get('/api/search?q=krevia-demo')).body.items.filter((i: any) => i.type === 'account').length, 0);
    const pk = await t.as('superAdmin').get('/api/search?q=Bisnis');
    assert.ok(pk.body.items.some((i: any) => i.type === 'package'));
    assert.equal((await t.as('customer').get('/api/search?q=Bisnis')).body.items.some((i: any) => i.type === 'package'), false);
  });
});

describe('packages', () => {
  const P = (p = '') => `/api/admin/packages${p}`;

  it('feature editor data: grouped features, limit catalogue, php versions', async () => {
    const res = await t.as('superAdmin').get(P('/features'));
    assert.equal(res.status, 200);
    const group = res.body.groups.find((g: any) => g.key === 'tests');
    assert.deepEqual(group.features.map((f: any) => f.key).sort(), ['otherfeat', 'testfeat']);
    assert.equal(group.features[0].label.id.length > 0, true);
    assert.ok(res.body.limits.some((l: any) => l.key === 'disk_mb' && l.unit));
    assert.ok(res.body.limits.length >= 20 - 1);
    assert.ok(res.body.php_versions.length >= 1);
    assert.equal((await t.as('admin').get(P('/features'))).status, 200);
  });

  it('super admin: create, read, update, list, clone, delete', async () => {
    const s = t.as('superAdmin');
    const created = await s.post(P(), {
      name: 'Bisnis Plus',
      description: 'Paket menengah untuk toko online.',
      disk_mb: 20480,
      bandwidth_mb: 204800,
      max_email_accounts: 80,
      shell_access: true,
      disabled_features: ['testfeat', 'testfeat'],
      php_versions: ['8.4', '8.3'],
      price_monthly: 59000,
      price_yearly: 590000,
      is_public: true,
      sort_order: 15,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const p = created.body;
    assert.equal(p.scope, 'global');
    assert.equal(p.owner_id, null);
    assert.equal(p.shell_access, true);
    assert.equal(p.is_public, true);
    assert.deepEqual(p.disabled_features, ['testfeat']);
    assert.deepEqual(p.php_versions, ['8.3', '8.4']);
    assert.equal(p.accounts_count, 0);
    assert.equal(p.max_databases, 5, 'omitted limits keep their database defaults');
    assert.equal(p.editable, true);

    const got = await s.get(P(`/${p.id}`));
    assert.equal(got.body.name, 'Bisnis Plus');
    const upd = await s.patch(P(`/${p.id}`), { disk_mb: 30720, description: 'Diperbarui', is_public: false, disabled_features: [] });
    assert.equal(upd.status, 200, JSON.stringify(upd.body));
    assert.equal(upd.body.disk_mb, 30720);
    assert.equal(upd.body.is_public, false);
    assert.deepEqual(upd.body.disabled_features, []);
    assert.equal(upd.body.applied, null, 'no accounts use it yet');

    const list = await s.get(P('?search=Plus'));
    assert.equal(list.body.total, 1);
    assert.equal(list.body.items[0].id, p.id);

    const clone = await s.post(P(`/${p.id}/clone`), {});
    assert.equal(clone.status, 201);
    assert.equal(clone.body.name, 'Bisnis Plus (salinan)');
    assert.equal(clone.body.disk_mb, 30720);
    assert.notEqual(clone.body.id, p.id);
    const clone2 = await s.post(P(`/${p.id}/clone`), {});
    assert.equal(clone2.body.name, 'Bisnis Plus (salinan 2)');
    const named = await s.post(P(`/${p.id}/clone`), { name: 'Nama Sendiri' });
    assert.equal(named.body.name, 'Nama Sendiri');
    assert.equal((await s.post(P(`/${p.id}/clone`), { name: 'Nama Sendiri' })).status, 409);

    assert.equal((await s.delete(P(`/${clone.body.id}`))).status, 200);
    assert.equal((await s.get(P(`/${clone.body.id}`))).status, 404);
    const actions = dbm.all<any>("SELECT action FROM audit_log WHERE action LIKE 'packages.%'").map((r) => r.action);
    for (const a of ['packages.create', 'packages.update', 'packages.clone', 'packages.delete']) assert.ok(actions.includes(a), a);
  });

  it('validates input', async () => {
    const s = t.as('superAdmin');
    const bad = async (body: any, field: string, status = 400) => {
      const res = await s.post(P(), body);
      assert.equal(res.status, status, JSON.stringify(body) + JSON.stringify(res.body));
      if (status === 400) assert.ok(Object.keys(res.body.error.fields ?? {}).some((k) => k === field || k.startsWith(`${field}.`)), `${field}: ${JSON.stringify(res.body.error)}`);
    };
    await bad({}, 'name');
    await bad({ name: 'x' }, 'name');
    await bad({ name: 'Valid', disk_mb: -1 }, 'disk_mb');
    await bad({ name: 'Valid', disk_mb: 'banyak' }, 'disk_mb');
    await bad({ name: 'Valid', max_databases: 1.5 }, 'max_databases');
    await bad({ name: 'Valid', disabled_features: ['tidak-ada'] }, 'disabled_features');
    await bad({ name: 'Valid', php_versions: ['5.6'] }, 'php_versions');
    await bad({ name: 'Valid', php_versions: ['bukan'] }, 'php_versions');
    await bad({ name: 'Valid', io_weight: 20000 }, 'io_weight');
    await bad({ name: 'Valid', price_monthly: -100 }, 'price_monthly');
    await bad({ name: 'Valid', owner_id: t.ids.customer }, 'owner_id');
    await bad({ name: 'Starter' }, '', 409);
    await bad({ name: 'starter' }, '', 409);
    const dup = await s.post(P(), { name: 'Starter' });
    assert.ok(dup.body.error.fields.name);
    const empty = await s.patch(P('/1'), {});
    assert.equal(empty.status, 400);
    assert.equal((await s.patch(P('/999999'), { name: 'Hantu' })).status, 404);
  });

  it('lists with scope/owner filters and usage counts', async () => {
    const s = t.as('superAdmin');
    const all = await s.get(P('?perPage=100'));
    const starter = all.body.items.find((p: any) => p.name === 'Starter');
    assert.ok(starter.accounts_count >= 2);
    assert.equal(starter.scope, 'global');
    const basic = all.body.items.find((p: any) => p.name === 'Nusantara Basic');
    assert.equal(basic.scope, 'reseller');
    assert.equal(basic.owner.username, 'reseller');
    assert.ok(basic.accounts_count >= 1);
    assert.ok((await s.get(P('?scope=global&perPage=100'))).body.items.every((p: any) => p.owner === null));
    assert.ok((await s.get(P('?scope=reseller&perPage=100'))).body.items.every((p: any) => p.owner !== null));
    assert.equal((await s.get(P(`?owner_id=${t.ids.admin}`))).body.items.every((p: any) => p.owner.id === t.ids.admin), true);
    const bySize = await s.get(P('?sort=disk&order=desc&perPage=100'));
    const disks = bySize.body.items.map((p: any) => p.disk_mb);
    assert.deepEqual(disks, [...disks].sort((x: number, y: number) => y - x));
    const byAccounts = await s.get(P('?sort=accounts&order=desc'));
    assert.ok(byAccounts.body.items[0].accounts_count >= byAccounts.body.items[1].accounts_count);
  });

  it('a reseller sees global public packages read-only plus his own, and manages only his own', async () => {
    const r = t.as('admin');
    const list = await r.get(P('?perPage=100'));
    const names = list.body.items.map((p: any) => p.name);
    assert.ok(names.includes('Starter') && names.includes('Nusantara Basic'));
    assert.ok(!names.includes('Internal Saja'), 'hidden global packages are not visible');
    assert.equal(list.body.items.find((p: any) => p.name === 'Starter').editable, false);
    assert.equal(list.body.items.find((p: any) => p.name === 'Nusantara Basic').editable, true);
    const starterId = list.body.items.find((p: any) => p.name === 'Starter').id;
    assert.equal((await r.patch(P(`/${starterId}`), { name: 'Hacked' })).status, 403);
    assert.equal((await r.delete(P(`/${starterId}`))).status, 403);
    const own = await r.post(P(), { name: 'Paket Mitra Hemat', disk_mb: 4000, bandwidth_mb: 40000, owner_id: t.ids.admin2 });
    assert.equal(own.status, 201, JSON.stringify(own.body));
    assert.equal(own.body.owner_id, t.ids.admin, 'owner_id of the body is ignored for resellers');
    assert.equal(own.body.scope, 'reseller');
    // other resellers do not see or reach it
    assert.equal((await t.as('admin2').get(P(`/${own.body.id}`))).status, 404);
    assert.equal((await t.as('admin2').patch(P(`/${own.body.id}`), { name: 'Curi' })).status, 404);
    assert.ok(!(await t.as('admin2').get(P('?perPage=100'))).body.items.some((p: any) => p.name === 'Paket Mitra Hemat'));
    // the same name is fine for a different owner but not within one scope
    assert.equal((await r.post(P(), { name: 'Paket Mitra Hemat' })).status, 409);
    assert.equal((await t.as('admin2').post(P(), { name: 'Paket Mitra Hemat' })).status, 201);
    // clone a global package into the own catalogue
    const clone = await r.post(P(`/${starterId}/clone`), {});
    assert.equal(clone.status, 201);
    assert.equal(clone.body.owner_id, t.ids.admin);
    assert.equal(clone.body.is_public, true);
    // super admin sees and may edit everything
    assert.equal((await t.as('superAdmin').patch(P(`/${own.body.id}`), { description: 'Diubah staf pusat' })).status, 200);
  });

  it('a reseller package must fit the reseller limits and needs packages.manage', async () => {
    const r = t.as('admin');
    const tooBig = await r.post(P(), { name: 'Terlalu Besar', disk_mb: 500000 });
    assert.equal(tooBig.status, 400);
    assert.ok(tooBig.body.error.fields.disk_mb);
    const unlimited = await r.post(P(), { name: 'Tanpa Batas', disk_mb: 0 });
    assert.equal(unlimited.status, 400);
    const noBw = await r.post(P(), { name: 'Bandwidth Tanpa Batas', disk_mb: 1000, bandwidth_mb: 0 });
    assert.equal(noBw.status, 400);
    const perms: string[] = JSON.parse(userRow(t.ids.admin2).permissions);
    try {
      setUser(t.ids.admin2, { permissions: perms.filter((p) => p !== 'packages.manage') });
      assert.equal((await t.as('admin2').post(P(), { name: 'Tanpa Izin' })).status, 403);
      assert.equal((await t.as('admin2').get(P())).status, 200, 'listing needs no privilege');
    } finally {
      setUser(t.ids.admin2, { permissions: perms });
    }
    // allowed_packages restricts which global packages a reseller sees
    const saved = userRow(t.ids.admin2).limits;
    try {
      const bisnis = dbm.get<any>("SELECT id FROM packages WHERE name = 'Bisnis'")!.id;
      setUser(t.ids.admin2, { limits: { ...JSON.parse(saved), allowed_packages: [bisnis] } });
      const names = (await t.as('admin2').get(P('?perPage=100'))).body.items.map((p: any) => p.name);
      assert.ok(names.includes('Bisnis'));
      assert.ok(!names.includes('Starter'));
      assert.equal((await t.as('admin2').get(P(`/${dbm.get<any>("SELECT id FROM packages WHERE name = 'Starter'")!.id}`))).status, 404);
      const meta = await t.as('admin2').get(A('/meta'));
      assert.ok(!meta.body.packages.some((p: any) => p.name === 'Starter'));
    } finally {
      setUser(t.ids.admin2, { limits: JSON.parse(saved) });
    }
  });

  it('editing a package re-applies limits to the accounts that use it', async () => {
    const s = t.as('superAdmin');
    const pkg = (await s.post(P(), { name: 'Terapkan Ulang', disk_mb: 1000, memory_mb: 512 })).body;
    const acc = await makeAccount({ packageId: pkg.id });
    const before = cmds(acc.id, 'setquota').length;
    const res = await s.patch(P(`/${pkg.id}`), { disk_mb: 3000, memory_mb: 768 });
    assert.equal(res.status, 200);
    assert.equal(res.body.accounts_count, 1);
    assert.equal(res.body.applied.applied, 1);
    assert.equal(cmds(acc.id, 'setquota').length, before + 1);
    assert.ok(JSON.parse(cmds(acc.id, 'setquota').pop().args).includes(String(3000 * 1024)));
    assert.match((await sysm.sys.readFile(`/etc/systemd/system/user-${dbm.get<any>('SELECT uid FROM accounts WHERE id = ?', acc.id)!.uid}.slice.d/50-krevia.conf`)) ?? '', /MemoryMax=768M/);
    assert.equal((await s.get(A(`/${acc.id}`))).body.limits.disk_mb, 3000);
    // price-only change does not touch the accounts
    const q = cmds(acc.id).length;
    const price = await s.patch(P(`/${pkg.id}`), { price_monthly: 1234 });
    assert.equal(price.body.applied, null);
    assert.equal(cmds(acc.id).length, q);
    // feature list change applies to customers immediately
    await s.patch(P(`/${pkg.id}`), { disabled_features: ['otherfeat'] });
    const c = await t.as('customer2').get(`/api/accounts/${acc.id}`);
    assert.ok(!c.body.features.includes('otherfeat'));
    assert.ok(c.body.features.includes('testfeat'));
  });

  it('refuses to delete a package in use, offers a move, and moves accounts when asked', async () => {
    const s = t.as('superAdmin');
    const pkg = (await s.post(P(), { name: 'Akan Dihapus', disk_mb: 1500 })).body;
    const target = (await s.post(P(), { name: 'Tujuan Pindah', disk_mb: 4000 })).body;
    const a = await makeAccount({ packageId: pkg.id });
    const b = await makeAccount({ packageId: pkg.id });
    const blocked = await s.delete(P(`/${pkg.id}`));
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.error.accounts_count, 2);
    assert.equal(blocked.body.error.can_move, true);
    assert.ok((await s.get(P(`/${pkg.id}`))).body.id);
    assert.equal((await s.delete(P(`/${pkg.id}?move_to=${pkg.id}`))).status, 400, 'cannot move to itself');
    assert.equal((await s.delete(P(`/${pkg.id}?move_to=99999`))).status, 400);
    const ok = await s.delete(P(`/${pkg.id}?move_to=${target.id}`));
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.moved, 2);
    assert.equal((await s.get(P(`/${pkg.id}`))).status, 404);
    assert.equal((await s.get(A(`/${a.id}`))).body.package.id, target.id);
    assert.equal((await s.get(A(`/${b.id}`))).body.limits.disk_mb, 4000);
    // deleting an unused package works without move_to
    assert.equal((await s.delete(P(`/${target.id}`))).status, 409, 'target is now in use');
    // moving into a package not usable by the accounts is refused up front
    const reseller = (await t.as('admin').post(P(), { name: 'Hanya Reseller', disk_mb: 1000, bandwidth_mb: 10000 })).body;
    const p3 = (await s.post(P(), { name: 'Pindah Salah', disk_mb: 100 })).body;
    await makeAccount({ packageId: p3.id, owner: t.ids.customer });
    const wrong = await s.delete(P(`/${p3.id}?move_to=${reseller.id}`));
    assert.equal(wrong.status, 400);
  });

  it('lists the accounts of a package inside the caller scope', async () => {
    const starter = dbm.get<any>("SELECT id FROM packages WHERE name = 'Starter'")!.id;
    const all = await t.as('superAdmin').get(P(`/${starter}/accounts?perPage=100`));
    assert.ok(all.body.items.every((a: any) => a.package.id === starter));
    assert.ok(all.body.items.some((a: any) => a.username === 'kreviagamma'));
    const scoped = await t.as('admin').get(P(`/${starter}/accounts?perPage=100`));
    assert.ok(scoped.body.items.every((a: any) => a.reseller?.id === t.ids.admin));
    assert.ok(!scoped.body.items.some((a: any) => a.username === 'kreviagamma'));
  });

  it('reorders packages', async () => {
    const s = t.as('superAdmin');
    const ids = (await s.get(P('?scope=global&perPage=100&sort=order'))).body.items.map((p: any) => p.id) as number[];
    const reversed = [...ids].reverse();
    const res = await s.put(P('/order'), { ids: reversed });
    assert.equal(res.status, 200);
    assert.equal(res.body.updated, reversed.length);
    const after = (await s.get(P('?scope=global&perPage=100&sort=order'))).body.items.map((p: any) => p.id);
    assert.deepEqual(after, reversed);
    assert.equal((await s.put(P('/order'), { ids: [] })).status, 400);
    assert.equal((await t.as('customer').put(P('/order'), { ids: [1] })).status, 403);
  });
});

describe('review hardening', () => {
  const P = (p = '') => `/api/admin/packages${p}`;

  it('a reseller cannot unsuspend an account the super admin suspended (single and bulk)', async () => {
    const acc = await makeAccount({ as: 'admin', owner: t.ids.customer2 });
    assert.equal((await t.as('superAdmin').post(A(`/${acc.id}/suspend`), { reason: 'Penyalahgunaan' })).status, 200);
    const r = await t.as('admin').post(A(`/${acc.id}/unsuspend`), {});
    assert.equal(r.status, 403);
    assert.equal(r.body.error.code, 'forbidden');
    const bulk = await t.as('admin').post(A('/bulk'), { action: 'unsuspend', ids: [acc.id] });
    assert.equal(bulk.body.succeeded, 0);
    assert.equal((await t.as('superAdmin').get(A(`/${acc.id}`))).body.status, 'suspended');
    assert.equal((await t.as('superAdmin').post(A(`/${acc.id}/unsuspend`), {})).status, 200);
    // suspended by the reseller himself: he may lift it again
    assert.equal((await t.as('admin').post(A(`/${acc.id}/suspend`), {})).status, 200);
    assert.equal((await t.as('admin').post(A(`/${acc.id}/unsuspend`), {})).status, 200);
  });

  it('raising a reseller package cannot push its accounts over the reseller caps (unless overselling)', async () => {
    const saved = userRow(t.ids.admin).limits;
    try {
      setUser(t.ids.admin, { limits: { ...JSON.parse(saved), max_accounts: 0, disk_mb: 0, bandwidth_mb: 0 } });
      const own = await t.as('admin').post(P(), { name: 'Paket Uji Kapasitas', disk_mb: 1000, bandwidth_mb: 10000 });
      assert.equal(own.status, 201, JSON.stringify(own.body));
      await makeAccount({ as: 'admin', owner: t.ids.customer2, packageId: own.body.id });
      await makeAccount({ as: 'admin', owner: t.ids.customer2, packageId: own.body.id });
      const cap = (await t.as('admin').get(A('/meta'))).body.reseller.allocated.disk_mb as number;
      setUser(t.ids.admin, { limits: { ...JSON.parse(saved), max_accounts: 0, disk_mb: cap + 1000, bandwidth_mb: 0, overselling: false } });
      const up = await t.as('admin').patch(P(`/${own.body.id}`), { disk_mb: 1600 }); // 2 x +600 > 1000 left
      assert.equal(up.status, 403, JSON.stringify(up.body));
      assert.equal(up.body.error.code, 'limit_reached');
      assert.equal(dbm.get<any>('SELECT disk_mb FROM packages WHERE id = ?', own.body.id).disk_mb, 1000, 'nothing was written');
      assert.equal((await t.as('admin').patch(P(`/${own.body.id}`), { disk_mb: 1400 })).status, 200); // 2 x +400 fits
      assert.equal((await t.as('admin').patch(P(`/${own.body.id}`), { disk_mb: 900 })).status, 200, 'lowering is always allowed');
      setUser(t.ids.admin, { limits: { ...JSON.parse(saved), max_accounts: 0, disk_mb: cap + 1000, bandwidth_mb: 0, overselling: true } });
      assert.equal((await t.as('admin').patch(P(`/${own.body.id}`), { disk_mb: 5000 })).status, 200);
    } finally {
      setUser(t.ids.admin, { limits: JSON.parse(saved) });
    }
  });

  it('package usage counts only count the reseller own accounts', async () => {
    const starter = dbm.get<any>("SELECT id FROM packages WHERE name = 'Starter'")!.id;
    const total = Number(dbm.scalar('SELECT COUNT(*) FROM accounts WHERE package_id = ?', starter));
    const mine = Number(dbm.scalar('SELECT COUNT(*) FROM accounts WHERE package_id = ? AND reseller_id = ?', starter, t.ids.admin));
    assert.ok(total > mine, 'fixture: other accounts use Starter too');
    assert.equal((await t.as('superAdmin').get(P(`/${starter}`))).body.accounts_count, total);
    assert.equal((await t.as('admin').get(P(`/${starter}`))).body.accounts_count, mine);
    const listed = (await t.as('admin').get(P('?perPage=100'))).body.items.find((p: any) => p.id === starter);
    assert.equal(listed.accounts_count, mine);
  });

  it('validates query parameters of package-check and package delete', async () => {
    const s = t.as('superAdmin');
    assert.equal((await s.get(A(`/${t.ids.account}/package-check`))).status, 400);
    assert.equal((await s.get(A(`/${t.ids.account}/package-check?package_id=abc`))).status, 400);
    const starter = dbm.get<any>("SELECT id FROM packages WHERE name = 'Starter'")!.id;
    assert.equal((await s.delete(P(`/${starter}?move_to=abc`))).status, 400);
    assert.ok(dbm.get('SELECT id FROM packages WHERE id = ?', starter), 'package still exists');
  });
});

describe('seed', () => {
  it('adds demo packages, tenants, notes and an activity trail, and is idempotent', async () => {
    const mod = await import('../src/modules/accounts/seed.ts');
    const ctx = { ...t.seed, rand: () => 0.5, log: () => {} } as any;
    const beforeAccounts = dbm.scalar<number>('SELECT COUNT(*) FROM accounts');
    await mod.seedAccounts(ctx);
    assert.equal(dbm.scalar<number>('SELECT COUNT(*) FROM accounts'), beforeAccounts + 3);
    for (const name of ['Premium', 'Trial 7 Hari']) assert.ok(dbm.get('SELECT id FROM packages WHERE name = ?', name), name);
    const umkm = dbm.get<any>("SELECT * FROM packages WHERE name = 'Nusantara UMKM Plus'");
    assert.equal(umkm.owner_id, t.ids.admin);
    assert.equal(dbm.get<any>("SELECT is_public FROM packages WHERE name = 'Trial 7 Hari'")!.is_public, 0);
    const demo = dbm.get<any>('SELECT * FROM accounts WHERE id = ?', t.ids.account)!;
    assert.match(demo.notes, /Toko Andi/);
    const trail = await t.as('superAdmin').get(A(`/${t.ids.account}/activity?perPage=50`));
    assert.ok(trail.body.items.some((i: any) => i.action === 'accounts.package' && i.details.to === 'Bisnis'));
    const kopi = dbm.get<any>("SELECT * FROM accounts WHERE username = 'kopibali'")!;
    assert.equal(kopi.reseller_id, t.ids.admin);
    assert.ok(await sysm.sys.exists('/home/kopibali/public_html/index.html'));
    // second run changes nothing
    await mod.seedAccounts(ctx);
    assert.equal(dbm.scalar<number>('SELECT COUNT(*) FROM accounts'), beforeAccounts + 3);
    assert.equal(dbm.scalar<number>("SELECT COUNT(*) FROM packages WHERE name = 'Premium'"), 1);
    assert.equal(dbm.scalar<number>("SELECT COUNT(*) FROM audit_log WHERE account_id = ? AND action = 'accounts.create'", t.ids.account), 1);
    // the seeded customers see their new account
    const dewi = await t.login('dewi', 'Demo#2026');
    assert.ok((await dewi.get('/api/accounts')).body.items.some((a: any) => a.username === 'kopibali'));
  });
});

describe('security: domain policy on account creation (B1)', () => {
  const pkgId = () => dbm.get<any>("SELECT id FROM packages WHERE name = 'Starter'")!.id as number;
  const create = (as: 'superAdmin' | 'admin', domain: string, n: string) =>
    t.as(as).post(A(), { domain, username: `sec${n}`, package_id: pkgId(), owner_id: t.ids.customer2 });

  it('a reseller cannot create an account on the panel hostname, a reserved name or under another tenant domain', async () => {
    const host = (await import('../src/core/settings.ts')).getSetting<any>('server').hostname as string;
    const r1 = await create('admin', host, 'a1');
    assert.equal(r1.status, 403, r1.raw);
    assert.equal(r1.body.error?.code ?? r1.body.code, 'domain_blocked');
    const r2 = await create('admin', `x.${host}`, 'a2');
    assert.equal(r2.status, 403, r2.raw);
    const r3 = await create('admin', 'mail.krevia-demo.id', 'a3');
    assert.equal(r3.status, 409, r3.raw);
    assert.equal(dbm.get('SELECT id FROM domains WHERE name IN (?, ?, ?)', host, `x.${host}`, 'mail.krevia-demo.id'), undefined);
    assert.equal(dbm.get('SELECT id FROM accounts WHERE username IN (?, ?, ?)', 'seca1', 'seca2', 'seca3'), undefined);
  });

  it('an unrelated domain still works for the reseller; a super admin may use a policy override', async () => {
    const ok = await create('admin', 'harmless-sec.id', 'b1');
    assert.equal(ok.status, 201, ok.raw);
    const su = await create('superAdmin', 'sub.krevia-demo.id', 'b2');
    assert.equal(su.status, 201, su.raw);
  });
});

describe('security: reseller resource ceilings and shell privilege (A6)', () => {
  const reseller = () => t.as('admin');
  const L = () => A(`/${t.ids.accountBeta}/limits`);

  it('a reseller cannot set unlimited or over-ceiling cpu/memory/processes/inodes/mail-rate overrides', async () => {
    for (const key of ['cpu_percent', 'memory_mb', 'max_processes', 'inodes', 'max_emails_per_hour']) {
      const r = await reseller().put(L(), { overrides: { [key]: 0 } });
      assert.equal(r.status, 403, `${key}=0 ${r.raw}`);
    }
    const big = await reseller().put(L(), { overrides: { memory_mb: 999_999_999 } });
    assert.equal(big.status, 403, big.raw);
    assert.deepEqual(JSON.parse(dbm.get<any>('SELECT overrides FROM accounts WHERE id = ?', t.ids.accountBeta)!.overrides || '{}').memory_mb, undefined);
    const ok = await reseller().put(L(), { overrides: { cpu_percent: 150, memory_mb: 1024 } });
    assert.equal(ok.status, 200, ok.raw);
    assert.equal((await t.as('superAdmin').put(L(), { overrides: { cpu_percent: 0 } })).status, 200, 'super admin may hand out unlimited');
    await t.as('superAdmin').put(L(), { overrides: {} });
  });

  it('a reseller cannot create/patch packages with unlimited or over-ceiling resources', async () => {
    const bad = await reseller().post('/api/admin/packages', { name: 'Reseller Bebas', max_processes: 0 });
    assert.equal(bad.status, 403, bad.raw);
    const bad2 = await reseller().post('/api/admin/packages', { name: 'Reseller Mail', max_emails_per_hour: 99_999_999 });
    assert.equal(bad2.status, 403, bad2.raw);
    const ok = await reseller().post('/api/admin/packages', { name: 'Reseller Wajar', cpu_percent: 100, memory_mb: 512, max_processes: 50 });
    assert.equal(ok.status, 201, ok.raw);
    const patch = await reseller().patch(`/api/admin/packages/${ok.body.id}`, { memory_mb: 0 });
    assert.equal(patch.status, 403, patch.raw);
    // A6 bypass: an omitted inodes column must not fall back to the table default 0 (= unlimited)
    const pk = await t.as('superAdmin').get(`/api/admin/packages/${ok.body.id}`);
    const inodes = pk.body.inodes ?? pk.body.limits?.inodes ?? pk.body.package?.inodes;
    assert.ok(Number(inodes) > 0, `inodes defaulted to ${inodes}`);
  });

  it('a reseller cannot clone a public package that hands out unlimited resources (A6 bypass)', async () => {
    const pub = await t.as('superAdmin').post('/api/admin/packages', { name: 'Global Tanpa Batas', cpu_percent: 0, is_public: true });
    assert.equal(pub.status, 201, pub.raw);
    const cl = await reseller().post(`/api/admin/packages/${pub.body.id}/clone`, { name: 'Salinan Bebas' });
    assert.equal(cl.status, 403, cl.raw);
    await t.as('superAdmin').delete(`/api/admin/packages/${pub.body.id}`);
    const fair = await t.as('superAdmin').post('/api/admin/packages', { name: 'Global Wajar', cpu_percent: 100, inodes: 100000, is_public: true });
    const cl2 = await reseller().post(`/api/admin/packages/${fair.body.id}/clone`, { name: 'Salinan Wajar' });
    assert.equal(cl2.status, 201, cl2.raw);
  });

  it('shell access (override, package or account creation) needs the accounts.shell privilege for resellers', async () => {
    const sh = await reseller().put(L(), { overrides: { shell_access: 1 } });
    assert.equal(sh.status, 403, sh.raw);
    assert.equal((await reseller().post(A(`/${t.ids.accountBeta}/shell`), { enabled: true })).status, 403);
    assert.equal((await reseller().post('/api/admin/packages', { name: 'Reseller Shell', shell_access: true })).status, 403);
    // disabling is always allowed
    assert.equal((await reseller().post(A(`/${t.ids.accountBeta}/shell`), { enabled: false })).status, 200);
    // once the super admin delegates the privilege it works
    const perms = JSON.parse(userRow(t.ids.admin).permissions || '[]') as string[];
    setUser(t.ids.admin, { permissions: JSON.stringify([...perms, 'accounts.shell']) });
    assert.equal((await reseller().post(A(`/${t.ids.accountBeta}/shell`), { enabled: true })).status, 200);
    setUser(t.ids.admin, { permissions: JSON.stringify(perms) });
  });

  it('super admin manages the ceilings', async () => {
    assert.equal((await reseller().get('/api/admin/settings/reseller-ceilings')).status, 403);
    const put = await t.as('superAdmin').put('/api/admin/settings/reseller-ceilings', { memory_mb: 256 });
    assert.equal(put.status, 200, put.raw);
    assert.equal((await reseller().put(L(), { overrides: { memory_mb: 512 } })).status, 403);
    await t.as('superAdmin').put('/api/admin/settings/reseller-ceilings', { memory_mb: 16384 });
  });
});
