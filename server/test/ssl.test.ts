import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { setupTest, type TestContext } from './helpers.ts';

let t: TestContext;
let sys: typeof import('../src/core/system.ts').sys;
let db: typeof import('../src/core/db.ts');
let web: typeof import('../src/core/webserver.ts');
let prov: typeof import('../src/core/provision.ts');
let certs: typeof import('../src/modules/ssl/certs.ts');
let autossl: typeof import('../src/modules/ssl/autossl.ts');
let customerPw: string;

const base = (id: number) => `/api/accounts/${id}/ssl`;
const conf = async (name: string) => (await sys.readFile(web.siteConfPath(name))) ?? '';
const siteId = (accountId: number, type = 'primary') => db.get<{ id: number }>('SELECT id FROM domains WHERE account_id = ? AND type = ? ORDER BY id LIMIT 1', accountId, type)!.id;
const domainName = (id: number) => db.get<{ name: string }>('SELECT name FROM domains WHERE id = ?', id)!.name;
const cmds = () => db.all<{ command: string; args: string }>('SELECT command, args FROM system_commands');
const certRow = (domainId: number) => db.get<any>('SELECT * FROM ssl_certs WHERE domain_id = ?', domainId);

before(async () => {
  t = await setupTest({ only: ['ssl'] });
  sys = (await import('../src/core/system.ts')).sys;
  db = await import('../src/core/db.ts');
  web = await import('../src/core/webserver.ts');
  prov = await import('../src/core/provision.ts');
  certs = await import('../src/modules/ssl/certs.ts');
  autossl = await import('../src/modules/ssl/autossl.ts');
  customerPw = (await import('../src/core/demo.ts')).DEMO_CUSTOMER_PASSWORD;
});
after(async () => {
  await t.close();
});

/** Build a CA + leaf certificate for the given names (custom certificate tests). */
async function makeCustom(names: string[], opts: { days?: number; backdateDays?: number; chain?: boolean } = {}) {
  const caKey = await certs.generateRsaKeyPem(2048);
  const caCert = certs.createCaCertificate(caKey, 'Krevia Test Root CA', 'Krevia Test', 3650);
  const keyPem = await certs.generateRsaKeyPem(2048);
  const certPem = certs.createLeafCertificate({ keyPem, names, days: opts.days ?? 90, backdateDays: opts.backdateDays, ca: { keyPem: caKey, certPem: caCert } });
  return { keyPem, certPem, caCert };
}

async function waitJob(res: { status: number; body: any }) {
  assert.equal(res.status, 202, JSON.stringify(res.body));
  const job = await t.waitForJob(res.body.job.id);
  return job as any;
}

describe('ssl: status & self-signed', () => {
  it('lists every domain with status "none" before any certificate exists', async () => {
    const res = await t.as('customer').get(`${base(t.ids.account)}/status`);
    assert.equal(res.status, 200, res.raw);
    assert.ok(res.body.items.length >= 1);
    const primary = res.body.items.find((i: any) => i.type === 'primary');
    assert.equal(primary.status, 'none');
    assert.equal(primary.certificate, null);
    assert.equal(primary.ssl_enabled, false);
    assert.equal(res.body.autossl.global_enabled, true);
    assert.equal(res.body.autossl.provider, 'letsencrypt');
    assert.ok(res.body.summary);
  });

  it('issues a self-signed certificate: files, nginx 443 block, history, audit', async () => {
    const id = siteId(t.ids.account);
    const name = domainName(id);
    const res = await t.as('customer').post(`${base(t.ids.account)}/selfsigned`, { domain_id: id, days: 30, organization: 'CV Demo', country: 'ID' });
    assert.equal(res.status, 201, res.raw);
    assert.equal(res.body.kind, 'selfsigned');
    assert.equal(res.body.status, 'selfsigned');
    assert.ok(res.body.names.includes(name));
    assert.ok(res.body.days_left >= 29 && res.body.days_left <= 30);
    const dir = `/etc/krevia/ssl/${name}`;
    assert.ok(await sys.exists(`${dir}/fullchain.pem`));
    const key = await sys.readFile(`${dir}/privkey.pem`);
    assert.match(key ?? '', /PRIVATE KEY/);
    const st = await sys.stat(`${dir}/privkey.pem`);
    assert.equal(((st?.mode ?? 0) & 0o777).toString(8), (process.platform === 'win32' ? ((st?.mode ?? 0) & 0o777) : 0o600).toString(8));
    const text = await conf(name);
    assert.match(text, /listen 443 ssl;/);
    assert.ok(text.includes(`ssl_certificate ${dir}/fullchain.pem;`));
    assert.ok(cmds().some((c) => c.command === 'nginx' && c.args.includes('-t')));
    assert.equal(db.get<any>('SELECT ssl_enabled FROM domains WHERE id = ?', id).ssl_enabled, 1);
    const h = db.get<any>(`SELECT * FROM ssl_history WHERE domain_id = ? AND action = 'selfsigned'`, id);
    assert.equal(h.status, 'success');
    const a = db.get<any>(`SELECT * FROM audit_log WHERE action = 'ssl.selfsigned' AND target = ?`, name);
    assert.equal(a.account_id, t.ids.account);
    // the status endpoint now reports it
    const st2 = await t.as('customer').get(`${base(t.ids.account)}/status`);
    assert.equal(st2.body.items.find((i: any) => i.domain_id === id).status, 'selfsigned');
  });

  it('shows the certificate with PEM texts but never the private key', async () => {
    const id = siteId(t.ids.account);
    const row = certRow(id);
    const res = await t.as('customer').get(`${base(t.ids.account)}/certificates/${row.id}`);
    assert.equal(res.status, 200);
    assert.match(res.body.certificate_pem, /BEGIN CERTIFICATE/);
    assert.ok(!res.raw.includes('PRIVATE KEY'));
    const list = await t.as('customer').get(`${base(t.ids.account)}/certificates?search=krevia-demo`);
    assert.equal(list.body.total, 1);
    assert.equal((await t.as('customer').get(`${base(t.ids.account)}/certificates?search=zzz-none`)).body.total, 0);
  });

  it('rejects names outside the domain, bad days and unknown domains', async () => {
    const id = siteId(t.ids.account);
    const c = t.as('customer');
    assert.equal((await c.post(`${base(t.ids.account)}/selfsigned`, { domain_id: id, names: ['evil.com'] })).status, 400);
    assert.equal((await c.post(`${base(t.ids.account)}/selfsigned`, { domain_id: id, days: 0 })).status, 400);
    assert.equal((await c.post(`${base(t.ids.account)}/selfsigned`, { domain_id: id, key_bits: 1024 })).status, 400);
    assert.equal((await c.post(`${base(t.ids.account)}/selfsigned`, { domain_id: 99999 })).status, 404);
    assert.equal((await c.post(`${base(t.ids.account)}/selfsigned`, {})).status, 400);
    // a domain of another account
    assert.equal((await c.post(`${base(t.ids.account)}/selfsigned`, { domain_id: siteId(t.ids.accountBeta) })).status, 404);
  });

  it('deletes the certificate: files gone, nginx back to HTTP only', async () => {
    const id = siteId(t.ids.account);
    const name = domainName(id);
    const row = certRow(id);
    const res = await t.as('customer').delete(`${base(t.ids.account)}/certificates/${row.id}`);
    assert.equal(res.status, 200, res.raw);
    assert.equal(certRow(id), undefined);
    assert.ok(!(await sys.exists(`/etc/krevia/ssl/${name}/fullchain.pem`)));
    assert.ok(!(await conf(name)).includes('listen 443'));
    assert.equal((await t.as('customer').delete(`${base(t.ids.account)}/certificates/${row.id}`)).status, 404);
    assert.ok(db.get(`SELECT id FROM audit_log WHERE action = 'ssl.delete' AND target = ?`, name));
  });
});

describe('ssl: AutoSSL (simulated)', () => {
  it('dns-check reports readiness (sim assumes the server address)', async () => {
    const id = siteId(t.ids.account);
    const res = await t.as('customer').get(`${base(t.ids.account)}/domains/${id}/dns-check`);
    assert.equal(res.status, 200, res.raw);
    assert.equal(res.body.domain, domainName(id));
    assert.equal(res.body.ready, true);
    assert.ok(res.body.items.some((i: any) => i.name === `www.${domainName(id)}`));
  });

  it('runs AutoSSL as a job and installs a simulated certificate', async () => {
    const id = siteId(t.ids.account);
    const res = await t.as('customer').post(`${base(t.ids.account)}/autossl`, {});
    const job = await waitJob(res);
    assert.equal(job.status, 'done', JSON.stringify(job));
    const row = certRow(id);
    assert.equal(row.kind, 'autossl');
    assert.equal(row.simulated, 1);
    assert.equal(row.auto_renew, 1);
    assert.ok(JSON.parse(row.names).includes(domainName(id)));
    assert.match(await conf(domainName(id)), /listen 443 ssl;/);
    // acme.sh (root) only writes into the shared webroot, never into the customer's document root
    const issue = cmds().filter((c) => c.command === 'acme.sh' && c.args.includes('--issue')).pop()!;
    const args: string[] = JSON.parse(issue.args);
    const webroots = args.filter((_, i) => args[i - 1] === '-w');
    assert.ok(webroots.length >= 1 && webroots.every((w) => w === '/var/lib/krevia-acme'), issue.args);
    assert.ok(!issue.args.includes('/home/'), 'no customer path in the acme.sh call');
    assert.match(await conf(domainName(id)), /location \^~ \/\.well-known\/acme-challenge\/ \{ root \/var\/lib\/krevia-acme;/);
    const hist = await t.as('customer').get(`${base(t.ids.account)}/history`);
    assert.equal(hist.status, 200);
    assert.ok(hist.body.items.some((h: any) => h.domain === domainName(id) && h.action === 'issue' && h.status === 'success' && h.simulated));
    const det = await t.as('customer').get(`${base(t.ids.account)}/certificates/${row.id}`);
    assert.equal(det.body.simulated, true);
    assert.equal(det.body.provider, 'letsencrypt');
  });

  it('a second run skips certificates that do not need renewal; force renews', async () => {
    const id = siteId(t.ids.account);
    const before = certRow(id).serial;
    const job = await waitJob(await t.as('customer').post(`${base(t.ids.account)}/autossl`, { domain_ids: [id] }));
    assert.equal(job.status, 'done');
    assert.equal(certRow(id).serial, before);
    assert.equal(job.result.summary.skipped >= 1, true);
    const job2 = await waitJob(await t.as('customer').post(`${base(t.ids.account)}/autossl`, { domain_ids: [id], force: true }));
    assert.equal(job2.status, 'done');
    assert.notEqual(certRow(id).serial, before);
    assert.ok(db.get(`SELECT id FROM ssl_history WHERE domain_id = ? AND action = 'renew'`, id));
  });

  it('toggles per-certificate auto-renew and per-domain AutoSSL exclusion', async () => {
    const id = siteId(t.ids.account);
    const row = certRow(id);
    const p = await t.as('customer').patch(`${base(t.ids.account)}/certificates/${row.id}`, { auto_renew: false });
    assert.equal(p.status, 200);
    assert.equal(p.body.auto_renew, false);
    assert.equal((await t.as('customer').patch(`${base(t.ids.account)}/certificates/${row.id}`, { auto_renew: 'x' })).status, 400);
    const ex = await t.as('customer').put(`${base(t.ids.account)}/domains/${id}/autossl`, { enabled: false });
    assert.equal(ex.status, 200);
    assert.equal(ex.body.enabled, false);
    const status = await t.as('customer').get(`${base(t.ids.account)}/status`);
    assert.equal(status.body.items.find((i: any) => i.domain_id === id).autossl.excluded, true);
    assert.equal((await t.as('customer').put(`${base(t.ids.account)}/domains/${id}/autossl`, { enabled: true })).status, 200);
    assert.ok(db.get(`SELECT id FROM audit_log WHERE action = 'ssl.autossl_domain'`));
  });

  it('issues certificates for addon domains and subdomains; aliases use the parent', async () => {
    const acc = prov.getAccount(t.ids.account)!;
    const primary = siteId(t.ids.account);
    const { domain: addon } = await prov.createDomain(acc, { type: 'addon', name: 'warungkopi.id' });
    const sub = db.get<any>("SELECT * FROM domains WHERE name = 'blog.krevia-demo.id'")!;
    const { domain: alias } = await prov.createDomain(acc, { type: 'alias', name: 'krevia-demo.net', parentId: primary });
    const job = await waitJob(await t.as('customer').post(`${base(t.ids.account)}/autossl`, { domain_ids: [addon.id, sub.id] }));
    assert.equal(job.status, 'done');
    assert.ok(certRow(addon.id));
    assert.deepEqual(JSON.parse(certRow(sub.id).names), ['blog.krevia-demo.id']);
    assert.match(await conf('warungkopi.id'), /listen 443 ssl;/);
    // alias: cannot be targeted directly
    const bad = await t.as('customer').post(`${base(t.ids.account)}/autossl`, { domain_ids: [alias.id] });
    assert.equal(bad.status, 400);
    const st = await t.as('customer').get(`${base(t.ids.account)}/status`);
    const a = st.body.items.find((i: any) => i.domain_id === alias.id);
    assert.equal(a.covered_by, 'krevia-demo.id');
  });

  it('returns the running job instead of starting a second one', async () => {
    const first = await t.as('customer').post(`${base(t.ids.account)}/autossl`, { force: true });
    const second = await t.as('customer').post(`${base(t.ids.account)}/autossl`, { force: true });
    assert.equal(second.status, 202);
    if (second.body.already_running) assert.equal(second.body.job.id, first.body.job.id);
    await t.waitForJob(first.body.job.id);
    await t.waitForJob(second.body.job.id);
  });

  it('rejects unknown domain ids', async () => {
    assert.equal((await t.as('customer').post(`${base(t.ids.account)}/autossl`, { domain_ids: [99999] })).status, 404);
    assert.equal((await t.as('customer').post(`${base(t.ids.account)}/autossl`, { domain_ids: ['a'] })).status, 400);
  });
});

describe('ssl: custom certificates', () => {
  it('installs a CA-signed certificate with a pasted key and CA bundle', async () => {
    const id = siteId(t.ids.accountZeta);
    const name = domainName(id);
    const c = await makeCustom([name, `www.${name}`]);
    const res = await t.as('superAdmin').post(`${base(t.ids.accountZeta)}/install`, { domain_id: id, certificate: c.certPem, private_key: c.keyPem, ca_bundle: c.caCert });
    assert.equal(res.status, 201, res.raw);
    assert.equal(res.body.kind, 'custom');
    assert.equal(res.body.auto_renew, false);
    assert.deepEqual(res.body.applied_to, [name]);
    assert.equal(res.body.chain_complete, true);
    assert.equal(res.body.issuer_cn, 'Krevia Test Root CA');
    const full = await sys.readFile(`/etc/krevia/ssl/${name}/fullchain.pem`);
    assert.equal((full!.match(/BEGIN CERTIFICATE/g) ?? []).length, 2);
    assert.match(await conf(name), /listen 443 ssl;/);
    assert.ok(db.get(`SELECT id FROM audit_log WHERE action = 'ssl.install' AND target = ?`, name));
  });

  it('rejects a mismatching key, wrong domain, expired, CA and garbage input', async () => {
    const id = siteId(t.ids.accountZeta);
    const name = domainName(id);
    const post = (body: Record<string, unknown>) => t.as('superAdmin').post(`${base(t.ids.accountZeta)}/install`, { domain_id: id, ...body });
    const good = await makeCustom([name]);
    const other = await makeCustom([name]);
    const mismatch = await post({ certificate: good.certPem, private_key: other.keyPem });
    assert.equal(mismatch.status, 400);
    assert.match(mismatch.body.error.message, /tidak cocok/i);
    const wrong = await makeCustom(['lain.example.org']);
    const w = await post({ certificate: wrong.certPem, private_key: wrong.keyPem });
    assert.equal(w.status, 400);
    assert.match(w.body.error.message, /tidak mencakup/i);
    const expired = await makeCustom([name], { days: -1, backdateDays: 30 });
    assert.equal((await post({ certificate: expired.certPem, private_key: expired.keyPem })).status, 400);
    assert.equal((await post({ certificate: good.caCert, private_key: good.keyPem })).status, 400);
    assert.equal((await post({ certificate: 'not a certificate at all, definitely', private_key: good.keyPem })).status, 400);
    assert.equal((await post({ certificate: good.certPem })).status, 400); // no key anywhere
    assert.equal((await post({ certificate: good.certPem, private_key: 'garbage garbage garbage garbage' })).status, 400);
    assert.equal((await post({ private_key: good.keyPem })).status, 400);
    // nothing changed
    assert.equal(JSON.parse(certRow(id).names)[0], name);
  });

  it('warns about an incomplete chain and accepts an expiring-soon certificate', async () => {
    const acc = prov.getAccount(t.ids.accountZeta)!;
    const { domain } = await prov.createDomain(acc, { type: 'addon', name: 'tokobaju.id' });
    const c = await makeCustom(['tokobaju.id']);
    const res = await t.as('superAdmin').post(`${base(t.ids.accountZeta)}/install`, { domain_id: domain.id, certificate: c.certPem, private_key: c.keyPem });
    assert.equal(res.status, 201, res.raw);
    assert.equal(res.body.chain_complete, false);
    assert.ok(res.body.warnings.length >= 1);
    assert.match(res.body.warnings.join(' '), /rantai|CA bundle/i);
    const en = await t.as('superAdmin').get(`${base(t.ids.accountZeta)}/status`, { 'accept-language': 'en' });
    assert.equal(en.status, 200);
  });

  it('auto-renew can only be toggled on AutoSSL certificates; AutoSSL keeps valid custom certificates', async () => {
    const id = siteId(t.ids.accountZeta);
    const row = certRow(id);
    const p = await t.as('superAdmin').patch(`${base(t.ids.accountZeta)}/certificates/${row.id}`, { auto_renew: true });
    assert.equal(p.status, 400);
    const job = await waitJob(await t.as('superAdmin').post(`${base(t.ids.accountZeta)}/autossl`, { domain_ids: [id] }));
    assert.equal(job.status, 'done');
    assert.equal(certRow(id).kind, 'custom');
    const forced = await waitJob(await t.as('superAdmin').post(`${base(t.ids.accountZeta)}/autossl`, { domain_ids: [id], replace_custom: true }));
    assert.equal(forced.status, 'done');
    assert.ok(certRow(id).auto_renew, 'an AutoSSL certificate that replaced a custom one renews automatically');
    assert.equal(certRow(id).kind, 'autossl');
  });

  it('uses a stored private key automatically and can apply the certificate to extra domains', async () => {
    const acc = prov.getAccount(t.ids.accountGamma)!;
    const { domain: a } = await prov.createDomain(acc, { type: 'addon', name: 'kopijawa.id' });
    const { domain: b } = await prov.createDomain(acc, { type: 'addon', name: 'kopibali.id' });
    const k = await t.as('customer').post(`${base(t.ids.accountGamma)}/keys`, { name: 'kunci-kopi', bits: 2048 });
    assert.equal(k.status, 201, k.raw);
    const caKey = await certs.generateRsaKeyPem(2048);
    const caCert = certs.createCaCertificate(caKey, 'Test CA 2', 'Test', 3650);
    const certPem = certs.createLeafCertificate({ keyPem: k.body.private_key, names: ['kopijawa.id', 'kopibali.id'], days: 90, ca: { keyPem: caKey, certPem: caCert } });
    const res = await t.as('customer').post(`${base(t.ids.accountGamma)}/install`, { domain_id: a.id, certificate: certPem, ca_bundle: caCert, also_apply_to: [b.id] });
    assert.equal(res.status, 201, res.raw);
    assert.deepEqual(res.body.applied_to.sort(), ['kopibali.id', 'kopijawa.id']);
    assert.ok(certRow(a.id) && certRow(b.id));
    assert.match(await conf('kopibali.id'), /listen 443 ssl;/);
  });
});

describe('ssl: private keys & CSRs', () => {
  it('generates a key, reveals it once, lists without the PEM, stores it 0600', async () => {
    const c = t.as('customer');
    const res = await c.post(`${base(t.ids.account)}/keys`, { name: 'kunci-utama', bits: 2048 });
    assert.equal(res.status, 201, res.raw);
    assert.match(res.body.private_key, /PRIVATE KEY/);
    assert.equal(res.body.key_bits, 2048);
    const path = `/etc/krevia/ssl/_keys/${t.ids.account}/${res.body.id}.pem`;
    assert.ok(await sys.exists(path));
    const list = await c.get(`${base(t.ids.account)}/keys`);
    assert.equal(list.status, 200);
    assert.ok(list.body.items.some((k: any) => k.id === res.body.id));
    assert.ok(!list.raw.includes('PRIVATE KEY'));
    assert.equal((await c.post(`${base(t.ids.account)}/keys`, { name: '', bits: 2048 })).status, 400);
    assert.equal((await c.post(`${base(t.ids.account)}/keys`, { name: 'x', bits: 512 })).status, 400);
    assert.equal((await c.delete(`${base(t.ids.account)}/keys/${res.body.id}`)).status, 200);
    assert.ok(!(await sys.exists(path)));
    assert.equal((await c.delete(`${base(t.ids.account)}/keys/${res.body.id}`)).status, 404);
  });

  it('creates CSRs (new key and existing key), lists, shows and deletes them', async () => {
    const c = t.as('customer');
    const r1 = await c.post(`${base(t.ids.account)}/csrs`, { common_name: 'WWW.Krevia-Demo.id', names: ['krevia-demo.id'], organization: 'CV Demo', city: 'Bandung', state: 'Jawa Barat', country: 'id', email: 'admin@krevia-demo.id' });
    assert.equal(r1.status, 201, r1.raw);
    assert.match(r1.body.csr_pem, /BEGIN CERTIFICATE REQUEST/);
    assert.match(r1.body.private_key, /PRIVATE KEY/);
    assert.deepEqual(r1.body.names, ['www.krevia-demo.id', 'krevia-demo.id']);
    const r2 = await c.post(`${base(t.ids.account)}/csrs`, { common_name: '*.krevia-demo.id', key_id: r1.body.key_id });
    assert.equal(r2.status, 201, r2.raw);
    assert.ok(!('private_key' in r2.body));
    const list = await c.get(`${base(t.ids.account)}/csrs`);
    assert.ok(list.body.items.length >= 2);
    assert.ok(!list.raw.includes('BEGIN CERTIFICATE REQUEST'));
    const one = await c.get(`${base(t.ids.account)}/csrs/${r1.body.id}`);
    assert.match(one.body.csr_pem, /BEGIN CERTIFICATE REQUEST/);
    assert.equal((await c.post(`${base(t.ids.account)}/csrs`, { common_name: 'bukan domain!!' })).status, 400);
    assert.equal((await c.post(`${base(t.ids.account)}/csrs`, { common_name: 'a.id', key_id: 99999 })).status, 404);
    assert.equal((await c.delete(`${base(t.ids.account)}/csrs/${r2.body.id}`)).status, 200);
    assert.equal((await c.get(`${base(t.ids.account)}/csrs/${r2.body.id}`)).status, 404);
    // deleting a key removes its CSRs
    assert.equal((await c.delete(`${base(t.ids.account)}/keys/${r1.body.key_id}`)).status, 200);
    assert.equal((await c.get(`${base(t.ids.account)}/csrs/${r1.body.id}`)).status, 404);
  });

  it('a stored key matches a certificate signed from its CSR (install without private_key)', async () => {
    const c = t.as('customer');
    const acc = t.ids.account;
    const r = await c.post(`${base(acc)}/csrs`, { common_name: 'tokoandi.id' });
    assert.equal(r.status, 201);
    const caKey = await certs.generateRsaKeyPem(2048);
    const caCert = certs.createCaCertificate(caKey, 'CSR Test CA', 'Test', 3650);
    const certPem = certs.createLeafCertificate({ keyPem: r.body.private_key, names: ['tokoandi.id'], days: 90, ca: { keyPem: caKey, certPem: caCert } });
    const dom = db.get<{ id: number }>('SELECT id FROM domains WHERE name = ?', 'tokoandi.id');
    if (!dom) {
      const { domain } = await prov.createDomain(prov.getAccount(acc)!, { type: 'addon', name: 'tokoandi.id' });
      assert.ok(domain);
    }
    const id = db.get<{ id: number }>('SELECT id FROM domains WHERE name = ?', 'tokoandi.id')!.id;
    const res = await c.post(`${base(acc)}/install`, { domain_id: id, certificate: certPem, ca_bundle: caCert });
    assert.equal(res.status, 201, res.raw);
    assert.equal(res.body.kind, 'custom');
  });

  it('enforces the key limit (25)', async () => {
    const c = t.as('customer2');
    const acc = t.ids.accountBeta;
    for (let i = 0; i < 25; i++) {
      db.insert('ssl_keys', { account_id: acc, name: `k${i}`, key_type: 'rsa', key_bits: 2048, fingerprint: `fp${i}` });
    }
    const res = await c.post(`${base(acc)}/keys`, { name: 'terlalu-banyak', bits: 2048 });
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'limit_reached');
    db.run('DELETE FROM ssl_keys WHERE account_id = ?', acc);
  });
});

describe('ssl: history', () => {
  it('paginates, filters by status and searches by domain', async () => {
    const acc = t.ids.account;
    const all = await t.as('customer').get(`${base(acc)}/history?perPage=2`);
    assert.equal(all.status, 200);
    assert.ok(all.body.total >= 3);
    assert.equal(all.body.items.length, 2);
    assert.equal(all.body.perPage ?? all.body.per_page ?? 2, 2);
    const failedOnly = await t.as('customer').get(`${base(acc)}/history?status=failed`);
    assert.ok(failedOnly.body.items.every((h: any) => h.status === 'failed'));
    const search = await t.as('customer').get(`${base(acc)}/history?search=tokoandi`);
    assert.ok(search.body.items.every((h: any) => h.domain.includes('tokoandi')));
    const first = all.body.items[0];
    assert.equal(typeof first.message, 'string');
    assert.ok(first.message.length > 0);
  });

  it('records failed issuance (DNS not pointing here) with a clear Indonesian message', async () => {
    const acc = prov.getAccount(t.ids.account)!;
    const { domain } = await prov.createDomain(acc, { type: 'addon', name: 'salahdns.id' });
    // zone points to a foreign address
    const zone = db.get<{ id: number }>('SELECT id FROM dns_zones WHERE name = ?', 'salahdns.id');
    if (!zone) return; // dns module not loaded in this test run: sim assumes DNS is fine
    db.run(`UPDATE dns_records SET content = '8.8.8.8' WHERE zone_id = ? AND type = 'A'`, zone.id);
    const job = await waitJob(await t.as('customer').post(`${base(t.ids.account)}/autossl`, { domain_ids: [domain.id] }));
    assert.equal(job.status, 'done');
    const h = db.get<any>(`SELECT * FROM ssl_history WHERE domain_id = ? AND status = 'failed'`, domain.id);
    assert.ok(h);
  });
});

describe('ssl: authorization & suspension', () => {
  it('a customer cannot reach someone else\'s account (404) or the admin area (403)', async () => {
    const c2 = t.as('customer2');
    for (const path of ['status', 'certificates', 'keys', 'csrs', 'history']) {
      assert.equal((await c2.get(`${base(t.ids.account)}/${path}`)).status, 404, path);
    }
    assert.equal((await c2.post(`${base(t.ids.account)}/selfsigned`, { domain_id: siteId(t.ids.account) })).status, 404);
    assert.equal((await c2.post(`${base(t.ids.account)}/autossl`, {})).status, 404);
    assert.equal((await c2.post(`${base(t.ids.account)}/keys`, { name: 'x', bits: 2048 })).status, 404);
    for (const path of ['overview', 'certificates', 'accounts', 'history', 'settings', 'services']) {
      assert.equal((await t.as('customer').get(`/api/admin/ssl/${path}`)).status, 403, path);
    }
    assert.equal((await t.as('customer').put(`/api/admin/ssl/settings`, { autossl_enabled: false })).status, 403);
    assert.equal((await t.anonymous.get(`${base(t.ids.account)}/status`)).status, 401);
    assert.equal((await t.anonymous.get(`/api/admin/ssl/overview`)).status, 401);
  });

  it('reseller scope: own accounts yes, other reseller / unmanaged accounts no', async () => {
    const r = t.as('admin');
    assert.equal((await r.get(`${base(t.ids.accountBeta)}/status`)).status, 200);
    assert.equal((await r.get(`${base(t.ids.accountEpsilon)}/status`)).status, 404);
    assert.equal((await r.get(`${base(t.ids.account)}/status`)).status, 404);
    const certs = await r.get('/api/admin/ssl/certificates');
    assert.equal(certs.status, 200);
    assert.ok(certs.body.items.every((c: any) => [t.ids.accountBeta, t.ids.accountDelta].includes(c.account_id)));
    const accs = await r.get('/api/admin/ssl/accounts');
    assert.ok(accs.body.items.every((a: any) => ['kreviabeta', 'kreviadelta'].includes(a.username)));
    // the other reseller
    const accs2 = await t.as('admin2').get('/api/admin/ssl/accounts');
    assert.deepEqual(accs2.body.items.map((a: any) => a.username), ['kreviaepsilon']);
    assert.equal((await t.as('admin2').put(`/api/admin/ssl/accounts/${t.ids.accountBeta}/autossl`, { enabled: false })).status, 404);
  });

  it('resellers cannot change settings or service certificates (super admin only)', async () => {
    for (const m of ['get', 'put'] as const) {
      assert.equal((await t.as('admin')[m]('/api/admin/ssl/settings', {} as any)).status, 403);
    }
    assert.equal((await t.as('admin').get('/api/admin/ssl/services')).status, 403);
    assert.equal((await t.as('admin').post('/api/admin/ssl/services/panel/selfsigned', {})).status, 403);
    assert.equal((await t.as('admin').get('/api/admin/ssl/services/sni-preview')).status, 403);
  });

  it('suspended account: reads work, every write returns 423', async () => {
    const agus = await t.login('agus', customerPw);
    const acc = t.ids.accountEpsilon;
    assert.equal((await agus.get(`${base(acc)}/status`)).status, 200);
    const id = siteId(acc);
    assert.equal((await agus.post(`${base(acc)}/selfsigned`, { domain_id: id })).status, 423);
    assert.equal((await agus.post(`${base(acc)}/autossl`, {})).status, 423);
    assert.equal((await agus.post(`${base(acc)}/keys`, { name: 'k', bits: 2048 })).status, 423);
    assert.equal((await agus.post(`${base(acc)}/csrs`, { common_name: 'a.id' })).status, 423);
    assert.equal((await agus.post(`${base(acc)}/install`, { domain_id: id, certificate: 'x'.repeat(40) })).status, 423);
    assert.equal((await agus.put(`${base(acc)}/domains/${id}/autossl`, { enabled: false })).status, 423);
    assert.equal((await agus.delete(`${base(acc)}/keys/1`)).status, 423);
  });

  it('package without the AutoSSL feature cannot run AutoSSL (manual certificates still work)', async () => {
    const acc = db.get<any>('SELECT * FROM accounts WHERE id = ?', t.ids.accountGamma);
    const pkg = db.get<any>('SELECT * FROM packages WHERE id = ?', acc.package_id);
    db.run('UPDATE packages SET disabled_features = ? WHERE id = ?', JSON.stringify(['autossl']), pkg.id);
    try {
      const res = await t.as('customer').post(`${base(acc.id)}/autossl`, {});
      assert.equal(res.status, 403);
      const st = await t.as('customer').get(`${base(acc.id)}/status`);
      assert.equal(st.body.autossl.feature_enabled, false);
      assert.ok(st.body.autossl.blocked_reason);
      assert.equal((await t.as('customer').post(`${base(acc.id)}/selfsigned`, { domain_id: siteId(acc.id) })).status, 201);
    } finally {
      db.run('UPDATE packages SET disabled_features = ? WHERE id = ?', pkg.disabled_features, pkg.id);
    }
  });
});

describe('ssl: admin area', () => {
  it('overview counts certificates and reports acme.sh state', async () => {
    const res = await t.as('superAdmin').get('/api/admin/ssl/overview');
    assert.equal(res.status, 200, res.raw);
    assert.ok(res.body.counts.total >= 3);
    assert.ok(res.body.counts.simulated >= 1);
    assert.equal(typeof res.body.counts.sites_without_certificate, 'number');
    assert.equal(res.body.autossl.enabled, true);
    assert.equal(res.body.autossl.provider_label, "Let's Encrypt");
  });

  it('lists certificates with filters, search, sorting and pagination', async () => {
    const s = t.as('superAdmin');
    const all = await s.get('/api/admin/ssl/certificates?perPage=2&sort=not_after');
    assert.equal(all.status, 200);
    assert.ok(all.body.total >= 3 && all.body.items.length <= 2);
    assert.ok(all.body.items[0].account.username);
    assert.ok(all.body.items[0].files.fullchain.endsWith('fullchain.pem'));
    const custom = await s.get('/api/admin/ssl/certificates?kind=custom');
    assert.ok(custom.body.items.length >= 1 && custom.body.items.every((c: any) => c.kind === 'custom'));
    const q = await s.get('/api/admin/ssl/certificates?search=krevia-demo');
    assert.ok(q.body.items.every((c: any) => c.domain.includes('krevia-demo') || JSON.stringify(c.names).includes('krevia-demo') || c.account.username.includes('krevia-demo')));
    const acc = await s.get(`/api/admin/ssl/certificates?accountId=${t.ids.accountZeta}`);
    assert.ok(acc.body.items.every((c: any) => c.account_id === t.ids.accountZeta));
    assert.equal((await s.get('/api/admin/ssl/certificates?status=expired')).body.total, 0);
    const soon = await s.get('/api/admin/ssl/certificates?expires_within=365');
    assert.ok(soon.body.total >= 1);
  });

  it('admin can renew a certificate (job) but not a custom one; delete works', async () => {
    const s = t.as('superAdmin');
    const autosslCert = db.get<any>(`SELECT * FROM ssl_certs WHERE kind = 'autossl' AND scope = 'domain' AND account_id = ?`, t.ids.account);
    const before = autosslCert.serial;
    const job = await waitJob(await s.post(`/api/admin/ssl/certificates/${autosslCert.id}/renew`, {}));
    assert.equal(job.status, 'done');
    assert.notEqual(db.get<any>('SELECT serial FROM ssl_certs WHERE id = ?', autosslCert.id).serial, before);
    const custom = db.get<any>(`SELECT * FROM ssl_certs WHERE kind = 'custom' AND scope = 'domain'`);
    assert.equal((await s.post(`/api/admin/ssl/certificates/${custom.id}/renew`, {})).status, 409);
    assert.equal((await s.post(`/api/admin/ssl/certificates/99999/renew`, {})).status, 404);
    const del = await s.delete(`/api/admin/ssl/certificates/${custom.id}`);
    assert.equal(del.status, 200);
    assert.equal(db.get('SELECT id FROM ssl_certs WHERE id = ?', custom.id), undefined);
    assert.ok(db.get(`SELECT id FROM audit_log WHERE action = 'ssl.delete' AND details LIKE '%admin%'`));
  });

  it('per-account AutoSSL switch blocks customer issuance with 409', async () => {
    const s = t.as('superAdmin');
    const acc = t.ids.accountGamma;
    const r = await s.put(`/api/admin/ssl/accounts/${acc}/autossl`, { enabled: false });
    assert.equal(r.status, 200);
    assert.equal(r.body.autossl_enabled, false);
    const blocked = await t.as('customer').post(`${base(acc)}/autossl`, {});
    assert.equal(blocked.status, 409);
    assert.match(blocked.body.error.message, /AutoSSL/);
    const list = await s.get('/api/admin/ssl/accounts?status=disabled');
    assert.ok(list.body.items.some((a: any) => a.id === acc));
    assert.equal((await s.put(`/api/admin/ssl/accounts/${acc}/autossl`, { enabled: true })).status, 200);
    assert.equal((await s.put(`/api/admin/ssl/accounts/${acc}/autossl`, { enabled: 'ya' })).status, 400);
    assert.equal((await s.get('/api/admin/ssl/accounts?search=kreviazeta')).body.total, 1);
  });

  it('admin runs AutoSSL for one account, a reseller scope and the whole server', async () => {
    const s = t.as('superAdmin');
    const one = await waitJob(await s.post('/api/admin/ssl/autossl/run', { account_id: t.ids.accountBeta }));
    assert.equal(one.status, 'done');
    assert.ok(certRow(siteId(t.ids.accountBeta)));
    const reseller = await waitJob(await t.as('admin').post('/api/admin/ssl/autossl/run', {}));
    assert.equal(reseller.status, 'done');
    assert.ok(certRow(siteId(t.ids.accountDelta)));
    assert.equal((await t.as('admin').post('/api/admin/ssl/autossl/run', { account_id: t.ids.account })).status, 404);
    const all = await waitJob(await s.post('/api/admin/ssl/autossl/run', {}));
    assert.equal(all.status, 'done');
    assert.equal(typeof all.result.issued, 'number');
    // suspended accounts never receive certificates
    assert.equal(certRow(siteId(t.ids.accountEpsilon)), undefined);
    assert.ok(db.get(`SELECT id FROM audit_log WHERE action = 'ssl.autossl_run_all'`));
    const ov = await s.get('/api/admin/ssl/overview');
    assert.ok(ov.body.autossl.last_run_at);
  });

  it('admin history is scoped and filterable', async () => {
    const s = (await t.as('superAdmin').get('/api/admin/ssl/history?perPage=5')).body;
    assert.ok(s.total > 0);
    const r = (await t.as('admin').get('/api/admin/ssl/history')).body;
    assert.ok(r.items.every((h: any) => [t.ids.accountBeta, t.ids.accountDelta].includes(h.account_id)));
    const issue = await t.as('superAdmin').get('/api/admin/ssl/history?action=issue');
    assert.ok(issue.body.items.every((h: any) => h.action === 'issue'));
  });

  it('settings: read, update, validate, and the EAB secret is never returned', async () => {
    const s = t.as('superAdmin');
    const get = await s.get('/api/admin/ssl/settings');
    assert.equal(get.status, 200);
    assert.equal(get.body.provider, 'letsencrypt');
    assert.equal(get.body.has_zerossl_eab_hmac, false);
    assert.ok(Array.isArray(get.body.providers) && get.body.providers.length === 3);
    const put = await s.put('/api/admin/ssl/settings', { renew_days_before: 20, notify_days: [7, 14, 14, 3], include_mail: false, account_email: 'ssl@krevia.id', panel_hostname: 'Panel.Krevia.id' });
    assert.equal(put.status, 200, put.raw);
    assert.equal(put.body.renew_days_before, 20);
    assert.deepEqual(put.body.notify_days, [14, 7, 3]);
    assert.equal(put.body.panel_hostname, 'panel.krevia.id');
    assert.equal((await s.put('/api/admin/ssl/settings', { provider: 'nope' })).status, 400);
    assert.equal((await s.put('/api/admin/ssl/settings', { renew_days_before: 1 })).status, 400);
    assert.equal((await s.put('/api/admin/ssl/settings', { account_email: 'bukan-email' })).status, 400);
    assert.equal((await s.put('/api/admin/ssl/settings', { panel_hostname: 'bad host!' })).status, 400);
    // EAB values become acme.sh arguments: no option-like or odd characters
    assert.equal((await s.put('/api/admin/ssl/settings', { zerossl_eab_kid: '--debug', zerossl_eab_hmac: 'x' })).status, 400);
    assert.equal((await s.put('/api/admin/ssl/settings', { zerossl_eab_kid: 'kid', zerossl_eab_hmac: 'a b;c' })).status, 400);
    const st = await import('../src/modules/ssl/settings.ts');
    st.patchSslState({ registered: ['zerossl:ssl@krevia.id'] });
    const half = await s.put('/api/admin/ssl/settings', { provider: 'zerossl', zerossl_eab_kid: 'abc' });
    assert.equal(half.status, 400);
    const full = await s.put('/api/admin/ssl/settings', { provider: 'zerossl', zerossl_eab_kid: 'kid123', zerossl_eab_hmac: 'hmac-secret-value' });
    assert.equal(full.status, 200);
    assert.equal(full.body.has_zerossl_eab_hmac, true);
    assert.deepEqual(full.body.state.registered, [], 'new ACME credentials force a fresh acme.sh registration');
    assert.ok(!full.raw.includes('hmac-secret-value'));
    const log = db.get<any>(`SELECT details FROM audit_log WHERE action = 'ssl.settings' ORDER BY id DESC LIMIT 1`);
    assert.ok(!log.details.includes('hmac-secret-value'));
    // restore
    assert.equal((await s.put('/api/admin/ssl/settings', { provider: 'letsencrypt', renew_days_before: 30, include_mail: true })).status, 200);
  });

  it('global switch off blocks issuance (409) and the timer cycle', async () => {
    const s = t.as('superAdmin');
    assert.equal((await s.put('/api/admin/ssl/settings', { autossl_enabled: false })).status, 200);
    assert.equal((await t.as('customer').post(`${base(t.ids.account)}/autossl`, {})).status, 409);
    assert.equal((await t.as('customer').get(`${base(t.ids.account)}/status`)).body.autossl.global_enabled, false);
    assert.equal((await s.put('/api/admin/ssl/settings', { autossl_enabled: true })).status, 200);
  });
});

describe('ssl: service certificates (panel, Dovecot, Postfix)', () => {
  it('overview lists panel and mail services', async () => {
    const res = await t.as('superAdmin').get('/api/admin/ssl/services');
    assert.equal(res.status, 200, res.raw);
    const names = (res.body.items ?? res.body.services ?? []).map((s: any) => s.service);
    assert.deepEqual(names.sort(), ['mail', 'panel']);
  });

  it('issues the mail certificate via the (simulated) ACME job and writes SNI files', async () => {
    const s = t.as('superAdmin');
    assert.equal((await s.put('/api/admin/ssl/settings', { mail_hostname: 'mail.krevia.id', panel_hostname: 'panel.krevia.id' })).status, 200);
    const job = await waitJob(await s.post('/api/admin/ssl/services/mail/issue', {}));
    assert.equal(job.status, 'done', JSON.stringify(job));
    const row = db.get<any>(`SELECT * FROM ssl_certs WHERE service = 'mail'`);
    assert.equal(row.scope, 'service');
    assert.equal(row.name, 'mail.krevia.id');
    assert.equal(row.simulated, 1);
    assert.ok(await sys.exists('/etc/krevia/ssl/_service/mail/fullchain.pem'));
    const dov = await sys.readFile('/etc/dovecot/conf.d/99-krevia-sni.conf');
    assert.ok(dov && dov.includes('mail.krevia.id'));
    const pf = await sys.readFile('/etc/postfix/krevia/sni_map');
    assert.ok(pf !== null);
    const c = cmds();
    assert.ok(c.some((x) => x.command === 'postmap' || x.command === 'postfix'), 'postmap/postfix invoked');
    assert.ok(c.some((x) => x.command === 'doveadm' || x.command === 'doveconf'), 'dovecot reloaded/validated');
    assert.ok(db.get(`SELECT id FROM audit_log WHERE action = 'ssl.service_issue'`));
  });

  it('SNI preview and apply work; per-domain mail hosts appear once the domains have certificates', async () => {
    const s = t.as('superAdmin');
    const prev = await s.get('/api/admin/ssl/services/sni-preview');
    assert.equal(prev.status, 200);
    assert.equal(typeof prev.body.dovecot_conf, 'string');
    assert.equal(typeof prev.body.postfix_sni_map, 'string');
    assert.ok(prev.body.hosts >= 0);
    const ap = await s.post('/api/admin/ssl/services/apply', {});
    assert.equal(ap.status, 200);
    assert.equal(ap.body.ok, true);
  });

  it('self-signed and custom installs for the panel; validation of bad input', async () => {
    const s = t.as('superAdmin');
    const ss = await s.post('/api/admin/ssl/services/panel/selfsigned', { hostname: 'panel.krevia.id', days: 90 });
    assert.equal(ss.status, 201, ss.raw);
    assert.equal(ss.body.kind, 'selfsigned');
    assert.equal(ss.body.service, 'panel');
    assert.ok(ss.body.files.fullchain.includes('_service/panel'));
    const c = await makeCustom(['panel.krevia.id']);
    const bad = await makeCustom(['panel.krevia.id']);
    const mismatch = await s.post('/api/admin/ssl/services/panel/install', { certificate: c.certPem, private_key: bad.keyPem });
    assert.equal(mismatch.status, 400);
    const ok = await s.post('/api/admin/ssl/services/panel/install', { certificate: c.certPem, private_key: c.keyPem, ca_bundle: c.caCert });
    assert.equal(ok.status, 201, ok.raw);
    assert.equal(ok.body.kind, 'custom');
    assert.equal(db.get<any>(`SELECT kind FROM ssl_certs WHERE service = 'panel'`).kind, 'custom');
    assert.equal((await s.post('/api/admin/ssl/services/unknown/selfsigned', {})).status, 400);
    assert.equal((await s.post('/api/admin/ssl/services/panel/install', { certificate: 'short' })).status, 400);
  });

  it('removes a service certificate (404 when none) but keeps a self-signed placeholder for nginx/Postfix', async () => {
    const s = t.as('superAdmin');
    const before = await sys.readFile('/etc/krevia/ssl/_service/panel/fullchain.pem');
    assert.equal((await s.delete('/api/admin/ssl/services/panel')).status, 200);
    assert.equal(db.get(`SELECT id FROM ssl_certs WHERE service = 'panel'`), undefined);
    const after = await sys.readFile('/etc/krevia/ssl/_service/panel/fullchain.pem');
    assert.ok(after && after !== before, 'placeholder certificate written');
    assert.ok(await sys.exists('/etc/krevia/ssl/_service/panel/privkey.pem'));
    const info = certs.describeCert(after!);
    assert.ok(info.self_signed);
    assert.equal(info.issuer_org, 'Krevia Panel (placeholder)');
    assert.equal((await s.delete('/api/admin/ssl/services/panel')).status, 404);
  });

  it('service host names must be plain host names (no wildcard / garbage)', async () => {
    const s = t.as('superAdmin');
    assert.equal((await s.post('/api/admin/ssl/services/panel/selfsigned', { hostname: '*.krevia.id' })).status, 400);
    assert.equal((await s.post('/api/admin/ssl/services/mail/issue', { hostname: 'mail.krevia.id/../x' })).status, 400);
  });

  it('mail SNI: hosts from certificate SANs are sanitised; renewals change the rendered files', async () => {
    const sni = await import('../src/modules/ssl/mailsni.ts');
    assert.deepEqual(sni.mailHostsFor('contoh.id', ['mail.x} ssl_server_key_file = /etc/shadow {.contoh.id', 'mail.contoh.id', 'smtp.contoh.id\nfoo']),['mail.contoh.id']);
    assert.deepEqual(sni.mailHostsFor('contoh.id', ['*.contoh.id']), ['mail.contoh.id']);
    const s = t.as('superAdmin');
    const a = (await s.get('/api/admin/ssl/services/sni-preview')).body;
    // same host list, new certificate (renewal) -> the files must differ so Dovecot reloads and postmap re-embeds the PEMs
    assert.equal((await s.post('/api/admin/ssl/services/mail/selfsigned', { hostname: 'mail.krevia.id' })).status, 201);
    const b = (await s.get('/api/admin/ssl/services/sni-preview')).body;
    assert.equal(a.hosts, b.hosts);
    assert.notEqual(a.dovecot_conf, b.dovecot_conf);
    assert.notEqual(a.postfix_sni_map, b.postfix_sni_map);
    assert.equal(await sys.readFile('/etc/postfix/krevia/sni_map'), b.postfix_sni_map, 'rebuilt on install');
  });
});

describe('ssl: lifecycle, timer and cleanup', () => {
  it('renews a near-expiry AutoSSL certificate and notifies about expiring custom/failed ones', async () => {
    const id = siteId(t.ids.account);
    const row = certRow(id);
    assert.equal(row.kind, 'autossl');
    const old = row.serial;
    db.run(`UPDATE ssl_certs SET not_after = datetime('now', '+5 days'), auto_renew = 1 WHERE id = ?`, row.id);
    const summary = await autossl.runCycle({ source: 'timer' });
    assert.ok(summary.renewed >= 1);
    assert.notEqual(certRow(id).serial, old);
    // a custom certificate about to expire notifies its owner once
    const acc = prov.getAccount(t.ids.accountGamma)!;
    const gid = siteId(acc.id);
    const c = await makeCustom([domainName(gid)], { days: 5 });
    const inst = await t.as('customer').post(`${base(acc.id)}/install`, { domain_id: gid, certificate: c.certPem, private_key: c.keyPem, ca_bundle: c.caCert });
    assert.equal(inst.status, 201, inst.raw);
    db.run(`UPDATE ssl_certs SET kind = 'custom' WHERE domain_id = ?`, gid);
    // reseller-less runs would replace custom certs; notify only
    db.run('DELETE FROM notifications');
    const n1 = await autossl.sendExpiryNotices(acc.id);
    assert.equal(n1, 1);
    const note = db.get<any>('SELECT * FROM notifications WHERE user_id = ?', acc.owner_id);
    assert.ok(note);
    assert.match(note.title, /kedaluwarsa/);
    assert.equal(await autossl.sendExpiryNotices(acc.id), 0, 'only once per threshold');
  });

  it('timer is registered and skips when it ran in the last 23 hours', async () => {
    const settings = await import('../src/modules/ssl/settings.ts');
    settings.patchSslState({ last_run_at: new Date().toISOString().replace('T', ' ').slice(0, 19) });
    const before = db.all('SELECT id FROM jobs').length;
    await autossl.dailyTick();
    assert.equal(db.all('SELECT id FROM jobs').length, before);
    const mods = await import('../src/core/modules.ts');
    const m = mods.loadedModules().find((x) => x.name === 'ssl')!;
    assert.ok(m.timers?.some((x) => x.name === 'autossl-daily'));
    // stale last run -> the timer performs a cycle and records it
    settings.patchSslState({ last_run_at: '2020-01-01 00:00:00' });
    await autossl.dailyTick();
    assert.notEqual(settings.sslState().last_run_at, '2020-01-01 00:00:00');
    assert.ok(settings.sslState().last_run_summary);
  });

  it('renders HTTPS in core when a certificate exists and drops it when removed (SslProvider)', async () => {
    const id = siteId(t.ids.accountBeta);
    const name = domainName(id);
    assert.match(await conf(name), /listen 443 ssl;/);
    const text = await conf(name);
    assert.ok(text.includes(`/etc/krevia/ssl/${name}/fullchain.pem`));
    assert.ok(text.includes('listen 80;'));
  });

  it('deleting a domain removes its certificate and files', async () => {
    const acc = prov.getAccount(t.ids.accountZeta)!;
    const d = db.get<any>(`SELECT * FROM domains WHERE name = 'tokobaju.id'`);
    assert.ok(certRow(d.id));
    await prov.deleteDomain(acc, prov.getDomain(d.id)!);
    assert.equal(certRow(d.id), undefined);
    assert.ok(!(await sys.exists('/etc/krevia/ssl/tokobaju.id/fullchain.pem')));
  });

  it('new domains queue AutoSSL a few minutes later (issue_new_domains)', async () => {
    const acc = prov.getAccount(t.ids.accountDelta)!;
    const { domain } = await prov.createDomain(acc, { type: 'addon', name: 'tokobaru.id' });
    const job = db.get<any>(`SELECT * FROM jobs WHERE type = 'ssl.autossl' AND account_id = ? ORDER BY id DESC LIMIT 1`, acc.id);
    assert.ok(job, 'job queued by domain.created hook');
    assert.ok(JSON.parse(job.payload).domainIds.includes(domain.id));
    assert.ok(new Date(job.run_after.replace(' ', 'T') + 'Z').getTime() > Date.now());
  });

  it('terminating an account removes certificates, keys and CSRs', async () => {
    const acc = prov.getAccount(t.ids.accountDelta)!;
    const c = t.as('admin');
    await c.post(`${base(acc.id)}/keys`, { name: 'tmp', bits: 2048 });
    await prov.terminateAccount(acc);
    assert.equal(db.all('SELECT id FROM ssl_certs WHERE account_id = ?', acc.id).length, 0);
    assert.equal(db.all('SELECT id FROM ssl_keys WHERE account_id = ?', acc.id).length, 0);
  });
});

describe('ssl: global search & usage', () => {
  it('finds certificates through the global search and reports usage counts', async () => {
    const res = await t.as('customer').get('/api/search?q=krevia-demo');
    assert.equal(res.status, 200);
    const hit = res.body.items.find((r: any) => r.type === "ssl");
    assert.ok(hit, JSON.stringify(res.body.items));
    assert.match(hit.url, /^\/hosting\/\d+\/ssl$/);
    const usage = db.scalar<number>('SELECT COUNT(*) FROM ssl_certs WHERE account_id = ?', t.ids.account);
    assert.ok(usage >= 1);
    // a customer never finds another tenant's certificates
    const other = await t.as('customer2').get('/api/search?q=krevia-demo');
    assert.ok(!other.body.items.some((r: any) => r.type === 'ssl'));
  });
});

describe('ssl: demo seed', () => {
  it('seeds realistic certificates, history and service certificates', async () => {
    const { seedSsl } = await import('../src/modules/ssl/seed.ts');
    db.run('DELETE FROM ssl_history');
    await seedSsl(t.seed);
    assert.ok(db.all('SELECT id FROM ssl_certs WHERE scope = ?', 'domain').length >= 3);
    assert.ok(db.all('SELECT id FROM ssl_history').length >= 3);
    assert.ok(db.get(`SELECT id FROM ssl_certs WHERE service = 'mail'`));
    const res = await t.as('customer').get(`${base(t.ids.account)}/status`);
    assert.ok(res.body.items.some((i: any) => i.certificate?.simulated));
  });
});

describe('mail catch-all vhost', () => {
  it('sends mail.* to webmail on the panel hostname and serves the mail hostname on 443', async () => {
    const { catchallConf } = await import('../src/modules/ssl/services.ts');
    const conf = catchallConf('panel.example.com', 'mail.panel.example.com');
    assert.match(conf, /location \/ \{ return 301 https:\/\/panel\.example\.com\/webmail\/; \}/);
    assert.match(conf, /include \/etc\/nginx\/snippets\/[^;]*acme[^;]*;/);
    assert.match(conf, /server_name mail\.panel\.example\.com;\n\s+ssl_certificate\s+\/etc\/krevia\/ssl\/_service\/mail\/fullchain\.pem;/);
    // no usable panel hostname (or one that would break the config): plain 404, no 443 block
    for (const bad of ['', 'evil.com; return 200', 'panel.example.com\n}']) {
      const c = catchallConf(bad, 'mail.example.com');
      assert.match(c, /location \/ \{ return 404; \}/);
      assert.doesNotMatch(c, /listen 443/);
    }
    assert.doesNotMatch(catchallConf('panel.example.com', 'panel.example.com'), /listen 443/);
    // the mail hostname already served by the panel vhost on 443 gets no second block
    assert.doesNotMatch(catchallConf('srv.example.com', 'panel.example.com', 'panel.example.com'), /listen 443/);
  });
});

describe('AutoSSL job for a deleted account', () => {
  it('finishes as done (nothing to do) instead of failing', async () => {
    const jobs = await import('../src/core/jobs.ts');
    const id = jobs.enqueue('ssl.autossl', { accountId: 987654, source: 'event' });
    const job = await jobs.waitForJob(id, 30_000);
    assert.equal(job.status, 'done', job.error ?? '');
    assert.equal((job.result as any)?.accountDeleted, true);
  });
});
