import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { setupTest, type TestContext } from './helpers.ts';

let t: TestContext;
let sys: typeof import('../src/core/system.ts').sys;
let db: typeof import('../src/core/db.ts');
let web: typeof import('../src/core/webserver.ts');
let customerPw: string;

const base = (id: number) => `/api/accounts/${id}`;
const conf = async (name: string) => (await sys.readFile(web.siteConfPath(name))) ?? '';

before(async () => {
  t = await setupTest({ only: ['domains'] });
  sys = (await import('../src/core/system.ts')).sys;
  db = await import('../src/core/db.ts');
  web = await import('../src/core/webserver.ts');
  customerPw = (await import('../src/core/demo.ts')).DEMO_CUSTOMER_PASSWORD;
});
after(async () => {
  await t.close();
});

async function addDomain(client: ReturnType<TestContext['as']>, accountId: number, body: Record<string, unknown>) {
  const res = await client.post(`${base(accountId)}/domains`, body);
  assert.equal(res.status, 201, res.raw);
  return res.body;
}

describe('domains: create / list', () => {
  it('lists the primary domain with a summary (limits, php versions)', async () => {
    const res = await t.as('customer').get(`${base(t.ids.account)}/domains`);
    assert.equal(res.status, 200);
    assert.ok(res.body.items.some((d: any) => d.type === 'primary' && d.name === 'krevia-demo.id'));
    assert.equal(res.body.summary.limits.addon, 5);
    assert.ok(Array.isArray(res.body.summary.php_versions) && res.body.summary.php_versions.length > 0);
    assert.equal(typeof res.body.total, 'number');
  });

  it('customer adds an addon domain, nginx config + DNS zone are produced', async () => {
    const d = await addDomain(t.as('customer'), t.ids.account, { type: 'addon', name: 'WarungKopi.id' });
    assert.equal(d.name, 'warungkopi.id');
    assert.equal(d.type, 'addon');
    assert.equal(d.document_root, 'warungkopi.id');
    assert.equal(d.state, 'active');
    const text = await conf('warungkopi.id');
    assert.match(text, /server_name warungkopi\.id www\.warungkopi\.id;/);
    assert.ok(await sys.exists('/home/kreviademo/warungkopi.id/index.html'));
    const cmds = db.all<{ command: string; args: string }>('SELECT command, args FROM system_commands');
    assert.ok(cmds.some((c) => c.command === 'nginx' && c.args.includes('-t')));
    assert.ok(db.get('SELECT id FROM dns_zones WHERE name = ?', 'warungkopi.id'));
    const a = db.get<any>(`SELECT * FROM audit_log WHERE action = 'domains.create' AND target = 'warungkopi.id'`);
    assert.ok(a && a.account_id === t.ids.account);
  });

  it('suggests a document root', async () => {
    const res = await t.as('customer').get(`${base(t.ids.account)}/domains/suggest?type=addon&name=tokobaru.id`);
    assert.equal(res.status, 200);
    assert.equal(res.body.document_root, 'tokobaru.id');
  });

  it('creates a subdomain from label + parent and a custom document root', async () => {
    const primary = (await t.as('customer').get(`${base(t.ids.account)}/domains?type=primary`)).body.items[0];
    const d = await addDomain(t.as('customer'), t.ids.account, { type: 'subdomain', label: 'Promo', parent_id: primary.id, document_root: 'public_html/promo' });
    assert.equal(d.name, 'promo.krevia-demo.id');
    assert.equal(d.document_root, 'public_html/promo');
    assert.equal(d.parent_name, 'krevia-demo.id');
  });

  it('rejects reserved subdomain names and invalid input', async () => {
    const primary = (await t.as('customer').get(`${base(t.ids.account)}/domains?type=primary`)).body.items[0];
    const c = t.as('customer');
    assert.equal((await c.post(`${base(t.ids.account)}/domains`, { type: 'subdomain', label: 'www', parent_id: primary.id })).status, 400);
    assert.equal((await c.post(`${base(t.ids.account)}/domains`, { type: 'subdomain', label: 'bad label', parent_id: primary.id })).status, 400);
    assert.equal((await c.post(`${base(t.ids.account)}/domains`, { type: 'subdomain', label: 'ok' })).status, 400);
    assert.equal((await c.post(`${base(t.ids.account)}/domains`, { type: 'addon', name: 'bukan domain' })).status, 400);
    assert.equal((await c.post(`${base(t.ids.account)}/domains`, { type: 'addon' })).status, 400);
    assert.equal((await c.post(`${base(t.ids.account)}/domains`, { type: 'nope', name: 'a.id' })).status, 400);
    const r = await c.post(`${base(t.ids.account)}/domains`, { type: 'addon', name: 'x.id', document_root: '../etc' });
    assert.equal(r.status, 400);
    const r2 = await c.post(`${base(t.ids.account)}/domains`, { type: 'addon', name: 'x2.id', document_root: 'mail/x' });
    assert.equal(r2.status, 400);
    const r3 = await c.post(`${base(t.ids.account)}/domains`, { type: 'addon', name: 'x3.id', document_root: 'a b' });
    assert.equal(r3.status, 400);
  });

  it('creates an alias that is served by the parent site', async () => {
    const parent = db.get<any>(`SELECT id FROM domains WHERE name = 'warungkopi.id'`);
    const d = await addDomain(t.as('customer'), t.ids.account, { type: 'alias', name: 'warungkopi.net', parent_id: parent.id });
    assert.equal(d.type, 'alias');
    assert.equal(d.document_root, 'warungkopi.id');
    assert.match(await conf('warungkopi.id'), /warungkopi\.net/);
    const bad = await t.as('customer').post(`${base(t.ids.account)}/domains`, { type: 'alias', name: 'warungkopi.org', parent_id: parent.id, document_root: 'foo' });
    assert.equal(bad.status, 400);
  });

  it('rejects duplicates with 409', async () => {
    const res = await t.as('customer').post(`${base(t.ids.account)}/domains`, { type: 'addon', name: 'warungkopi.id' });
    assert.equal(res.status, 409);
  });

  it('searches, filters and paginates', async () => {
    const res = await t.as('customer').get(`${base(t.ids.account)}/domains?search=warungkopi&perPage=1&page=1`);
    assert.equal(res.status, 200);
    assert.equal(res.body.items.length, 1);
    assert.ok(res.body.total >= 2);
    assert.ok(res.body.pages >= 2);
    const aliases = await t.as('customer').get(`${base(t.ids.account)}/domains?type=alias`);
    assert.ok(aliases.body.items.every((d: any) => d.type === 'alias'));
    const sorted = await t.as('customer').get(`${base(t.ids.account)}/domains?sort=name&order=desc`);
    const names = sorted.body.items.map((d: any) => d.name);
    assert.deepEqual(names, [...names].sort().reverse());
  });

  it('shows domain details with children', async () => {
    const parent = db.get<any>(`SELECT id FROM domains WHERE name = 'warungkopi.id'`);
    const res = await t.as('customer').get(`${base(t.ids.account)}/domains/${parent.id}`);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.aliases, ['warungkopi.net']);
    assert.equal(res.body.nginx_conf, undefined, 'customers do not see server paths');
    const staff = await t.as('superAdmin').get(`${base(t.ids.account)}/domains/${parent.id}`);
    assert.ok(staff.body.nginx_conf.endsWith('warungkopi.id.conf'));
  });
});

describe('domains: package limits', () => {
  it('enforces max_domains and max_aliases (Starter package)', async () => {
    const c = t.as('customer');
    await addDomain(c, t.ids.accountGamma, { type: 'addon', name: 'gamma-satu.id' });
    const over = await c.post(`${base(t.ids.accountGamma)}/domains`, { type: 'addon', name: 'gamma-dua.id' });
    assert.equal(over.status, 403);
    assert.equal(over.body.error.code, 'limit_reached');
    const primary = (await c.get(`${base(t.ids.accountGamma)}/domains?type=primary`)).body.items[0];
    await addDomain(c, t.ids.accountGamma, { type: 'alias', name: 'gamma-a1.id', parent_id: primary.id });
    await addDomain(c, t.ids.accountGamma, { type: 'alias', name: 'gamma-a2.id', parent_id: primary.id });
    const overAlias = await c.post(`${base(t.ids.accountGamma)}/domains`, { type: 'alias', name: 'gamma-a3.id', parent_id: primary.id });
    assert.equal(overAlias.status, 403);
  });

  it('super admin may exceed limits', async () => {
    const res = await t.as('superAdmin').post(`${base(t.ids.accountGamma)}/domains`, { type: 'addon', name: 'gamma-staff.id' });
    assert.equal(res.status, 201);
  });

  it('respects disabled package features', async () => {
    const pkg = db.get<any>('SELECT package_id FROM accounts WHERE id = ?', t.ids.accountGamma).package_id;
    db.run('UPDATE packages SET disabled_features = ? WHERE id = ?', JSON.stringify(['aliases']), pkg);
    try {
      const primary = (await t.as('customer').get(`${base(t.ids.accountGamma)}/domains?type=primary`)).body.items[0];
      const res = await t.as('customer').post(`${base(t.ids.accountGamma)}/domains`, { type: 'alias', name: 'gamma-feature.id', parent_id: primary.id });
      assert.equal(res.status, 403);
      assert.equal((await t.as('customer').get(`${base(t.ids.accountGamma)}/domains`)).status, 200);
    } finally {
      db.run('UPDATE packages SET disabled_features = ? WHERE id = ?', '[]', pkg);
    }
  });
});

describe('domains: security blocklist', () => {
  it('blocks built-in bank names, subdomains of blocked domains and keywords', async () => {
    const c = t.as('customer');
    for (const name of ['bca.co.id', 'promo.bca.co.id', 'klikbca-login.com', 'pemerintah.go.id']) {
      const res = await c.post(`${base(t.ids.account)}/domains`, { type: 'addon', name });
      assert.equal(res.status, 403, name);
      assert.equal(res.body.error.code, 'domain_blocked');
    }
  });

  it('blocks the server hostname and special-use suffixes', async () => {
    const hostname = (await import('../src/core/settings.ts')).getSetting<any>('server').hostname;
    const res = await t.as('customer').post(`${base(t.ids.account)}/domains`, { type: 'addon', name: hostname });
    assert.equal(res.status, 403);
    assert.equal((await t.as('customer').post(`${base(t.ids.account)}/domains`, { type: 'addon', name: 'rumah.internal' })).status, 403);
  });

  it('resellers cannot override but super admin can', async () => {
    const res = await t.as('admin').post(`${base(t.ids.accountBeta)}/domains`, { type: 'addon', name: 'bri.co.id', override_blocklist: true });
    assert.equal(res.status, 403);
    const ok = await t.as('superAdmin').post(`${base(t.ids.accountZeta)}/domains`, { type: 'addon', name: 'bri.co.id', override_blocklist: true });
    assert.equal(ok.status, 201, ok.raw);
  });

  it('refuses addons that live under a domain of another account', async () => {
    const res = await t.as('customer2').post(`${base(t.ids.accountBeta)}/domains`, { type: 'addon', name: 'blog.warungkopi.id' });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'domain_foreign_parent');
  });

  it('super admin manages the blocklist', async () => {
    const su = t.as('superAdmin');
    const list = await su.get('/api/admin/domains/blocklist?search=bca');
    assert.equal(list.status, 200);
    assert.ok(list.body.items.some((r: any) => r.pattern === 'bca.co.id' && r.builtin === true));
    assert.ok(list.body.reserved.domain.length >= 1);

    const created = await su.post('/api/admin/domains/blocklist', { pattern: 'https://www.BankContoh.co.id/', kind: 'domain', reason: 'Bank contoh' });
    assert.equal(created.status, 201);
    assert.equal(created.body.pattern, 'bankcontoh.co.id');
    assert.equal((await su.post('/api/admin/domains/blocklist', { pattern: 'bankcontoh.co.id', kind: 'domain' })).status, 409);
    assert.equal((await su.post('/api/admin/domains/blocklist', { pattern: 'bukan domain', kind: 'domain' })).status, 400);
    assert.equal((await su.post('/api/admin/domains/blocklist', { pattern: 'x', kind: 'keyword' })).status, 400);

    const check = await su.post('/api/admin/domains/blocklist/check', { name: 'login.bankcontoh.co.id' });
    assert.equal(check.body.blocked, true);
    assert.equal((await su.post('/api/admin/domains/blocklist/check', { name: 'tokobagus.id' })).body.blocked, false);

    assert.equal((await t.as('customer').post(`${base(t.ids.account)}/domains`, { type: 'addon', name: 'bankcontoh.co.id' })).status, 403);
    assert.equal((await su.delete(`/api/admin/domains/blocklist/${created.body.id}`)).status, 200);
    assert.equal((await su.delete(`/api/admin/domains/blocklist/${created.body.id}`)).status, 404);
    const again = await t.as('customer').post(`${base(t.ids.account)}/domains`, { type: 'addon', name: 'bankcontoh.co.id' });
    assert.equal(again.status, 201);
  });

  it('blocklist is super admin only', async () => {
    assert.equal((await t.as('admin').get('/api/admin/domains/blocklist')).status, 403);
    assert.equal((await t.as('customer').get('/api/admin/domains/blocklist')).status, 403);
    assert.equal((await t.as('admin').post('/api/admin/domains/blocklist', { pattern: 'abc.id' })).status, 403);
    assert.equal((await t.anonymous.get('/api/admin/domains/blocklist')).status, 401);
  });
});

describe('domains: update (docroot, PHP, HTTPS, www)', () => {
  it('changes PHP version and document root', async () => {
    const d = db.get<any>(`SELECT id FROM domains WHERE name = 'warungkopi.id'`);
    const res = await t.as('customer').patch(`${base(t.ids.account)}/domains/${d.id}`, { php_version: '8.3', document_root: 'sites/warungkopi' });
    assert.equal(res.status, 200, res.raw);
    assert.equal(res.body.php_version, '8.3');
    assert.equal(res.body.document_root, 'sites/warungkopi');
    assert.match(await conf('warungkopi.id'), /root \/home\/kreviademo\/sites\/warungkopi;/);
    assert.ok(await sys.exists('/home/kreviademo/sites/warungkopi'));
  });

  it('rejects unavailable PHP versions, unsafe roots and empty patches', async () => {
    const d = db.get<any>(`SELECT id FROM domains WHERE name = 'warungkopi.id'`);
    const c = t.as('customer');
    assert.equal((await c.patch(`${base(t.ids.account)}/domains/${d.id}`, { php_version: '5.6' })).status, 400);
    assert.equal((await c.patch(`${base(t.ids.account)}/domains/${d.id}`, { document_root: '.ssh' })).status, 400);
    assert.equal((await c.patch(`${base(t.ids.account)}/domains/${d.id}`, { document_root: 'a;b' })).status, 400);
    assert.equal((await c.patch(`${base(t.ids.account)}/domains/${d.id}`, {})).status, 400);
    assert.equal((await c.patch(`${base(t.ids.account)}/domains/${d.id}`, { www_mode: 'weird' })).status, 400);
    // failed update left the previous values intact
    assert.equal(db.get<any>('SELECT document_root FROM domains WHERE id = ?', d.id).document_root, 'sites/warungkopi');
  });

  it('www mode renders a canonical redirect; subdomains and aliases refuse it', async () => {
    const d = db.get<any>(`SELECT id FROM domains WHERE name = 'warungkopi.id'`);
    const res = await t.as('customer').patch(`${base(t.ids.account)}/domains/${d.id}`, { www_mode: 'www' });
    assert.equal(res.status, 200);
    assert.equal(res.body.www_mode, 'www');
    assert.match(await conf('warungkopi.id'), /return 301 \$scheme:\/\/www\.warungkopi\.id\$request_uri/);
    const sub = db.get<any>(`SELECT id FROM domains WHERE name = 'promo.krevia-demo.id'`);
    assert.equal((await t.as('customer').patch(`${base(t.ids.account)}/domains/${sub.id}`, { www_mode: 'www' })).status, 400);
    const alias = db.get<any>(`SELECT id FROM domains WHERE name = 'warungkopi.net'`);
    assert.equal((await t.as('customer').patch(`${base(t.ids.account)}/domains/${alias.id}`, { force_https: true })).status, 400);
  });

  it('force HTTPS warns without a certificate and redirects once SSL exists', async () => {
    const d = db.get<any>(`SELECT id FROM domains WHERE name = 'warungkopi.id'`);
    const first = await t.as('customer').patch(`${base(t.ids.account)}/domains/${d.id}`, { force_https: true });
    assert.equal(first.status, 200);
    assert.equal(first.body.force_https, true);
    assert.ok(first.body.warnings.length >= 1, 'warns that SSL is missing');
    assert.doesNotMatch(await conf('warungkopi.id'), /return 301 https:\/\/\$host/);

    web.registerSslProvider((dom) => (dom.name === 'warungkopi.id' ? { cert: '/etc/ssl/krevia/warungkopi.crt', key: '/etc/ssl/krevia/warungkopi.key' } : null));
    db.update('domains', d.id, { ssl_enabled: 1 });
    const second = await t.as('customer').patch(`${base(t.ids.account)}/domains/${d.id}`, { force_https: true });
    assert.equal(second.body.warnings.length, 0);
    const text = await conf('warungkopi.id');
    assert.match(text, /location \/ \{ return 301 https:\/\/\$host\$request_uri; \}/);
    assert.match(text, /listen 443 ssl;/);
  });
});

describe('domains: maintenance mode', () => {
  let siteId: number;
  before(() => {
    siteId = db.get<any>(`SELECT id FROM domains WHERE name = 'promo.krevia-demo.id'`).id;
  });

  it('defaults to off with a ready-made preview', async () => {
    const res = await t.as('customer').get(`${base(t.ids.account)}/domains/${siteId}/maintenance`);
    assert.equal(res.status, 200);
    assert.equal(res.body.enabled, false);
    assert.match(res.body.preview_html, /Sedang dalam pemeliharaan/);
    assert.ok(res.body.client_ip);
  });

  it('turning it on renders geo allowlist + 503 page; turning it off removes everything', async () => {
    const c = t.as('customer');
    const res = await c.put(`${base(t.ids.account)}/domains/${siteId}/maintenance`, {
      enabled: true,
      title: 'Toko sedang tutup',
      message: 'Diskon 50% "besar" $100 \\ <b>segera</b>\nTerima kasih',
      allow_ips: ['203.0.113.7', '10.1.2.3/8'],
      retry_after_minutes: 30,
    });
    assert.equal(res.status, 200, res.raw);
    assert.equal(res.body.enabled, true);
    assert.deepEqual(res.body.allow_ips, ['203.0.113.7', '10.0.0.0/8']);
    assert.equal(res.body.started_by, 'demo');

    const text = await conf('promo.krevia-demo.id');
    assert.match(text, new RegExp(`geo \\$kp_mt_${siteId} \\{`));
    assert.match(text, /203\.0\.113\.7 0;/);
    assert.match(text, /10\.0\.0\.0\/8 0;/);
    assert.match(text, /error_page 503 @kp_maint_\d+;/);
    assert.match(text, /add_header Retry-After 1800 always;/);
    assert.ok(text.includes('if ($uri ~ "^/\\.well-known/acme-challenge/")'), 'ACME exemption uses an escaped dot');
    const returnLine = text.split('\n').find((l) => l.includes('return 503 "<!doctype'))!;
    assert.ok(returnLine, 'inline maintenance page');
    // user text must not be able to break out of the nginx string
    const inner = returnLine.slice(returnLine.indexOf('"') + 1, returnLine.lastIndexOf('"'));
    assert.doesNotMatch(inner, /["$\\]/);
    assert.match(inner, /&lt;b&gt;segera&lt;\/b&gt;/);
    assert.match(inner, /Toko sedang tutup/);

    const list = await c.get(`${base(t.ids.account)}/domains?status=maintenance`);
    assert.deepEqual(list.body.items.map((d: any) => d.name), ['promo.krevia-demo.id']);
    assert.equal(list.body.items[0].state, 'maintenance');

    const off = await c.put(`${base(t.ids.account)}/domains/${siteId}/maintenance`, { enabled: false });
    assert.equal(off.body.enabled, false);
    assert.equal(off.body.started_at, null);
    assert.equal(off.body.title, 'Toko sedang tutup', 'text is remembered for next time');
    assert.doesNotMatch(await conf('promo.krevia-demo.id'), /kp_maint|kp_mt_/);
    assert.ok(db.get(`SELECT id FROM audit_log WHERE action = 'domains.maintenance_on' AND target = 'promo.krevia-demo.id'`));
    assert.ok(db.get(`SELECT id FROM audit_log WHERE action = 'domains.maintenance_off' AND target = 'promo.krevia-demo.id'`));
  });

  it('control characters and lone CRs cannot split the nginx line', async () => {
    const c = t.as('customer');
    const res = await c.put(`${base(t.ids.account)}/domains/${siteId}/maintenance`, { enabled: true, title: 'A\rB', message: 'x\r}\n; return 200 "pwn";\u0007' });
    assert.equal(res.status, 200, res.raw);
    const text = await conf('promo.krevia-demo.id');
    const returnLine = text.split('\n').find((l) => l.includes('return 503 "<!doctype'))!;
    assert.ok(returnLine.trimEnd().endsWith('</html>";'), 'page stays on a single line');
    assert.doesNotMatch(returnLine, /[\r\u0007]/);
    assert.doesNotMatch(text, /return 200 "pwn"/);
    await c.put(`${base(t.ids.account)}/domains/${siteId}/maintenance`, { enabled: false, title: null, message: null });
  });

  it('validates input and refuses aliases', async () => {
    const c = t.as('customer');
    assert.equal((await c.put(`${base(t.ids.account)}/domains/${siteId}/maintenance`, { enabled: true, allow_ips: ['not-an-ip'] })).status, 400);
    assert.equal((await c.put(`${base(t.ids.account)}/domains/${siteId}/maintenance`, { enabled: true, retry_after_minutes: 0 })).status, 400);
    assert.equal((await c.put(`${base(t.ids.account)}/domains/${siteId}/maintenance`, { enabled: 'yes' })).status, 400);
    const alias = db.get<any>(`SELECT id FROM domains WHERE name = 'warungkopi.net'`);
    assert.equal((await c.put(`${base(t.ids.account)}/domains/${alias.id}/maintenance`, { enabled: true })).status, 400);
  });

  it('bulk switch applies to all sites of the account but not aliases', async () => {
    const c = t.as('customer');
    const on = await c.put(`${base(t.ids.account)}/domains/maintenance`, { enabled: true, all: true, message: 'Migrasi server' });
    assert.equal(on.status, 200, on.raw);
    assert.ok(on.body.results.length >= 3 && on.body.results.every((r: any) => r.ok));
    assert.match(await conf('krevia-demo.id'), /kp_maint_/);
    assert.match(await conf('warungkopi.id'), /kp_maint_/);
    const off = await c.put(`${base(t.ids.account)}/domains/maintenance`, { enabled: false, all: true });
    assert.ok(off.body.results.every((r: any) => r.ok));
    assert.doesNotMatch(await conf('krevia-demo.id'), /kp_maint_/);
    assert.equal((await c.put(`${base(t.ids.account)}/domains/maintenance`, { enabled: true })).status, 400);
  });

  it('suspended accounts always show the suspension page, never maintenance directives', async () => {
    const spend = db.get<any>(`SELECT * FROM domains WHERE account_id = ? AND type = 'primary'`, t.ids.accountEpsilon);
    const settings = { maintenance: { enabled: true, allow_ips: [], retry_after_minutes: 60 } };
    db.update('domains', spend.id, { settings });
    await web.rebuildSite(spend.id);
    const text = await conf(spend.name);
    assert.doesNotMatch(text, /kp_maint_/);
    assert.match(text, /return 503/);
    db.update('domains', spend.id, { settings: {} });
    await web.rebuildSite(spend.id);
  });
});

describe('domains: redirects', () => {
  const R = () => `${base(t.ids.account)}/redirects`;
  let primaryId: number;
  let siteId: number;
  before(() => {
    primaryId = db.get<any>(`SELECT id FROM domains WHERE name = 'krevia-demo.id'`).id;
    siteId = db.get<any>(`SELECT id FROM domains WHERE name = 'warungkopi.id'`).id;
  });

  it('creates an exact-path redirect and renders it in nginx', async () => {
    const res = await t.as('customer').post(R(), { domain_id: primaryId, source_path: 'lama/', destination: 'https://krevia-demo.id/baru', status_code: 301 });
    assert.equal(res.status, 201, res.raw);
    assert.equal(res.body.source_path, '/lama');
    assert.equal(res.body.wildcard, false);
    assert.equal(res.body.enabled, true);
    assert.equal(res.body.domain_name, 'krevia-demo.id');
    const text = await conf('krevia-demo.id');
    assert.match(text, /set \$kp_u "\$host\$request_uri";/);
    assert.ok(text.includes('if ($kp_u ~ "^(?:www\\.)?krevia-demo\\.id/lama/?(?:\\?.*)?$") { return 301 "https://krevia-demo.id/baru"; }'));
    assert.ok(db.get(`SELECT id FROM audit_log WHERE action = 'domains.redirect_create'`));
  });

  it('wildcard redirect keeps the path and is ordered after more specific rules', async () => {
    const c = t.as('customer');
    const wild = await c.post(R(), { domain_id: siteId, source_path: '/', wildcard: true, destination: 'https://warungkopi.co.id/', status_code: 302, www_handling: 'only_www' });
    assert.equal(wild.status, 201, wild.raw);
    const specific = await c.post(R(), { domain_id: siteId, source_path: '/menu', destination: 'https://warungkopi.co.id/daftar-menu', status_code: 308 });
    assert.equal(specific.status, 201);
    const text = await conf('warungkopi.id');
    assert.ok(text.includes('return 302 "https://warungkopi.co.id$1"'));
    assert.ok(text.includes('www\\.warungkopi\\.id(?!/\\.well-known/acme-challenge/)(/.*)$'));
    assert.ok(text.indexOf('/menu') < text.indexOf('$1'), 'specific rule first');
  });

  it('tests URLs against the rules', async () => {
    const c = t.as('customer');
    const hit = await c.post(`${R()}/test`, { url: 'https://www.warungkopi.id/foto/a.jpg?x=1' });
    assert.equal(hit.status, 200);
    assert.equal(hit.body.matched, true);
    assert.equal(hit.body.status_code, 302);
    assert.equal(hit.body.location, 'https://warungkopi.co.id/foto/a.jpg?x=1');
    const exact = await c.post(`${R()}/test`, { url: 'http://krevia-demo.id/lama' });
    assert.equal(exact.body.location, 'https://krevia-demo.id/baru');
    assert.equal((await c.post(`${R()}/test`, { url: 'http://krevia-demo.id/lain' })).body.matched, false);
    assert.equal((await c.post(`${R()}/test`, { url: 'http://warungkopi.id/lama2' })).body.matched, false, 'only_www rule does not match the bare domain');
    assert.equal((await c.post(`${R()}/test`, { url: 'http://google.com/' })).status, 400);
  });

  it('validates source, destination, loops and duplicates', async () => {
    const c = t.as('customer');
    const post = (b: Record<string, unknown>) => c.post(R(), { domain_id: primaryId, ...b });
    assert.equal((await post({ source_path: '/a b', destination: 'https://x.id' })).status, 400);
    assert.equal((await post({ source_path: '/a?x=1', destination: 'https://x.id' })).status, 400);
    assert.equal((await post({ source_path: '/x', destination: 'javascript:alert(1)' })).status, 400);
    assert.equal((await post({ source_path: '/x', destination: 'ftp://x.id/a' })).status, 400);
    assert.equal((await post({ source_path: '/x', destination: 'https://x.id/a"; return 200 "pwn' })).status, 400);
    assert.equal((await post({ source_path: '/x', destination: 'https://x.id/$request_uri' })).status, 400);
    assert.equal((await post({ source_path: '/x', destination: 'https://u:p@x.id/' })).status, 400);
    assert.equal((await post({ source_path: '/x', destination: 'https://x.id/?a=1', wildcard: true })).status, 400);
    assert.equal((await post({ source_path: '/x', destination: 'https://x.id', status_code: 303 })).status, 400);
    assert.equal((await post({ source_path: '/x', destination: '' })).status, 400);
    assert.equal((await post({ source_path: '/loop', destination: '/loop' })).status, 400);
    assert.equal((await post({ source_path: '/', wildcard: true, destination: 'https://krevia-demo.id/halaman' })).status, 400);
    assert.equal((await post({ source_path: '/lama', destination: 'https://lain.id' })).status, 409);
    assert.equal((await c.post(R(), { domain_id: 999999, destination: 'https://x.id' })).status, 404);
    assert.equal((await c.post(R(), { destination: 'https://x.id' })).status, 400);
  });

  it('relative destinations resolve against the visited host', async () => {
    const res = await t.as('customer').post(R(), { domain_id: primaryId, source_path: '/kontak-kami', destination: '/hubungi-kami' });
    assert.equal(res.status, 201);
    assert.ok((await conf('krevia-demo.id')).includes('return 301 "$scheme://$host/hubungi-kami"'));
  });

  it('lists with search, filters and pagination', async () => {
    const c = t.as('customer');
    const all = await c.get(`${R()}?perPage=2`);
    assert.equal(all.status, 200);
    assert.equal(all.body.items.length, 2);
    assert.ok(all.body.total >= 4 && all.body.pages >= 2);
    const q = await c.get(`${R()}?search=menu`);
    assert.equal(q.body.total, 1);
    assert.equal(q.body.items[0].destination, 'https://warungkopi.co.id/daftar-menu');
    const byDomain = await c.get(`${R()}?domain_id=${primaryId}`);
    assert.ok(byDomain.body.items.every((r: any) => r.domain_id === primaryId));
  });

  it('updates, disables and deletes redirects (nginx follows)', async () => {
    const c = t.as('customer');
    const r = (await c.get(`${R()}?search=lama`)).body.items[0];
    const upd = await c.patch(`${R()}/${r.id}`, { destination: 'https://krevia-demo.id/terbaru', status_code: 307 });
    assert.equal(upd.status, 200, upd.raw);
    assert.equal(upd.body.status_code, 307);
    assert.ok((await conf('krevia-demo.id')).includes('return 307 "https://krevia-demo.id/terbaru"'));
    const off = await c.patch(`${R()}/${r.id}`, { enabled: false });
    assert.equal(off.body.enabled, false);
    assert.equal(off.body.status_code, 307, 'omitted fields keep their value');
    assert.doesNotMatch(await conf('krevia-demo.id'), /terbaru/);
    assert.equal((await c.delete(`${R()}/${r.id}`)).status, 200);
    assert.equal((await c.get(`${R()}/${r.id}`)).status, 404);
    assert.equal((await c.delete(`${R()}/${r.id}`)).status, 404);
  });

  it('bulk actions', async () => {
    const c = t.as('customer');
    const items = (await c.get(`${R()}?domain_id=${siteId}`)).body.items;
    const ids = items.map((i: any) => i.id);
    const off = await c.post(`${R()}/bulk`, { action: 'disable', ids });
    assert.equal(off.body.affected, ids.length);
    assert.doesNotMatch(await conf('warungkopi.id'), /\$kp_u/);
    await c.post(`${R()}/bulk`, { action: 'enable', ids });
    assert.match(await conf('warungkopi.id'), /\$kp_u/);
    assert.equal((await c.post(`${R()}/bulk`, { action: 'explode', ids })).status, 400);
    assert.equal((await c.post(`${R()}/bulk`, { action: 'delete', ids: [987654] })).status, 404);
  });

  it('aliases redirect on their own host inside the parent site', async () => {
    const alias = db.get<any>(`SELECT id FROM domains WHERE name = 'warungkopi.net'`);
    const res = await t.as('customer').post(R(), { domain_id: alias.id, source_path: '/', wildcard: true, destination: 'https://warungkopi.id' });
    assert.equal(res.status, 201, res.raw);
    assert.match(await conf('warungkopi.id'), /\^\(\?:www\\\.\)\?warungkopi\\\.net/);
  });

  it('removing a domain removes its redirects and re-renders the parent', async () => {
    const alias = db.get<any>(`SELECT id FROM domains WHERE name = 'warungkopi.net'`);
    const del = await t.as('customer').delete(`${base(t.ids.account)}/domains/${alias.id}`);
    assert.equal(del.status, 200);
    assert.equal(db.scalar('SELECT COUNT(*) FROM domain_redirects WHERE domain_id = ?', alias.id), 0);
    assert.doesNotMatch(await conf('warungkopi.id'), /warungkopi\\\.net|warungkopi\.net/);
  });

  it('is gated by the redirects feature and by suspension', async () => {
    const pkg = db.get<any>('SELECT package_id FROM accounts WHERE id = ?', t.ids.account).package_id;
    db.run('UPDATE packages SET disabled_features = ? WHERE id = ?', JSON.stringify(['redirects']), pkg);
    try {
      assert.equal((await t.as('customer').get(R())).status, 403);
      assert.equal((await t.as('superAdmin').get(R())).status, 200, 'staff bypass package features');
    } finally {
      db.run('UPDATE packages SET disabled_features = ? WHERE id = ?', '[]', pkg);
    }
  });
});

describe('domains: served check + staff config preview', () => {
  it('simulates a probe for an active site', async () => {
    const d = db.get<any>(`SELECT id FROM domains WHERE name = 'krevia-demo.id'`);
    const res = await t.as('customer').post(`${base(t.ids.account)}/domains/${d.id}/check`, {});
    assert.equal(res.status, 200);
    assert.equal(res.body.simulated, true);
    assert.equal(res.body.served, true);
    assert.equal(res.body.dns.points_here, true);
    assert.equal(res.body.http.status, 200);
  });

  it('reports redirects, maintenance and force-https-without-ssl', async () => {
    const c = t.as('customer');
    const p = db.get<any>(`SELECT id FROM domains WHERE name = 'promo.krevia-demo.id'`);
    await c.patch(`${base(t.ids.account)}/domains/${p.id}`, { force_https: true });
    const noSsl = await c.post(`${base(t.ids.account)}/domains/${p.id}/check`, {});
    assert.ok(noSsl.body.issues.some((i: any) => i.code === 'https_without_ssl'));
    await c.put(`${base(t.ids.account)}/domains/${p.id}/maintenance`, { enabled: true });
    const m = await c.post(`${base(t.ids.account)}/domains/${p.id}/check`, {});
    assert.equal(m.body.state, 'maintenance');
    assert.equal(m.body.http.status, 503);
    assert.equal(m.body.served, false);
    await c.put(`${base(t.ids.account)}/domains/${p.id}/maintenance`, { enabled: false });
    const wk = db.get<any>(`SELECT id FROM domains WHERE name = 'warungkopi.id'`);
    const r = await c.post(`${base(t.ids.account)}/domains/${wk.id}/check`, {});
    assert.equal(r.body.state, 'redirect', 'https site with force-https answers 301/302');
  });

  it('only staff can preview the generated nginx config', async () => {
    const d = db.get<any>(`SELECT id FROM domains WHERE name = 'warungkopi.id'`);
    assert.equal((await t.as('customer').get(`${base(t.ids.account)}/domains/${d.id}/nginx`)).status, 403);
    const res = await t.as('superAdmin').get(`${base(t.ids.account)}/domains/${d.id}/nginx`);
    assert.equal(res.status, 200);
    assert.match(res.body.config, /server_name warungkopi\.id/);
    assert.ok(res.body.path.endsWith('warungkopi.id.conf'));
  });
});

describe('domains: delete', () => {
  it('refuses to delete the primary domain', async () => {
    const d = db.get<any>(`SELECT id FROM domains WHERE name = 'krevia-demo.id'`);
    assert.equal((await t.as('customer').delete(`${base(t.ids.account)}/domains/${d.id}`)).status, 400);
  });

  it('keeps files by default, removes them on request', async () => {
    const c = t.as('customer');
    const a = await addDomain(c, t.ids.account, { type: 'addon', name: 'hapus-aku.id' });
    assert.ok(await sys.exists('/home/kreviademo/hapus-aku.id'));
    const keep = await c.delete(`${base(t.ids.account)}/domains/${a.id}`);
    assert.equal(keep.status, 200);
    assert.deepEqual(keep.body.removed, ['hapus-aku.id']);
    assert.ok(await sys.exists('/home/kreviademo/hapus-aku.id'), 'files kept');
    assert.equal(await sys.exists(web.siteConfPath('hapus-aku.id')), false);
    assert.equal(db.get('SELECT id FROM dns_zones WHERE name = ?', 'hapus-aku.id'), undefined);

    const b = await addDomain(c, t.ids.account, { type: 'addon', name: 'hapus-semua.id' });
    const child = await addDomain(c, t.ids.account, { type: 'subdomain', label: 'toko', parent_id: b.id });
    const del = await c.delete(`${base(t.ids.account)}/domains/${b.id}?delete_files=1`);
    assert.equal(del.status, 200, del.raw);
    assert.deepEqual(del.body.removed.sort(), [child.name, 'hapus-semua.id'].sort());
    assert.equal(await sys.exists('/home/kreviademo/hapus-semua.id'), false);
    assert.equal(db.get('SELECT id FROM domains WHERE name = ?', child.name), undefined);
    assert.ok(db.get(`SELECT id FROM audit_log WHERE action = 'domains.delete' AND target = 'hapus-semua.id'`));
  });

  it('refuses to delete files that another domain still uses', async () => {
    const c = t.as('customer');
    const a = await addDomain(c, t.ids.account, { type: 'addon', name: 'berbagi-satu.id', document_root: 'bersama' });
    await addDomain(c, t.ids.account, { type: 'addon', name: 'berbagi-dua.id', document_root: 'bersama' });
    const res = await c.delete(`${base(t.ids.account)}/domains/${a.id}`, { delete_files: true });
    assert.equal(res.status, 409);
    assert.ok(await sys.exists('/home/kreviademo/bersama'));
    assert.equal((await c.delete(`${base(t.ids.account)}/domains/${a.id}`)).status, 200);
  });
});

describe('domains: authorization', () => {
  it('customers cannot touch accounts they do not own (404)', async () => {
    const c = t.as('customer');
    assert.equal((await c.get(`${base(t.ids.accountBeta)}/domains`)).status, 404);
    assert.equal((await c.post(`${base(t.ids.accountBeta)}/domains`, { type: 'addon', name: 'curang.id' })).status, 404);
    assert.equal((await c.get(`${base(t.ids.accountBeta)}/redirects`)).status, 404);
    assert.equal((await c.put(`${base(t.ids.accountBeta)}/domains/maintenance`, { enabled: true, all: true })).status, 404);
  });

  it('a domain id of another account is 404 even through your own account path', async () => {
    const foreign = db.get<any>(`SELECT id FROM domains WHERE account_id = ? AND type = 'primary'`, t.ids.accountBeta);
    const c = t.as('customer');
    assert.equal((await c.get(`${base(t.ids.account)}/domains/${foreign.id}`)).status, 404);
    assert.equal((await c.patch(`${base(t.ids.account)}/domains/${foreign.id}`, { force_https: true })).status, 404);
    assert.equal((await c.delete(`${base(t.ids.account)}/domains/${foreign.id}`)).status, 404);
    assert.equal((await c.put(`${base(t.ids.account)}/domains/${foreign.id}/maintenance`, { enabled: true })).status, 404);
    assert.equal((await c.post(`${base(t.ids.account)}/redirects`, { domain_id: foreign.id, destination: 'https://x.id' })).status, 404);
    assert.equal((await c.post(`${base(t.ids.account)}/domains/${foreign.id}/check`, {})).status, 404);
  });

  it('redirects of another account are invisible', async () => {
    const own = db.get<any>(`SELECT id FROM domains WHERE account_id = ? AND type = 'primary'`, t.ids.accountBeta);
    const created = await t.as('customer2').post(`${base(t.ids.accountBeta)}/redirects`, { domain_id: own.id, source_path: '/x', destination: 'https://beta.id/y' });
    assert.equal(created.status, 201, created.raw);
    assert.equal((await t.as('customer').get(`${base(t.ids.account)}/redirects/${created.body.id}`)).status, 404);
    assert.equal((await t.as('customer').delete(`${base(t.ids.account)}/redirects/${created.body.id}`)).status, 404);
  });

  it('resellers only see their own customers', async () => {
    assert.equal((await t.as('admin').get(`${base(t.ids.accountBeta)}/domains`)).status, 200);
    assert.equal((await t.as('admin').get(`${base(t.ids.account)}/domains`)).status, 404);
    assert.equal((await t.as('admin2').get(`${base(t.ids.accountBeta)}/domains`)).status, 404);
    assert.equal((await t.anonymous.get(`${base(t.ids.account)}/domains`)).status, 401);
  });

  it('a suspended account is read-only for its owner (423)', async () => {
    const agus = await t.login('agus', customerPw);
    assert.equal((await agus.get(`${base(t.ids.accountEpsilon)}/domains`)).status, 200);
    const create = await agus.post(`${base(t.ids.accountEpsilon)}/domains`, { type: 'addon', name: 'ditangguhkan.id' });
    assert.equal(create.status, 423);
    const primary = db.get<any>(`SELECT id FROM domains WHERE account_id = ? AND type = 'primary'`, t.ids.accountEpsilon);
    assert.equal((await agus.patch(`${base(t.ids.accountEpsilon)}/domains/${primary.id}`, { force_https: true })).status, 423);
    assert.equal((await agus.put(`${base(t.ids.accountEpsilon)}/domains/${primary.id}/maintenance`, { enabled: true })).status, 423);
    assert.equal((await agus.post(`${base(t.ids.accountEpsilon)}/redirects`, { domain_id: primary.id, destination: 'https://x.id' })).status, 423);
    assert.equal((await agus.delete(`${base(t.ids.accountEpsilon)}/domains/${primary.id}`)).status, 423);
  });

  it('a read-only API token can list but never mutate', async () => {
    const { sha256 } = await import('../src/core/util.ts');
    const token = 'kp_readonly_domains_test_token_0123456789';
    db.insert('api_tokens', { user_id: t.ids.customer, name: 'ro', token_hash: sha256(token), token_prefix: token.slice(0, 8), read_only: 1 });
    const h = { authorization: `Bearer ${token}` };
    assert.equal((await t.anonymous.get(`${base(t.ids.account)}/domains`, h)).status, 200);
    assert.equal((await t.anonymous.get(`${base(t.ids.account)}/redirects`, h)).status, 200);
    assert.equal((await t.anonymous.post(`${base(t.ids.account)}/domains`, { type: 'addon', name: 'token-ro.id' }, h)).status, 403);
    const primary = db.get<any>(`SELECT id FROM domains WHERE account_id = ? AND type = 'primary'`, t.ids.account);
    assert.equal((await t.anonymous.patch(`${base(t.ids.account)}/domains/${primary.id}`, { force_https: true }, h)).status, 403);
    assert.equal((await t.anonymous.put(`${base(t.ids.account)}/domains/${primary.id}/maintenance`, { enabled: true }, h)).status, 403);
    assert.equal((await t.anonymous.post(`${base(t.ids.account)}/redirects`, { domain_id: primary.id, destination: 'https://x.id' }, h)).status, 403);
    assert.equal(db.scalar(`SELECT COUNT(*) FROM domains WHERE name = 'token-ro.id'`), 0);
  });

  it('validates list query parameters', async () => {
    const c = t.as('customer');
    assert.equal((await c.get(`${base(t.ids.account)}/domains?type=bogus`)).status, 400);
    assert.equal((await c.get(`${base(t.ids.account)}/redirects?domain_id=abc`)).status, 400);
    assert.equal((await c.get(`${base(t.ids.account)}/redirects?enabled=yes`)).status, 400);
    assert.equal((await t.as('superAdmin').get('/api/admin/domains?account_id=-1')).status, 400);
    assert.equal((await t.as('superAdmin').get('/api/admin/domains/blocklist?kind=regex')).status, 400);
    const primary = db.get<any>(`SELECT id FROM domains WHERE account_id = ? AND type = 'primary'`, t.ids.account);
    assert.equal((await c.delete(`${base(t.ids.account)}/domains/${primary.id}?delete_files=maybe`)).status, 400);
  });
});

describe('domains: admin area', () => {
  it('customers cannot use admin routes (403)', async () => {
    const c = t.as('customer');
    assert.equal((await c.get('/api/admin/domains')).status, 403);
    assert.equal((await c.get('/api/admin/domains/stats')).status, 403);
    assert.equal((await c.post('/api/admin/domains/1/move', { account_id: 1 })).status, 403);
    assert.equal((await t.anonymous.get('/api/admin/domains')).status, 401);
  });

  it('super admin lists every domain with owner/account info, filters and pagination', async () => {
    const su = t.as('superAdmin');
    const res = await su.get('/api/admin/domains?perPage=5');
    assert.equal(res.status, 200);
    assert.equal(res.body.items.length, 5);
    assert.ok(res.body.total > 10);
    const first = res.body.items[0];
    assert.ok(first.account.username && first.owner.username);
    const addons = await su.get('/api/admin/domains?type=addon&perPage=200');
    assert.ok(addons.body.items.length >= 3 && addons.body.items.every((d: any) => d.type === 'addon'));
    const byOwner = await su.get('/api/admin/domains?search=demo&perPage=200');
    assert.ok(byOwner.body.items.some((d: any) => d.account.username === 'kreviademo'));
    const byAccount = await su.get(`/api/admin/domains?account_id=${t.ids.accountBeta}`);
    assert.ok(byAccount.body.items.every((d: any) => d.account_id === t.ids.accountBeta));
    const susp = await su.get('/api/admin/domains?status=suspended');
    assert.ok(susp.body.items.length >= 1 && susp.body.items.every((d: any) => d.account.status === 'suspended'));
  });

  it('resellers only see domains of their own customers', async () => {
    const res = await t.as('admin').get('/api/admin/domains?perPage=200');
    assert.equal(res.status, 200);
    const accounts = new Set(res.body.items.map((d: any) => d.account.username));
    assert.deepEqual([...accounts].sort(), ['kreviabeta', 'kreviadelta']);
    const res2 = await t.as('admin2').get('/api/admin/domains?perPage=200');
    assert.deepEqual([...new Set(res2.body.items.map((d: any) => d.account.username))], ['kreviaepsilon']);
  });

  it('respects the domains.manage permission for resellers', async () => {
    const admin = db.get<any>(`SELECT id, permissions FROM users WHERE username = 'reseller'`);
    const perms = JSON.parse(admin.permissions);
    db.run('UPDATE users SET permissions = ? WHERE id = ?', JSON.stringify(perms.filter((p: string) => p !== 'domains.manage')), admin.id);
    try {
      const fresh = await t.login('reseller', (await import('../src/core/demo.ts')).DEMO_CREDENTIALS.find((c) => c.role === 'admin')!.password);
      assert.equal((await fresh.get('/api/admin/domains')).status, 403);
    } finally {
      db.run('UPDATE users SET permissions = ? WHERE id = ?', admin.permissions, admin.id);
    }
  });

  it('exposes stats (scoped)', async () => {
    const su = await t.as('superAdmin').get('/api/admin/domains/stats');
    assert.equal(su.status, 200);
    assert.ok(su.body.total >= su.body.by_type.primary + su.body.by_type.addon);
    assert.equal(typeof su.body.maintenance, 'number');
    const rs = await t.as('admin').get('/api/admin/domains/stats');
    assert.ok(rs.body.total < su.body.total);
  });

  it('global search finds domains within the user scope', async () => {
    const mine = await t.as('customer').get('/api/search?q=warungkopi');
    assert.ok(mine.body.items?.some?.((i: any) => i.type === 'domain') ?? JSON.stringify(mine.body).includes('warungkopi'));
    const foreign = await t.as('customer2').get('/api/search?q=warungkopi');
    assert.doesNotMatch(JSON.stringify(foreign.body), /warungkopi/);
  });
});

describe('domains: move between accounts (super admin)', () => {
  it('moves an addon (with redirects, settings and files) to another account', async () => {
    const su = t.as('superAdmin');
    const created = await addDomain(t.as('customer'), t.ids.account, { type: 'addon', name: 'pindahan.id', php_version: '8.3' });
    await sys.writeFile('/home/kreviademo/pindahan.id/data.txt', 'halo');
    await t.as('customer').post(`${base(t.ids.account)}/redirects`, { domain_id: created.id, source_path: '/a', destination: 'https://pindahan.id/b' });
    await t.as('customer').put(`${base(t.ids.account)}/domains/${created.id}/maintenance`, { enabled: true, message: 'Pindah rumah' });
    const sub = await addDomain(t.as('customer'), t.ids.account, { type: 'subdomain', label: 'blog', parent_id: created.id });
    const nested = await addDomain(t.as('customer'), t.ids.account, { type: 'subdomain', label: 'toko', parent_id: created.id, document_root: 'pindahan.id/toko' });
    await sys.writeFile('/home/kreviademo/pindahan.id/toko/index.html', 'toko');

    const res = await su.post(`/api/admin/domains/${created.id}/move`, { account_id: t.ids.accountZeta, move_files: true });
    assert.equal(res.status, 200, res.raw);
    assert.equal(res.body.domain.account_id, t.ids.accountZeta);
    assert.deepEqual([...res.body.moved_with].sort(), [sub.name, nested.name].sort());
    // a child whose folder lives inside the moved docroot keeps its folder (and files)
    assert.equal(db.get<any>(`SELECT document_root FROM domains WHERE name = ?`, nested.name).document_root, 'pindahan.id/toko');
    assert.equal(await sys.readFile('/home/kreviazeta/pindahan.id/toko/index.html'), 'toko');
    const row = db.get<any>(`SELECT * FROM domains WHERE name = 'pindahan.id'`);
    assert.equal(row.account_id, t.ids.accountZeta);
    assert.equal(db.get<any>(`SELECT account_id FROM domains WHERE name = ?`, sub.name).account_id, t.ids.accountZeta);
    assert.equal(db.scalar('SELECT COUNT(*) FROM domain_redirects WHERE domain_id = ? AND account_id = ?', row.id, t.ids.accountZeta), 1);
    assert.equal(await sys.readFile('/home/kreviazeta/pindahan.id/data.txt'), 'halo');
    assert.equal(await sys.exists('/home/kreviademo/pindahan.id'), false);
    const text = await conf('pindahan.id');
    assert.match(text, /account=kreviazeta/);
    assert.match(text, /kp_maint_/);
    assert.match(text, /\$kp_u/);
    assert.equal(row.php_version, '8.3');
    assert.ok(db.get(`SELECT id FROM audit_log WHERE action = 'domains.move' AND target = 'pindahan.id'`));
  });

  it('validates the move', async () => {
    const su = t.as('superAdmin');
    const primary = db.get<any>(`SELECT id FROM domains WHERE name = 'krevia-demo.id'`);
    assert.equal((await su.post(`/api/admin/domains/${primary.id}/move`, { account_id: t.ids.accountZeta })).status, 400);
    const wk = db.get<any>(`SELECT id FROM domains WHERE name = 'warungkopi.id'`);
    assert.equal((await su.post(`/api/admin/domains/${wk.id}/move`, { account_id: t.ids.account })).status, 400);
    assert.equal((await su.post(`/api/admin/domains/${wk.id}/move`, { account_id: 999999 })).status, 404);
    assert.equal((await su.post(`/api/admin/domains/999999/move`, { account_id: t.ids.accountZeta })).status, 404);
    assert.equal((await su.post(`/api/admin/domains/${wk.id}/move`, { account_id: t.ids.accountEpsilon })).status, 423);
    assert.equal((await t.as('admin').post(`/api/admin/domains/${wk.id}/move`, { account_id: t.ids.accountBeta })).status, 403);
  });

  it('respects the package limits of the target account', async () => {
    const su = t.as('superAdmin');
    const gammaAddon = db.get<any>(`SELECT id FROM domains WHERE name = 'gamma-satu.id'`);
    const res = await su.post(`/api/admin/domains/${gammaAddon.id}/move`, { account_id: t.ids.accountDelta });
    assert.equal(res.status, 200, 'delta (Starter, max 1 addon) is still empty');
    const another = db.get<any>(`SELECT id FROM domains WHERE name = 'gamma-staff.id'`);
    const blocked = await su.post(`/api/admin/domains/${another.id}/move`, { account_id: t.ids.accountDelta });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error.code, 'limit_reached');
  });
});

describe('domains: demo seed', () => {
  it('inserts realistic demo data and is idempotent', async () => {
    const { seedDomains } = await import('../src/modules/domains/seed.ts');
    const ctx = { ...t.seed, rand: () => 0.5, log: () => {} } as any;
    await seedDomains(ctx);
    await seedDomains(ctx);
    assert.ok(db.get(`SELECT id FROM domains WHERE name = 'tokoandi.id' AND account_id = ?`, t.ids.account));
    const shop = db.get<any>(`SELECT settings FROM domains WHERE name = 'shop.krevia-demo.id'`);
    assert.equal(JSON.parse(shop.settings).maintenance.enabled, true);
    assert.match(await conf('shop.krevia-demo.id'), /Toko sedang update katalog/);
    assert.ok(db.scalar('SELECT COUNT(*) FROM domain_redirects WHERE account_id = ?', t.ids.account) >= 4);
    assert.equal(db.scalar(`SELECT COUNT(*) FROM domain_blocklist WHERE pattern = 'krevia-bayar'`), 1);
    const res = await t.as('customer').get(`${base(t.ids.account)}/redirects?perPage=100`);
    assert.ok(res.body.items.some((r: any) => r.wildcard && r.domain_name === 'tokoandi.example'));
  });
});

describe('cli: rerender-vhosts (deploy/update.sh re-renders every site with the current code)', () => {
  it('rewrites a stale vhost (old ACME root) and reports per account', async () => {
    const { spawnSync } = await import('node:child_process');
    const { fileURLToPath } = await import('node:url');
    const name = 'krevia-demo.id';
    const current = await conf(name);
    assert.match(current, /acme-challenge\/ \{ root \/var\/lib\/krevia-acme;/);
    await sys.writeFile(web.siteConfPath(name), current.replaceAll('/var/lib/krevia-acme', '/var/lib/krevia/acme-old'), { mode: 0o644 });
    assert.doesNotMatch(await conf(name), /krevia-acme/);
    // path from this test file, so the suite also passes when run from the repo root (node --test server/test/*.test.ts)
    const cli = new URL('../src/cli/rerender-vhosts.ts', import.meta.url);
    const r = spawnSync(process.execPath, [fileURLToPath(cli), '--account', 'kreviademo'], { env: process.env, encoding: 'utf8', timeout: 120_000 });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /rendered kreviademo/);
    assert.match(r.stdout, /done: 1 ok, 0 failed/);
    assert.match(await conf(name), /acme-challenge\/ \{ root \/var\/lib\/krevia-acme;/);
  });
});
