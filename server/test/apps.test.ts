import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { setupTest, type TestContext } from './helpers.ts';

let t: TestContext;
let dbm: typeof import('../src/core/db.ts');
let sysm: typeof import('../src/core/system.ts');
let svc: typeof import('../src/modules/databases/service.ts');
let utilm: typeof import('../src/core/util.ts');

before(async () => {
  t = await setupTest({ only: ['apps', 'databases', 'domains'] });
  dbm = await import('../src/core/db.ts');
  sysm = await import('../src/core/system.ts');
  svc = await import('../src/modules/databases/service.ts');
  utilm = await import('../src/core/util.ts');
});
after(async () => {
  await t.close();
});

const PW = 'Sandi#Kuat2026';
const A = (id = t.ids.account, p = '') => `/api/accounts/${id}/apps${p}`;
const ADM = (p = '') => `/api/admin/apps${p}`;
const cust = () => t.as('customer');
const account = (id: number) => dbm.get<any>('SELECT * FROM accounts WHERE id = ?', id)!;
const domainOf = (accountId: number) => dbm.get<any>("SELECT * FROM domains WHERE account_id = ? AND type = 'primary'", accountId)!;
const row = (id: number) => dbm.get<any>('SELECT * FROM app_installs WHERE id = ?', id);
const cmds = (command: string) => dbm.all<any>('SELECT * FROM system_commands WHERE command = ? ORDER BY id', command);
const read = async (p: string) => (await sysm.sys.readFile(p))?.toString() ?? null;
const dbCount = (id: number) => svc.listAccountDatabases(account(id)).length;

function body(over: Record<string, unknown> = {}, accountId = t.ids.account) {
  return { app: 'wordpress', domain_id: domainOf(accountId).id, path: '', title: 'Situs Uji', language: 'id_ID', admin_user: 'andi', admin_email: 'andi@example.com', admin_password: PW, ...over };
}
async function install(over: Record<string, unknown> = {}, accountId = t.ids.account, who = cust()) {
  const res = await who.post(A(accountId, '/installs'), body(over, accountId));
  assert.equal(res.status, 202, JSON.stringify(res.body));
  const job = await t.waitForJob(res.body.job.id);
  assert.equal(job.status, 'done', JSON.stringify(job));
  return res.body.install.id as number;
}
const wp = (id: number, p = '', accountId = t.ids.account) => A(accountId, `/installs/${id}/wp${p}`);

let wpId = 0;

describe('apps catalog', () => {
  it('lists the enabled catalog with PHP compatibility', async () => {
    const res = await cust().get(A(t.ids.account, '/catalog'));
    assert.equal(res.status, 200);
    const keys = res.body.items.map((i: any) => i.key);
    for (const k of ['wordpress', 'woocommerce', 'joomla', 'drupal', 'prestashop', 'opencart', 'phpbb', 'mediawiki', 'matomo', 'grav', 'laravel', 'moodle']) assert.ok(keys.includes(k), k);
    const w = res.body.items.find((i: any) => i.key === 'wordpress');
    assert.equal(w.needs_database, true);
    assert.ok(w.languages.some((l: any) => l.code === 'id_ID'));
    assert.equal(typeof w.php_compatible, 'boolean');
    assert.ok(w.description.id && w.description.en);
  });
  it('filters by category and search', async () => {
    const shop = await cust().get(A(t.ids.account, '/catalog?category=ecommerce'));
    assert.ok(shop.body.items.length >= 2 && shop.body.items.every((i: any) => i.category === 'ecommerce'));
    const s = await cust().get(A(t.ids.account, '/catalog?search=forum'));
    assert.ok(s.body.items.some((i: any) => i.key === 'phpbb'));
  });
  it('returns one app with per-domain PHP compatibility; unknown app is 404', async () => {
    const res = await cust().get(A(t.ids.account, '/catalog/wordpress'));
    assert.equal(res.status, 200);
    assert.ok(res.body.domains.length >= 1);
    assert.equal((await cust().get(A(t.ids.account, '/catalog/nope'))).status, 404);
  });
  it('lists install targets', async () => {
    const res = await cust().get(A(t.ids.account, '/targets'));
    assert.equal(res.status, 200);
    assert.ok(res.body.items[0].document_root.startsWith('/home/'));
  });
});

describe('apps authorization', () => {
  it('customer cannot see a foreign account (404), customer2 neither', async () => {
    assert.equal((await cust().get(A(t.ids.accountBeta, '/installs'))).status, 404);
    assert.equal((await t.as('customer2').get(A(t.ids.account, '/installs'))).status, 404);
    assert.equal((await cust().post(A(t.ids.accountBeta, '/installs'), body({}, t.ids.accountBeta))).status, 404);
  });
  it('reseller sees only own accounts', async () => {
    assert.equal((await t.as('admin').get(A(t.ids.accountBeta, '/installs'))).status, 200);
    assert.equal((await t.as('admin').get(A(t.ids.account, '/installs'))).status, 404);
  });
  it('anonymous is rejected, customer / reseller on admin routes get 403', async () => {
    assert.equal((await t.anonymous.get(A(t.ids.account, '/installs'))).status, 401);
    assert.equal((await cust().get(ADM('/catalog'))).status, 403);
    assert.equal((await cust().get(ADM('/installs'))).status, 403);
    assert.equal((await cust().put(ADM('/catalog/wordpress'), { enabled: false })).status, 403);
    assert.equal((await t.as('admin').get(ADM('/catalog'))).status, 403);
    assert.equal((await t.as('admin').post(ADM('/catalog/refresh'))).status, 403);
  });
  it('suspended accounts are read-only (423)', async () => {
    const agus = await t.login('agus', 'Demo#2026');
    const res = await agus.post(A(t.ids.accountEpsilon, '/installs'), body({}, t.ids.accountEpsilon));
    assert.equal(res.status, 423, JSON.stringify(res.body));
    assert.equal((await agus.delete(A(t.ids.accountEpsilon, '/installs/1'))).status, 423);
    assert.equal((await agus.get(A(t.ids.accountEpsilon, '/installs'))).status, 200);
  });
});

describe('apps install validation', () => {
  const bad = async (over: Record<string, unknown>, status = 400) => {
    const res = await cust().post(A(t.ids.account, '/installs'), body(over));
    assert.equal(res.status, status, JSON.stringify(over) + JSON.stringify(res.body));
    return res;
  };
  it('rejects bad input', async () => {
    await bad({ app: 'nope' }, 404);
    await bad({ title: '' });
    await bad({ title: 'a\nb' });
    await bad({ admin_password: 'lemah' });
    await bad({ admin_email: 'bukan-email' });
    await bad({ admin_user: 'a b' });
    await bad({ admin_user: undefined });
    await bad({ language: 'xx_XX' });
    await bad({ path: '../etc' });
    await bad({ path: 'a/b/c/d' });
    await bad({ path: 'sp ace' });
    await bad({ path: '.well-known' });
    await bad({ db_engine: 'sqlite' });
    await bad({ domain_id: 'x' });
  });
  it('rejects a domain of another account (404)', async () => {
    await bad({ domain_id: domainOf(t.ids.accountBeta).id }, 404);
  });
  it('root-only apps refuse sub folders', async () => {
    const res = await bad({ app: 'drupal', path: 'blog' });
    assert.ok(res.body.error.message);
  });
  it('an engine the app does not support is refused', async () => {
    await bad({ app: 'wordpress', db_engine: 'postgresql' });
  });
  it('failed validations create nothing', () => {
    assert.equal(dbm.all('SELECT id FROM app_installs').length, 0);
    assert.equal(dbm.all("SELECT id FROM jobs WHERE type = 'apps.install'").length, 0);
  });
});

describe('apps install (WordPress)', () => {
  it('installs WordPress as a background job and writes the sandbox skeleton', async () => {
    const dbsBefore = dbCount(t.ids.account);
    const res = await cust().post(A(t.ids.account, '/installs'), body({ path: '', title: 'Toko Kopi Nusantara' }));
    assert.equal(res.status, 202);
    assert.equal(res.body.install.status, 'installing');
    assert.ok(res.body.job.id);
    wpId = res.body.install.id;
    const job = await t.waitForJob(res.body.job.id);
    assert.equal(job.status, 'done', JSON.stringify(job));
    const r = await cust().get(A(t.ids.account, `/installs/${wpId}`));
    assert.equal(r.status, 200);
    assert.equal(r.body.status, 'ready');
    assert.equal(r.body.is_wordpress, true);
    assert.match(r.body.version, /^\d+\.\d+/);
    assert.equal(r.body.title, 'Toko Kopi Nusantara');
    assert.ok(r.body.url.endsWith(domainOf(t.ids.account).name));
    assert.ok(r.body.admin_url.endsWith('/wp-admin/'));
    assert.ok(r.body.db.name);
    assert.equal(dbCount(t.ids.account), dbsBefore + 1);
    const dir = r.body.directory;
    assert.ok(await sysm.sys.exists(`${dir}/wp-config.php`));
    assert.ok(await sysm.sys.exists(`${dir}/index.php`));
    assert.ok(await sysm.sys.exists(`${dir}/wp-content`));
    const cfg = (await read(`${dir}/wp-config.php`))!;
    assert.ok(cfg.includes(r.body.db.name));
  });
  it('never stores the admin password (db, job payload, command log)', () => {
    const dump = JSON.stringify([dbm.all('SELECT * FROM app_installs'), dbm.all('SELECT payload, log, result FROM jobs')]);
    assert.ok(!dump.includes(PW));
    assert.equal(dbm.all<any>('SELECT args FROM system_commands').some((c) => String(c.args).includes(PW)), false);
  });
  it('recorded commands in sim mode', () => {
    assert.ok(dbm.all<any>('SELECT command FROM system_commands').length > 3);
  });
  it('lists installs with pagination, search and filters', async () => {
    const res = await cust().get(A(t.ids.account, '/installs?search=kopi'));
    assert.equal(res.body.total, 1);
    assert.equal(res.body.pages, 1);
    assert.equal(res.body.items[0].id, wpId);
    assert.equal((await cust().get(A(t.ids.account, '/installs?search=zzzz'))).body.total, 0);
    assert.equal((await cust().get(A(t.ids.account, '/installs?app=joomla'))).body.total, 0);
    assert.equal((await cust().get(A(t.ids.account, '/installs?status=ready&sort=title&order=desc'))).body.total, 1);
    assert.equal(typeof res.body.updates, 'number');
  });
  it('refuses a second install at the same location (409)', async () => {
    assert.equal((await cust().post(A(t.ids.account, '/installs'), body({ app: 'joomla' }))).status, 409);
  });
  it('refuses a non-empty target folder (409)', async () => {
    const acc = account(t.ids.account);
    const docroot = `${acc.home_dir}/public_html`;
    await sysm.sys.writeFile(`${docroot}/lama/data.txt`, 'x', { mkdir: true, owner: acc.username });
    const res = await cust().post(A(t.ids.account, '/installs'), body({ app: 'joomla', path: 'lama' }));
    assert.equal(res.status, 409, JSON.stringify(res.body));
  });
  it('installs a second app in a sub folder (no database for Grav)', async () => {
    const id = await install({ app: 'grav', path: 'Katalog', title: 'Katalog' });
    const r = await cust().get(A(t.ids.account, `/installs/${id}`));
    assert.equal(r.body.path, 'katalog');
    assert.equal(r.body.db, null);
    assert.equal(r.body.is_wordpress, false);
    assert.ok(await sysm.sys.exists(`${r.body.directory}/index.php`));
  });
  it('refuses to install over a folder containing another installation (409)', async () => {
    assert.equal((await cust().post(A(t.ids.account, '/installs'), body({ app: 'phpbb', path: '' }))).status, 409);
  });
  it('a failing install rolls back its database', async () => {
    const before = dbCount(t.ids.account);
    const res = await cust().post(A(t.ids.account, '/installs'), body({ app: 'prestashop', path: 'shop-x' }));
    if (res.status === 202) {
      const job = await t.waitForJob(res.body.job.id);
      const id = res.body.install.id;
      if (job.status === 'failed') {
        assert.equal(row(id).status, 'failed');
        assert.equal(dbCount(t.ids.account), before);
        assert.equal((await cust().delete(A(t.ids.account, `/installs/${id}`))).status, 200);
        assert.equal(row(id), undefined);
      } else {
        await t.waitForJob((await cust().delete(A(t.ids.account, `/installs/${id}`))).body.job.id);
      }
    } else assert.equal(res.status, 400);
  });
});

describe('apps package limits', () => {
  it('enforces max_databases of the package', async () => {
    const g = t.ids.accountGamma;
    const acc = account(g);
    const pkg = dbm.get<any>('SELECT * FROM packages WHERE id = ?', acc.package_id)!;
    const max = Number(pkg.max_databases);
    assert.ok(max > 0, 'Starter package must limit databases');
    for (let i = dbCount(g); i < max; i++) await install({ app: 'wordpress', path: `s${i}`, title: `Situs ${i}` }, g);
    const res = await cust().post(A(g, '/installs'), body({ path: 'melebihi' }, g));
    assert.equal(res.status, 403, JSON.stringify(res.body));
    assert.match(res.body.error.message, /Batas|limit/i);
    assert.equal(dbm.all("SELECT id FROM app_installs WHERE account_id = ? AND path = 'melebihi'", g).length, 0);
  });
  it('apps without a database are still allowed at the database limit', async () => {
    assert.ok(await install({ app: 'grav', path: 'tanpa-db', title: 'Tanpa DB' }, t.ids.accountGamma));
  });
});

describe('apps WordPress manager', () => {
  it('overview', async () => {
    const res = await cust().get(wp(wpId, '/overview'));
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.title, 'Toko Kopi Nusantara');
    assert.ok(res.body.plugins.total >= 1);
    assert.ok(res.body.admins.some((a: any) => a.username === 'andi'));
    assert.equal(typeof res.body.maintenance, 'boolean');
    assert.ok(res.body.debug && res.body.auto_update);
  });
  it('lists, filters and searches plugins and themes', async () => {
    const pl = await cust().get(wp(wpId, '/plugins'));
    assert.equal(pl.status, 200);
    assert.ok(pl.body.items.length >= 1);
    assert.ok(pl.body.items[0].name && pl.body.items[0].title && pl.body.items[0].version);
    assert.equal((await cust().get(wp(wpId, '/plugins?search=zzzzzz'))).body.total, 0);
    assert.equal((await cust().get(wp(wpId, '/themes?filter=active'))).body.items.length, 1);
  });
  it('activates / deactivates / auto-updates plugins', async () => {
    const pl = (await cust().get(wp(wpId, '/plugins'))).body.items;
    const target = pl.find((p: any) => p.status === 'inactive') ?? pl[0];
    let res = await cust().post(wp(wpId, '/plugins/action'), { action: 'activate', names: [target.name] });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.done, [target.name]);
    assert.equal((await cust().get(wp(wpId, '/plugins'))).body.items.find((p: any) => p.name === target.name).status, 'active');
    assert.equal((await cust().post(wp(wpId, '/plugins/action'), { action: 'deactivate', names: [target.name] })).status, 200);
    res = await cust().post(wp(wpId, '/plugins/action'), { action: 'auto_update_on', names: [target.name] });
    assert.equal(res.status, 200);
    assert.equal((await cust().get(wp(wpId, '/plugins'))).body.items.find((p: any) => p.name === target.name).auto_update, 'on');
  });
  it('validates plugin actions', async () => {
    assert.equal((await cust().post(wp(wpId, '/plugins/action'), { action: 'explode', names: ['x'] })).status, 400);
    assert.equal((await cust().post(wp(wpId, '/plugins/action'), { action: 'activate', names: ['--evil'] })).status, 400);
    assert.equal((await cust().post(wp(wpId, '/plugins/action'), { action: 'activate', names: [] })).status, 400);
    assert.equal((await cust().post(wp(wpId, '/plugins/action'), { action: 'activate', names: ['plugin-tidak-ada'] })).status, 400);
    assert.equal((await cust().post(wp(wpId, '/themes/action'), { action: 'deactivate', names: ['x'] })).status, 400);
  });
  it('installs a plugin via job and updates all plugins via job', async () => {
    let res = await cust().post(wp(wpId, '/plugins/install'), { slug: 'wordfence', activate: true });
    assert.equal(res.status, 202);
    assert.equal((await t.waitForJob(res.body.job.id)).status, 'done');
    assert.ok((await cust().get(wp(wpId, '/plugins'))).body.items.some((p: any) => p.name === 'wordfence' && p.status === 'active'));
    res = await cust().post(wp(wpId, '/plugins/install'), { slug: 'wordfence' });
    assert.equal((await t.waitForJob(res.body.job.id)).status, 'failed', 'already installed');
    assert.equal((await cust().post(wp(wpId, '/plugins/install'), { slug: '../hack' })).status, 400);
    res = await cust().post(wp(wpId, '/plugins/action'), { action: 'update', names: ['*'] });
    assert.equal(res.status, 202);
    assert.equal((await t.waitForJob(res.body.job.id)).status, 'done');
    assert.equal((await cust().get(wp(wpId, '/plugins?filter=update'))).body.total, 0);
  });
  it('switches the active theme', async () => {
    const other = (await cust().get(wp(wpId, '/themes'))).body.items.find((x: any) => x.status === 'inactive');
    assert.ok(other);
    assert.equal((await cust().post(wp(wpId, '/themes/action'), { action: 'activate', names: [other.name] })).status, 200);
    assert.equal((await cust().get(wp(wpId, '/themes?filter=active'))).body.items[0].name, other.name);
    assert.ok((await cust().post(wp(wpId, '/themes/action'), { action: 'delete', names: [other.name] })).status >= 400, 'cannot delete the active theme');
  });
  it('maintenance mode toggles the .maintenance file', async () => {
    const dir = row(wpId).directory;
    assert.equal((await cust().put(wp(wpId, '/maintenance'), { enabled: true })).body.maintenance, true);
    assert.ok(await sysm.sys.exists(`${dir}/.maintenance`));
    assert.equal((await cust().get(wp(wpId, '/overview'))).body.maintenance, true);
    await cust().put(wp(wpId, '/maintenance'), { enabled: false });
    assert.equal(await sysm.sys.exists(`${dir}/.maintenance`), false);
    assert.equal((await cust().put(wp(wpId, '/maintenance'), {})).status, 400);
  });
  it('debug mode edits wp-config.php', async () => {
    const res = await cust().put(wp(wpId, '/debug'), { enabled: true, log: true, display: false });
    assert.deepEqual(res.body, { enabled: true, log: true, display: false });
    const ov = (await cust().get(wp(wpId, '/overview'))).body;
    assert.equal(ov.debug.enabled, true);
    assert.equal(ov.debug.log, true);
    const off = await cust().put(wp(wpId, '/debug'), { enabled: false });
    assert.equal(off.body.enabled, false);
    assert.equal(off.body.log, false);
  });
  it('reads the debug log tail (empty when missing)', async () => {
    const res = await cust().get(wp(wpId, '/debug-log'));
    assert.equal(res.status, 200);
    assert.equal(res.body.exists, false);
    await sysm.sys.writeFile(`${row(wpId).directory}/wp-content/debug.log`, 'a\nb\nc\n', { mkdir: true, owner: account(t.ids.account).username });
    assert.deepEqual((await cust().get(wp(wpId, '/debug-log?lines=10'))).body.lines, ['a', 'b', 'c']);
  });
  it('auto-update settings', async () => {
    const res = await cust().put(wp(wpId, '/auto-update'), { core: 'all', plugins: true, themes: false });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.core, 'all');
    assert.equal(res.body.plugins, true);
    assert.equal(res.body.themes, false);
    assert.equal(row(wpId).auto_update, 1);
    assert.equal((await cust().put(wp(wpId, '/auto-update'), { core: 'sometimes' })).status, 400);
  });
  it('one-click login: temporary single-use mu-plugin valid 60 seconds', async () => {
    const res = await cust().post(wp(wpId, '/login'), {});
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.expires_in, 60);
    assert.equal(res.body.user, 'andi');
    const token = new URL(res.body.url).searchParams.get('kp_login')!;
    assert.ok(token && token.length >= 32);
    const tok = dbm.get<any>('SELECT * FROM app_login_tokens ORDER BY id DESC')!;
    assert.equal(tok.token_hash, utilm.sha256(token));
    assert.ok(!JSON.stringify(dbm.all('SELECT * FROM app_login_tokens')).includes(token), 'the raw token is never stored');
    assert.ok(tok.file.includes('/wp-content/mu-plugins/'));
    const code = (await read(tok.file))!;
    assert.ok(code.includes(utilm.sha256(token)));
    assert.ok(code.includes('unlink'));
    assert.ok(code.includes('hash_equals'));
    assert.ok(!code.includes(token));
    assert.equal((await cust().post(wp(wpId, '/login'), { username: 'hantu' })).status, 404);
  });
  it('expired login files are purged', async () => {
    const w = await import('../src/modules/apps/wp.ts');
    dbm.run("UPDATE app_login_tokens SET expires_at = '2000-01-01 00:00:00'");
    const file = dbm.get<any>('SELECT file FROM app_login_tokens')!.file;
    await w.purgeLoginTokens();
    assert.equal(dbm.all('SELECT * FROM app_login_tokens').length, 0);
    assert.equal(await sysm.sys.exists(file), false);
  });
  it('reset admin password (generated and chosen)', async () => {
    let res = await cust().post(wp(wpId, '/reset-password'), { username: 'andi' });
    assert.equal(res.status, 200);
    assert.equal(res.body.generated, true);
    assert.ok(res.body.password.length >= 12);
    res = await cust().post(wp(wpId, '/reset-password'), { username: 'andi', password: 'Baru#Sandi2027' });
    assert.equal(res.body.generated, false);
    assert.equal((await cust().post(wp(wpId, '/reset-password'), { username: 'andi', password: 'lemah' })).status, 400);
    assert.equal((await cust().post(wp(wpId, '/reset-password'), { username: 'tidak-ada' })).status, 404);
    assert.ok(cmds('wp').every((c) => !String(c.args).includes('Baru#Sandi2027')), 'password redacted in command log');
  });
  it('search-replace: dry run is synchronous, real run is a job', async () => {
    const dry = await cust().post(wp(wpId, '/search-replace'), { from: 'http://lama.test', to: 'https://baru.test' });
    assert.equal(dry.status, 200);
    assert.equal(dry.body.dry_run, true);
    assert.ok(dry.body.replacements > 0);
    const real = await cust().post(wp(wpId, '/search-replace'), { from: 'http://lama.test', to: 'https://baru.test', dry_run: false });
    assert.equal(real.status, 202);
    assert.equal((await t.waitForJob(real.body.job.id)).status, 'done');
    assert.equal((await cust().post(wp(wpId, '/search-replace'), { from: 'a', to: 'a' })).status, 400);
    assert.equal((await cust().post(wp(wpId, '/search-replace'), { from: '--all', to: 'b' })).status, 400);
    assert.equal((await cust().post(wp(wpId, '/search-replace'), { from: '', to: 'b' })).status, 400);
  });
  it('wp-cli commands are recorded', () => {
    assert.ok(cmds('wp').length > 10);
  });
  it('refuses non-WordPress installs and foreign installs', async () => {
    const grav = dbm.get<any>("SELECT id FROM app_installs WHERE app = 'grav' AND account_id = ?", t.ids.account)!;
    assert.equal((await cust().get(wp(grav.id, '/overview'))).status, 400);
    assert.equal((await cust().get(wp(wpId, '/overview', t.ids.accountBeta))).status, 404);
    assert.equal((await t.as('customer2').get(wp(wpId, '/overview'))).status, 404);
    assert.equal((await cust().get(wp(99999, '/overview'))).status, 404);
  });
});

describe('apps review hardening', () => {
  it('WordPress secrets go through stdin (--prompt), never argv', () => {
    const wpCmds = cmds('wp').map((c: any) => String(c.args));
    const install = wpCmds.find((a) => a.includes('core') && a.includes('install') && a.includes('--admin_user'));
    assert.ok(install, 'core install recorded');
    assert.ok(install!.includes('--prompt=admin_password'));
    assert.ok(!install!.includes('--admin_password='));
    const create = wpCmds.find((a) => a.includes('config') && a.includes('create'));
    assert.ok(create && create.includes('--prompt=dbpass') && !create.includes('--dbpass='));
    const reset = wpCmds.find((a) => a.includes('user') && a.includes('update'));
    assert.ok(reset && reset.includes('--prompt=user_pass') && !reset.includes('--user_pass='));
  });
  it('validates extra query parameters', async () => {
    assert.equal((await cust().get(A(t.ids.account, '/catalog?category=../etc'))).status, 400);
    assert.equal((await cust().get(A(t.ids.account, '/installs?app=WORD%20PRESS'))).status, 400);
    assert.equal((await cust().get(wp(wpId, '/plugins?filter=bogus'))).status, 400);
    assert.equal((await cust().get(wp(wpId, '/debug-log?lines=abc'))).status, 400);
    assert.equal((await t.as('superAdmin').get(ADM('/installs?accountId=x'))).status, 400);
    assert.equal((await cust().get(wp(wpId, '/plugins?filter=active'))).status, 200);
  });
  it('search-replace refuses a replacement that looks like an option', async () => {
    assert.equal((await cust().post(wp(wpId, '/search-replace'), { from: 'lama', to: '--require=/tmp/x.php' })).status, 400);
  });
  it('one-click login refuses a mu-plugins folder symlinked outside the home', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const pathm = await import('node:path');
    const dir = row(wpId).directory;
    const mu = sysm.sys.path(`${dir}/wp-content/mu-plugins`);
    const outside = fs.mkdtempSync(pathm.join(os.tmpdir(), 'kp-apps-escape-'));
    fs.rmSync(mu, { recursive: true, force: true });
    fs.symlinkSync(outside, mu, 'junction');
    try {
      const res = await cust().post(wp(wpId, '/login'), {});
      assert.equal(res.status, 400, JSON.stringify(res.body));
      assert.deepEqual(fs.readdirSync(outside), [], 'nothing written outside the home');
    } finally {
      fs.rmSync(mu, { recursive: true, force: true });
      fs.mkdirSync(mu, { recursive: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
    assert.equal((await cust().post(wp(wpId, '/login'), {})).status, 200);
  });
  it('a WooCommerce install tracks the WordPress core version (no bogus upgrade)', async () => {
    const id = await install({ app: 'woocommerce', path: 'toko', title: 'Toko Batik' });
    const r = (await cust().get(A(t.ids.account, `/installs/${id}`))).body;
    const wpVersion = (await cust().get(A(t.ids.account, '/catalog/wordpress'))).body.version;
    assert.equal(r.version, wpVersion);
    assert.equal(r.update_available, false);
    assert.equal((await cust().post(A(t.ids.account, `/installs/${id}/upgrade`), {})).status, 409);
    const ov = (await cust().get(wp(id, '/overview'))).body;
    assert.ok(ov.woocommerce && ov.woocommerce.active);
    assert.equal((await t.as('superAdmin').put(ADM('/catalog/woocommerce'), { version: '10.9.0' })).status, 400, 'woo follows the WordPress pin');
    const del = await cust().delete(A(t.ids.account, `/installs/${id}`));
    assert.equal((await t.waitForJob(del.body.job.id)).status, 'done');
  });
  it('dotenv values cannot expand variables or break lines', async () => {
    const e = await import('../src/modules/apps/engine.ts');
    assert.equal(e.envValue('Toko Kopi'), "'Toko Kopi'");
    assert.equal(e.envValue('${APP_KEY}'), "'${APP_KEY}'");
    assert.equal(e.envValue("Kopi 'Ku' $X"), String.raw`"Kopi 'Ku' \$X"`);
    assert.equal(e.envValue('https://x.id/a'), 'https://x.id/a');
  });
});

describe('apps staging clone', () => {
  let stagingId = 0;
  it('clones a WordPress site to a staging subdomain', async () => {
    const res = await cust().post(wp(wpId, '/staging'), { name: 'staging' });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    stagingId = res.body.install.id;
    assert.equal(res.body.install.status, 'cloning');
    assert.equal((await t.waitForJob(res.body.job.id)).status, 'done');
    const r = (await cust().get(A(t.ids.account, `/installs/${stagingId}`))).body;
    assert.equal(r.status, 'ready');
    assert.equal(r.staging_of, wpId);
    assert.equal(r.domain, `staging.${domainOf(t.ids.account).name}`);
    assert.ok(r.title.startsWith('[Staging]'));
    assert.ok(await sysm.sys.exists(`${r.directory}/wp-config.php`));
    assert.notEqual(r.db.name, row(wpId).db_name);
    assert.equal((await cust().get(A(t.ids.account, `/installs/${wpId}`))).body.staging.length, 1);
    const ov = (await cust().get(wp(stagingId, '/overview'))).body;
    assert.ok(String(ov.site_url).includes('staging.'));
    assert.equal(ov.search_visible, false);
  });
  it('refuses duplicates and cloning a staging site', async () => {
    assert.equal((await cust().post(wp(wpId, '/staging'), { name: 'staging' })).status, 409);
    assert.equal((await cust().post(wp(stagingId, '/staging'), { name: 'lagi' })).status, 400);
    assert.equal((await cust().post(wp(wpId, '/staging'), { name: '-bad-' })).status, 400);
  });
  it('deleting the staging site removes its subdomain and database', async () => {
    const r = row(stagingId);
    const dbs = dbCount(t.ids.account);
    const res = await cust().delete(A(t.ids.account, `/installs/${stagingId}`));
    assert.equal(res.status, 202);
    assert.equal((await t.waitForJob(res.body.job.id)).status, 'done');
    assert.equal(row(stagingId), undefined);
    assert.equal(dbCount(t.ids.account), dbs - 1);
    assert.equal(dbm.get('SELECT id FROM domains WHERE name = ?', r.domain), undefined);
  });
});

describe('apps upgrade', () => {
  it('upgrades an outdated WordPress with a backup', async () => {
    dbm.run("UPDATE app_installs SET version = '6.8.0' WHERE id = ?", wpId);
    const meta = JSON.parse(row(wpId).meta);
    if (meta.wp) {
      meta.wp.version = '6.8.0';
      dbm.run('UPDATE app_installs SET meta = ? WHERE id = ?', JSON.stringify(meta), wpId);
    }
    const cur = (await cust().get(A(t.ids.account, `/installs/${wpId}`))).body;
    assert.equal(cur.update_available, true);
    assert.ok(cur.latest_version);
    const res = await cust().post(A(t.ids.account, `/installs/${wpId}/upgrade`), {});
    assert.equal(res.status, 202, JSON.stringify(res.body));
    assert.equal(res.body.install.status, 'upgrading');
    const job = await t.waitForJob(res.body.job.id);
    assert.equal(job.status, 'done', JSON.stringify(job));
    const after = (await cust().get(A(t.ids.account, `/installs/${wpId}`))).body;
    assert.equal(after.status, 'ready');
    assert.equal(after.update_available, false);
    assert.ok(after.last_upgraded_at);
    assert.ok(after.backups.length >= 1, 'a backup is kept');
    const util = await import('../src/modules/apps/util.ts');
    const b = after.backups[0];
    assert.ok(await sysm.sys.exists(`${util.BACKUP_DIR}/${wpId}/${b.id}/db.sql`), 'the db dump lives in the panel-owned dir');
    assert.ok(!(await sysm.sys.exists(`${account(t.ids.account).home_dir}/.krevia/app-backups/${wpId}/${b.id}/db.sql`)), 'never written by root into the home');
    assert.ok(cmds('tar').some((c: any) => String(c.args).includes('-czf')), 'files are archived by the account user');
  });
  it('refuses when already current (409) and for apps upgraded by themselves (400)', async () => {
    assert.equal((await cust().post(A(t.ids.account, `/installs/${wpId}/upgrade`), {})).status, 409);
    const id = await install({ app: 'opencart', path: 'oc', title: 'OC' });
    assert.equal((await cust().post(A(t.ids.account, `/installs/${id}/upgrade`), {})).status, 400);
  });
});

describe('apps delete', () => {
  it('refuses to delete a folder that contains another installation', async () => {
    const res = await cust().delete(A(t.ids.account, `/installs/${wpId}`));
    assert.equal(res.status, 409, JSON.stringify(res.body));
  });
  it('detaches without touching files when asked', async () => {
    const id = await install({ app: 'grav', path: 'lepas', title: 'Lepas' });
    const dir = row(id).directory;
    const res = await cust().delete(A(t.ids.account, `/installs/${id}`), { delete_files: false, delete_database: false });
    assert.equal(res.status, 202);
    assert.equal((await t.waitForJob(res.body.job.id)).status, 'done');
    assert.equal(row(id), undefined);
    assert.ok(await sysm.sys.exists(`${dir}/index.php`));
  });
  it('deletes files and database of an installation', async () => {
    const id = await install({ app: 'joomla', path: 'hapus', title: 'Hapus' });
    const r = row(id);
    const before = dbCount(t.ids.account);
    const res = await cust().delete(A(t.ids.account, `/installs/${id}`));
    assert.equal(res.status, 202);
    assert.equal((await t.waitForJob(res.body.job.id)).status, 'done');
    assert.equal(row(id), undefined);
    assert.equal(await sysm.sys.exists(r.directory), false);
    assert.equal(dbCount(t.ids.account), before - 1);
  });
  it('a foreign customer cannot delete (404)', async () => {
    assert.equal((await t.as('customer2').delete(A(t.ids.account, `/installs/${wpId}`))).status, 404);
    assert.ok(row(wpId));
  });
  it('failed installs are forgotten immediately', async () => {
    const id = dbm.insert('app_installs', { account_id: t.ids.account, app: 'opencart', domain: 'x.test', path: 'gagal', directory: '/home/x', title: 'x', status: 'failed', meta: '{}' });
    assert.equal((await cust().delete(A(t.ids.account, `/installs/${id}`))).status, 200);
    assert.equal(row(id), undefined);
  });
  it('busy installs cannot be deleted', async () => {
    const id = dbm.insert('app_installs', { account_id: t.ids.account, app: 'opencart', domain: 'y.test', path: 'sibuk', directory: '/home/y', title: 'y', status: 'installing', meta: '{}' });
    assert.equal((await cust().delete(A(t.ids.account, `/installs/${id}`))).status, 409);
    dbm.run('DELETE FROM app_installs WHERE id = ?', id);
  });
});

describe('apps admin', () => {
  it('lists the catalog with installs counts', async () => {
    const res = await t.as('superAdmin').get(ADM('/catalog'));
    assert.equal(res.status, 200);
    const w = res.body.items.find((i: any) => i.key === 'wordpress');
    assert.ok(w.installs >= 1);
    assert.ok(w.version);
  });
  it('validates catalog overrides', async () => {
    const sa = t.as('superAdmin');
    const sha = 'a'.repeat(64);
    assert.equal((await sa.put(ADM('/catalog/nope'), { enabled: false })).status, 404);
    assert.equal((await sa.put(ADM('/catalog/joomla'), { mirror_url: 'http://example.com/j.tar.gz', mirror_sha256: sha })).status, 400);
    assert.equal((await sa.put(ADM('/catalog/joomla'), { mirror_url: 'https://localhost/j.tar.gz', mirror_sha256: sha })).status, 400);
    assert.equal((await sa.put(ADM('/catalog/joomla'), { mirror_url: 'https://10.0.0.5/j.tar.gz', mirror_sha256: sha })).status, 400);
    assert.equal((await sa.put(ADM('/catalog/joomla'), { mirror_url: 'https://user:pw@mirror.example.id/j.tar.gz', mirror_sha256: sha })).status, 400);
    assert.equal((await sa.put(ADM('/catalog/joomla'), { mirror_url: 'https://mirror.example.id/j.tar.gz' })).status, 400, 'checksum required');
    assert.equal((await sa.put(ADM('/catalog/joomla'), { mirror_url: 'https://mirror.example.id/j.tar.gz', mirror_sha256: 'xyz' })).status, 400);
    assert.equal((await sa.put(ADM('/catalog/wordpress'), { mirror_url: 'https://mirror.example.id/wp.tar.gz', mirror_sha256: sha })).status, 400, 'wp-cli app has no archive download');
    assert.equal((await sa.put(ADM('/catalog/joomla'), { version: 'abc' })).status, 400);
  });
  it('sets a mirror + version pin and disables an app', async () => {
    const sa = t.as('superAdmin');
    let res = await sa.put(ADM('/catalog/joomla'), { mirror_url: 'https://mirror.example.id/joomla-{version}.tar.gz', mirror_sha256: 'A'.repeat(64), version: '5.9.9' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.version, '5.9.9');
    assert.equal(res.body.mirror, true);
    assert.equal((await sa.put(ADM('/catalog/joomla'), { enabled: false })).status, 200);
    assert.ok(!(await cust().get(A(t.ids.account, '/catalog'))).body.items.some((i: any) => i.key === 'joomla'));
    assert.equal((await cust().get(A(t.ids.account, '/catalog/joomla'))).status, 404);
    assert.equal((await cust().post(A(t.ids.account, '/installs'), body({ app: 'joomla', path: 'j' }))).status, 404);
    res = await sa.put(ADM('/catalog/joomla'), { enabled: true, mirror_url: null, version: null });
    assert.equal(res.body.mirror, false);
    assert.ok((await cust().get(A(t.ids.account, '/catalog'))).body.items.some((i: any) => i.key === 'joomla'));
    assert.ok(dbm.all("SELECT id FROM audit_log WHERE action = 'apps.catalog.update'").length >= 2);
  });
  it('a version pin changes what gets installed', async () => {
    const sa = t.as('superAdmin');
    await sa.put(ADM('/catalog/grav'), { version: '9.9.9' });
    const id = await install({ app: 'grav', path: 'pin', title: 'Pin' });
    assert.equal(row(id).version, '9.9.9');
    await sa.put(ADM('/catalog/grav'), { version: null });
    await t.waitForJob((await cust().delete(A(t.ids.account, `/installs/${id}`))).body.job.id);
  });
  it('refresh is simulated in sim mode', async () => {
    const res = await t.as('superAdmin').post(ADM('/catalog/refresh'));
    assert.equal(res.status, 200);
    assert.equal(res.body.simulated, true);
    assert.ok(res.body.versions.wordpress);
  });
  it('lists all installations scoped by role, with search and filters', async () => {
    const sa = await t.as('superAdmin').get(ADM('/installs?perPage=100'));
    assert.equal(sa.status, 200);
    assert.ok(sa.body.total >= 3);
    assert.ok(sa.body.items.every((i: any) => i.account_username));
    const accounts = new Set(sa.body.items.map((i: any) => i.account_id));
    assert.ok(accounts.has(t.ids.account) && accounts.has(t.ids.accountGamma));
    const adm = await t.as('admin').get(ADM('/installs'));
    assert.equal(adm.status, 200);
    assert.equal(adm.body.total, 0, 'reseller manages kreviabeta/kreviadelta, which have no installs yet');
    assert.ok((await t.as('superAdmin').get(ADM(`/installs?accountId=${t.ids.accountGamma}`))).body.items.every((i: any) => i.account_id === t.ids.accountGamma));
    assert.equal((await t.as('superAdmin').get(ADM('/installs?search=kopi'))).body.total, 1);
    assert.ok((await t.as('superAdmin').get(ADM('/installs?app=wordpress&status=ready'))).body.items.every((i: any) => i.app === 'wordpress'));
  });
  it('a reseller sees installs of own customers only; staff can use the hosting routes', async () => {
    const id = await install({ title: 'Beta Site' }, t.ids.accountBeta, t.as('customer2'));
    const adm = await t.as('admin').get(ADM('/installs'));
    assert.equal(adm.body.total, 1);
    assert.equal(adm.body.items[0].id, id);
    assert.equal((await t.as('admin2').get(ADM('/installs'))).body.total, 0);
    assert.equal((await t.as('admin').get(A(t.ids.accountBeta, `/installs/${id}`))).status, 200);
    assert.equal((await t.as('admin2').get(A(t.ids.accountBeta, `/installs/${id}`))).status, 404);
  });
  it('summary', async () => {
    const res = await t.as('superAdmin').get(ADM('/summary'));
    assert.equal(res.status, 200);
    assert.ok(res.body.total >= 3);
    assert.ok(res.body.by_app.wordpress >= 1);
    assert.equal((await t.as('admin').get(ADM('/summary'))).body.total, 1);
    assert.equal((await cust().get(ADM('/summary'))).status, 403);
  });
});

describe('apps audit and hooks', () => {
  it('audits every mutation', () => {
    const actions = dbm.all<any>("SELECT DISTINCT action FROM audit_log WHERE action LIKE 'apps.%'").map((r) => r.action);
    for (const a of ['apps.install', 'apps.upgrade', 'apps.delete', 'apps.wp.login_link', 'apps.wp.reset_password', 'apps.wp.maintenance', 'apps.wp.debug', 'apps.wp.staging', 'apps.wp.search_replace', 'apps.wp.plugin.activate', 'apps.catalog.update']) {
      assert.ok(actions.includes(a), `missing audit ${a}`);
    }
  });
  it('audit log never contains passwords', () => {
    const dump = JSON.stringify(dbm.all('SELECT details FROM audit_log'));
    assert.ok(!dump.includes(PW));
    assert.ok(!dump.includes('Baru#Sandi2027'));
  });
  it('deleting a domain forgets its installations', async () => {
    const id = dbm.insert('app_installs', { account_id: t.ids.account, app: 'grav', domain_id: domainOf(t.ids.account).id, domain: 'h.test', path: 'hook', directory: '/home/h', title: 'h', status: 'ready', meta: '{}' });
    const mod = (await import('../src/modules/apps/index.ts')).default;
    await mod.hooks!['domain.deleting']!({ domain: domainOf(t.ids.account), account: account(t.ids.account) } as any);
    assert.equal(row(id), undefined);
  });
  it('recover-stale removes the subdomain of a staging clone that died with the panel', async () => {
    const prov = await import('../src/core/provision.ts');
    const acc = account(t.ids.account);
    const { domain: sub } = await prov.createDomain(acc, { type: 'subdomain', name: `mati.${domainOf(t.ids.account).name}`, parentId: domainOf(t.ids.account).id });
    const id = dbm.insert('app_installs', { account_id: acc.id, app: 'wordpress', domain_id: sub.id, domain: sub.name, path: '', directory: `${acc.home_dir}/mati`, title: 'x', status: 'cloning', meta: JSON.stringify({ created_domain_id: sub.id }), updated_at: '2000-01-01 00:00:00' });
    const mod = (await import('../src/modules/apps/index.ts')).default;
    await mod.timers!.find((x) => x.name === 'recover-stale')!.run();
    assert.equal(dbm.get('SELECT id FROM domains WHERE id = ?', sub.id), undefined);
    assert.ok(row(id) === undefined || row(id).status === 'failed');
  });
  it('account deletion removes install rows', async () => {
    const mod = (await import('../src/modules/apps/index.ts')).default;
    await mod.hooks!['account.deleting']!({ account: account(t.ids.accountGamma) } as any);
    assert.equal(dbm.all('SELECT id FROM app_installs WHERE account_id = ?', t.ids.accountGamma).length, 0);
  });
});

describe('apps demo seed', () => {
  it('creates realistic demo installations (idempotent)', async () => {
    const mod = (await import('../src/modules/apps/index.ts')).default;
    const acc = account(t.ids.accountZeta);
    const ctx: any = { accounts: [acc], customers: [], admins: [], packages: [], rand: Math.random, log: () => {} };
    await mod.seed!(ctx);
    const rows = dbm.all<any>('SELECT * FROM app_installs WHERE account_id = ? ORDER BY id', acc.id);
    assert.ok(rows.length >= 3);
    assert.ok(rows.some((r) => r.status === 'failed' && r.error));
    const wpRow = rows.find((r) => r.app === 'wordpress' && r.status === 'ready');
    const wooRow = rows.find((r) => r.app === 'woocommerce' && r.status === 'ready');
    assert.ok(wooRow && wooRow.path === 'toko');
    assert.ok(wpRow);
    assert.ok(await sysm.sys.exists(`${wpRow.directory}/wp-config.php`));
    await mod.seed!(ctx);
    assert.equal(dbm.all('SELECT id FROM app_installs WHERE account_id = ?', acc.id).length, rows.length);
    const res = await t.as('superAdmin').get(A(acc.id, '/installs'));
    assert.equal(res.status, 200);
    assert.ok(res.body.updates >= 1, 'outdated demo installs show an upgrade');
    assert.ok(wpRow.db_name && svc.listAccountDatabases(acc).some((d) => d.name === wpRow.db_name), 'seeded installs have real databases');
    const before = svc.listAccountDatabases(acc).length;
    const del = await t.as('superAdmin').delete(A(acc.id, `/installs/${wooRow.id}`));
    assert.equal(del.status, 202);
    assert.equal((await t.waitForJob(del.body.job.id)).status, 'done');
    assert.equal(svc.listAccountDatabases(acc).length, before - 1);
  });
});

describe('apps: mirror download hardening (B10)', () => {
  it('private/loopback/link-local/mapped addresses are refused, public ones are pinned', async () => {
    const { isPrivateIp, resolvePublicHost } = await import('../src/modules/apps/engine.ts');
    for (const ip of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '172.16.0.1', '192.168.1.1', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::7f00:1', '::ffff:a9fe:a9fe', '::127.0.0.1', '64:ff9b::a00:1']) assert.ok(isPrivateIp(ip), ip);
    for (const ip of ['8.8.8.8', '203.0.113.10', '2606:4700:4700::1111']) assert.ok(!isPrivateIp(ip), ip);
    // DNS rebinding: the name now resolves to an internal address
    await assert.rejects(resolvePublicHost('mirror.example.com', async () => [{ address: '169.254.169.254' }]));
    await assert.rejects(resolvePublicHost('mirror.example.com', async () => [{ address: '8.8.8.8' }, { address: '10.0.0.5' }]));
    await assert.rejects(resolvePublicHost('mirror.example.com', async () => []));
    assert.equal(await resolvePublicHost('mirror.example.com', async () => [{ address: '203.0.113.10' }]), '203.0.113.10');
  });
});
