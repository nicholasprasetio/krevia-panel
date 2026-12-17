import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setupTest, type TestContext } from './helpers.ts';

let t: TestContext;
let dbm: typeof import('../src/core/db.ts');
let sysm: typeof import('../src/core/system.ts');
let util: typeof import('../src/modules/security/util.ts');
let mal: typeof import('../src/modules/security/malware.ts');
let evm: typeof import('../src/core/events.ts');
let ssh: typeof import('../src/modules/security/sshkeys.ts');
let agus: Awaited<ReturnType<TestContext['login']>>;

before(async () => {
  t = await setupTest({ only: ['security'] });
  dbm = await import('../src/core/db.ts');
  sysm = await import('../src/core/system.ts');
  util = await import('../src/modules/security/util.ts');
  mal = await import('../src/modules/security/malware.ts');
  evm = await import('../src/core/events.ts');
  ssh = await import('../src/modules/security/sshkeys.ts');
  agus = await t.login('agus', (await import('../src/core/demo.ts')).DEMO_CUSTOMER_PASSWORD);
});
after(async () => {
  await t.close();
});

const A = (id: number | string = t?.ids.account) => `/api/accounts/${id}/security`;
const cmds = (command: string) => dbm.all<any>('SELECT * FROM system_commands WHERE command = ? ORDER BY id', command);
const cmdText = (command: string) => cmds(command).map((c) => `${c.command} ${c.args}`).join('\n');
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
/** valid-looking ed25519 public key, deterministic from a seed byte */
function pubKey(seed: number, comment = 'test@host') {
  const type = Buffer.from('ssh-ed25519');
  const raw = Buffer.alloc(32, seed);
  return `ssh-ed25519 ${Buffer.concat([u32(type.length), type, u32(32), raw]).toString('base64')} ${comment}`;
}
async function siteConf(domain: string): Promise<string> {
  const dir = '/etc/nginx/sites-enabled';
  for (const f of await sysm.sys.readDir(dir)) {
    const text = await sysm.sys.readFile(`${dir}/${f}`);
    if (text && text.includes(`site=${domain} `)) return text;
  }
  return '';
}
const homeFile = (rel: string, acc = 'kreviademo') => `/home/${acc}/${rel}`;

describe('security: util (IP maths)', () => {
  it('normalizes IPs and CIDRs', () => {
    assert.equal(util.normalizeIpOrCidr('203.0.113.9/24'), '203.0.113.0/24');
    assert.equal(util.normalizeIpOrCidr('203.0.113.9/32'), '203.0.113.9');
    assert.equal(util.normalizeIpOrCidr('2001:DB8::1'), '2001:db8::1');
    assert.equal(util.normalizeIpOrCidr('::ffff:1.2.3.4'), '1.2.3.4');
    assert.equal(util.normalizeIpOrCidr('999.1.1.1'), null);
    assert.equal(util.normalizeIpOrCidr('1.2.3.4/33'), null);
    assert.equal(util.normalizeIpOrCidr('abc'), null);
  });
  it('matches IPs against CIDRs and ranges', () => {
    assert.ok(util.ipInCidr('10.1.2.3', '10.1.0.0/16'));
    assert.ok(!util.ipInCidr('10.2.2.3', '10.1.0.0/16'));
    assert.ok(!util.ipInCidr('2001:db8::1', '10.1.0.0/16'));
    assert.ok(util.ipInCidr('2001:db8::5', '2001:db8::/32'));
    assert.deepEqual(util.rangeToCidrs('10.0.0.0', '10.0.0.255'), ['10.0.0.0/24']);
    assert.deepEqual(util.rangeToCidrs('10.0.0.1', '10.0.0.2'), ['10.0.0.1', '10.0.0.2']);
    assert.equal(util.rangeToCidrs('10.0.0.9', '10.0.0.1'), null);
    assert.ok(util.isCatchAll('0.0.0.0/0'));
    assert.ok(!util.isCatchAll('10.0.0.0/8'));
    assert.ok(util.cidrOverlaps('10.0.0.0/8', '10.2.3.4'));
  });
  it('serialises work per key', async () => {
    const order: number[] = [];
    await Promise.all([1, 2, 3].map((n) => util.withLock('k', async () => { await new Promise((r) => setTimeout(r, 10 - n * 3)); order.push(n); })));
    assert.deepEqual(order, [1, 2, 3]);
  });
});

describe('security: access control', () => {
  it('requires login', async () => {
    assert.equal((await t.anonymous.get(`${A()}/overview`)).status, 401);
    assert.equal((await t.anonymous.get('/api/admin/security/firewall')).status, 401);
  });
  it('customer cannot use admin routes (403)', async () => {
    for (const url of ['/api/admin/security/firewall', '/api/admin/security/fail2ban', '/api/admin/security/panel', '/api/admin/security/ssh-server', '/api/admin/security/advisor', '/api/admin/security/modsecurity']) {
      assert.equal((await t.as('customer').get(url)).status, 403, url);
    }
    assert.equal((await t.as('customer').get('/api/admin/security/malware')).status, 403);
  });
  it('reseller cannot use server-wide routes (403) but may read malware', async () => {
    for (const url of ['/api/admin/security/firewall', '/api/admin/security/fail2ban', '/api/admin/security/panel', '/api/admin/security/ssh-server', '/api/admin/security/advisor']) {
      assert.equal((await t.as('admin').get(url)).status, 403, url);
    }
    assert.equal((await t.as('admin').get('/api/admin/security/malware')).status, 200);
  });
  it('customer gets 404 on a foreign account for every area', async () => {
    const b = t.ids.accountBeta;
    for (const p of ['overview', 'blocked-ips', 'ai-bots', 'modsecurity', 'modsecurity/events', 'ssh', 'ssh/keys', 'malware']) {
      assert.equal((await t.as('customer').get(`${A(b)}/${p}`)).status, 404, p);
    }
    assert.equal((await t.as('customer').post(`${A(b)}/blocked-ips`, { ip: '203.0.113.1' })).status, 404);
  });
  it('a read-only API token can read but never mutate', async () => {
    const token = 'kp_ro_security_test_token_0123456789';
    const owner = dbm.get<any>('SELECT owner_id FROM accounts WHERE id = ?', t.ids.account).owner_id;
    const { sha256 } = await import('../src/core/util.ts');
    dbm.insert('api_tokens', { user_id: owner, name: 'ro-test', token_hash: sha256(token), token_prefix: 'kp_ro_', read_only: 1 });
    const h = { authorization: `Bearer ${token}` };
    assert.equal((await t.anonymous.get(`${A()}/blocked-ips`, h)).status, 200);
    assert.equal((await t.anonymous.post(`${A()}/blocked-ips`, { ip: '203.0.113.2' }, h)).status, 403);
    assert.equal((await t.anonymous.post(`${A()}/ssh/keys/import`, { name: 'ro', public_key: pubKey(99) }, h)).status, 403);
    assert.equal((await t.anonymous.post(`${A()}/malware/scan`, {}, h)).status, 403);
    dbm.run("DELETE FROM api_tokens WHERE name = 'ro-test'");
  });
});

describe('security: overview / score card', () => {
  it('returns a score, grade and checks', async () => {
    const res = await t.as('customer').get(`${A()}/overview`);
    assert.equal(res.status, 200);
    assert.ok(res.body.score >= 0 && res.body.score <= 100);
    assert.match(res.body.grade, /^[A-E]$/);
    assert.ok(res.body.checks.some((c: any) => c.key === 'ssl'));
    assert.ok(res.body.checks.every((c: any) => c.title.id && c.title.en));
    assert.equal(typeof res.body.counts.blocked_ips, 'number');
  });
  it('reseller sees own customer, super admin sees all, reseller blocked on unmanaged', async () => {
    assert.equal((await t.as('admin').get(`${A(t.ids.accountBeta)}/overview`)).status, 200);
    assert.equal((await t.as('superAdmin').get(`${A()}/overview`)).status, 200);
    assert.equal((await t.as('admin').get(`${A(t.ids.accountZeta)}/overview`)).status, 404);
  });
});

describe('security: IP blocker', () => {
  it('blocks a single IP and writes an nginx deny', async () => {
    const res = await t.as('customer').post(`${A()}/blocked-ips`, { ip: '203.0.113.7', note: 'Spammer' });
    assert.equal(res.status, 201);
    assert.equal(res.body.items.length, 1);
    assert.equal(res.body.items[0].ip, '203.0.113.7');
    const conf = await siteConf('krevia-demo.id');
    assert.match(conf, /deny 203\.0\.113\.7;/);
  });
  it('normalises CIDR, expands ranges and skips duplicates', async () => {
    const a = await t.as('customer').post(`${A()}/blocked-ips`, { ip: '198.51.100.77/24' });
    assert.equal(a.body.items[0].ip, '198.51.100.0/24');
    const b = await t.as('customer').post(`${A()}/blocked-ips`, { ip: '192.0.2.10-192.0.2.13' });
    assert.equal(b.status, 201, JSON.stringify(b.body));
    assert.deepEqual(b.body.items.map((i: any) => i.ip), ['192.0.2.10/31', '192.0.2.12/31']);
    const dup = await t.as('customer').post(`${A()}/blocked-ips`, { ip: '203.0.113.7' });
    assert.equal(dup.status, 409);
    const part = await t.as('customer').post(`${A()}/blocked-ips`, { ip: '192.0.2.10-192.0.2.13' });
    assert.equal(part.body.items.length, 0);
    assert.equal(part.body.skipped.length, 2);
  });
  it('supports IPv6', async () => {
    const res = await t.as('customer').post(`${A()}/blocked-ips`, { ip: '2001:DB8:0:0:0:0:0:99' });
    assert.equal(res.status, 201);
    assert.equal(res.body.items[0].ip, '2001:db8::99');
  });
  it('validates input', async () => {
    assert.equal((await t.as('customer').post(`${A()}/blocked-ips`, { ip: 'not-an-ip' })).status, 400);
    assert.equal((await t.as('customer').post(`${A()}/blocked-ips`, { ip: '0.0.0.0/0' })).status, 400);
    assert.equal((await t.as('customer').post(`${A()}/blocked-ips`, { ip: '10.0.0.1-10.0.0.0' })).status, 400);
    assert.equal((await t.as('customer').post(`${A()}/blocked-ips`, {})).status, 400);
  });
  it('refuses to block the server IP', async () => {
    const server = dbm.get<any>("SELECT value FROM settings WHERE key = 'server'");
    const ip = JSON.parse(server.value).ip_address;
    if (ip) assert.equal((await t.as('customer').post(`${A()}/blocked-ips`, { ip })).status, 400);
  });
  it('lists with search and pagination', async () => {
    const all = await t.as('customer').get(`${A()}/blocked-ips?perPage=2`);
    assert.equal(all.status, 200);
    assert.equal(all.body.items.length, 2);
    assert.ok(all.body.total >= 5);
    const q = await t.as('customer').get(`${A()}/blocked-ips?search=Spammer`);
    assert.equal(q.body.total, 1);
  });
  it('removes one and many entries and updates nginx', async () => {
    const list = await t.as('customer').get(`${A()}/blocked-ips?perPage=100`);
    const one = list.body.items.find((i: any) => i.ip === '203.0.113.7');
    assert.equal((await t.as('customer').delete(`${A()}/blocked-ips/${one.id}`)).status, 200);
    assert.doesNotMatch(await siteConf('krevia-demo.id'), /deny 203\.0\.113\.7;/);
    assert.equal((await t.as('customer').delete(`${A()}/blocked-ips/${one.id}`)).status, 404);
    const rest = list.body.items.filter((i: any) => i.id !== one.id).map((i: any) => i.id);
    const bulk = await t.as('customer').post(`${A()}/blocked-ips/remove`, { ids: rest });
    assert.equal(bulk.body.removed, rest.length);
    assert.equal((await t.as('customer').get(`${A()}/blocked-ips`)).body.total, 0);
  });
  it('reseller manages own customer account, not others', async () => {
    assert.equal((await t.as('admin').post(`${A(t.ids.accountBeta)}/blocked-ips`, { ip: '203.0.113.50' })).status, 201);
    assert.equal((await t.as('admin').post(`${A(t.ids.accountZeta)}/blocked-ips`, { ip: '203.0.113.50' })).status, 404);
    assert.equal((await t.as('customer2').get(`${A(t.ids.accountBeta)}/blocked-ips`)).body.total, 1);
  });
  it('writes are refused (423) on a suspended account, reads are fine', async () => {
    assert.equal((await agus.post(`${A(t.ids.accountEpsilon)}/blocked-ips`, { ip: '203.0.113.60' })).status, 423);
    assert.equal((await agus.get(`${A(t.ids.accountEpsilon)}/blocked-ips`)).status, 200);
  });
});

describe('security: SSH keys', () => {
  let generatedId = 0;
  it('shows SSH access info', async () => {
    const res = await t.as('customer').get(`${A()}/ssh`);
    assert.equal(res.status, 200);
    assert.equal(res.body.username, 'kreviademo');
    assert.equal(res.body.port, 22);
    assert.match(res.body.command, /^ssh -p 22 kreviademo@/);
    assert.equal(res.body.authorized_keys_path, '/home/kreviademo/.ssh/authorized_keys');
  });
  it('generates an ed25519 key, authorizes it and reveals the private key once', async () => {
    const res = await t.as('customer').post(`${A()}/ssh/keys/generate`, { name: 'laptop', type: 'ed25519' });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    generatedId = res.body.id;
    assert.equal(res.body.type, 'ssh-ed25519');
    assert.equal(res.body.authorized, true);
    assert.equal(res.body.private_available, true);
    assert.match(res.body.fingerprint, /^SHA256:/);
    const ak = await sysm.sys.readFile(homeFile('.ssh/authorized_keys'));
    assert.ok(ak?.includes(res.body.public_key.split(' ')[1]));
    const priv = await t.as('customer').post(`${A()}/ssh/keys/${generatedId}/private`, {});
    assert.equal(priv.status, 200);
    assert.match(priv.body.private_key, /BEGIN OPENSSH PRIVATE KEY/);
    assert.equal((await t.as('customer').post(`${A()}/ssh/keys/${generatedId}/private`, {})).status, 404);
    // the private key never leaks in lists
    const list = await t.as('customer').get(`${A()}/ssh/keys`);
    assert.doesNotMatch(JSON.stringify(list.body), /PRIVATE KEY/);
  });
  it('keeps .ssh permissions strict', { skip: process.platform === 'win32' }, async () => {
    const dir = await sysm.sys.stat(homeFile('.ssh'));
    const file = await sysm.sys.stat(homeFile('.ssh/authorized_keys'));
    assert.equal((dir!.mode & 0o777).toString(8), '700');
    assert.equal((file!.mode & 0o777).toString(8), '600');
  });
  it('generates an RSA key with passphrase and rejects bad input', async () => {
    const res = await t.as('customer').post(`${A()}/ssh/keys/generate`, { name: 'rsa-key', type: 'rsa', bits: 2048, passphrase: 'rahasia-panjang', authorize: false });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.type, 'ssh-rsa');
    assert.equal(res.body.authorized, false);
    assert.equal((await t.as('customer').post(`${A()}/ssh/keys/generate`, { name: 'laptop' })).status, 409);
    assert.equal((await t.as('customer').post(`${A()}/ssh/keys/generate`, { name: 'bad name!' })).status, 400);
    assert.equal((await t.as('customer').post(`${A()}/ssh/keys/generate`, { name: 'x', passphrase: 'abc' })).status, 400);
    assert.equal((await t.as('customer').post(`${A()}/ssh/keys/generate`, { name: 'y', type: 'rsa', bits: 512 })).status, 400);
  });
  it('imports a public key, rejects duplicates and garbage', async () => {
    const line = pubKey(7, 'andi@kantor');
    const res = await t.as('customer').post(`${A()}/ssh/keys/import`, { name: 'kantor', public_key: line });
    assert.equal(res.status, 201);
    assert.equal(res.body.origin, 'imported');
    assert.equal((await t.as('customer').post(`${A()}/ssh/keys/import`, { name: 'kantor2', public_key: line })).status, 409);
    assert.equal((await t.as('customer').post(`${A()}/ssh/keys/import`, { name: 'x', public_key: 'ssh-ed25519 AAAA nonsense' })).status, 400);
    assert.equal((await t.as('customer').post(`${A()}/ssh/keys/import`, { name: 'x', public_key: `${pubKey(8)}\n${pubKey(9)}` })).status, 400);
    assert.equal((await t.as('customer').post(`${A()}/ssh/keys/import`, { name: 'x', public_key: `command="rm -rf /" ${pubKey(10)}` })).status, 400);
  });
  it('authorizes and deauthorizes (idempotent)', async () => {
    const d = await t.as('customer').post(`${A()}/ssh/keys/${generatedId}/deauthorize`, {});
    assert.equal(d.body.authorized, false);
    assert.equal(d.body.changed, true);
    assert.equal((await t.as('customer').post(`${A()}/ssh/keys/${generatedId}/deauthorize`, {})).body.changed, false);
    const ak = await sysm.sys.readFile(homeFile('.ssh/authorized_keys'));
    assert.ok(!ak?.includes(d.body.public_key.split(' ')[1]));
    assert.equal((await t.as('customer').post(`${A()}/ssh/keys/${generatedId}/authorize`, {})).body.changed, true);
    assert.equal((await t.as('customer').post(`${A()}/ssh/keys/${generatedId}/authorize`, {})).body.changed, false);
    const pub = await t.as('customer').get(`${A()}/ssh/keys/${generatedId}/public`);
    assert.equal(pub.body.filename, 'laptop.pub');
  });
  it('lists keys that were added outside the panel as external and can remove them', async () => {
    const ext = pubKey(42, 'handmade');
    const cur = (await sysm.sys.readFile(homeFile('.ssh/authorized_keys'))) ?? '';
    await sysm.sys.writeFile(homeFile('.ssh/authorized_keys'), cur + ext + '\n', { mode: 0o600 });
    const list = await t.as('customer').get(`${A()}/ssh/keys`);
    assert.equal(list.body.external.length, 1);
    const fp = list.body.external[0].fingerprint;
    assert.equal((await t.as('customer').post(`${A()}/ssh/external/remove`, { fingerprint: fp })).status, 200);
    assert.equal((await t.as('customer').post(`${A()}/ssh/external/remove`, { fingerprint: fp })).status, 404);
    assert.equal((await t.as('customer').post(`${A()}/ssh/external/remove`, { fingerprint: 'nope' })).status, 400);
  });
  it('deletes a key and removes it from authorized_keys', async () => {
    const pub = (await t.as('customer').get(`${A()}/ssh/keys/${generatedId}/public`)).body.public_key.split(' ')[1];
    assert.equal((await t.as('customer').delete(`${A()}/ssh/keys/${generatedId}`)).status, 200);
    assert.ok(!(await sysm.sys.readFile(homeFile('.ssh/authorized_keys')))?.includes(pub));
    assert.equal((await t.as('customer').get(`${A()}/ssh/keys/${generatedId}/public`)).status, 404);
  });
  it("cannot touch another account's keys", async () => {
    const mine = (await t.as('customer').get(`${A()}/ssh/keys`)).body.items[0];
    // key id belongs to kreviademo, requested through kreviagamma (same owner) -> not found
    assert.equal((await t.as('customer').get(`${A(t.ids.accountGamma)}/ssh/keys/${mine.id}/public`)).status, 404);
    assert.equal((await t.as('customer2').get(`${A()}/ssh/keys`)).status, 404);
  });
  it('enforces the key limit (403)', async () => {
    const have = Number(dbm.scalar('SELECT COUNT(*) FROM sec_ssh_keys WHERE account_id = ?', t.ids.account));
    for (let i = have; i < 20; i++) {
      const r = await t.as('customer').post(`${A()}/ssh/keys/import`, { name: `bulk${i}`, public_key: pubKey(100 + i), authorize: false });
      assert.equal(r.status, 201);
    }
    assert.equal((await t.as('customer').post(`${A()}/ssh/keys/import`, { name: 'one-too-many', public_key: pubKey(200), authorize: false })).status, 403);
  });
  it('respects a package that disables SSH (403) and suspended accounts (423)', async () => {
    const acc = dbm.get<any>('SELECT package_id FROM accounts WHERE id = ?', t.ids.accountGamma);
    const pkg = dbm.get<any>('SELECT disabled_features FROM packages WHERE id = ?', acc.package_id);
    dbm.run("UPDATE packages SET disabled_features = '[\"ssh\"]' WHERE id = ?", acc.package_id);
    assert.equal((await t.as('customer').get(`${A(t.ids.accountGamma)}/ssh/keys`)).status, 403);
    dbm.run('UPDATE packages SET disabled_features = ? WHERE id = ?', pkg.disabled_features, acc.package_id);
    assert.equal((await t.as('customer').get(`${A(t.ids.accountGamma)}/ssh/keys`)).status, 200);
    assert.equal((await agus.post(`${A(t.ids.accountEpsilon)}/ssh/keys/import`, { name: 'z', public_key: pubKey(5) })).status, 423);
  });
  it('appends a panel key without dropping or gluing an existing authorized_keys line', async () => {
    const account = dbm.get<any>('SELECT * FROM accounts WHERE username = ?', 'kreviagamma')!;
    const file = homeFile('.ssh/authorized_keys', 'kreviagamma');
    const platform = pubKey(3, 'platform-keep');
    const panel = pubKey(77, 'panel-key');
    const handmade = pubKey(9, 'handmade');
    await sysm.sys.mkdir(homeFile('.ssh', 'kreviagamma'), { mode: 0o700 });
    await sysm.sys.writeFile(file, platform, { mode: 0o600 });
    assert.equal(await ssh.authorizeKey(account, platform), false, 'key body already present');
    assert.equal(await sysm.sys.readFile(file), platform, 'already-present key must not rewrite the file');
    assert.equal(await ssh.deauthorizeKey(account, platform.split(' ')[1]!), false, 'unmarked key is not panel-owned');
    assert.equal(await sysm.sys.readFile(file), platform);
    assert.equal(await ssh.authorizeKey(account, panel), true);
    if (process.platform !== 'win32') {
      const dir = await sysm.sys.stat(homeFile('.ssh', 'kreviagamma'));
      const st = await sysm.sys.stat(file);
      assert.equal((dir!.mode & 0o777).toString(8), '700');
      assert.equal((st!.mode & 0o777).toString(8), '600');
    }
    let ak = (await sysm.sys.readFile(file))!;
    assert.ok(ak.startsWith(`${platform}\n`), ak);
    assert.ok(ak.includes(`# krevia-panel\n${panel}\n`), ak);
    assert.equal(ak.includes(`${platform}ssh-`), false);
    assert.equal(ak.includes(`${platform}#`), false);
    const once = ak;
    assert.equal(await ssh.authorizeKey(account, panel), false);
    assert.equal(await sysm.sys.readFile(file), once);
    await sysm.sys.writeFile(file, once + handmade + '\n', { mode: 0o600 });
    const fp = ssh.parsePublicKeyLine(handmade)!.fingerprint;
    assert.equal(await ssh.deauthorizeFingerprint(account, fp), true);
    ak = (await sysm.sys.readFile(file))!;
    assert.ok(ak.includes(platform));
    assert.ok(ak.includes(panel.split(' ')[1]!));
    assert.equal(ak.includes(handmade.split(' ')[1]!), false);
    assert.equal(await ssh.deauthorizeFingerprint(account, ssh.parsePublicKeyLine(panel)!.fingerprint), false, 'marked panel key is not removed as external');
    assert.equal(await ssh.deauthorizeKey(account, panel.split(' ')[1]!), true);
    ak = (await sysm.sys.readFile(file))!;
    assert.ok(ak.includes(platform));
    assert.equal(ak.includes(panel.split(' ')[1]!), false);
    assert.equal(ak.includes('# krevia-panel'), false);
  });
  it('does not write /root/.ssh when adding a hosting key', async () => {
    const account = dbm.get<any>('SELECT * FROM accounts WHERE username = ?', 'kreviagamma')!;
    const platform = `${pubKey(4, 'krevia-dewacloud')}\n`;
    await sysm.sys.mkdir('/root/.ssh', { mode: 0o700 });
    await sysm.sys.writeFile('/root/.ssh/authorized_keys', platform, { mode: 0o600 });
    await sysm.sys.writeFile('/root/.ssh/id_rsa', 'PLATFORM PRIVATE KEY\n', { mode: 0o600 });
    await assert.rejects(() => ssh.authorizeKey({ ...account, home_dir: '/root' }, pubKey(5, 'nope')));
    await assert.rejects(() => ssh.deauthorizeKey({ ...account, home_dir: '/root' }, 'AAAA'));
    const git = await import('../src/modules/devtools/git.ts');
    await assert.rejects(() => git.createKey({ ...account, home_dir: '/root' }, 'dewacloud'));
    assert.equal(await sysm.sys.readFile('/root/.ssh/authorized_keys'), platform);
    assert.equal(await sysm.sys.readFile('/root/.ssh/id_rsa'), 'PLATFORM PRIVATE KEY\n');
    assert.deepEqual((await sysm.sys.readDir('/root/.ssh')).sort(), ['authorized_keys', 'id_rsa']);
    // later sshd lock-out checks treat any key in this file as root access; put the sandbox back
    await sysm.sys.remove('/root/.ssh/authorized_keys');
    await sysm.sys.remove('/root/.ssh/id_rsa');
    const blocked = '/home/kreviagamma-unreadable/.ssh/authorized_keys';
    await sysm.sys.mkdir(blocked, { mode: 0o700 });
    await assert.rejects(() => ssh.authorizeKey({ ...account, id: account.id + 50, home_dir: '/home/kreviagamma-unreadable' }, pubKey(6, 'x')));
    assert.equal((await sysm.sys.stat(blocked))?.isDirectory(), true);
  });
  it('deploy scripts do not write authorized_keys or /root/.ssh', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = path.join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (name.endsWith('.sh')) files.push(p);
      }
    };
    walk(path.join(root, 'deploy'));
    assert.ok(files.length >= 4);
    for (const file of files) {
      const code = readFileSync(file, 'utf8')
        .split('\n')
        .map((line) => line.replace(/#.*/, ''))
        .join('\n');
      assert.equal(/authorized_keys|\/root\/\.ssh/.test(code), false, file);
    }
  });
  it('parses public keys and fingerprints', () => {
    const p = ssh.parsePublicKeyLine(pubKey(1, 'c'));
    assert.ok(p);
    assert.equal(p!.type, 'ssh-ed25519');
    assert.match(p!.fingerprint, /^SHA256:[A-Za-z0-9+/]{43}$/);
    assert.equal(ssh.parsePublicKeyLine('garbage'), null);
    assert.equal(ssh.parsePublicKeyLine('ssh-rsa AAAA'), null);
  });
});

describe('security: AI bot blocking', () => {
  let domainId = 0;
  it('lists the catalogue and the account sites', async () => {
    const res = await t.as('customer').get(`${A()}/ai-bots`);
    assert.equal(res.status, 200);
    assert.ok(res.body.catalog.some((b: any) => b.key === 'gptbot'));
    assert.ok(res.body.catalog.some((b: any) => b.key === 'claudebot'));
    assert.ok(res.body.catalog.find((b: any) => b.key === 'google-extended').robots_only);
    assert.ok(res.body.domains.length >= 1);
    domainId = res.body.domains.find((d: any) => d.name === 'krevia-demo.id').id;
  });
  it('enables blocking: nginx user-agent deny + robots hint', async () => {
    const res = await t.as('customer').put(`${A()}/ai-bots/${domainId}`, { enabled: true, bots: ['gptbot', 'claudebot', 'ccbot'], robots_hint: true });
    assert.equal(res.status, 200);
    const conf = await siteConf('krevia-demo.id');
    assert.match(conf, /GPTBot\|ClaudeBot\|CCBot|GPTBot/);
    assert.match(conf, /return 403/);
    assert.match(conf, /X-Robots-Tag/);
    const list = await t.as('customer').get(`${A()}/ai-bots`);
    assert.equal(list.body.domains.find((d: any) => d.id === domainId).enabled, true);
  });
  it('disables blocking and removes the nginx rules', async () => {
    assert.equal((await t.as('customer').put(`${A()}/ai-bots/${domainId}`, { enabled: false, bots: [] })).status, 200);
    assert.doesNotMatch(await siteConf('krevia-demo.id'), /GPTBot/);
  });
  it('validates bots and domain ownership', async () => {
    assert.equal((await t.as('customer').put(`${A()}/ai-bots/${domainId}`, { enabled: true, bots: ['nope-bot'] })).status, 400);
    assert.equal((await t.as('customer').put(`${A()}/ai-bots/${domainId}`, { enabled: true, bots: [] })).status, 400);
    const foreign = dbm.get<any>('SELECT id FROM domains WHERE account_id = ?', t.ids.accountBeta);
    assert.equal((await t.as('customer').put(`${A()}/ai-bots/${foreign.id}`, { enabled: true, bots: ['gptbot'] })).status, 404);
    assert.equal((await agus.put(`${A(t.ids.accountEpsilon)}/ai-bots/${dbm.get<any>('SELECT id FROM domains WHERE account_id = ?', t.ids.accountEpsilon).id}`, { enabled: true, bots: ['gptbot'] })).status, 423);
  });
  it('applies to all sites and generates robots.txt', async () => {
    const res = await t.as('customer').post(`${A()}/ai-bots/apply-all`, { enabled: true, bots: ['gptbot', 'bytespider'], robots_hint: false });
    assert.equal(res.status, 200);
    assert.ok(res.body.domains >= 1);
    const robots = await t.as('customer').get(`${A()}/ai-bots/${domainId}/robots-txt`);
    assert.match(robots.body.robots_txt, /User-agent: GPTBot\nDisallow: \//);
    assert.match(robots.body.robots_txt, /User-agent: Bytespider/);
    assert.doesNotMatch(await siteConf('krevia-demo.id'), /X-Robots-Tag/);
  });
});

describe('security: ModSecurity', () => {
  let domainId = 0;
  before(async () => {
    domainId = (await t.as('customer').get(`${A()}/modsecurity`)).body.domains.find((d: any) => d.name === 'krevia-demo.id').id;
  });
  it('is unavailable to customers until the admin enables it', async () => {
    const st = await t.as('customer').get(`${A()}/modsecurity`);
    assert.equal(st.body.available, false);
    assert.equal((await t.as('customer').put(`${A()}/modsecurity/${domainId}`, { enabled: true })).status, 409);
  });
  it('admin enables ModSecurity globally (config written, nginx -t run)', async () => {
    const res = await t.as('superAdmin').put('/api/admin/security/modsecurity', { enabled: true, mode: 'On', crs: true, paranoia: 2, anomaly_threshold: 5 });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const conf = await sysm.sys.readFile('/etc/nginx/krevia/modsec/main.conf');
    assert.match(conf!, /SecRuleEngine On/);
    assert.match(conf!, /setvar:tx\.paranoia_level=2/);
    // CRS 3.3 needs crs-setup.conf BEFORE the rules (rule 901001 denies everything otherwise)
    assert.ok(conf!.indexOf('Include /etc/modsecurity/crs/crs-setup.conf') > 0);
    assert.ok(conf!.indexOf('crs-setup.conf') < conf!.indexOf('/usr/share/modsecurity-crs/rules/*.conf'));
    // rules are loaded once at http{} level, not per vhost
    assert.match((await sysm.sys.readFile('/etc/nginx/conf.d/krevia-modsec.conf'))!, /modsecurity_rules_file \/etc\/nginx\/krevia\/modsec\/main\.conf;/);
    assert.match(cmdText('nginx'), /-t/);
    const st = await t.as('superAdmin').get('/api/admin/security/modsecurity');
    assert.equal(st.body.settings.enabled, true);
    assert.deepEqual(st.body.packages, ['libnginx-mod-http-modsecurity', 'modsecurity-crs']);
  });
  it('validates global settings', async () => {
    assert.equal((await t.as('superAdmin').put('/api/admin/security/modsecurity', { paranoia: 9 })).status, 400);
    assert.equal((await t.as('superAdmin').put('/api/admin/security/modsecurity', { mode: 'Off' })).status, 400);
    assert.equal((await t.as('admin').put('/api/admin/security/modsecurity', { enabled: false })).status, 403);
  });
  it('customer turns ModSecurity on for a site and disables a rule', async () => {
    const res = await t.as('customer').put(`${A()}/modsecurity/${domainId}`, { enabled: true, disabled_rules: [942100, 942100, 920350] });
    assert.equal(res.status, 200);
    assert.equal(res.body.enabled, true);
    const conf = await siteConf('krevia-demo.id');
    assert.match(conf, /modsecurity on;/);
    assert.doesNotMatch(conf, /modsecurity_rules_file/);
    assert.match(conf, /SecRuleRemoveById 942100 920350/);
    assert.equal((await t.as('customer').put(`${A()}/modsecurity/${domainId}`, { enabled: true, disabled_rules: ['x'] })).status, 400);
  });
  it('shows simulated events to customer and admin', async () => {
    const mine = await t.as('customer').get(`${A()}/modsecurity/events`);
    assert.equal(mine.status, 200);
    assert.ok(Array.isArray(mine.body.items));
    assert.equal((await t.as('superAdmin').get('/api/admin/security/modsecurity/events')).status, 200);
  });
  it('turning it off globally removes the directives', async () => {
    assert.equal((await t.as('superAdmin').put('/api/admin/security/modsecurity', { enabled: false })).status, 200);
    assert.doesNotMatch(await siteConf('krevia-demo.id'), /modsecurity on;/);
    assert.equal(await sysm.sys.exists('/etc/nginx/conf.d/krevia-modsec.conf'), false);
  });
});

describe('security: malware scanner', () => {
  const eicarPath = '/home/kreviademo/public_html/uploads/eicar.com.php';
  let threatId = 0;
  it('scans an account in the background and finds a test signature', async () => {
    await sysm.sys.writeFile(eicarPath, mal.EICAR, { mode: 0o644, mkdir: true });
    await sysm.sys.writeFile('/home/kreviademo/public_html/index.php', '<?php echo "halo";', { mode: 0o644, mkdir: true });
    const res = await t.as('customer').post(`${A()}/malware/scan`, {});
    assert.equal(res.status, 202);
    assert.ok(res.body.job.id);
    const job = await t.waitForJob(res.body.job.id);
    assert.equal(job.status, 'done');
    const list = await t.as('customer').get(`${A()}/malware`);
    assert.equal(list.status, 200);
    assert.equal(list.body.open_threats, 1);
    assert.equal(list.body.items[0].signature, 'Win.Test.EICAR_HDB-1');
    assert.equal(list.body.items[0].relative_path, 'public_html/uploads/eicar.com.php');
    assert.equal(list.body.last_scan.infected, 1);
    assert.ok(list.body.last_scan.files_scanned >= 2);
    threatId = list.body.items[0].id;
  });
  it('rate-limits customer rescans and blocks overlapping scans', async () => {
    assert.equal((await t.as('customer').post(`${A()}/malware/scan`, {})).status, 429);
  });
  it('customer quarantines the file; it moves out of the home', async () => {
    const res = await t.as('customer').post(`${A()}/malware/threats/${threatId}/quarantine`, {});
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'quarantined');
    assert.equal(await sysm.sys.exists(eicarPath), false);
    const row = dbm.get<any>('SELECT * FROM sec_threats WHERE id = ?', threatId);
    assert.ok(row.quarantine_path.startsWith('/var/lib/krevia/quarantine/'));
    assert.equal(await sysm.sys.exists(row.quarantine_path), true);
    assert.equal((await t.as('customer').post(`${A()}/malware/threats/${threatId}/quarantine`, {})).status, 409);
  });
  it('only staff may restore from quarantine', async () => {
    assert.equal((await t.as('customer').post(`${A()}/malware/threats/${threatId}/restore`, {})).status, 403);
    const res = await t.as('superAdmin').post(`/api/admin/security/malware/threats/${threatId}/restore`, {});
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'restored');
    assert.equal(await sysm.sys.exists(eicarPath), true);
  });
  it('a restored file that is still malicious is detected again by a staff scan', async () => {
    const res = await t.as('superAdmin').post('/api/admin/security/malware/scans', { scope: 'account', account_id: t.ids.account });
    assert.equal(res.status, 202);
    assert.equal((await t.waitForJob(res.body.job.id)).status, 'done');
    const row = dbm.get<any>('SELECT * FROM sec_threats WHERE id = ?', threatId);
    assert.equal(row.status, 'found');
  });
  it('deletes the file', async () => {
    const res = await t.as('customer').post(`${A()}/malware/threats/${threatId}/delete`, {});
    assert.equal(res.body.status, 'deleted');
    assert.equal(await sysm.sys.exists(eicarPath), false);
    assert.equal((await t.as('customer').post(`${A()}/malware/threats/${threatId}/delete`, {})).status, 409);
  });
  it('ignores a false positive and keeps ignoring it on later scans', async () => {
    const p = '/home/kreviademo/public_html/fp.php';
    await sysm.sys.writeFile(p, mal.EICAR, { mode: 0o644, mkdir: true });
    const s = await t.as('superAdmin').post('/api/admin/security/malware/scans', { scope: 'account', account_id: t.ids.account });
    await t.waitForJob(s.body.job.id);
    const th = dbm.get<any>("SELECT * FROM sec_threats WHERE path = ? AND status = 'found'", p);
    assert.equal((await t.as('customer').post(`${A()}/malware/threats/${th.id}/ignore`, {})).body.status, 'ignored');
    const s2 = await t.as('superAdmin').post('/api/admin/security/malware/scans', { scope: 'account', account_id: t.ids.account });
    await t.waitForJob(s2.body.job.id);
    assert.equal(dbm.get<any>('SELECT status FROM sec_threats WHERE id = ?', th.id).status, 'ignored');
    await sysm.sys.remove(p);
  });
  it('rejects bad actions and foreign threats', async () => {
    assert.equal((await t.as('customer').post(`${A()}/malware/threats/${threatId}/explode`, {})).status, 400);
    assert.equal((await t.as('customer').post(`${A()}/malware/threats/99999/delete`, {})).status, 404);
    assert.equal((await t.as('customer').post(`${A(t.ids.accountGamma)}/malware/threats/${threatId}/delete`, {})).status, 404);
  });
  it('detects webshell markers and respects the file-size limit', async () => {
    const shell = '/home/kreviademo/public_html/wp-content/x.php';
    await sysm.sys.writeFile(shell, '<?php eval(base64_decode($_POST["a"]));', { mode: 0o644, mkdir: true });
    const s = await t.as('superAdmin').post('/api/admin/security/malware/scans', { scope: 'account', account_id: t.ids.account });
    await t.waitForJob(s.body.job.id);
    assert.ok(dbm.get<any>("SELECT 1 FROM sec_threats WHERE path = ? AND signature LIKE 'Php.%'", shell));
    await sysm.sys.remove(shell);
  });
  it('admin lists threats scoped by reseller and filters by status/search', async () => {
    const su = await t.as('superAdmin').get('/api/admin/security/malware/threats?perPage=100');
    assert.equal(su.status, 200);
    assert.ok(su.body.total >= 2);
    const filtered = await t.as('superAdmin').get('/api/admin/security/malware/threats?status=deleted&search=eicar');
    assert.ok(filtered.body.items.every((i: any) => i.status === 'deleted' && /eicar/i.test(i.path)));
    const reseller = await t.as('admin').get('/api/admin/security/malware/threats');
    assert.equal(reseller.body.total, 0); // kreviademo is not managed by this reseller
    // the overview never reveals scans of accounts outside the reseller's scope
    const ov = await t.as('admin').get('/api/admin/security/malware');
    const rid = dbm.get<any>('SELECT reseller_id FROM accounts WHERE id = ?', t.ids.accountBeta).reseller_id;
    for (const sc of [ov.body.last_scan, ov.body.running_scan].filter(Boolean)) {
      assert.ok(sc.scope === 'all' || dbm.get<any>('SELECT reseller_id FROM accounts WHERE id = ?', sc.account_id).reseller_id === rid);
    }
    const mine = await t.as('customer').get(`${A()}/malware?search=eicar`);
    assert.equal(mine.status, 200);
    assert.ok(mine.body.items.every((i: any) => /eicar/i.test(i.path) || /eicar/i.test(i.signature)));
    assert.equal((await t.as('admin').post(`/api/admin/security/malware/threats/${threatId}/delete`, {})).status, 404);
  });
  it('reseller can scan own customers only; full scans are super admin only', async () => {
    const ok = await t.as('admin').post('/api/admin/security/malware/scans', { scope: 'account', account_id: t.ids.accountBeta });
    assert.equal(ok.status, 202);
    await t.waitForJob(ok.body.job.id);
    assert.equal((await t.as('admin').post('/api/admin/security/malware/scans', { scope: 'account', account_id: t.ids.account })).status, 404);
    assert.equal((await t.as('admin').post('/api/admin/security/malware/scans', { scope: 'all' })).status, 403);
    assert.equal((await t.as('admin').post('/api/admin/security/malware/scans', { scope: 'account' })).status, 400);
  });
  it('super admin scans all accounts and sees the history', async () => {
    const res = await t.as('superAdmin').post('/api/admin/security/malware/scans', { scope: 'all' });
    assert.equal(res.status, 202);
    const job = await t.waitForJob(res.body.job.id);
    assert.equal(job.status, 'done');
    const scans = await t.as('superAdmin').get('/api/admin/security/malware/scans');
    assert.equal(scans.body.items[0].scope, 'all');
    assert.ok(scans.body.items[0].accounts_scanned >= 5);
    const detail = await t.as('superAdmin').get(`/api/admin/security/malware/scans/${scans.body.items[0].id}`);
    assert.equal(detail.status, 200);
    assert.ok(Array.isArray(detail.body.threats));
    const overview = await t.as('superAdmin').get('/api/admin/security/malware');
    assert.equal(overview.body.installed, true);
    assert.ok(overview.body.last_scan);
  });
  it('bulk actions report per item', async () => {
    const p = '/home/kreviademo/public_html/bulk.php';
    await sysm.sys.writeFile(p, mal.EICAR, { mode: 0o644, mkdir: true });
    const s = await t.as('superAdmin').post('/api/admin/security/malware/scans', { scope: 'account', account_id: t.ids.account });
    await t.waitForJob(s.body.job.id);
    const th = dbm.get<any>("SELECT id FROM sec_threats WHERE path = ? AND status = 'found'", p);
    const res = await t.as('superAdmin').post('/api/admin/security/malware/threats/bulk', { ids: [th.id, 424242], action: 'delete' });
    assert.equal(res.body.done, 1);
    assert.equal(res.body.failed, 1);
    assert.equal(await sysm.sys.exists(p), false);
  });
  it('auto quarantine puts new findings straight into quarantine', async () => {
    assert.equal((await t.as('superAdmin').put('/api/admin/security/malware/settings', { auto_quarantine: true })).status, 200);
    const p = '/home/kreviademo/public_html/auto.php';
    await sysm.sys.writeFile(p, mal.EICAR, { mode: 0o644, mkdir: true });
    const s = await t.as('superAdmin').post('/api/admin/security/malware/scans', { scope: 'account', account_id: t.ids.account });
    await t.waitForJob(s.body.job.id);
    assert.equal(dbm.get<any>('SELECT status FROM sec_threats WHERE path = ?', p).status, 'quarantined');
    assert.equal(await sysm.sys.exists(p), false);
    await t.as('superAdmin').put('/api/admin/security/malware/settings', { auto_quarantine: false });
  });
  it('settings: validation, permission and signatures update', async () => {
    assert.equal((await t.as('superAdmin').put('/api/admin/security/malware/settings', { schedule: 'hourly' })).status, 400);
    assert.equal((await t.as('superAdmin').put('/api/admin/security/malware/settings', { hour: 30 })).status, 400);
    assert.equal((await t.as('admin').put('/api/admin/security/malware/settings', { schedule: 'daily' })).status, 403);
    const ok = await t.as('superAdmin').put('/api/admin/security/malware/settings', { schedule: 'daily', hour: 2, max_filesize_mb: 10 });
    assert.equal(ok.body.settings.schedule, 'daily');
    const upd = await t.as('superAdmin').post('/api/admin/security/malware/signatures/update', {});
    assert.equal(upd.status, 200);
    assert.ok(cmds('freshclam').length >= 1);
    assert.equal((await t.as('admin').post('/api/admin/security/malware/signatures/update', {})).status, 403);
  });
  it('the schedule tick starts one full scan when due', async () => {
    dbm.run("UPDATE settings SET value = json_set(value, '$.hour', 0, '$.last_scheduled_at', NULL) WHERE key = 'security_malware'");
    const id = await mal.scheduledScanTick();
    assert.ok(id);
    const scan = dbm.get<any>('SELECT * FROM sec_scans WHERE id = ?', id);
    assert.equal(scan.trigger, 'schedule');
    await t.waitForJob(scan.job_id);
    assert.equal(await mal.scheduledScanTick(), null);
    await t.as('superAdmin').put('/api/admin/security/malware/settings', { schedule: 'off' });
  });
  it('refuses actions on files outside the account home', async () => {
    const id = dbm.insert('sec_threats', { account_id: t.ids.account, path: '/etc/passwd', signature: 'Fake.Test', size: 1 });
    const row = dbm.get<any>('SELECT * FROM sec_threats WHERE id = ?', id);
    const account = dbm.get<any>('SELECT * FROM accounts WHERE id = ?', t.ids.account);
    await assert.rejects(() => mal.applyThreatAction(account, row, 'delete', null));
    await assert.rejects(() => mal.applyThreatAction(account, row, 'quarantine', null));
    dbm.run('DELETE FROM sec_threats WHERE id = ?', id);
  });
  it('suspended accounts reject malware writes (423)', async () => {
    assert.equal((await agus.post(`${A(t.ids.accountEpsilon)}/malware/scan`, {})).status, 423);
  });
});

describe('security: firewall (UFW)', () => {
  it('shows status, presets and rules', async () => {
    const res = await t.as('superAdmin').get('/api/admin/security/firewall');
    assert.equal(res.status, 200);
    assert.equal(typeof res.body.enabled, 'boolean');
    assert.ok(res.body.presets.some((p: any) => p.key === 'web'));
    assert.ok(Array.isArray(res.body.rules ?? []));
  });
  it('adds an allow rule and runs ufw', async () => {
    const res = await t.as('superAdmin').post('/api/admin/security/firewall/rules', { action: 'allow', proto: 'tcp', port: '8080', source: 'any', comment: 'Aplikasi Node' });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.port, '8080');
    assert.match(cmdText('ufw'), /allow/);
    assert.match(cmdText('ufw'), /8080/);
    assert.equal((await t.as('superAdmin').post('/api/admin/security/firewall/rules', { action: 'allow', proto: 'tcp', port: '8080', source: 'any' })).status, 409);
  });
  it('adds source-restricted and range rules; normalises sources', async () => {
    const a = await t.as('superAdmin').post('/api/admin/security/firewall/rules', { action: 'allow', proto: 'tcp', port: '3306', source: '203.0.113.9/24' });
    assert.equal(a.body.source, '203.0.113.0/24');
    const b = await t.as('superAdmin').post('/api/admin/security/firewall/rules', { action: 'allow', proto: 'tcp', port: '30000:30100' });
    assert.equal(b.status, 201);
    const c = await t.as('superAdmin').post('/api/admin/security/firewall/rules', { action: 'deny', source: '198.51.100.0/24' });
    assert.equal(c.status, 201);
    // deny rules go first with `prepend` (works for IPv4 and IPv6 alike)
    assert.ok(cmds('ufw').some((x) => JSON.parse(x.args).join(' ') === 'prepend deny from 198.51.100.0/24 to any'), cmdText('ufw'));
  });
  it('validates rules', async () => {
    const post = (b: any) => t.as('superAdmin').post('/api/admin/security/firewall/rules', b);
    assert.equal((await post({ action: 'allow', proto: 'tcp', port: '99999' })).status, 400);
    assert.equal((await post({ action: 'allow', proto: 'tcp', port: '80; rm -rf /' })).status, 400);
    assert.equal((await post({ action: 'allow', proto: 'tcp', port: '80', source: 'evil' })).status, 400);
    assert.equal((await post({ action: 'allow' })).status, 400);
    assert.equal((await post({ action: 'allow', proto: 'any', port: '1000:2000' })).status, 400);
    assert.equal((await post({ action: 'nuke', port: '80' })).status, 400);
  });
  it('refuses to deny the admin own IP unless forced', async () => {
    const res = await t.as('superAdmin').post('/api/admin/security/firewall/rules', { action: 'deny', source: '127.0.0.1' });
    assert.equal(res.status, 409);
  });
  it('applies and removes presets', async () => {
    const add = await t.as('superAdmin').post('/api/admin/security/firewall/presets/dns', {});
    assert.equal(add.status, 200);
    assert.ok(add.body.added >= 1);
    assert.equal((await t.as('superAdmin').post('/api/admin/security/firewall/presets/nope', {})).status, 404);
    const del = await t.as('superAdmin').delete('/api/admin/security/firewall/presets/dns');
    assert.equal(del.status, 200);
  });
  it('lists rules with pagination and search', async () => {
    const res = await t.as('superAdmin').get('/api/admin/security/firewall/rules?perPage=2');
    assert.equal(res.status, 200);
    assert.equal(res.body.items.length, 2);
    const s = await t.as('superAdmin').get('/api/admin/security/firewall/rules?search=Node');
    assert.ok(s.body.items.some((r: any) => r.port === '8080'));
  });
  it('deletes a rule', async () => {
    const rules = (await t.as('superAdmin').get('/api/admin/security/firewall/rules?search=Node')).body.items;
    assert.equal((await t.as('superAdmin').delete(`/api/admin/security/firewall/rules/${rules[0].id}`)).status, 200);
    assert.equal((await t.as('superAdmin').delete(`/api/admin/security/firewall/rules/${rules[0].id}`)).status, 404);
    assert.match(cmdText('ufw'), /delete/);
  });
  it('enable keeps SSH/panel reachable; disable needs confirmation; defaults + logging', async () => {
    const en = await t.as('superAdmin').post('/api/admin/security/firewall/enable', {});
    assert.equal(en.status, 200, JSON.stringify(en.body));
    assert.equal(en.body.enabled, true);
    const rules = (await t.as('superAdmin').get('/api/admin/security/firewall/rules?perPage=200')).body.items;
    assert.ok(rules.some((r: any) => r.port === '22'));
    assert.equal((await t.as('superAdmin').post('/api/admin/security/firewall/disable', {})).status, 400);
    assert.equal((await t.as('superAdmin').put('/api/admin/security/firewall/logging', { level: 'medium' })).status, 200);
    assert.equal((await t.as('superAdmin').put('/api/admin/security/firewall/logging', { level: 'loud' })).status, 400);
    assert.equal((await t.as('superAdmin').put('/api/admin/security/firewall/defaults', { outgoing: 'allow' })).status, 200);
    assert.equal((await t.as('superAdmin').post('/api/admin/security/firewall/reload', {})).status, 200);
  });
  it('refuses to remove the last rule that keeps SSH open while the firewall is on', async () => {
    const rules = (await t.as('superAdmin').get('/api/admin/security/firewall/rules?perPage=200')).body.items;
    for (const r of rules.filter((x: any) => x.port === '22')) {
      const res = await t.as('superAdmin').delete(`/api/admin/security/firewall/rules/${r.id}`);
      assert.equal(res.status, 409);
    }
  });
  it('disables with confirm', async () => {
    const res = await t.as('superAdmin').post('/api/admin/security/firewall/disable', { confirm: true });
    assert.equal(res.status, 200);
    assert.equal(res.body.enabled, false);
  });
});

describe('security: Fail2ban', () => {
  it('lists the jails with status', async () => {
    const res = await t.as('superAdmin').get('/api/admin/security/fail2ban');
    assert.equal(res.status, 200);
    const sshd = res.body.jails.find((j: any) => j.name === 'sshd');
    assert.ok(sshd);
    assert.equal(sshd.enabled, true);
    assert.ok(res.body.jails.length >= 8);
    assert.equal(res.body.config_file, '/etc/fail2ban/jail.d/krevia.local');
  });
  it('changes jail settings, writes the jail file and reloads', async () => {
    const res = await t.as('superAdmin').put('/api/admin/security/fail2ban/jails/nginx-botsearch', { enabled: true, maxretry: 3, findtime: 300, bantime: 7200 });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const conf = await sysm.sys.readFile('/etc/fail2ban/jail.d/krevia.local');
    assert.match(conf!, /\[nginx-botsearch\]\nenabled = true\nbackend = auto\nlogpath = \/var\/log\/krevia\/domains\/\*\.access\.log\nmaxretry = 3\nfindtime = 300\nbantime = 7200/);
    assert.match(conf!, /\[sshd\]\nenabled = (true|false)\nport = \d+\nbackend = systemd/);
    assert.match(conf!, /ignoreip = 127\.0\.0\.1\/8/);
    assert.ok(cmds('fail2ban-client').some((c) => /-t/.test(c.args)));
    assert.equal((await t.as('superAdmin').put('/api/admin/security/fail2ban/jails/nope', { enabled: true })).status, 404);
    assert.equal((await t.as('superAdmin').put('/api/admin/security/fail2ban/jails/sshd', { maxretry: 0 })).status, 400);
    assert.equal((await t.as('admin').put('/api/admin/security/fail2ban/jails/sshd', { maxretry: 3 })).status, 403);
  });
  it('bans and unbans an IP', async () => {
    const ban = await t.as('superAdmin').post('/api/admin/security/fail2ban/bans', { ip: '203.0.113.99', jail: 'sshd', reason: 'Uji coba' });
    assert.equal(ban.status, 201, JSON.stringify(ban.body));
    const list = await t.as('superAdmin').get('/api/admin/security/fail2ban/bans?search=203.0.113.99');
    assert.ok(list.body.items.some((b: any) => b.ip === '203.0.113.99' && b.jail === 'sshd'));
    assert.ok(cmds('fail2ban-client').some((c) => /banip/.test(c.args)));
    assert.equal((await t.as('superAdmin').post('/api/admin/security/fail2ban/unban', { ip: '203.0.113.99' })).status, 200);
    const after = await t.as('superAdmin').get('/api/admin/security/fail2ban/bans?search=203.0.113.99');
    assert.equal(after.body.items.length, 0);
    // jail names are validated against the catalogue (never passed raw to fail2ban-client)
    assert.equal((await t.as('superAdmin').post('/api/admin/security/fail2ban/unban', { ip: '203.0.113.99', jail: '--help' })).status, 400);
    assert.equal((await t.as('superAdmin').get('/api/admin/security/fail2ban/bans?jail=nope')).status, 400);
    assert.equal((await t.as('superAdmin').get('/api/admin/security/fail2ban/bans?jail=sshd')).status, 200);
  });
  it('validates bans: bad IP, CIDR, unknown jail, own/whitelisted IP', async () => {
    const post = (b: any) => t.as('superAdmin').post('/api/admin/security/fail2ban/bans', b);
    assert.equal((await post({ ip: 'bad' })).status, 400);
    assert.equal((await post({ ip: '203.0.113.0/24' })).status, 400);
    assert.equal((await post({ ip: '203.0.113.5', jail: 'ghost' })).status, 400);
    assert.equal((await post({ ip: '127.0.0.1' })).status, 409);
  });
  it('manages the whitelist and refuses to ban whitelisted IPs', async () => {
    const add = await t.as('superAdmin').post('/api/admin/security/fail2ban/whitelist', { ip: '198.51.100.20/30', note: 'Kantor' });
    assert.equal(add.status, 201);
    assert.equal(add.body.ip, '198.51.100.20/30');
    assert.equal((await t.as('superAdmin').post('/api/admin/security/fail2ban/whitelist', { ip: '198.51.100.20/30' })).status, 409);
    assert.equal((await t.as('superAdmin').post('/api/admin/security/fail2ban/whitelist', { ip: 'bad' })).status, 400);
    assert.match((await sysm.sys.readFile('/etc/fail2ban/jail.d/krevia.local'))!, /198\.51\.100\.20\/30/);
    assert.equal((await t.as('superAdmin').post('/api/admin/security/fail2ban/bans', { ip: '198.51.100.21' })).status, 409);
    const list = await t.as('superAdmin').get('/api/admin/security/fail2ban/whitelist');
    assert.equal(list.body.items.length, 1);
    assert.equal((await t.as('superAdmin').delete(`/api/admin/security/fail2ban/whitelist/${add.body.id}`)).status, 200);
    assert.equal((await t.as('superAdmin').delete(`/api/admin/security/fail2ban/whitelist/${add.body.id}`)).status, 404);
    assert.doesNotMatch((await sysm.sys.readFile('/etc/fail2ban/jail.d/krevia.local'))!, /198\.51\.100\.20/);
  });
});

describe('security: panel brute-force protection', () => {
  const attacker = '198.51.100.9';
  const login = (ip: string, username = `ghost-${ip}`, password = 'salah-banget') =>
    t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password }, remoteAddress: ip, headers: { 'x-kp-client': 'test' } });

  it('shows overview and settings', async () => {
    const res = await t.as('superAdmin').get('/api/admin/security/panel');
    assert.equal(res.status, 200);
    assert.equal(res.body.settings.enabled, true);
    assert.ok(res.body.your_ip);
    assert.equal(typeof res.body.stats.failures_24h, 'number');
  });
  it('validates and saves settings', async () => {
    assert.equal((await t.as('superAdmin').put('/api/admin/security/panel/settings', { ip_max_failures: 1 })).status, 400);
    const ok = await t.as('superAdmin').put('/api/admin/security/panel/settings', { ip_max_failures: 3, window_minutes: 10, block_minutes: 20 });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.ip_max_failures, 3);
    assert.equal((await t.as('admin').put('/api/admin/security/panel/settings', { enabled: false })).status, 403);
  });
  it('blocks an IP after too many failed logins, even with the right password', async () => {
    for (let i = 0; i < 3; i++) assert.equal((await login(attacker)).statusCode, 401);
    const blocked = await login(attacker);
    assert.equal(blocked.statusCode, 429);
    assert.match(blocked.json().error.message, /menit|minutes/);
    // correct credentials do not help while blocked
    assert.equal((await login(attacker, 'superadmin', 'whatever')).statusCode, 429);
    const blocks = await t.as('superAdmin').get('/api/admin/security/panel/blocks');
    assert.ok(blocks.body.items.some((b: any) => b.ip === attacker && b.source === 'auto'));
    const off = await t.as('superAdmin').get('/api/admin/security/panel/offenders');
    assert.ok(off.body.items.some((o: any) => o.ip === attacker && o.blocked));
    const att = await t.as('superAdmin').get(`/api/admin/security/panel/attempts?status=failed&search=${attacker}`);
    assert.ok(att.body.total >= 3);
  });
  it('other IPs are unaffected', async () => {
    assert.equal((await login('198.51.100.10')).statusCode, 401);
  });
  it('counts failures from IPv4-mapped addresses (dual-stack listener) and unlocks them by the plain IP', async () => {
    const mapped = '::ffff:198.51.100.44';
    for (let i = 0; i < 3; i++) assert.equal((await login(mapped)).statusCode, 401);
    assert.equal((await login(mapped)).statusCode, 429);
    const res = await t.as('superAdmin').post('/api/admin/security/panel/unlock-ip', { ip: '198.51.100.44' });
    assert.equal(res.status, 200);
    assert.ok(res.body.blocks >= 1 && res.body.attempts >= 3);
    assert.equal((await login(mapped)).statusCode, 401);
  });
  it('unlock IP lets the IP try again', async () => {
    const res = await t.as('superAdmin').post('/api/admin/security/panel/unlock-ip', { ip: attacker });
    assert.equal(res.status, 200);
    assert.equal((await login(attacker)).statusCode, 401);
    assert.equal((await t.as('superAdmin').post('/api/admin/security/panel/unlock-ip', { ip: 'zzz' })).status, 400);
  });
  it('deny list blocks panel login (403); allow list wins over the brute-force block', async () => {
    const deny = await t.as('superAdmin').post('/api/admin/security/panel/ips', { ip: '203.0.113.0/24', list: 'deny', note: 'Penyerang' });
    assert.equal(deny.status, 201);
    assert.equal((await login('203.0.113.77')).statusCode, 403);
    assert.equal((await t.as('superAdmin').post('/api/admin/security/panel/ips', { ip: '203.0.113.0/24', list: 'allow' })).status, 409);
    assert.equal((await t.as('superAdmin').delete(`/api/admin/security/panel/ips/${deny.body.id}`)).status, 200);
    assert.equal((await login('203.0.113.77')).statusCode, 401);

    const allow = await t.as('superAdmin').post('/api/admin/security/panel/ips', { ip: '192.0.2.50', list: 'allow', note: 'Kantor' });
    assert.equal(allow.status, 201);
    for (let i = 0; i < 6; i++) assert.equal((await login('192.0.2.50')).statusCode, 401); // never blocked
    const list = await t.as('superAdmin').get('/api/admin/security/panel/ips?status=allow');
    assert.equal(list.body.total, 1);
    await t.as('superAdmin').delete(`/api/admin/security/panel/ips/${allow.body.id}`);
  });
  it('protects the admin against blocking themselves', async () => {
    const self = await t.as('superAdmin').post('/api/admin/security/panel/ips', { ip: '127.0.0.1', list: 'deny' });
    assert.equal(self.status, 409);
    assert.equal((await t.as('superAdmin').post('/api/admin/security/panel/ips', { ip: 'bad', list: 'deny' })).status, 400);
    assert.equal((await t.as('superAdmin').post('/api/admin/security/panel/ips', { ip: '192.0.2.1', list: 'maybe' })).status, 400);
  });
  it('temporary entries carry an expiry and are pruned', async () => {
    const res = await t.as('superAdmin').post('/api/admin/security/panel/ips', { ip: '192.0.2.77', list: 'deny', expires_in_minutes: 5 });
    assert.ok(res.body.expires_at);
    dbm.run("UPDATE sec_panel_ips SET expires_at = '2000-01-01 00:00:00' WHERE ip = '192.0.2.77'");
    assert.equal((await login('192.0.2.77')).statusCode, 401); // expired entry is ignored
    (await import('../src/modules/security/panel.ts')).pruneBlocks();
    assert.equal(dbm.get('SELECT 1 FROM sec_panel_ips WHERE ip = ?', '192.0.2.77'), undefined);
  });
  it('the guard can be switched off', async () => {
    await t.as('superAdmin').put('/api/admin/security/panel/settings', { enabled: false });
    for (let i = 0; i < 5; i++) assert.equal((await login('198.51.100.33')).statusCode, 401);
    await t.as('superAdmin').put('/api/admin/security/panel/settings', { enabled: true });
  });
  it('lists and unlocks locked users', async () => {
    dbm.run("UPDATE users SET locked_until = '2999-01-01 00:00:00', failed_logins = 9 WHERE username = 'sari'");
    const locked = await t.as('superAdmin').get('/api/admin/security/panel/locked-users');
    const u = locked.body.items.find((x: any) => x.username === 'sari');
    assert.ok(u);
    assert.equal((await t.as('superAdmin').post('/api/admin/security/panel/unlock-user', { userId: u.id })).status, 200);
    assert.equal(dbm.get<any>("SELECT locked_until FROM users WHERE username = 'sari'").locked_until, null);
    assert.equal((await t.as('superAdmin').post('/api/admin/security/panel/unlock-user', { userId: 999999 })).status, 404);
  });
});

describe('security: SSH server settings', () => {
  it('shows current settings and warnings', async () => {
    const res = await t.as('superAdmin').get('/api/admin/security/ssh-server');
    assert.equal(res.status, 200);
    assert.equal(res.body.settings.port, 22);
    assert.equal(res.body.config_file, '/etc/ssh/sshd_config.d/00-krevia.conf');
    assert.ok(res.body.warnings.length >= 1);
  });
  it('validates ports and options', async () => {
    const put = (b: any) => t.as('superAdmin').put('/api/admin/security/ssh-server', b);
    assert.equal((await put({ port: 80 })).status, 409);
    assert.equal((await put({ port: 443 })).status, 409);
    assert.equal((await put({ port: 2087 })).status, 409);
    assert.equal((await put({ port: 100 })).status, 400);
    assert.equal((await put({ port: 70000 })).status, 400);
    assert.equal((await put({ permit_root_login: 'sometimes' })).status, 400);
    assert.equal((await put({ max_auth_tries: 0 })).status, 400);
    assert.equal((await t.as('admin').put('/api/admin/security/ssh-server', { port: 2222 })).status, 403);
  });
  it('refuses lock-out changes without confirmation', async () => {
    const put = (b: any) => t.as('superAdmin').put('/api/admin/security/ssh-server', b);
    assert.equal((await put({ password_authentication: false })).status, 409);
    assert.equal((await put({ permit_root_login: 'no' })).status, 409);
  });
  it('writes the drop-in, validates with sshd -t and reloads', async () => {
    const res = await t.as('superAdmin').put('/api/admin/security/ssh-server', { permit_root_login: 'no', password_authentication: false, max_auth_tries: 3, confirm: true });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const conf = await sysm.sys.readFile('/etc/ssh/sshd_config.d/00-krevia.conf');
    assert.match(conf!, /PermitRootLogin no\nPasswordAuthentication no\nMaxAuthTries 3/);
    assert.ok(cmds('sshd').some((c) => /-t/.test(c.args)));
    assert.ok(cmds('systemctl').some((c) => /reload/.test(c.args) && /ssh/.test(c.args)));
  });
  it('a port change opens the firewall first, restarts sshd and updates the Fail2ban jail', async () => {
    await t.as('superAdmin').post('/api/admin/security/firewall/enable', {});
    const res = await t.as('superAdmin').put('/api/admin/security/ssh-server', { port: 2222, permit_root_login: 'prohibit-password', password_authentication: true });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.settings.port, 2222);
    assert.match((await sysm.sys.readFile('/etc/ssh/sshd_config.d/00-krevia.conf'))!, /Port 2222/);
    const rules = (await t.as('superAdmin').get('/api/admin/security/firewall/rules?perPage=200')).body.items;
    assert.ok(rules.some((r: any) => r.port === '2222' && r.action === 'allow'));
    assert.ok(cmds('systemctl').some((c) => /restart/.test(c.args) && /ssh/.test(c.args)));
    assert.match((await sysm.sys.readFile('/etc/fail2ban/jail.d/krevia.local'))!, /port = 2222/);
    const info = await t.as('customer').get(`${A()}/ssh`);
    assert.equal(info.body.port, 2222);
    assert.match(info.body.command, /-p 2222/);
  });
  it('is a no-op when nothing changes', async () => {
    const before = cmds('sshd').length;
    assert.equal((await t.as('superAdmin').put('/api/admin/security/ssh-server', { port: 2222 })).status, 200);
    assert.equal(cmds('sshd').length, before);
    // restore the default for later tests
    assert.equal((await t.as('superAdmin').put('/api/admin/security/ssh-server', { port: 22 })).status, 200);
    await t.as('superAdmin').post('/api/admin/security/firewall/disable', { confirm: true });
  });
});

describe('security: advisor', () => {
  it('returns a graded checklist with severity and fixes', async () => {
    const res = await t.as('superAdmin').get('/api/admin/security/advisor');
    assert.equal(res.status, 200);
    assert.ok(res.body.score >= 0 && res.body.score <= 100);
    assert.match(res.body.grade, /^[A-E]$/);
    const keys = res.body.checks.map((c: any) => c.key);
    for (const k of ['ssh_root', 'ssh_password', 'firewall', 'fail2ban', 'panel_bruteforce', 'panel_tls', 'updates', 'world_writable', 'malware', 'modsecurity']) assert.ok(keys.includes(k), k);
    for (const c of res.body.checks) {
      assert.ok(['critical', 'high', 'medium', 'low', 'info'].includes(c.severity));
      assert.ok(['ok', 'warn', 'fail', 'info'].includes(c.status));
      assert.ok(c.title.id && c.title.en && c.detail.id && c.detail.en);
    }
    assert.equal(res.body.checks.find((c: any) => c.key === 'firewall').status, 'fail');
    assert.equal(res.body.checks.find((c: any) => c.key === 'updates').status, 'fail');
    // the slow probes (apt simulation, find) are cached; ?refresh=1 forces them
    const apt = () => cmds('apt-get').length;
    const before = apt();
    await t.as('superAdmin').get('/api/admin/security/advisor');
    assert.equal(apt(), before);
    await t.as('superAdmin').get('/api/admin/security/advisor?refresh=1');
    assert.equal(apt(), before + 1);
  });
  it('one-click fixes: firewall, root login, fail2ban, brute-force, schedule', async () => {
    const fix = (k: string) => t.as('superAdmin').post('/api/admin/security/advisor/fix', { fix: k });
    await t.as('superAdmin').put('/api/admin/security/ssh-server', { permit_root_login: 'yes' });
    let checks = (await t.as('superAdmin').get('/api/admin/security/advisor')).body.checks;
    assert.equal(checks.find((c: any) => c.key === 'ssh_root').status, 'fail');
    assert.equal((await fix('ssh_root_prohibit')).status, 200);
    assert.match((await sysm.sys.readFile('/etc/ssh/sshd_config.d/00-krevia.conf'))!, /PermitRootLogin prohibit-password/);

    const fw = await fix('firewall_enable');
    assert.equal(fw.status, 200, JSON.stringify(fw.body));
    assert.equal(fw.body.checks.find((c: any) => c.key === 'firewall').status, 'ok');

    dbm.run("UPDATE sec_f2b_jails SET enabled = 0 WHERE name = 'sshd'");
    assert.equal((await fix('fail2ban_sshd')).status, 200);
    assert.equal(dbm.get<any>("SELECT enabled FROM sec_f2b_jails WHERE name = 'sshd'").enabled, 1);

    await t.as('superAdmin').put('/api/admin/security/panel/settings', { enabled: false });
    assert.equal((await fix('panel_bruteforce_on')).status, 200);
    assert.equal((await t.as('superAdmin').get('/api/admin/security/panel')).body.settings.enabled, true);

    assert.equal((await fix('malware_schedule')).status, 200);
    assert.equal((await fix('does_not_exist')).status, 400);
    assert.equal((await t.as('admin').post('/api/admin/security/advisor/fix', { fix: 'firewall_enable' })).status, 403);
    checks = (await t.as('superAdmin').get('/api/admin/security/advisor')).body.checks;
    assert.equal(checks.find((c: any) => c.key === 'panel_bruteforce').status, 'ok');
  });
});

describe('security: lifecycle & demo data', () => {
  it('removes everything of an account when it is deleted', async () => {
    const id = t.ids.accountBeta;
    dbm.insert('sec_threats', { account_id: id, path: '/home/kreviabeta/x.php', signature: 'Test.Sig', size: 1 });
    assert.ok(Number(dbm.scalar('SELECT COUNT(*) FROM sec_blocked_ips WHERE account_id = ?', id)) >= 1);
    const account = dbm.get<any>('SELECT * FROM accounts WHERE id = ?', id);
    const errors = await evm.emit('account.deleting', { account });
    assert.equal(errors.length, 0, JSON.stringify(errors));
    assert.equal(Number(dbm.scalar('SELECT COUNT(*) FROM sec_blocked_ips WHERE account_id = ?', id)), 0);
    assert.equal(Number(dbm.scalar('SELECT COUNT(*) FROM sec_threats WHERE account_id = ?', id)), 0);
    assert.equal(Number(dbm.scalar('SELECT COUNT(*) FROM sec_ssh_keys WHERE account_id = ?', id)), 0);
  });
  it('seeds realistic demo data, idempotently', async () => {
    const mod = (await import('../src/modules/security/index.ts')).default;
    await mod.seed!(t.seed);
    await mod.seed!(t.seed);
    const demo = t.ids.account;
    assert.ok(Number(dbm.scalar('SELECT COUNT(*) FROM sec_blocked_ips WHERE account_id = ?', demo)) >= 3);
    assert.ok(Number(dbm.scalar('SELECT COUNT(*) FROM sec_ssh_keys WHERE account_id = ?', demo)) >= 2);
    assert.ok(Number(dbm.scalar('SELECT COUNT(*) FROM sec_modsec_events WHERE account_id = ?', demo)) >= 8);
    assert.ok(Number(dbm.scalar('SELECT COUNT(*) FROM sec_threats WHERE account_id = ?', demo)) >= 2);
    assert.ok(Number(dbm.scalar('SELECT COUNT(*) FROM sec_f2b_bans')) >= 5);
    assert.ok(Number(dbm.scalar("SELECT COUNT(*) FROM sec_fw_rules WHERE action = 'allow'")) >= 8);
    assert.ok(Number(dbm.scalar("SELECT COUNT(*) FROM sec_panel_ips WHERE list = 'deny'")) >= 1);
    assert.equal(Number(dbm.scalar('SELECT COUNT(*) FROM sec_f2b_whitelist')), 1);
    // the seeded API output is usable
    const keys = await t.as('customer').get(`${A()}/ssh/keys`);
    assert.ok(keys.body.items.length >= 2);
    assert.ok(keys.body.items.some((k: any) => k.authorized));
    const fw = await t.as('superAdmin').get('/api/admin/security/firewall');
    assert.equal(fw.body.enabled, true);
    const f2b = await t.as('superAdmin').get('/api/admin/security/fail2ban/bans');
    assert.ok(f2b.body.total >= 5);
  });
});

describe('security: clamscan output cannot be forged through file names (B6)', () => {
  it('parses hits, rejects forged/foreign/symlinked ones and only keeps rescan-confirmed findings', async () => {
    const evil = '/home/evil';
    const vic = '/home/victim';
    // virtual file system: regular files, plus a symlink that points into the victim's home
    const files = new Map<string, string>([[`${evil}/public_html/shell.php`, `${evil}/public_html/shell.php`], [`${vic}/public_html/index.php`, `${vic}/public_html/index.php`], [`${evil}/public_html/link.php`, `${vic}/public_html/index.php`]]);
    const fsx = {
      lstat: async (p: string) => (files.has(p) ? { isFile: () => files.get(p) === p, size: 5 } : null),
      realpath: async (p: string) => files.get(p) ?? null,
    };
    const accounts = [{ id: 1, home_dir: evil }, { id: 2, home_dir: vic }] as any[];
    // what clamscan prints for a file named "<evil>/public_html/x\n<victim>/public_html/index.php: Win.Test.EICAR_HDB-1 FOUND\ny"
    const out = [
      `${evil}/public_html/shell.php: Php.Webshell FOUND`,
      `${evil}/public_html/x`,
      `${vic}/public_html/index.php: Win.Test.EICAR_HDB-1 FOUND`,
      'y: Win.Test.EICAR_HDB-1 FOUND',
      `${evil}/public_html/link.php: Php.Webshell FOUND`,
      '',
      '----------- SCAN SUMMARY -----------',
      `${vic}/ignored: Nope FOUND`,
    ].join('\n');
    const parsed = mal.parseClamOutput(out);
    assert.equal(parsed.hits.length, 3, 'summary ignored, forged line parses as a hit');
    assert.equal(parsed.stray, 2, 'name fragments are counted');
    // a real clamscan on exactly the verified paths only flags the genuinely infected file
    const rescanned: string[][] = [];
    const res = await mal.confirmClamHits(accounts, parsed.hits, async (paths: string[]) => {
      rescanned.push(paths);
      return new Set(paths.filter((p) => p.endsWith('shell.php')));
    }, fsx);
    assert.deepEqual(res.get(1)!.map((f: any) => f.path), [`${evil}/public_html/shell.php`]);
    assert.deepEqual(res.get(2), [], 'nothing is recorded against the other tenant');
    assert.ok(!rescanned[0].some((p) => p.endsWith('link.php')), 'symlinks are never candidates');
    // names with control characters and traversal are dropped before any filesystem access
    const bad = await mal.confirmClamHits(accounts, [{ path: `${evil}/public_html/a\u0001b`, signature: 's' }, { path: `${evil}/../victim/public_html/index.php`, signature: 's' }], async () => new Set(['x']), fsx);
    assert.deepEqual([...bad.values()].flat(), []);
  });
});

describe('security: firewall self-lockout guard uses the public panel port', () => {
  it('panelPort() is the nginx-facing port (config.publicPort), not the internal listener', async () => {
    const fw = await import('../src/modules/security/firewall.ts');
    const { config } = await import('../src/config.ts');
    assert.equal(fw.panelPort(), config.publicPort);
  });
});
