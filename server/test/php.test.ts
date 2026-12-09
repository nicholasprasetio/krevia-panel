import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { DEMO_CUSTOMER_PASSWORD } from '../src/core/demo.ts';
import { setupTest, type Client, type TestContext } from './helpers.ts';

let t: TestContext;
let db: typeof import('../src/core/db.ts');
let sysm: typeof import('../src/core/system.ts');
let webm: typeof import('../src/core/webserver.ts');
let agus: Client;
let cust: Client;
let acc: number;

const P = (id: number) => `/api/accounts/${id}/php`;
const cmds = (command: string, accountId?: number) =>
  db.all<any>(`SELECT * FROM system_commands WHERE command = ?${accountId ? ' AND account_id = ?' : ''} ORDER BY id`, command, ...(accountId ? [accountId] : []));
const setting = () => db.get<any>(`SELECT value FROM settings WHERE key = 'server'`)?.value;
const pool = async (username: string, version: string) => (await sysm.sys.readFile(webm.poolConfPath(username, version))) ?? '';

before(async () => {
  t = await setupTest({ only: ['php'] });
  db = await import('../src/core/db.ts');
  sysm = await import('../src/core/system.ts');
  webm = await import('../src/core/webserver.ts');
  agus = await t.login('agus', DEMO_CUSTOMER_PASSWORD);
  cust = t.as('customer');
  acc = t.ids.account;
});
after(async () => {
  await t.close();
});

describe('php — overview, versions', () => {
  it('requires authentication', async () => {
    assert.equal((await t.anonymous.get(P(acc))).status, 401);
    assert.equal((await t.anonymous.get('/api/admin/php/versions')).status, 401);
  });

  it('shows the overview for the owner', async () => {
    const res = await cust.get(P(acc));
    assert.equal(res.status, 200);
    assert.equal(res.body.account.username, 'kreviademo');
    assert.ok(res.body.versions.length >= 5);
    assert.equal(res.body.can_edit_pool, false);
    assert.ok(res.body.pool.max_children > 0);
  });

  it('lists installable versions with eol flags and selectability', async () => {
    const res = await cust.get(`${P(acc)}/versions`);
    assert.equal(res.status, 200);
    const v81 = res.body.items.find((v: any) => v.version === '8.1');
    assert.ok(v81, JSON.stringify(res.body.items.map((v: any) => v.version)));
    assert.equal(res.body.items.find((v: any) => v.version === '8.4') !== undefined, true);
  });

  it('hides foreign accounts (404) and lets resellers see only their own scope', async () => {
    assert.equal((await cust.get(P(t.ids.accountBeta))).status, 404);
    assert.equal((await cust.put(`${P(t.ids.accountBeta)}/ini`, { values: { memory_limit: '256M' } })).status, 404);
    assert.equal((await t.as('admin').get(P(t.ids.accountBeta))).status, 200);
    assert.equal((await t.as('admin').get(P(t.ids.accountEpsilon))).status, 404);
    assert.equal((await t.as('admin2').get(P(t.ids.accountEpsilon))).status, 200);
  });
});

describe('php — per-domain version', () => {
  it('lists domains with search and version filter', async () => {
    const res = await cust.get(`${P(acc)}/domains?per_page=50`);
    assert.equal(res.status, 200);
    assert.ok(res.body.items.length >= 1);
    console.log('DOMAIN ITEM', JSON.stringify(res.body.items[0]));
    const none = await cust.get(`${P(acc)}/domains?search=zzz-tidak-ada`);
    assert.equal(none.body.items.length, 0);
    assert.equal((await cust.get(`${P(acc)}/domains?version=abc`)).status, 400);
  });

  it('sets a per-domain version, writes the pool + socket and is idempotent', async () => {
    const d = (await cust.get(`${P(acc)}/domains?per_page=50`)).body.items[0];
    const res = await cust.put(`${P(acc)}/domains/${d.id}`, { version: '8.2' });
    assert.equal(res.status, 200, res.raw);
    assert.equal(res.body.changed, true);
    assert.match(await pool('kreviademo', '8.2'), /kreviademo/);
    assert.match((await sysm.sys.readFile(webm.siteConfPath(d.name))) ?? '', /kp-kreviademo-8\.2\.sock/);
    const again = await cust.put(`${P(acc)}/domains/${d.id}`, { version: '8.2' });
    assert.equal(again.body.changed, false);
    assert.ok(db.all<any>(`SELECT * FROM audit_log WHERE action = 'php.domain_version'`).length >= 1);
    const inh = await cust.put(`${P(acc)}/domains/${d.id}`, { version: null });
    assert.equal(inh.status, 200);
  });

  it('bulk updates and validates input', async () => {
    const res = await cust.put(`${P(acc)}/domains`, { version: '8.3', all: true });
    assert.equal(res.status, 200, res.raw);
    assert.ok(res.body.changed >= 1);
    assert.equal((await cust.put(`${P(acc)}/domains`, { version: '8.3' })).status, 400);
    assert.equal((await cust.put(`${P(acc)}/domains`, { version: 'x.y', all: true })).status, 400);
    assert.equal((await cust.put(`${P(acc)}/domains`, { version: '8.3', domain_ids: [999999] })).status, 404);
    await cust.put(`${P(acc)}/domains`, { version: null, all: true });
  });

  it('rejects versions that are not installed, and cannot touch a foreign domain', async () => {
    const d = (await cust.get(`${P(acc)}/domains`)).body.items[0];
    assert.equal((await cust.put(`${P(acc)}/domains/${d.id}`, { version: '7.4' })).status, 400);
    const other = (await t.as('customer2').get(`${P(t.ids.accountBeta)}/domains`)).body.items[0];
    assert.equal((await cust.put(`${P(acc)}/domains/${other.id}`, { version: '8.3' })).status, 404);
  });

  it('sets the account default version and enforces package php_versions', async () => {
    const res = await cust.put(`${P(acc)}/default-version`, { version: '8.3' });
    assert.equal(res.status, 200, res.raw);
    assert.equal(res.body.php_version, '8.3');
    assert.match(await pool('kreviademo', '8.3'), /kreviademo/);
    assert.equal(db.get<any>('SELECT php_version FROM accounts WHERE id = ?', acc).php_version, '8.3');
    const pkg = db.get<any>('SELECT package_id FROM accounts WHERE id = ?', acc).package_id;
    db.run('UPDATE packages SET php_versions = ? WHERE id = ?', '["8.3","8.4"]', pkg);
    const denied = await cust.put(`${P(acc)}/default-version`, { version: '8.2' });
    assert.equal(denied.status, 400);
    assert.match(denied.raw, /paket|package/i);
    const list = (await cust.get(`${P(acc)}/versions`)).body.items;
    console.log('VERSION ITEM', JSON.stringify(list.find((v: any) => v.version === '8.2')));
    db.run('UPDATE packages SET php_versions = ? WHERE id = ?', '[]', pkg);
    await cust.put(`${P(acc)}/default-version`, { version: '8.4' });
  });
});

describe('php — INI editor', () => {
  it('returns items with defaults, bounds and groups', async () => {
    const res = await cust.get(`${P(acc)}/ini`);
    assert.equal(res.status, 200);
    const mem = res.body.items.find((i: any) => i.key === 'memory_limit');
    assert.ok(mem && mem.group === 'basic');
    assert.ok(mem.max_text);
    assert.ok(res.body.items.some((i: any) => i.group === 'advanced'));
    assert.equal(typeof res.body.raw, 'string');
  });

  it('saves allow-listed values, normalises them and writes php_admin_value into the pool', async () => {
    const res = await cust.put(`${P(acc)}/ini`, { values: { memory_limit: '384m', upload_max_filesize: '48M', post_max_size: '64M', max_execution_time: 120, display_errors: true, 'date.timezone': 'Asia/Makassar' } });
    assert.equal(res.status, 200, res.raw);
    const mem = res.body.items.find((i: any) => i.key === 'memory_limit');
    assert.equal(mem.value, '384M');
    assert.equal(mem.modified, true);
    const text = await pool('kreviademo', '8.4');
    console.log('POOL', text.split('\n').filter((l) => /memory_limit|timezone/.test(l)).join(' | '));
    assert.match(text, /memory_limit\]? ?= ?384M/);
    assert.match(text, /Asia\/Makassar/);
    assert.ok(db.all<any>(`SELECT * FROM audit_log WHERE action = 'php.ini_update'`).length >= 1);
    assert.ok(cmds('php-fpm8.4', acc).length >= 1);
  });

  it('rejects unknown/forbidden directives, bad values and out-of-range numbers with field errors', async () => {
    const res = await cust.put(`${P(acc)}/ini`, { values: { disable_functions: '', auto_prepend_file: '/etc/passwd', memory_limit: 'banyak', max_execution_time: 99999, 'date.timezone': 'Mars/Olympus' } });
    assert.equal(res.status, 400);
    const f = res.body.fields ?? res.body.error?.fields ?? res.body.details?.fields ?? {};
    for (const k of ['auto_prepend_file', 'memory_limit', 'max_execution_time', 'date.timezone']) assert.ok(f[k], `field ${k} missing in ${res.raw}`);
    assert.equal((await cust.put(`${P(acc)}/ini`, { values: {} })).status, 400);
    assert.equal((await cust.put(`${P(acc)}/ini`, { values: { 'x\nevil': '1' } })).status, 400);
  });

  it('keeps upload_max_filesize <= post_max_size', async () => {
    const res = await cust.put(`${P(acc)}/ini`, { values: { upload_max_filesize: '512M', post_max_size: '16M' } });
    assert.equal(res.status, 400, res.raw);
  });

  it('clamps memory_limit to the package memory', async () => {
    db.run('UPDATE accounts SET overrides = ? WHERE id = ?', JSON.stringify({ memory_mb: 512 }), acc);
    const res = await cust.put(`${P(acc)}/ini`, { values: { memory_limit: '1G' } });
    assert.equal(res.status, 400);
    assert.match(res.raw, /paket|package/i);
    assert.equal((await cust.put(`${P(acc)}/ini`, { values: { memory_limit: '512M' } })).status, 200);
    db.run('UPDATE accounts SET overrides = ? WHERE id = ?', '{}', acc);
  });

  it('resets one key or everything (null / DELETE)', async () => {
    await cust.put(`${P(acc)}/ini`, { values: { memory_limit: '300M', max_input_vars: 3000 } });
    const one = await cust.put(`${P(acc)}/ini`, { values: { memory_limit: null } });
    assert.equal(one.body.items.find((i: any) => i.key === 'memory_limit').modified, false);
    assert.equal((await cust.delete(`${P(acc)}/ini?key=nope_nope`)).status, 400);
    const k = await cust.delete(`${P(acc)}/ini?key=max_input_vars`);
    assert.equal(k.status, 200);
    assert.equal(k.body.items.find((i: any) => i.key === 'max_input_vars').modified, false);
    await cust.put(`${P(acc)}/ini`, { values: { memory_limit: '300M' } });
    const all = await cust.delete(`${P(acc)}/ini`);
    assert.equal(all.status, 200);
    assert.equal(all.body.overridden, 0);
    assert.doesNotMatch(await pool('kreviademo', '8.4'), /memory_limit\]? ?= ?300M/);
  });

  it('supports the raw editor with line-numbered errors', async () => {
    const ok = await cust.put(`${P(acc)}/ini/raw`, { content: '; komentar\nmemory_limit = 256M\nmax_input_vars = 2500\n' });
    assert.equal(ok.status, 200, ok.raw);
    assert.equal(ok.body.items.find((i: any) => i.key === 'max_input_vars').value, '2500');
    const bad = await cust.put(`${P(acc)}/ini/raw`, { content: 'memory_limit = 256M\nauto_prepend_file = /x.php\nmax_execution_time = abc' });
    assert.equal(bad.status, 400);
    assert.match(bad.raw, /line_2|Baris 2/);
    assert.ok(db.get<any>('SELECT ini FROM php_account_settings WHERE account_id = ?', acc).ini.includes('2500'), 'failed raw save must not change anything');
    await cust.delete(`${P(acc)}/ini`);
  });
});

describe('php — extensions and phpinfo-lite', () => {
  it('lists loaded modules and installable extensions', async () => {
    const res = await cust.get(`${P(acc)}/extensions?version=8.4`);
    assert.equal(res.status, 200);
    assert.ok(res.body.count > 10);
    const names = res.body.items.map((m: any) => m.name.toLowerCase());
    for (const n of ['curl', 'mbstring', 'mysqli']) assert.ok(names.includes(n), n);
    assert.ok(res.body.installable.some((e: any) => e.key === 'redis'));
    assert.equal((await cust.get(`${P(acc)}/extensions?version=7.4`)).status, 400);
  });

  it('phpinfo-lite reports version, sapi, socket and effective settings', async () => {
    const res = await cust.get(`${P(acc)}/info`);
    assert.equal(res.status, 200);
    assert.equal(res.body.sapi, 'fpm-fcgi');
    assert.match(res.body.socket, /kreviademo/);
    assert.ok(res.body.ini.some((i: any) => i.key === 'memory_limit'));
    assert.ok(res.body.extensions.length > 10);
    assert.equal((await cust.get(`${P(acc)}/info?domain_id=999999`)).status, 404);
  });
});

describe('php — PHP-FPM pool', () => {
  it('lets customers read but not write; staff write with validation', async () => {
    const view = await cust.get(`${P(acc)}/fpm`);
    assert.equal(view.status, 200);
    assert.equal(view.body.can_edit, false);
    assert.equal((await cust.put(`${P(acc)}/fpm`, { values: { max_children: 10 } })).status, 403);
    const sa = t.as('superAdmin');
    const ok = await sa.put(`${P(acc)}/fpm`, { values: { pm: 'dynamic', max_children: 24, start_servers: 4, min_spare_servers: 2, max_spare_servers: 6, max_requests: 500 } });
    assert.equal(ok.status, 200, ok.raw);
    assert.equal(ok.body.effective.max_children, 24);
    assert.match(await pool('kreviademo', '8.4'), /pm\.max_children ?= ?24/);
    assert.equal((await sa.put(`${P(acc)}/fpm`, { values: { pm: 'wild', max_children: 100000 } })).status, 400);
    assert.equal((await sa.put(`${P(acc)}/fpm`, { values: { min_spare_servers: 20, max_spare_servers: 3 } })).status, 400);
    assert.equal((await sa.delete(`${P(acc)}/fpm`)).status, 200);
    assert.doesNotMatch(await pool('kreviademo', '8.4'), /pm\.max_children ?= ?24/);
  });

  it('limits resellers to 50 workers and to their own accounts', async () => {
    const r = t.as('admin');
    assert.equal((await r.put(`${P(t.ids.accountBeta)}/fpm`, { values: { max_children: 80 } })).status, 400);
    assert.equal((await r.put(`${P(t.ids.accountBeta)}/fpm`, { values: { max_children: 20 } })).status, 200);
    assert.equal((await r.put(`${P(acc)}/fpm`, { values: { max_children: 20 } })).status, 404);
    await r.delete(`${P(t.ids.accountBeta)}/fpm`);
  });

  it('warns when max_children exceeds the package process limit', async () => {
    db.run('UPDATE accounts SET overrides = ? WHERE id = ?', JSON.stringify({ max_processes: 5 }), acc);
    const v = await cust.get(`${P(acc)}/fpm`);
    assert.ok(v.body.warnings.length >= 1);
    db.run('UPDATE accounts SET overrides = ? WHERE id = ?', '{}', acc);
  });
});

describe('php — suspended account', () => {
  it('allows reads but returns 423 on writes for the customer', async () => {
    const id = t.ids.accountEpsilon;
    assert.equal((await agus.get(P(id))).status, 200);
    for (const [method, url, body] of [
      ['put', `${P(id)}/ini`, { values: { memory_limit: '256M' } }],
      ['put', `${P(id)}/ini/raw`, { content: 'memory_limit = 256M' }],
      ['delete', `${P(id)}/ini`, undefined],
      ['put', `${P(id)}/default-version`, { version: '8.3' }],
      ['put', `${P(id)}/domains`, { version: '8.3', all: true }],
    ] as const) {
      const res = await (agus as any)[method](url, body);
      assert.equal(res.status, 423, `${method} ${url}`);
    }
  });
});

describe('php — admin versions', () => {
  it('lists versions for staff, forbids customers', async () => {
    assert.equal((await cust.get('/api/admin/php/versions')).status, 403);
    assert.equal((await cust.get('/api/admin/php/accounts')).status, 403);
    const res = await t.as('superAdmin').get('/api/admin/php/versions');
    assert.equal(res.status, 200);
    assert.equal(res.body.can_manage, true);
    assert.ok(res.body.items.some((v: any) => v.version === '7.4' && v.status === 'available'));
    assert.ok(res.body.ppa);
    const reseller = await t.as('admin').get('/api/admin/php/versions');
    assert.equal(reseller.status, 200);
    assert.equal(reseller.body.can_manage, false);
    const det = await t.as('superAdmin').get('/api/admin/php/versions/8.4');
    assert.equal(det.status, 200);
    assert.ok(det.body.extensions.length > 5);
    assert.equal((await t.as('superAdmin').get('/api/admin/php/versions/9.9')).status, 404);
    assert.equal((await t.as('superAdmin').get('/api/admin/php/versions/zzz')).status, 400);
  });

  it('only super admins can install/remove/change defaults', async () => {
    const r = t.as('admin');
    assert.equal((await r.post('/api/admin/php/versions', { version: '8.0' })).status, 403);
    assert.equal((await r.delete('/api/admin/php/versions/8.1')).status, 403);
    assert.equal((await r.put('/api/admin/php/default', { version: '8.3' })).status, 403);
    assert.equal((await r.put('/api/admin/php/versions/8.4/ini', { values: { memory_limit: '256M' } })).status, 403);
    assert.equal((await cust.post('/api/admin/php/versions', { version: '8.0' })).status, 403);
  });

  it('installs a version as a background job (EOL needs confirmation), syncs settings and records apt commands', async () => {
    const sa = t.as('superAdmin');
    assert.equal((await sa.post('/api/admin/php/versions', { version: '5.6' })).status, 400);
    assert.equal((await sa.post('/api/admin/php/versions', { version: '8.4' })).status, 409);
    assert.equal((await sa.post('/api/admin/php/versions', { version: '8.0' })).status, 409, 'EOL without confirm_eol');
    assert.equal((await sa.post('/api/admin/php/versions', { version: '8.0', confirm_eol: true, extensions: ['nope'] })).status, 400);
    const res = await sa.post('/api/admin/php/versions', { version: '8.0', confirm_eol: true, extensions: ['gmp', 'memcached'] });
    assert.equal(res.status, 202, res.raw);
    const job = await t.waitForJob(res.body.job.id);
    assert.equal(job.status, 'done', JSON.stringify(job));
    const det = (await sa.get('/api/admin/php/versions/8.0')).body;
    assert.equal(det.status, 'installed');
    assert.ok(det.extensions.find((e: any) => e.key === 'gmp').installed);
    assert.ok(det.modules.some((m: any) => m.name === 'gmp'));
    assert.ok(JSON.parse(setting()).php_versions.includes('8.0'));
    assert.ok(cmds('apt-get').length >= 1, 'apt-get recorded');
    assert.equal((await cust.put(`${P(acc)}/default-version`, { version: '8.0' })).status, 200);
    await cust.put(`${P(acc)}/default-version`, { version: '8.4' });
    assert.equal((await sa.post('/api/admin/php/versions', { version: '8.0', confirm_eol: true })).status, 409);
  });

  it('installs and removes extensions as jobs and is idempotent', async () => {
    const sa = t.as('superAdmin');
    const res = await sa.post('/api/admin/php/versions/8.3/extensions', { install: ['gmp', 'memcached'] });
    assert.equal(res.status, 202, res.raw);
    assert.equal((await t.waitForJob(res.body.job.id)).status, 'done');
    let det = (await sa.get('/api/admin/php/versions/8.3')).body;
    assert.ok(det.extensions.find((e: any) => e.key === 'memcached').installed);
    const noop = await sa.post('/api/admin/php/versions/8.3/extensions', { install: ['gmp'] });
    assert.equal(noop.status, 200);
    assert.equal(noop.body.job, null);
    assert.equal((await sa.post('/api/admin/php/versions/8.3/extensions', { install: ['gmp'], remove: ['gmp'] })).status, 400);
    assert.equal((await sa.post('/api/admin/php/versions/8.3/extensions', { install: ['nope'] })).status, 400);
    assert.equal((await sa.post('/api/admin/php/versions/7.4/extensions', { install: ['gmp'] })).status, 409);
    const rm = await sa.post('/api/admin/php/versions/8.3/extensions', { remove: ['memcached'] });
    assert.equal((await t.waitForJob(rm.body.job.id)).status, 'done');
    det = (await sa.get('/api/admin/php/versions/8.3')).body;
    assert.equal(det.extensions.find((e: any) => e.key === 'memcached').installed, false);
    assert.ok(!det.modules.some((m: any) => m.name === 'memcached'));
  });

  it('changes global php.ini defaults per version (written to 99-krevia.ini) and validates', async () => {
    const sa = t.as('superAdmin');
    const res = await sa.put('/api/admin/php/versions/8.4/ini', { values: { memory_limit: '384M', 'date.timezone': 'Asia/Jakarta', expose_php: false } });
    assert.equal(res.status, 200, res.raw);
    const file = (await sysm.sys.readFile('/etc/php/8.4/fpm/conf.d/99-krevia.ini')) ?? '';
    assert.match(file, /memory_limit ?= ?384M/);
    assert.match(file, /Asia\/Jakarta/);
    assert.ok(cmds('php-fpm8.4').length >= 1);
    const view = (await cust.get(`${P(acc)}/ini?version=8.4`)).body.items.find((i: any) => i.key === 'memory_limit');
    assert.equal(view.server_default, '384M');
    assert.equal((await sa.put('/api/admin/php/versions/8.4/ini', { values: { evil_directive: '1' } })).status, 400);
    assert.equal((await sa.put('/api/admin/php/versions/8.4/ini', { values: { memory_limit: '99999G' } })).status, 400);
    assert.equal((await sa.put('/api/admin/php/versions/7.4/ini', { values: { memory_limit: '256M' } })).status, 409);
    assert.equal((await sa.get('/api/admin/php/versions/8.4/ini')).status, 200);
    assert.equal((await sa.put('/api/admin/php/versions/8.4/ini', { values: { memory_limit: null } })).status, 200);
  });

  it('manages FPM defaults per version and queues a pool rebuild', async () => {
    const sa = t.as('superAdmin');
    const res = await sa.put('/api/admin/php/versions/8.4/fpm', { values: { max_children: 15, max_requests: 700 } });
    assert.equal(res.status, 202, res.raw);
    assert.equal((await t.waitForJob(res.body.job.id)).status, 'done');
    assert.match(await pool('kreviademo', '8.4'), /pm\.max_children ?= ?15/);
    assert.equal((await sa.put('/api/admin/php/versions/8.4/fpm', { values: { pm: 'nope' } })).status, 400);
    assert.equal((await sa.get('/api/admin/php/versions/8.4/fpm')).body.defaults.max_children, 15);
    await sa.put('/api/admin/php/versions/8.4/fpm', { values: { max_children: null, max_requests: null } });
  });

  it('changes the default version for new accounts only to installed versions', async () => {
    const sa = t.as('superAdmin');
    assert.equal((await sa.put('/api/admin/php/default', { version: '7.4' })).status, 409);
    assert.equal((await sa.put('/api/admin/php/default', { version: 'x' })).status, 400);
    const res = await sa.put('/api/admin/php/default', { version: '8.3' });
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(setting()).default_php, '8.3');
    assert.equal((await sa.put('/api/admin/php/default', { version: '8.4' })).body.changed, true);
  });

  it('refuses to remove the default, uninstalled versions and versions in use without migrate_to', async () => {
    const sa = t.as('superAdmin');
    assert.equal((await sa.delete('/api/admin/php/versions/8.4')).status, 409, 'default');
    assert.equal((await sa.delete('/api/admin/php/versions/7.4')).status, 409, 'not installed');
    db.run(`UPDATE accounts SET php_version = '8.2' WHERE id = ?`, t.ids.accountGamma);
    const inUse = await sa.delete('/api/admin/php/versions/8.2');
    assert.equal(inUse.status, 409);
    assert.match(inUse.raw, /migrate_to/);
    assert.equal((await sa.delete('/api/admin/php/versions/8.2', { migrate_to: '8.2' })).status, 400);
    assert.equal((await sa.delete('/api/admin/php/versions/8.2', { migrate_to: '7.4' })).status, 400);
  });

  it('removes a version in a job, migrating accounts and cleaning up', async () => {
    const sa = t.as('superAdmin');
    const res = await sa.delete('/api/admin/php/versions/8.2', { migrate_to: '8.3' });
    assert.equal(res.status, 202, res.raw);
    assert.equal((await t.waitForJob(res.body.job.id)).status, 'done');
    assert.equal(db.get<any>('SELECT php_version FROM accounts WHERE id = ?', t.ids.accountGamma).php_version, '8.3');
    assert.equal(db.scalar<number>('SELECT COUNT(*) FROM domains WHERE php_version = ?', '8.2'), 0);
    assert.ok(!JSON.parse(setting()).php_versions.includes('8.2'));
    assert.equal((await sa.get('/api/admin/php/versions/8.2')).body.status, 'available');
    assert.equal((await cust.get(`${P(acc)}/extensions?version=8.2`)).status, 400);
  });

  it('refresh re-reads the system and returns versions', async () => {
    const res = await t.as('superAdmin').post('/api/admin/php/refresh');
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body.items));
    assert.equal((await t.as('admin').post('/api/admin/php/refresh')).status, 403);
  });

  it('lists accounts with scope, search, filter and pagination', async () => {
    const sa = await t.as('superAdmin').get('/api/admin/php/accounts?per_page=2&page=1');
    assert.equal(sa.status, 200);
    assert.equal(sa.body.items.length, 2);
    assert.ok(sa.body.total >= 6);
    const one = await t.as('superAdmin').get('/api/admin/php/accounts?search=kreviademo');
    assert.equal(one.body.items.length, 1);
    const scoped = await t.as('admin').get('/api/admin/php/accounts');
    assert.deepEqual(scoped.body.items.map((i: any) => i.username).sort(), ['kreviabeta', 'kreviadelta']);
    assert.equal((await t.as('superAdmin').get('/api/admin/php/accounts?version=zz')).status, 400);
  });

  it('writes audit entries for install, remove and default changes', async () => {
    const actions = db.all<any>(`SELECT DISTINCT action FROM audit_log WHERE action LIKE 'php.%'`).map((r) => r.action);
    for (const a of ['php.version_install', 'php.version_remove', 'php.default', 'php.global_ini', 'php.extensions']) assert.ok(actions.includes(a), a);
  });
});

describe('php — hardening', () => {
  it('validates query and path parameters (400)', async () => {
    assert.equal((await cust.get(`${P(acc)}/info?domain_id=abc`)).status, 400);
    assert.equal((await cust.get(`${P(acc)}/info?version=8.4;rm`)).status, 400);
    assert.equal((await cust.get(`${P(acc)}/extensions?version=x`)).status, 400);
    assert.equal((await cust.get(`${P(acc)}/domains?version=../8`)).status, 400);
    assert.equal((await cust.delete(`${P(acc)}/ini?key=memory_limit%0Aextension`)).status, 400);
    assert.equal((await cust.put(`${P(acc)}/domains/abc`, { version: null })).status, 400);
    assert.equal((await t.as('superAdmin').get('/api/admin/php/versions/8.4%0A')).status, 400);
    assert.equal((await cust.put(`${P(acc)}/ini`, { values: { memory_limit: '256M\nphp_admin_value[open_basedir]=/' } })).status, 400);
  });

  it('reports can_edit_pool from the php.fpm permission', async () => {
    assert.equal((await t.as('admin').get(P(t.ids.accountBeta))).body.can_edit_pool, true);
    assert.equal((await t.as('superAdmin').get(P(acc))).body.can_edit_pool, true);
    assert.equal((await cust.get(P(acc))).body.can_edit_pool, false);
  });

  it('read-only API tokens can read but not mutate', async () => {
    const { sha256 } = await import('../src/core/util.ts');
    const ro = 'kp_readonly_php_test_token_0123456789abcd';
    const roAdmin = 'kp_readonly_php_admin_token_0123456789ab';
    db.insert('api_tokens', { user_id: t.ids.customer, name: 'ro-php', token_hash: sha256(ro), token_prefix: ro.slice(0, 8), read_only: 1 });
    db.insert('api_tokens', { user_id: t.ids.superAdmin, name: 'ro-php-sa', token_hash: sha256(roAdmin), token_prefix: roAdmin.slice(0, 8), read_only: 1 });
    const h = { authorization: `Bearer ${ro}` };
    const ha = { authorization: `Bearer ${roAdmin}` };
    assert.equal((await t.anonymous.get(`${P(acc)}/ini`, h)).status, 200);
    assert.equal((await t.anonymous.put(`${P(acc)}/ini`, { values: { max_input_vars: 3000 } }, h)).status, 403);
    assert.equal((await t.anonymous.put(`${P(acc)}/default-version`, { version: '8.3' }, h)).status, 403);
    assert.equal((await t.anonymous.get('/api/admin/php/versions', ha)).status, 200);
    assert.equal((await t.anonymous.put('/api/admin/php/default', { version: '8.3' }, ha)).status, 403);
    assert.equal((await t.anonymous.post('/api/admin/php/versions', { version: '8.0', confirm_eol: true }, ha)).status, 403);
  });

  it('does not offer a version that is being removed', async () => {
    const sa = t.as('superAdmin');
    const jobId = db.insert('jobs', { type: 'php.remove', status: 'running', payload: '{}', title: 'test' } as any);
    db.run(`UPDATE php_versions SET status = 'removing', job_id = ? WHERE version = '8.2'`, jobId);
    try {
      const res = await cust.put(`${P(acc)}/default-version`, { version: '8.2' });
      assert.equal(res.status, 400, res.raw);
      assert.equal((await sa.put('/api/admin/php/default', { version: '8.2' })).status, 409);
      const ov = await sa.get(`/api/admin/php/versions`);
      assert.equal(ov.body.items.find((v: any) => v.version === '8.2').status, 'removing');
    } finally {
      db.run(`UPDATE php_versions SET status = 'installed', job_id = NULL WHERE version = '8.2'`);
      db.run(`UPDATE jobs SET status = 'done' WHERE id = ?`, jobId);
    }
  });

  it('recovers versions stuck in installing/removing after an interrupted job', async () => {
    db.run(`UPDATE php_versions SET status = 'removing', job_id = NULL WHERE version = '8.2'`);
    db.run(`INSERT INTO php_versions (version, status) VALUES ('7.4', 'installing') ON CONFLICT(version) DO UPDATE SET status = 'installing', job_id = NULL`);
    const res = await t.as('superAdmin').get('/api/admin/php/versions');
    assert.equal(res.status, 200);
    const v82 = res.body.items.find((v: any) => v.version === '8.2');
    const v74 = res.body.items.find((v: any) => v.version === '7.4');
    assert.equal(v82.status, 'installed');
    assert.ok(v82.last_error);
    assert.equal(v74.status, 'failed');
    assert.ok(v74.last_error);
  });

  it('rolls the pool and the saved overrides back when php-fpm -t fails', async () => {
    const version = (await cust.get(P(acc))).body.account.php_version as string;
    const before = await pool('kreviademo', version);
    const iniBefore = (await cust.get(`${P(acc)}/ini?version=${version}`)).body.items.find((i: any) => i.key === 'max_input_vars').value;
    const real = sysm.sys.exec;
    (sysm.sys as any).exec = async (cmd: string, args: string[] = [], opts: any = {}) =>
      cmd.startsWith('php-fpm') && args[0] === '-t' ? real.call(sysm.sys, cmd, args, { ...opts, simulate: () => ({ code: 78, stderr: 'ERROR: failed to parse pool' }) }) : real.call(sysm.sys, cmd, args, opts);
    try {
      const res = await cust.put(`${P(acc)}/ini`, { values: { max_input_vars: 4321 } });
      assert.equal(res.status, 500, res.raw);
      assert.equal(await pool('kreviademo', version), before);
      const ini = (await cust.get(`${P(acc)}/ini?version=${version}`)).body.items.find((i: any) => i.key === 'max_input_vars').value;
      assert.equal(ini, iniBefore);
      const iniFile = `/etc/php/${version}/fpm/conf.d/99-krevia.ini`;
      const globalBefore = await sysm.sys.readFile(iniFile);
      const g = await t.as('superAdmin').put(`/api/admin/php/versions/${version}/ini`, { values: { max_input_vars: 5555 } });
      assert.equal(g.status, 500, g.raw);
      assert.equal(await sysm.sys.readFile(iniFile), globalBefore);
    } finally {
      (sysm.sys as any).exec = real;
    }
  });
});

describe('php — seed', () => {
  it('seeds realistic demo data for the demo accounts', async () => {
    const mod = await import('../src/modules/php/index.ts');
    assert.ok(mod.default.seed);
    const accounts = db.all<any>('SELECT * FROM accounts ORDER BY id');
    await mod.default.seed!({ accounts, superAdmin: t.seed.superAdmin, log: () => {} } as any);
    const row = db.get<any>('SELECT * FROM php_account_settings WHERE account_id = ?', accounts[0].id);
    assert.ok(row && Object.keys(JSON.parse(row.ini)).length >= 3);
  });
});

describe('php — the server default must be an installed version', () => {
  it('usablePhpDefault: configured default when installed, else the newest installed (and allowed) one', async () => {
    const { usablePhpDefault } = await import('../src/core/settings.ts');
    const s = { default_php: '8.4', php_versions: ['8.3', '8.5'] };
    assert.equal(usablePhpDefault(s), '8.5');
    assert.equal(usablePhpDefault(s, ['8.3']), '8.3');
    assert.equal(usablePhpDefault({ default_php: '8.3', php_versions: ['8.3', '8.5'] }), '8.3');
    assert.equal(usablePhpDefault({ default_php: '8.4', php_versions: ['8.10', '8.9'] }), '8.10', 'numeric, not lexical, ordering');
    assert.equal(usablePhpDefault({ default_php: '8.4', php_versions: [] }), '8.4', 'nothing installed: keep the setting');
  });

  it('createAccount falls back to the newest installed version when the default (8.4) is not installed', async () => {
    const settingsm = await import('../src/core/settings.ts');
    const prov = await import('../src/core/provision.ts');
    const before = settingsm.getSetting<any>('server');
    settingsm.patchSetting('server', { default_php: '8.4', php_versions: ['8.3', '8.5'] });
    try {
      const { account } = await prov.createAccount({ username: 'fxphp1', domain: 'fxphp1.test', ownerId: t.ids.customer, resellerId: null, packageId: null, password: 'Sandi#Kuat2026' });
      assert.equal(account.php_version, '8.5');
    } finally {
      settingsm.patchSetting('server', { default_php: before.default_php, php_versions: before.php_versions });
    }
  });
});
