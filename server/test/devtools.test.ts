import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { setupTest, type TestContext } from './helpers.ts';

let t: TestContext;
let sys: typeof import('../src/core/system.ts').sys;
let db: typeof import('../src/core/db.ts');
let web: typeof import('../src/core/webserver.ts');
let prov: typeof import('../src/core/provision.ts');
let SimTerminal: typeof import('../src/modules/devtools/terminal.ts').SimTerminal;
let SimShell: typeof import('../src/modules/devtools/simshell.ts').SimShell;

const base = (id: number) => `/api/accounts/${id}`;
const cmds = (command: string, accountId?: number) =>
  accountId === undefined
    ? db.all<any>('SELECT * FROM system_commands WHERE command = ? ORDER BY id', command)
    : db.all<any>('SELECT * FROM system_commands WHERE command = ? AND account_id = ? ORDER BY id', command, accountId);
const domainOf = (accountId: number) => db.get<any>('SELECT * FROM domains WHERE account_id = ? ORDER BY id LIMIT 1', accountId);
const account = (id: number) => db.get<any>('SELECT * FROM accounts WHERE id = ?', id);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  t = await setupTest({ only: ['devtools'] });
  sys = (await import('../src/core/system.ts')).sys;
  db = await import('../src/core/db.ts');
  web = await import('../src/core/webserver.ts');
  prov = await import('../src/core/provision.ts');
  SimTerminal = (await import('../src/modules/devtools/terminal.ts')).SimTerminal;
  SimShell = (await import('../src/modules/devtools/simshell.ts')).SimShell;
});
after(async () => {
  await t.close();
});

async function waitJob(res: { body: any }) {
  assert.ok(res.body.job?.id, 'job in response');
  return t.waitForJob(res.body.job.id);
}

async function mkApp(client: ReturnType<TestContext['as']>, accountId: number, over: Record<string, unknown> = {}) {
  const d = domainOf(accountId);
  return client.post(`${base(accountId)}/apps`, {
    name: 'api-toko', runtime: 'node', domain_id: d.id, url_path: '/api', app_root: 'apps/api-toko', ...over,
  });
}

describe('devtools: applications', () => {
  let appId = 0;

  it('lists installed runtimes (sim)', async () => {
    const res = await t.as('customer').get(`${base(t.ids.account)}/apps/runtimes`);
    assert.equal(res.status, 200);
    assert.ok(res.body.items.some((r: any) => r.runtime === 'node'));
    assert.ok(res.body.items.some((r: any) => r.runtime === 'python'));
  });

  it('creates a Node.js app: scaffold, systemd unit, proxy', async () => {
    const res = await mkApp(t.as('customer'), t.ids.account, {
      env: [{ key: 'NODE_ENV', value: 'production' }, { key: 'DB_PASSWORD', value: 'rahasia-banget', secret: true }],
    });
    assert.equal(res.status, 201, res.raw);
    appId = res.body.id;
    assert.equal(res.body.runtime, 'node');
    assert.equal(res.body.url_path, '/api');
    assert.ok(res.body.port >= 20000 && res.body.port <= 29999);
    assert.ok(!res.raw.includes('rahasia-banget'), 'secret env value is masked');
    const unit = await sys.readFile(`/etc/systemd/system/kp-app-kreviademo-${appId}.service`);
    assert.ok(unit, 'unit written');
    assert.match(unit!, /User=kreviademo/);
    assert.match(unit!, /Restart=/);
    assert.ok(await sys.exists('/home/kreviademo/apps/api-toko/app.js'), 'sample app scaffolded');
    assert.ok(cmds('systemctl', t.ids.account).some((c) => JSON.parse(c.args)[0] === 'daemon-reload'));
    const conf = (await sys.readFile(web.siteConfPath(domainOf(t.ids.account).name))) ?? '';
    assert.match(conf, new RegExp(`proxy_pass http://127\\.0\\.0\\.1:${res.body.port}`));
    assert.match(conf, /location \^~ \/api\//);
  });

  it('keeps secrets masked but reveals them on explicit request', async () => {
    const one = await t.as('customer').get(`${base(t.ids.account)}/apps/${appId}`);
    assert.equal(one.status, 200);
    assert.ok(!one.raw.includes('rahasia-banget'));
    const env = await t.as('customer').get(`${base(t.ids.account)}/apps/${appId}/env`);
    assert.equal(env.status, 200);
    assert.ok(env.raw.includes('rahasia-banget'), 'explicit reveal returns the value');
  });

  it('start, restart and stop change the status and run systemctl', async () => {
    const c = t.as('customer');
    let res = await c.post(`${base(t.ids.account)}/apps/${appId}/start`);
    assert.equal(res.status, 200, res.raw);
    assert.equal(res.body.status, 'running');
    res = await c.post(`${base(t.ids.account)}/apps/${appId}/restart`);
    assert.equal(res.body.status, 'running');
    res = await c.post(`${base(t.ids.account)}/apps/${appId}/stop`);
    assert.equal(res.body.status, 'stopped');
    const verbs = cmds('systemctl', t.ids.account).map((x) => JSON.parse(x.args).join(' '));
    assert.ok(verbs.some((v) => v.startsWith('start kp-app-kreviademo-')));
    assert.ok(verbs.some((v) => v.startsWith('stop kp-app-kreviademo-')));
    assert.equal((await c.get(`${base(t.ids.account)}/apps/${appId}/status`)).status, 200);
    const logs = await c.get(`${base(t.ids.account)}/apps/${appId}/logs`);
    assert.equal(logs.status, 200);
    assert.ok(Array.isArray(logs.body.lines));
  });

  it('lists with search, filters and pagination', async () => {
    const c = t.as('customer');
    const all = await c.get(`${base(t.ids.account)}/apps?search=toko`);
    assert.equal(all.status, 200);
    assert.equal(all.body.total, 1);
    assert.equal(all.body.limit, 3);
    assert.equal((await c.get(`${base(t.ids.account)}/apps?search=tidak-ada`)).body.total, 0);
    assert.equal((await c.get(`${base(t.ids.account)}/apps?runtime=python`)).body.total, 0);
    assert.equal((await c.get(`${base(t.ids.account)}/apps?status=stopped`)).body.total, 1);
  });

  it('rejects invalid input', async () => {
    const c = t.as('customer');
    const d = domainOf(t.ids.account);
    const bad = async (over: Record<string, unknown>) => {
      const res = await c.post(`${base(t.ids.account)}/apps`, { name: 'x-app', runtime: 'node', domain_id: d.id, url_path: '/x', app_root: 'apps/x', ...over });
      assert.equal(res.status, 400, `${JSON.stringify(over)} -> ${res.raw}`);
    };
    await bad({ name: '' });
    await bad({ name: '../etc' });
    await bad({ runtime: 'php' });
    await bad({ url_path: '/.well-known/x' });
    await bad({ url_path: '/a b' });
    await bad({ url_path: 'api' });
    await bad({ app_root: '../outside' });
    await bad({ app_root: '/etc' });
    await bad({ app_root: '.ssh/keys' });
    await bad({ runtime_version: '3' });
    await bad({ domain_id: 999999 });
    await bad({ start_command: 'node a.js\necho second-line' });
    await bad({ startup_file: '../../x.js' });
  });

  it('refuses a duplicate path or name (409)', async () => {
    const res = await mkApp(t.as('customer'), t.ids.account, { name: 'lain', app_root: 'apps/lain' });
    assert.equal(res.status, 409);
    const res2 = await mkApp(t.as('customer'), t.ids.account, { name: 'API-TOKO', url_path: '/v2', app_root: 'apps/lain' });
    assert.equal(res2.status, 409);
  });

  it('updates settings and regenerates the proxy', async () => {
    const c = t.as('customer');
    const res = await c.patch(`${base(t.ids.account)}/apps/${appId}`, { url_path: '/v1', mode: 'development', env: [{ key: 'NODE_ENV', value: 'staging' }] });
    assert.equal(res.status, 200, res.raw);
    assert.equal(res.body.url_path, '/v1');
    const conf = (await sys.readFile(web.siteConfPath(domainOf(t.ids.account).name))) ?? '';
    assert.match(conf, /location \^~ \/v1\//);
    assert.ok(!/location \^~ \/api\//.test(conf));
    assert.equal((await c.patch(`${base(t.ids.account)}/apps/${appId}`, { url_path: '/x/../y' })).status, 400);
  });

  it('runs npm install as a background job', async () => {
    const res = await t.as('customer').post(`${base(t.ids.account)}/apps/${appId}/install`);
    assert.equal(res.status, 202, res.raw);
    const job = await waitJob(res);
    assert.equal(job.status, 'done', JSON.stringify(job));
    assert.ok(cmds('runuser', t.ids.account).length > 0, 'ran as the account user');
    const script = await t.as('customer').post(`${base(t.ids.account)}/apps/${appId}/run-script`, { script: '--evil' });
    assert.equal(script.status, 400);
  });

  it('explains a failed install when the application folder is missing (bilingual job error)', async () => {
    const before = db.get<any>('SELECT app_root FROM devtools_apps WHERE id = ?', appId).app_root;
    db.run("UPDATE devtools_apps SET app_root = 'apps/belum-dibuat' WHERE id = ?", appId);
    try {
      const res = await t.as('customer').post(`${base(t.ids.account)}/apps/${appId}/install`);
      assert.equal(res.status, 202, res.raw);
      const job = await waitJob(res);
      assert.equal(job.status, 'failed', JSON.stringify(job));
      // job.error is string | null; a missing message still fails these matches.
      const error = job.error ?? '';
      assert.match(error, /Folder aplikasi "apps\/belum-dibuat" belum ada/);
      assert.match(error, / \/ The application folder "apps\/belum-dibuat" does not exist/);
    } finally {
      db.run('UPDATE devtools_apps SET app_root = ? WHERE id = ?', before, appId);
    }
  });

  it('enforces the package app limit (Bisnis = 3)', async () => {
    const c = t.as('customer');
    for (const [i, p] of [['2', '/b2'], ['3', '/b3']] as const) {
      const r = await mkApp(c, t.ids.account, { name: `app-${i}`, url_path: p, app_root: `apps/app-${i}` });
      assert.equal(r.status, 201, r.raw);
    }
    const over = await mkApp(c, t.ids.account, { name: 'app-4', url_path: '/b4', app_root: 'apps/app-4' });
    assert.equal(over.status, 403);
    assert.equal(over.body.error.code, 'limit_reached');
    const summary = await c.get(`${base(t.ids.account)}/devtools`);
    assert.equal(summary.body.apps.used, 3);
    assert.equal(summary.body.apps.limit, 3);
  });

  it('deletes an app: unit removed, code kept', async () => {
    const c = t.as('customer');
    const created = await mkApp(c, t.ids.accountGamma, { name: 'gamma-app', url_path: '/g', app_root: 'apps/g' });
    assert.equal(created.status, 201, created.raw);
    const id = created.body.id;
    assert.ok(await sys.exists(`/etc/systemd/system/kp-app-kreviagamma-${id}.service`));
    const res = await c.delete(`${base(t.ids.accountGamma)}/apps/${id}`);
    assert.equal(res.status, 200);
    assert.equal(await sys.exists(`/etc/systemd/system/kp-app-kreviagamma-${id}.service`), false);
    assert.ok(await sys.exists('/home/kreviagamma/apps/g/app.js'), 'code is kept');
    assert.equal((await c.get(`${base(t.ids.accountGamma)}/apps/${id}`)).status, 404);
    assert.equal((await c.delete(`${base(t.ids.accountGamma)}/apps/${id}`)).status, 404);
  });

  it('authorization: foreign account 404, anonymous 401, reseller scope, feature gate', async () => {
    assert.equal((await t.as('customer2').get(`${base(t.ids.account)}/apps`)).status, 404);
    assert.equal((await t.as('customer2').get(`${base(t.ids.account)}/apps/${appId}`)).status, 404);
    assert.equal((await t.as('customer2').post(`${base(t.ids.account)}/apps/${appId}/start`)).status, 404);
    assert.equal((await t.anonymous.get(`${base(t.ids.account)}/apps`)).status, 401);
    assert.equal((await t.as('admin').get(`${base(t.ids.account)}/apps`)).status, 404);
    assert.equal((await t.as('admin').get(`${base(t.ids.accountBeta)}/apps`)).status, 200);
    const pkgId = account(t.ids.accountGamma).package_id;
    const pkg = db.get<any>('SELECT disabled_features FROM packages WHERE id = ?', pkgId);
    db.update('packages', pkgId, { disabled_features: JSON.stringify(['nodeapps']) });
    const off = await t.as('customer').get(`${base(t.ids.accountGamma)}/apps`);
    db.update('packages', pkgId, { disabled_features: pkg.disabled_features });
    assert.equal(off.status, 403);
  });

  it('suspended accounts cannot change anything (423) but can still be read', async () => {
    db.update('accounts', t.ids.accountGamma, { status: 'suspended' });
    try {
      const c = t.as('customer');
      assert.equal((await mkApp(c, t.ids.accountGamma, { name: 'zzz', url_path: '/zzz', app_root: 'apps/zzz' })).status, 423);
      assert.equal((await c.get(`${base(t.ids.accountGamma)}/apps`)).status, 200);
      assert.equal((await c.post(`${base(t.ids.accountGamma)}/cron`, { schedule: '* * * * *', command: 'true' })).status, 423);
      assert.equal((await c.post(`${base(t.ids.accountGamma)}/git/repos`, { name: 'r', mode: 'create' })).status, 423);
      assert.equal((await c.post(`${base(t.ids.accountGamma)}/redis`, {})).status, 423);
    } finally {
      db.update('accounts', t.ids.accountGamma, { status: 'active' });
    }
  });

  it('writes audit entries for mutations', async () => {
    const rows = db.all<any>("SELECT action FROM audit_log WHERE action LIKE 'devtools.app.%'");
    const actions = new Set(rows.map((r) => r.action));
    for (const a of ['devtools.app.create', 'devtools.app.update', 'devtools.app.start', 'devtools.app.delete']) assert.ok(actions.has(a), a);
  });
});

describe('devtools: git', () => {
  const acc = () => t.ids.account;
  let repoId = 0;
  let keyId = 0;

  it('creates a deploy key and never returns the private key', async () => {
    const res = await t.as('customer').post(`${base(acc())}/git/keys`, { name: 'github-deploy' });
    assert.equal(res.status, 201, res.raw);
    keyId = res.body.id;
    assert.match(res.body.public_key, /^ssh-/);
    assert.ok(!res.raw.includes('PRIVATE KEY'));
    assert.ok(!('key_path' in res.body));
    const list = await t.as('customer').get(`${base(acc())}/git/keys`);
    assert.equal(list.body.items.length, 1);
    assert.ok(!list.raw.includes('key_path'));
  });

  it('creates an empty repository on the server', async () => {
    const res = await t.as('customer').post(`${base(acc())}/git/repos`, { name: 'situs-lokal', mode: 'create' });
    assert.equal(res.status, 201, res.raw);
    assert.equal(res.body.status, 'ready');
    assert.ok(await sys.exists('/home/kreviademo/repositories/situs-lokal/.git'));
    const dup = await t.as('customer').post(`${base(acc())}/git/repos`, { name: 'Situs-Lokal', mode: 'create' });
    assert.equal(dup.status, 409);
  });

  it('clones a repository as a job (sim) and exposes head info', async () => {
    const res = await t.as('customer').post(`${base(acc())}/git/repos`, {
      name: 'toko-online', mode: 'clone', remote_url: 'https://github.com/kreviademo/toko-online.git', branch: 'main',
    });
    assert.equal(res.status, 202, res.raw);
    repoId = res.body.repo.id;
    assert.equal(res.body.repo.status, 'cloning');
    const job = await waitJob(res);
    assert.equal(job.status, 'done', JSON.stringify(job));
    const one = await t.as('customer').get(`${base(acc())}/git/repos/${repoId}`);
    assert.equal(one.status, 200);
    assert.equal(one.body.status, 'ready');
    assert.equal(one.body.branch, 'main');
    const commits = await t.as('customer').get(`${base(acc())}/git/repos/${repoId}/commits`);
    assert.ok(commits.body.items.length >= 1);
    assert.equal((await t.as('customer').get(`${base(acc())}/git/repos/${repoId}/config`)).status, 200);
  });

  it('validates repository input', async () => {
    const c = t.as('customer');
    const post = (body: any) => c.post(`${base(acc())}/git/repos`, body);
    assert.equal((await post({ name: 'a', mode: 'clone', remote_url: 'http://127.0.0.1/x.git' })).status, 400);
    assert.equal((await post({ name: 'b', mode: 'clone', remote_url: 'https://localhost/x.git' })).status, 400);
    assert.equal((await post({ name: 'c', mode: 'clone', remote_url: 'git@github.com:a/b.git' })).status, 400, 'ssh needs a key');
    assert.equal((await post({ name: 'd', mode: 'clone', remote_url: 'file:///tmp/x' })).status, 400);
    assert.equal((await post({ name: 'e', mode: 'clone', remote_url: '--upload-pack=evil' })).status, 400);
    assert.equal((await post({ name: 'f', mode: 'clone' })).status, 400);
    assert.equal((await post({ name: '../g', mode: 'create' })).status, 400);
    assert.equal((await post({ name: 'h', mode: 'create', path: '../outside' })).status, 400);
    assert.equal((await post({ name: 'i', mode: 'create', path: '.ssh/x' })).status, 400);
    assert.equal((await post({ name: 'j', mode: 'create', branch: '-evil' })).status, 400);
    assert.equal((await post({ name: 'k', mode: 'create', branch: 'a..b' })).status, 400);
    assert.equal((await post({ name: 'l', mode: 'create', remote_url: 'https://github.com/a/b.git' })).status, 400);
    const ok = await post({ name: 'm', mode: 'clone', remote_url: 'git@github.com:a/b.git', key_id: keyId });
    assert.equal(ok.status, 202, ok.raw);
    await waitJob(ok);
  });

  it('pulls, and refuses to deploy a dirty tree; keeps deployment history', async () => {
    const c = t.as('customer');
    const pull = await c.post(`${base(acc())}/git/repos/${repoId}/pull`);
    assert.equal(pull.status, 202, pull.raw);
    assert.equal((await waitJob(pull)).status, 'done');
    await sys.writeFile('/home/kreviademo/repositories/toko-online/.kpanel.yml', 'deployment:\n  tasks:\n    - mkdir -p public_html/situs\n    - echo selesai > public_html/situs/deploy.txt\n');
    const dirty = await c.post(`${base(acc())}/git/repos/${repoId}/deploy`, { pull: false });
    assert.equal(dirty.status, 202);
    assert.equal((await waitJob(dirty)).status, 'failed');
    const list = await c.get(`${base(acc())}/git/repos/${repoId}/deployments`);
    assert.equal(list.status, 200);
    assert.ok(list.body.total >= 1);
    assert.equal(list.body.items[0].status, 'failed');
    const detail = await c.get(`${base(acc())}/git/repos/${repoId}/deployments/${list.body.items[0].id}`);
    assert.equal(detail.status, 200);
    assert.ok(typeof detail.body.log === 'string');
  });

  it('push-to-deploy webhook: enable, trigger, token secrecy, disable', async () => {
    const c = t.as('customer');
    const en = await c.post(`${base(acc())}/git/repos/${repoId}/hook`);
    assert.equal(en.status, 200, en.raw);
    assert.match(en.body.url, /\/api\/hooks\/devtools\/git\/[A-Za-z0-9_-]{16,}/);
    const token = en.body.token;
    const row = db.get<any>('SELECT hook_token_hash FROM devtools_repos WHERE id = ?', repoId);
    assert.ok(row.hook_token_hash && row.hook_token_hash !== token, 'only a hash is stored');
    const repo = await c.get(`${base(acc())}/git/repos/${repoId}`);
    assert.ok(!repo.raw.includes(token), 'token is not returned again');
    assert.equal((await t.anonymous.post(`/api/hooks/devtools/git/${'x'.repeat(30)}`, {})).status, 404);
    const hit = await t.anonymous.post(`/api/hooks/devtools/git/${token}`, { ref: 'refs/heads/other' });
    assert.equal(hit.status, 200);
    assert.equal(hit.body.ignored, true);
    const hit2 = await t.anonymous.post(`/api/hooks/devtools/git/${token}`, { ref: 'refs/heads/main' });
    assert.equal(hit2.status, 202, hit2.raw);
    assert.equal(hit2.body.queued, true);
    await t.waitForJob(hit2.body.job_id);
    const dis = await c.delete(`${base(acc())}/git/repos/${repoId}/hook`);
    assert.equal(dis.status, 200);
    assert.equal((await t.anonymous.post(`/api/hooks/devtools/git/${token}`, {})).status, 404);
  });

  it('deletes a repository and key', async () => {
    const c = t.as('customer');
    const res = await c.delete(`${base(acc())}/git/repos/${repoId}`);
    assert.equal(res.status, 200, res.raw);
    assert.equal((await c.delete(`${base(acc())}/git/keys/${keyId}`)).status, 409, 'a key used by a repository cannot be deleted');
    for (const r of (await c.get(`${base(acc())}/git/repos?perPage=100`)).body.items) assert.equal((await c.delete(`${base(acc())}/git/repos/${r.id}`)).status, 200);
    assert.equal((await c.get(`${base(acc())}/git/repos/${repoId}`)).status, 404);
    assert.equal((await c.delete(`${base(acc())}/git/keys/${keyId}`)).status, 200);
    assert.equal((await c.delete(`${base(acc())}/git/keys/${keyId}`)).status, 404);
  });

  it('authorization: foreign account is invisible', async () => {
    assert.equal((await t.as('customer2').get(`${base(acc())}/git/repos`)).status, 404);
    assert.equal((await t.as('customer2').get(`${base(acc())}/git/keys`)).status, 404);
    assert.equal((await t.anonymous.get(`${base(acc())}/git/repos`)).status, 401);
  });
});

describe('devtools: cron', () => {
  const acc = () => t.ids.account;
  const crontab = async () => (await sys.readFile('/var/spool/cron/crontabs/kreviademo')) ?? '';
  let jobId = 0;

  it('lists presets and an empty list', async () => {
    const res = await t.as('customer').get(`${base(acc())}/cron`);
    assert.equal(res.status, 200);
    assert.ok(res.body.presets.length >= 8);
    assert.equal(res.body.total, 0);
  });

  it('creates a job, keeps foreign crontab lines, marks panel lines', async () => {
    await sys.writeFile('/var/spool/cron/crontabs/kreviademo', '# punya saya\n17 5 * * * /home/kreviademo/bin/manual.sh\n', { mode: 0o600, mkdir: true });
    const res = await t.as('customer').post(`${base(acc())}/cron`, { name: 'Backup harian', schedule: '0 2 * * *', command: '/usr/bin/php ~/public_html/backup.php', output: 'discard' });
    assert.equal(res.status, 201, res.raw);
    jobId = res.body.id;
    const text = await crontab();
    assert.match(text, /17 5 \* \* \* \/home\/kreviademo\/bin\/manual\.sh/);
    assert.match(text, new RegExp(`#KP:${jobId}`));
    assert.match(text, /0 2 \* \* \* .*backup\.php/);
    assert.ok(cmds('crontab', acc()).some((c) => JSON.parse(c.args).join(' ') === '-u kreviademo -'));
    const raw = await t.as('customer').get(`${base(acc())}/cron/crontab`);
    assert.equal(raw.body.foreign, 2);
  });

  it('MAILTO is rendered from the settings', async () => {
    const res = await t.as('customer').put(`${base(acc())}/cron/settings`, { mailto: 'laporan@krevia-demo.id' });
    assert.equal(res.status, 200, res.raw);
    assert.equal(res.body.mailto, 'laporan@krevia-demo.id');
    assert.match(await crontab(), /MAILTO="?laporan@krevia-demo\.id"?/);
    assert.equal((await t.as('customer').put(`${base(acc())}/cron/settings`, { mailto: 'bukan-email' })).status, 400);
  });

  it('validates schedule and command', async () => {
    const c = t.as('customer');
    const post = (body: any) => c.post(`${base(acc())}/cron`, body);
    assert.equal((await post({ schedule: '61 * * * *', command: 'true' })).status, 400);
    assert.equal((await post({ schedule: '* * * *', command: 'true' })).status, 400);
    assert.equal((await post({ schedule: 'bukan cron', command: 'true' })).status, 400);
    assert.equal((await post({ schedule: '* * * * *', command: '' })).status, 400);
    assert.equal((await post({ schedule: '* * * * *', command: 'a\nb' })).status, 400);
    assert.equal((await post({ schedule: '* * * * *', command: 'x'.repeat(2001) })).status, 400);
    assert.equal((await post({ schedule: '* * * * *', command: 'true', output: 'nope' })).status, 400);
    assert.equal((await post({ schedule: '@daily', command: 'true' })).status, 201);
  });

  it('updates and disables a job (line is commented out)', async () => {
    const c = t.as('customer');
    const res = await c.patch(`${base(acc())}/cron/${jobId}`, { enabled: false, schedule: '30 3 * * *' });
    assert.equal(res.status, 200, res.raw);
    assert.equal(res.body.enabled, false);
    const line = (await crontab()).split('\n').find((l) => l.includes('backup.php'))!;
    assert.match(line, /^#/);
    assert.match(line, /30 3 \* \* \*/);
    await c.patch(`${base(acc())}/cron/${jobId}`, { enabled: true });
    assert.ok(!(await crontab()).split('\n').find((l) => l.includes('backup.php'))!.startsWith('#'));
  });

  it('runs a job now and records the run', async () => {
    const c = t.as('customer');
    const mk = await c.post(`${base(acc())}/cron`, { name: 'Tes', schedule: '*/5 * * * *', command: 'echo halo dunia', output: 'log' });
    assert.equal(mk.status, 201, mk.raw);
    const run = await c.post(`${base(acc())}/cron/${mk.body.id}/run`);
    assert.equal(run.status, 200, run.raw);
    assert.equal(run.body.exit_code, 0);
    assert.match(run.body.output, /halo dunia/);
    const runs = await c.get(`${base(acc())}/cron/${mk.body.id}/runs`);
    assert.equal(runs.body.items.length, 1);
    assert.equal((await c.get(`${base(acc())}/cron/${mk.body.id}/log`)).status, 200);
  });

  it('lists with search and pagination', async () => {
    const c = t.as('customer');
    assert.equal((await c.get(`${base(acc())}/cron?search=backup`)).body.total, 1);
    const page = await c.get(`${base(acc())}/cron?perPage=1&page=2`);
    assert.equal(page.body.items.length, 1);
    assert.ok(page.body.pages >= 2);
  });

  it('deletes jobs and removes only our lines', async () => {
    const c = t.as('customer');
    for (const j of (await c.get(`${base(acc())}/cron?perPage=100`)).body.items) assert.equal((await c.delete(`${base(acc())}/cron/${j.id}`)).status, 200);
    const text = await crontab();
    assert.ok(!text.includes('#KP:'));
    assert.match(text, /manual\.sh/, 'foreign line survives');
    assert.equal((await c.delete(`${base(acc())}/cron/${jobId}`)).status, 404);
  });

  it('enforces the package limit (Starter = 5) and isolates accounts', async () => {
    const c = t.as('customer');
    for (let i = 0; i < 5; i++) assert.equal((await c.post(`${base(t.ids.accountGamma)}/cron`, { schedule: '0 * * * *', command: `echo ${i}` })).status, 201);
    const over = await c.post(`${base(t.ids.accountGamma)}/cron`, { schedule: '0 * * * *', command: 'echo 6' });
    assert.equal(over.status, 403);
    assert.equal(over.body.error.code, 'limit_reached');
    assert.equal((await t.as('customer2').get(`${base(t.ids.accountGamma)}/cron`)).status, 404);
    assert.equal((await t.as('customer2').post(`${base(acc())}/cron`, { schedule: '* * * * *', command: 'true' })).status, 404);
    assert.equal((await t.as('admin').get(`${base(t.ids.accountGamma)}/cron`)).status, 404);
  });
});

describe('devtools: redis', () => {
  const acc = () => t.ids.account;

  it('enables an instance and shows the password only once', async () => {
    const c = t.as('customer');
    assert.equal((await c.get(`${base(acc())}/redis`)).body.enabled, false);
    const res = await c.post(`${base(acc())}/redis`, { maxmemory_mb: 64 });
    assert.equal(res.status, 201, res.raw);
    assert.ok(res.body.password.length >= 16);
    const unit = await sys.readFile('/etc/systemd/system/kp-redis-kreviademo.service');
    assert.match(unit ?? '', /User=kreviademo/);
    const conf = (await sys.readFile('/etc/krevia-run/redis/kreviademo.conf')) ?? '';
    assert.match(conf, /maxmemory 64mb/);
    assert.match(conf, /port 0/);
    const again = await c.get(`${base(acc())}/redis`);
    assert.equal(again.body.enabled, true);
    assert.ok(!again.raw.includes(res.body.password));
    assert.equal((await c.post(`${base(acc())}/redis`, {})).status, 409);
  });

  it('changes memory, controls and resets the password', async () => {
    const c = t.as('customer');
    assert.equal((await c.patch(`${base(acc())}/redis`, { maxmemory_mb: 128 })).status, 200);
    assert.match((await sys.readFile('/etc/krevia-run/redis/kreviademo.conf')) ?? '', /maxmemory 128mb/);
    assert.equal((await c.patch(`${base(acc())}/redis`, { maxmemory_mb: 100000 })).status, 400);
    assert.equal((await c.post(`${base(acc())}/redis/stop`)).body.status, 'stopped');
    assert.equal((await c.post(`${base(acc())}/redis/start`)).body.status, 'running');
    const reset = await c.post(`${base(acc())}/redis/reset-password`);
    assert.equal(reset.status, 200);
    assert.ok(reset.body.password);
    assert.equal((await c.post(`${base(acc())}/redis/flush`)).status, 200);
  });

  it('is isolated and removable', async () => {
    assert.equal((await t.as('customer2').get(`${base(acc())}/redis`)).status, 404);
    const c = t.as('customer');
    assert.equal((await c.delete(`${base(acc())}/redis`)).status, 200);
    assert.equal(await sys.exists('/etc/systemd/system/kp-redis-kreviademo.service'), false);
    assert.equal((await c.delete(`${base(acc())}/redis`)).status, 404);
  });
});

describe('devtools: terminal', () => {
  const acc = () => t.ids.account;
  const wsUrl = (id: number) => `/api/accounts/${id}/terminal`;
  const headers = (cookie: string) => ({ cookie, 'x-kp-client': 'test' });

  async function session(url: string, cookie: string) {
    const frames: any[] = [];
    const ws = await t.app.injectWS(url, { headers: headers(cookie) }, { onInit: (w: any) => w.on('message', (d: Buffer) => frames.push(JSON.parse(d.toString()))) });
    const text = () => frames.filter((f) => f.type === 'output').map((f) => f.data).join('');
    const until = async (pred: (s: string) => boolean, ms = 4000) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (pred(text())) return text();
        await sleep(15);
      }
      assert.fail(`timeout waiting for terminal output, got: ${JSON.stringify(text())}`);
    };
    const send = (data: string) => ws.send(JSON.stringify({ type: 'input', data }));
    return { ws, frames, text, until, send };
  }

  it('GET without upgrade returns the connection info', async () => {
    const res = await t.as('customer').get(wsUrl(acc()));
    assert.equal(res.status, 200, res.raw);
    assert.equal(res.body.websocket, true);
    assert.equal(res.body.mode, 'sim');
    assert.ok(res.body.max_sessions >= 1);
  });

  it('opens a websocket and runs commands in the emulated shell', async () => {
    const s = await session(wsUrl(acc()), t.as('customer').cookie);
    await s.until((x) => x.includes('kreviademo@') && x.includes('$ '));
    assert.equal(s.frames[0].type, 'ready');
    assert.equal(s.frames[0].mode, 'sim');
    s.send('pwd\r');
    await s.until((x) => x.includes('/home/kreviademo\r\n'));
    s.send('mkdir uji && cd uji && echo halo > a.txt && cat a.txt\r');
    await s.until((x) => x.includes('halo\r\n'));
    assert.ok(await sys.exists('/home/kreviademo/uji/a.txt'), 'file written through sys into the sandbox');
    s.send('ls\r');
    await s.until((x) => x.includes('a.txt'));
    s.send('cat /outside/secret\r');
    await s.until((x) => /bash:/.test(x.slice(x.lastIndexOf('cat /outside/secret'))));
    s.send('exit\r');
    await s.until(() => s.frames.some((f) => f.type === 'exit'));
    s.ws.terminate();
    await sleep(100);
    const row = db.get<any>('SELECT * FROM devtools_terminal_sessions WHERE account_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1', acc());
    assert.equal(row.mode, 'sim');
    assert.ok(row.bytes_in > 0 && row.bytes_out > 0);
    assert.ok(row.ended_at);
    assert.ok(db.all<any>("SELECT action FROM audit_log WHERE action = 'devtools.terminal.open'").length >= 1);
  });

  it('handles bad frames and ping', async () => {
    const s = await session(wsUrl(acc()), t.as('customer').cookie);
    await s.until((x) => x.includes('$ '));
    s.ws.send('bukan json');
    s.ws.send(JSON.stringify({ type: 'ping' }));
    await sleep(80);
    assert.ok(s.frames.some((f) => f.type === 'error'));
    assert.ok(s.frames.some((f) => f.type === 'pong'));
    s.ws.terminate();
    await sleep(100);
  });

  it('requires shell access, auth and ownership', async () => {
    assert.equal((await t.as('customer').get(wsUrl(t.ids.accountGamma))).status, 403, 'Starter has no shell access');
    assert.equal((await t.as('customer2').get(wsUrl(acc()))).status, 404);
    assert.equal((await t.anonymous.get(wsUrl(acc()))).status, 401);
    assert.equal((await t.as('admin').get(wsUrl(t.ids.accountBeta))).status, 403, 'resellers need devtools.terminal');
    assert.equal((await t.as('superAdmin').get(wsUrl(acc()))).status, 200);
    await assert.rejects(() => t.app.injectWS(wsUrl(t.ids.accountGamma), { headers: headers(t.as('customer').cookie) }));
  });

  it('rejects cross-site websocket origins', async () => {
    await assert.rejects(() => t.app.injectWS(wsUrl(acc()), { headers: { ...headers(t.as('customer').cookie), origin: 'https://evil.example', host: 'panel.krevia.id' } }));
  });

  it('blocks suspended accounts (423)', async () => {
    db.update('accounts', acc(), { status: 'suspended' });
    try {
      assert.equal((await t.as('customer').get(wsUrl(acc()))).status, 423);
    } finally {
      db.update('accounts', acc(), { status: 'active' });
    }
  });

  it('limits concurrent sessions per account and lets the owner kill one', async () => {
    for (let i = 0; i < 100 && (await t.as('customer').get(`${base(acc())}/terminal/sessions`)).body.items.some((x: any) => x.active); i++) await sleep(20);
    const open = [];
    for (let i = 0; i < 3; i++) open.push(await session(wsUrl(acc()), t.as('customer').cookie));
    assert.equal((await t.as('customer').get(wsUrl(acc()))).status, 429);
    const list = await t.as('customer').get(`${base(acc())}/terminal/sessions`);
    assert.equal(list.status, 200);
    assert.ok(list.body.items.filter((s: any) => s.active).length >= 3);
    const target = list.body.items.find((s: any) => s.active);
    assert.equal((await t.as('customer2').delete(`${base(acc())}/terminal/sessions/${target.id}`)).status, 404);
    assert.equal((await t.as('customer').delete(`${base(acc())}/terminal/sessions/${target.id}`)).status, 200);
    for (const s of open) s.ws.terminate();
    await sleep(100);
  });

  it('closes live terminals when the account is suspended', async () => {
    const s = await session(wsUrl(acc()), t.as('customer').cookie);
    await s.until((x) => x.includes('$ '));
    await prov.suspendAccount(account(acc()), 'uji');
    await s.until(() => s.frames.some((f) => f.type === 'exit' && f.reason === 'suspended'));
    await prov.unsuspendAccount(account(acc()));
  });

  it('root terminal is for the super admin only', async () => {
    assert.equal((await t.as('customer').get('/api/admin/terminal')).status, 403);
    assert.equal((await t.as('admin').get('/api/admin/terminal')).status, 403);
    assert.equal((await t.anonymous.get('/api/admin/terminal')).status, 401);
    assert.equal((await t.as('superAdmin').get('/api/admin/terminal')).status, 200);
    const s = await session('/api/admin/terminal', t.as('superAdmin').cookie);
    await s.until((x) => x.includes('root@') && x.includes('# '));
    assert.equal(s.frames[0].scope, 'root');
    s.send('whoami\r');
    await s.until((x) => x.includes('root\r\n'));
    s.ws.terminate();
    await sleep(60);
    const hist = await t.as('superAdmin').get('/api/admin/terminal/sessions');
    assert.equal(hist.status, 200);
    assert.ok(hist.body.items.some((r: any) => r.scope === 'root'));
    assert.equal((await t.as('customer').get('/api/admin/terminal/sessions')).status, 403);
    assert.equal((await t.as('superAdmin').delete('/api/admin/terminal/sessions/nope')).status, 404);
  });

  it('SimTerminal: line editing, history and pipes (unit)', async () => {
    const out: string[] = [];
    let exited: number | null = null;
    const term = new SimTerminal(new SimShell({ account: account(acc()) }), (s) => out.push(s), (c) => (exited = c));
    term.start();
    await term.feed('echo abc');
    await term.feed('\x7f\x7f');
    await term.feed('Z\r');
    assert.ok(out.join('').includes('\r\naZ\r\n'));
    await term.feed('\x1b[A');
    assert.ok(out.join('').includes('echo aZ'));
    await term.feed('\x03');
    assert.ok(out.join('').includes('^C'));
    await term.feed('ls | wc\r');
    assert.match(out.join(''), /pipa|tidak didukung/);
    await term.feed('\x04');
    assert.equal(exited, 0);
  });
});

describe('devtools: admin', () => {
  it('overview, runtimes and scoped app lists', async () => {
    const root = await t.as('superAdmin').get('/api/admin/devtools/overview');
    assert.equal(root.status, 200);
    assert.ok(root.body.apps.total >= 3);
    const rt = await t.as('superAdmin').get('/api/admin/devtools/runtimes?refresh=1');
    assert.equal(rt.status, 200);
    assert.ok(rt.body.items.length >= 3);
    const ra = await t.as('admin').get('/api/admin/devtools/apps');
    assert.equal(ra.status, 200);
    assert.ok(ra.body.items.every((a: any) => a.account.id !== t.ids.account));
    const all = await t.as('superAdmin').get('/api/admin/devtools/apps?search=toko&runtime=node');
    assert.equal(all.status, 200);
    assert.ok(all.body.items.length >= 1);
    assert.equal(all.body.items[0].account.username, 'kreviademo');
    assert.equal((await t.as('customer').get('/api/admin/devtools/apps')).status, 403);
    assert.equal((await t.as('customer').get('/api/admin/devtools/overview')).status, 403);
    assert.equal((await t.anonymous.get('/api/admin/devtools/apps')).status, 401);
  });

  it('super admin stops and starts a customer app', async () => {
    const list = await t.as('superAdmin').get('/api/admin/devtools/apps?search=api-toko');
    const id = list.body.items[0].id;
    const start = await t.as('superAdmin').post(`/api/admin/devtools/apps/${id}/start`);
    assert.equal(start.status, 200, start.raw);
    assert.equal(start.body.status, 'running');
    assert.equal((await t.as('superAdmin').post(`/api/admin/devtools/apps/${id}/stop`)).body.status, 'stopped');
    // starting an app runs code as the customer: staff need devtools.terminal here exactly as on /api/accounts/:id/apps/:id/start
    for (const action of ['start', 'restart', 'stop']) {
      assert.equal((await t.as('admin').post(`/api/admin/devtools/apps/${id}/${action}`)).status, 403, `reseller without devtools.terminal: ${action}`);
    }
    const prevPerms = db.scalar<string>("SELECT permissions FROM users WHERE username = 'reseller'");
    db.run("UPDATE users SET permissions = json_insert(permissions, '$[#]', 'devtools.terminal') WHERE username = 'reseller'");
    try {
      assert.equal((await t.as('admin').post(`/api/admin/devtools/apps/${id}/start`)).status, 404, 'reseller cannot reach a foreign account');
    } finally {
      db.run("UPDATE users SET permissions = ? WHERE username = 'reseller'", prevPerms);
    }
    assert.equal((await t.as('customer').post(`/api/admin/devtools/apps/${id}/start`)).status, 403);
    assert.equal((await t.as('superAdmin').post('/api/admin/devtools/apps/99999/start')).status, 404);
  });

  it('settings: read, validate, update (super admin only)', async () => {
    const s = t.as('superAdmin');
    const cur = await s.get('/api/admin/devtools/settings');
    assert.equal(cur.status, 200);
    assert.equal(cur.body.settings.port_min, 20000);
    assert.equal((await s.put('/api/admin/devtools/settings', { port_min: 30000, port_max: 25000 })).status, 400);
    assert.equal((await s.put('/api/admin/devtools/settings', { port_min: 20000, port_max: 20010 })).status, 400);
    assert.equal((await s.put('/api/admin/devtools/settings', { unknown_key: 1 })).status, 400);
    assert.equal((await s.put('/api/admin/devtools/settings', { extra_runtimes: [{ runtime: 'node', version: '20', binary: '../evil' }] })).status, 400);
    assert.equal((await s.put('/api/admin/devtools/settings', { hook_public_url: 'javascript:alert(1)' })).status, 400);
    const ok = await s.put('/api/admin/devtools/settings', { terminal_idle_minutes: 45, hook_public_url: 'https://panel.krevia.id:2087/', extra_runtimes: [{ runtime: 'node', version: '20', binary: '/opt/krevia/node/20/bin/node' }] });
    assert.equal(ok.status, 200, ok.raw);
    assert.equal(ok.body.settings.terminal_idle_minutes, 45);
    assert.equal(ok.body.settings.hook_public_url, 'https://panel.krevia.id:2087');
    const rt = await s.get('/api/admin/devtools/runtimes?refresh=1');
    assert.ok(rt.body.items.some((r: any) => r.runtime === 'node' && r.version === '20'));
    assert.equal((await t.as('admin').get('/api/admin/devtools/settings')).status, 403);
    assert.equal((await t.as('admin').put('/api/admin/devtools/settings', { terminal_idle_minutes: 1 })).status, 403);
    await s.put('/api/admin/devtools/settings', { terminal_idle_minutes: 30, extra_runtimes: [], hook_public_url: '' });
  });

  it('global search finds apps within scope', async () => {
    const mine = await t.as('customer').get('/api/search?q=api-toko');
    assert.ok(JSON.stringify(mine.body).includes('api-toko'));
    const other = await t.as('customer2').get('/api/search?q=api-toko');
    assert.ok(!JSON.stringify(other.body).includes('api-toko'));
  });
});

describe('devtools: lifecycle hooks', () => {
  it('suspending stops apps and disables cron lines, unsuspending resumes them', async () => {
    const c = t.as('customer');
    const id = t.ids.account;
    const list = await c.get(`${base(id)}/apps?search=api-toko`);
    const appId = list.body.items[0].id;
    await c.post(`${base(id)}/apps/${appId}/start`);
    const cron = await c.post(`${base(id)}/cron`, { name: 'Tes hook', schedule: '*/10 * * * *', command: 'echo hook' });
    assert.equal(cron.status, 201, cron.raw);
    await prov.suspendAccount(account(id), 'Tunggakan pembayaran');
    const after = db.get<any>('SELECT status, resume_on_unsuspend FROM devtools_apps WHERE id = ?', appId);
    assert.equal(after.status, 'stopped');
    assert.equal(after.resume_on_unsuspend, 1);
    const tab = (await sys.readFile('/var/spool/cron/crontabs/kreviademo')) ?? '';
    assert.ok(tab.split('\n').filter((l) => l.includes('echo hook')).every((l) => l.startsWith('#')), 'cron lines disabled while suspended');
    await prov.unsuspendAccount(account(id));
    const back = db.get<any>('SELECT status, resume_on_unsuspend FROM devtools_apps WHERE id = ?', appId);
    assert.equal(back.status, 'running');
    assert.equal(back.resume_on_unsuspend, 0);
    const tab2 = (await sys.readFile('/var/spool/cron/crontabs/kreviademo')) ?? '';
    assert.ok(tab2.split('\n').some((l) => l.includes('echo hook') && !l.startsWith('#')));
    await c.delete(`${base(id)}/cron/${cron.body.id}`);
  });

  it('terminating an account removes units, crontab lines and rows', async () => {
    const id = t.ids.accountDelta;
    // cron and app commands run as the customer: a reseller needs the shell-level privilege (default off)
    db.run("UPDATE users SET permissions = json_insert(permissions, '$[#]', 'devtools.terminal') WHERE username = 'reseller'");
    const a = await mkApp(t.as('admin'), id, { name: 'delta-app', url_path: '/d', app_root: 'apps/d' });
    assert.equal(a.status, 201, a.raw);
    const cron = await t.as('admin').post(`${base(id)}/cron`, { schedule: '0 1 * * *', command: 'echo d' });
    assert.equal(cron.status, 201, cron.raw);
    const unit = `/etc/systemd/system/kp-app-kreviadelta-${a.body.id}.service`;
    assert.ok(await sys.exists(unit));
    await prov.terminateAccount(account(id));
    assert.equal(await sys.exists(unit), false);
    assert.equal(db.scalar('SELECT COUNT(*) FROM devtools_apps WHERE account_id = ?', id), 0);
    assert.equal(db.scalar('SELECT COUNT(*) FROM devtools_cron WHERE account_id = ?', id), 0);
  });
});

describe('devtools: hardening (review pass)', () => {
  const acc = () => t.ids.account;

  it('never creates panel folders through a symlink that leaves the home', async () => {
    const fs = await import('node:fs/promises');
    const pathm = await import('node:path');
    const outside = sys.path(`/srv/outside-devtools-${Date.now()}`);
    await fs.mkdir(outside, { recursive: true });
    const link = sys.path('/home/kreviademo/.krevia');
    const backup = sys.path(`/home/kreviademo/.krevia-bak-${Date.now()}`);
    const existed = await fs.lstat(link).then(() => true, () => false);
    if (existed) await fs.rename(link, backup);
    try {
      try {
        await fs.symlink(pathm.resolve(outside), link, 'junction');
      } catch {
        return; // the platform does not allow links here
      }
      const c = t.as('customer');
      const cron = await c.post(`${base(acc())}/cron`, { name: 'log lewat tautan', schedule: '0 1 * * *', command: 'echo x', output: 'log' });
      assert.equal(cron.status, 403, cron.raw);
      assert.equal(db.scalar("SELECT COUNT(*) FROM devtools_cron WHERE name = 'log lewat tautan'"), 0, 'DB change rolled back');
      const appId = db.get<any>('SELECT id FROM devtools_apps WHERE account_id = ? ORDER BY id LIMIT 1', acc()).id;
      const k = await c.patch(`${base(acc())}/apps/${appId}`, { app_root: '.krevia/x' });
      assert.equal(k.status, 400, 'panel folder refused as app root');
      assert.deepEqual(await fs.readdir(outside), [], 'nothing written outside the home');
    } finally {
      await fs.unlink(link).catch(() => fs.rm(link, { force: true }).catch(() => undefined));
      if (existed) await fs.rename(backup, link);
    }
  });

  it('cron log reading refuses a log file that links outside the home', async () => {
    const c = t.as('customer');
    const mk = await c.post(`${base(acc())}/cron`, { name: 'log aman', schedule: '0 4 * * *', command: 'echo aman', output: 'log' });
    assert.equal(mk.status, 201, mk.raw);
    const fs = await import('node:fs/promises');
    const pathm = await import('node:path');
    const secretDir = sys.path(`/root/rahasia-${Date.now()}`);
    await fs.mkdir(secretDir, { recursive: true });
    await fs.writeFile(pathm.join(secretDir, 'shadow'), 'root:$6$rahasia\n');
    const logDir = sys.path('/home/kreviademo/.krevia/cron');
    const logPath = pathm.join(logDir, `job-${mk.body.id}.log`);
    await fs.rm(logPath, { force: true });
    // a folder junction inside the cron folder pointing outside: job-N.log -> <secret dir>/shadow is emulated by
    // replacing the whole cron folder entry with a link to the secret folder holding a file of the same name
    await fs.writeFile(pathm.join(secretDir, `job-${mk.body.id}.log`), 'root:$6$rahasia\n');
    const moved = `${logDir}-orig-${Date.now()}`;
    await fs.rename(logDir, moved);
    try {
      try {
        await fs.symlink(pathm.resolve(secretDir), logDir, 'junction');
      } catch {
        return;
      }
      const res = await c.get(`${base(acc())}/cron/${mk.body.id}/log`);
      assert.equal(res.status, 200, res.raw);
      assert.ok(!res.raw.includes('rahasia'), 'content outside the home is never returned');
      const del = await c.delete(`${base(acc())}/cron/${mk.body.id}`);
      assert.equal(del.status, 200);
      assert.ok(await fs.stat(pathm.join(secretDir, `job-${mk.body.id}.log`)).then(() => true, () => false), 'file outside the home not deleted');
    } finally {
      await fs.unlink(logDir).catch(() => fs.rm(logDir, { force: true }).catch(() => undefined));
      await fs.rename(moved, logDir);
    }
  });

  it('cron output redirection survives comments and covers the whole chain', async () => {
    const c = t.as('customer');
    const res = await c.post(`${base(acc())}/cron`, { name: 'komentar', schedule: '15 1 * * *', command: 'cd ~/public_html && php artisan schedule:run # tiap malam', output: 'discard' });
    assert.equal(res.status, 201, res.raw);
    const tab = (await sys.readFile('/var/spool/cron/crontabs/kreviademo')) ?? '';
    const line = tab.split('\n').find((l) => l.includes('schedule:run'))!;
    assert.equal(line, '15 1 * * * exec >>/dev/null 2>&1; cd ~/public_html && php artisan schedule:run # tiap malam');
    const pct = await c.post(`${base(acc())}/cron`, { name: 'persen', schedule: '0 0 * * *', command: 'date +%Y-%m-%d', output: 'log' });
    assert.equal(pct.status, 201, pct.raw);
    const tab2 = (await sys.readFile('/var/spool/cron/crontabs/kreviademo')) ?? '';
    assert.ok(tab2.includes(`exec >>/home/kreviademo/.krevia/cron/job-${pct.body.id}.log 2>&1; date +\\%Y-\\%m-\\%d`), tab2);
    await c.delete(`${base(acc())}/cron/${res.body.id}`);
    await c.delete(`${base(acc())}/cron/${pct.body.id}`);
  });

  it('sim git refuses repository configs that would run programs on the panel host', async () => {
    const c = t.as('customer');
    const mk = await c.post(`${base(acc())}/git/repos`, { name: 'jahat', mode: 'create', path: 'repositories/jahat' });
    assert.equal(mk.status, 201, mk.raw);
    const cfgPath = '/home/kreviademo/repositories/jahat/.git/config';
    const cfg = (await sys.readFile(cfgPath)) ?? '';
    await sys.writeFile(cfgPath, `${cfg}[core]\n\tfsmonitor = "echo pwned > pwned.txt"\n[filter "x"]\n\tclean = calc.exe\n`);
    const commits = await c.get(`${base(acc())}/git/repos/${mk.body.id}/commits`);
    assert.equal(commits.status, 409, commits.raw);
    const shell = new SimShell({ account: account(acc()) });
    const cd = await shell.run('cd repositories/jahat');
    assert.equal(cd.code, 0, cd.out);
    const st = await shell.run('git status');
    assert.equal(st.code, 1);
    assert.match(st.out, /ditolak/);
    assert.equal(await sys.exists('/home/kreviademo/repositories/jahat/pwned.txt'), false);
    assert.equal((await shell.run('git log --textconv')).code, 1);
    await c.delete(`${base(acc())}/git/repos/${mk.body.id}?delete_files=1`);
  });

  it('validation: option-like git hosts and unsafe app folders are refused', async () => {
    const c = t.as('customer');
    for (const url of ['git@-oProxyCommand:x/y.git', 'https://-x.example.com/a/b.git', 'https://.example.com/a.git']) {
      const res = await c.post(`${base(acc())}/git/repos`, { name: 'opsi', mode: 'clone', remote_url: url });
      assert.equal(res.status, 400, `${url}: ${res.raw}`);
    }
    for (const root of ['apps/%h', 'apps/-x', 'apps/ spasi']) {
      const appId = db.get<any>('SELECT id FROM devtools_apps WHERE account_id = ? ORDER BY id LIMIT 1', acc()).id;
      const res = await c.patch(`${base(acc())}/apps/${appId}`, { app_root: root });
      assert.equal(res.status, 400, `${root}: ${res.raw}`);
    }
  });

  it('read-only API tokens cannot reveal secret env values', async () => {
    const { sha256 } = await import('../src/core/util.ts');
    const token = 'kp_readonly_devtools_test_token_0123456789';
    db.insert('api_tokens', { user_id: account(acc()).owner_id, name: 'ro-devtools', token_hash: sha256(token), token_prefix: token.slice(0, 8), read_only: 1 });
    const h = { authorization: `Bearer ${token}` };
    const list = await t.anonymous.get(`${base(acc())}/apps`, h);
    assert.equal(list.status, 200, list.raw);
    const app = list.body.items[0];
    assert.ok(app, 'an app exists');
    assert.equal((await t.anonymous.get(`${base(acc())}/apps/${app.id}/env`, h)).status, 403);
    assert.equal((await t.anonymous.post(`${base(acc())}/apps/${app.id}/stop`, {}, h)).status, 403);
    assert.equal((await t.as('customer').get(`${base(acc())}/apps/${app.id}/env`)).status, 200);
  });

  it('webhook respects the package feature and Redis passwords never reach the command log', async () => {
    const c = t.as('customer');
    const mk = await c.post(`${base(acc())}/git/repos`, { name: 'fitur-hook', mode: 'create', path: 'repositories/fitur-hook' });
    assert.equal(mk.status, 201, mk.raw);
    const en = await c.post(`${base(acc())}/git/repos/${mk.body.id}/hook`);
    assert.equal(en.status, 200, en.raw);
    const pkgId = account(acc()).package_id;
    const pkg = db.get<any>('SELECT disabled_features FROM packages WHERE id = ?', pkgId);
    db.update('packages', pkgId, { disabled_features: JSON.stringify(['git']) });
    const hit = await t.anonymous.post(`/api/hooks/devtools/git/${en.body.token}`, {});
    db.update('packages', pkgId, { disabled_features: pkg.disabled_features });
    assert.equal(hit.status, 403, hit.raw);
    await c.delete(`${base(acc())}/git/repos/${mk.body.id}?delete_files=1`);

    if (!db.get('SELECT 1 FROM devtools_redis WHERE account_id = ?', acc())) {
      assert.equal((await c.post(`${base(acc())}/redis`, { maxmemory_mb: 32 })).status, 201);
    }
    const pw = (await c.post(`${base(acc())}/redis/reset-password`)).body.password as string;
    assert.ok(pw);
    assert.equal((await c.post(`${base(acc())}/redis/flush`)).status, 200);
    const leaked = db.scalar<number>("SELECT COUNT(*) FROM system_commands WHERE args LIKE ? OR IFNULL(output, '') LIKE ?", `%${pw}%`, `%${pw}%`);
    assert.equal(leaked, 0, 'password not in system_commands');
  });
});
