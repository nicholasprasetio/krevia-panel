import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { setupTest, type TestContext } from './helpers.ts';

let t: TestContext;
let dbm: typeof import('../src/core/db.ts');
let sysm: typeof import('../src/core/system.ts');
let hashm: typeof import('../src/modules/email/hash.ts');
let sievem: typeof import('../src/modules/email/sieve.ts');
let svc: typeof import('../src/modules/email/service.ts');

const PW = 'Sandi#Kuat2026';
const E = (id: number, p = '') => `/api/accounts/${id}/email${p}`;
const esc = (s: string) => s.replace(/\./g, '\\.');
let domain = '';
let gammaDomain = '';

before(async () => {
  t = await setupTest({ only: ['email'] });
  dbm = await import('../src/core/db.ts');
  sysm = await import('../src/core/system.ts');
  hashm = await import('../src/modules/email/hash.ts');
  sievem = await import('../src/modules/email/sieve.ts');
  svc = await import('../src/modules/email/service.ts');
  domain = dbm.get<any>('SELECT primary_domain FROM accounts WHERE id = ?', t.ids.account)!.primary_domain;
  gammaDomain = dbm.get<any>('SELECT primary_domain FROM accounts WHERE id = ?', t.ids.accountGamma)!.primary_domain;
});
after(async () => {
  await t.close();
});

const cmds = (command: string) => dbm.all<any>('SELECT * FROM system_commands WHERE command = ? ORDER BY id', command);
const read = (p: string) => sysm.sys.readFile(p);
const POSTFIX = '/etc/postfix/krevia';
const PASSWD = '/etc/dovecot/krevia/passwd';
const customer = () => t.as('customer');
const homeOf = (id: number) => dbm.get<any>('SELECT home_dir FROM accounts WHERE id = ?', id)!.home_dir as string;
const passwdLine = async (address: string) => ((await read(PASSWD)) ?? '').split('\n').find((l) => l.startsWith(`${address}:`));

async function mkbox(local: string, extra: Record<string, unknown> = {}, accountId = t.ids.account, dom = domain) {
  const res = await t.as('customer').post(E(accountId, '/mailboxes'), { local, domain: dom, password: PW, quota_mb: 512, ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}

describe('mailboxes', () => {
  it('creates a mailbox: DB row, Maildir, passwd-file line and Postfix maps', async () => {
    const m = await mkbox('info', { quota_mb: 1024 });
    assert.equal(m.address, `info@${domain}`);
    assert.equal(m.quota_mb, 1024);
    assert.equal(m.password, undefined, 'a chosen password is never echoed');
    const home = homeOf(t.ids.account);
    assert.ok(await sysm.sys.exists(`${home}/mail/${domain}/info/cur`));
    assert.ok(await sysm.sys.exists(`${home}/mail/${domain}/info/new`));
    const line = (await passwdLine(`info@${domain}`))!;
    assert.ok(line, 'passwd line exists');
    assert.match(line, /^[^:]+:\{SHA512-CRYPT\}\$6\$/);
    assert.match(line, /userdb_quota_storage_size=1024M/);
    assert.ok(!line.includes(PW), 'plaintext never written');
    assert.match((await read(`${POSTFIX}/virtual_mailboxes`)) ?? '', new RegExp(`info@${esc(domain)}\\t${esc(domain)}/info/`));
    assert.match((await read(`${POSTFIX}/virtual_domains`)) ?? '', new RegExp(`^${esc(domain)}\\tOK$`, 'm'));
  });

  it('runs postmap, postfix check and reload (system_commands)', () => {
    assert.ok(cmds('postmap').some((c) => c.args.includes('hash:/etc/postfix/krevia/virtual_mailboxes')));
    assert.ok(cmds('postfix').some((c) => c.args.includes('check')));
    assert.ok(cmds('systemctl').some((c) => c.args.includes('reload') && c.args.includes('postfix')));
  });

  it('keeps the Postfix maps (every mailbox/alias/sender login) readable for root and postfix only', async () => {
    const specs = await (await import('../src/modules/email/provision.ts')).renderShared();
    const maps = specs.filter((s) => s.path.startsWith('/etc/postfix/krevia/'));
    assert.equal(maps.length, 7);
    for (const m of maps) {
      assert.equal(m.mode, 0o640, m.path);
      assert.equal(m.group, 'postfix', m.path);
      assert.equal(m.mode & 0o007, 0, `${m.path} must not be world-readable`);
    }
    assert.ok(cmds('chown').some((c) => c.args.includes('root:postfix') && c.args.includes('/etc/postfix/krevia/virtual_mailboxes')), 'chown root:postfix on the written map');
    assert.ok(cmds('chown').some((c) => c.args.includes('root:postfix') && c.args.includes('/etc/postfix/krevia')), 'the directory is root:postfix 0750');
  });

  it('stores a verifiable SHA512-CRYPT hash', () => {
    const row = dbm.get<any>('SELECT password_hash FROM email_mailboxes WHERE address = ?', `info@${domain}`)!;
    assert.ok(hashm.verifyMailPassword(PW, row.password_hash));
    assert.ok(!hashm.verifyMailPassword('salah', row.password_hash));
    assert.match(row.password_hash, /^\{SHA512-CRYPT\}\$6\$/);
  });

  it('matches the reference SHA-512 crypt vector', () => {
    assert.equal(
      hashm.sha512Crypt('Hello world!', 'saltstring', 5000),
      '$6$saltstring$svn8UoSVapNtMuq1ukKS4tPQd8iKwSMHWjl/O817G3uBnIFNjnQJuesI68u4OTLiBFdcbYEdFCoEOfaS35inz1',
    );
  });

  it('can generate a password and returns it exactly once', async () => {
    const res = await customer().post(E(t.ids.account, '/mailboxes'), { local: 'gen', domain, generate: true, quota_mb: 256 });
    assert.equal(res.status, 201);
    assert.ok(res.body.password && res.body.password.length >= 12);
    const again = await customer().get(E(t.ids.account, `/mailboxes/${res.body.id}`));
    assert.equal(again.body.password, undefined);
    const row = dbm.get<any>('SELECT password_hash FROM email_mailboxes WHERE id = ?', res.body.id)!;
    assert.ok(hashm.verifyMailPassword(res.body.password, row.password_hash));
  });

  it('validates input (bilingual messages, weak password, bad local part, missing password, foreign domain)', async () => {
    assert.equal((await customer().post(E(t.ids.account, '/mailboxes'), { local: 'weak', domain, password: '123' })).status, 400);
    assert.equal((await customer().post(E(t.ids.account, '/mailboxes'), { local: 'a b@c', domain, password: PW })).status, 400);
    assert.equal((await customer().post(E(t.ids.account, '/mailboxes'), { local: 'nopass', domain })).status, 400);
    const foreign = await customer().post(E(t.ids.account, '/mailboxes'), { local: 'x', domain: 'tidak-ada.id', password: PW });
    assert.equal(foreign.status, 400);
    assert.match(foreign.body.error.message, /Domain tidak-ada\.id tidak tersedia/);
  });

  it('rejects duplicate addresses (409), also against forwarders', async () => {
    assert.equal((await customer().post(E(t.ids.account, '/mailboxes'), { local: 'INFO', domain, password: PW })).status, 409);
    assert.equal((await customer().post(E(t.ids.account, '/forwarders'), { local: 'sales', domain, destinations: ['x@example.com'] })).status, 201);
    assert.equal((await customer().post(E(t.ids.account, '/mailboxes'), { local: 'sales', domain, password: PW })).status, 409);
  });

  it('lists with pagination, search and domain filter; GET one', async () => {
    await mkbox('cs');
    await mkbox('keuangan');
    const all = await customer().get(E(t.ids.account, '/mailboxes?per_page=2&page=1&sort=address'));
    assert.equal(all.status, 200);
    assert.equal(all.body.items.length, 2);
    assert.ok(all.body.total >= 4);
    const s = await customer().get(E(t.ids.account, '/mailboxes?search=keuangan'));
    assert.equal(s.body.items.length, 1);
    assert.equal(s.body.items[0].address, `keuangan@${domain}`);
    const f = await customer().get(E(t.ids.account, `/mailboxes?domain=${domain}`));
    assert.ok(f.body.items.every((i: any) => i.domain === domain));
    const one = await customer().get(E(t.ids.account, `/mailboxes/${s.body.items[0].id}`));
    assert.equal(one.body.address, `keuangan@${domain}`);
    assert.equal((await customer().get(E(t.ids.account, '/mailboxes/999999'))).status, 404);
  });

  it('updates quota and flags; they reach the config files', async () => {
    const m = await mkbox('flags');
    const res = await customer().patch(E(t.ids.account, `/mailboxes/${m.id}`), { quota_mb: 300, login_enabled: false, incoming_enabled: false, outgoing_enabled: false });
    assert.equal(res.status, 200);
    assert.equal(res.body.quota_mb, 300);
    assert.equal(res.body.login_enabled, false);
    const line = (await passwdLine(`flags@${domain}`))!;
    assert.match(line, /nologin=y/);
    assert.match(line, /userdb_quota_storage_size=300M/);
    assert.match((await read(`${POSTFIX}/recipient_access`)) ?? '', new RegExp(`flags@${esc(domain)}\\tREJECT`));
    assert.match((await read(`${POSTFIX}/sender_access`)) ?? '', new RegExp(`flags@${esc(domain)}\\tREJECT`));
    await customer().patch(E(t.ids.account, `/mailboxes/${m.id}`), { login_enabled: true, incoming_enabled: true, outgoing_enabled: true });
    assert.doesNotMatch((await read(`${POSTFIX}/recipient_access`)) ?? '', new RegExp(`flags@${esc(domain)}\\tREJECT`));
    assert.equal((await customer().patch(E(t.ids.account, `/mailboxes/${m.id}`), {})).status, 400);
  });

  it('changes the password (new hash in the passwd-file) and can generate one', async () => {
    const m = await mkbox('pw');
    const before = await passwdLine(`pw@${domain}`);
    const res = await customer().post(E(t.ids.account, `/mailboxes/${m.id}/password`), { password: 'Sandi#Baru2027' });
    assert.equal(res.status, 200);
    assert.equal(res.body.password, undefined);
    assert.notEqual(await passwdLine(`pw@${domain}`), before);
    const gen = await customer().post(E(t.ids.account, `/mailboxes/${m.id}/password`), { generate: true });
    assert.ok(gen.body.password);
    assert.equal((await customer().post(E(t.ids.account, `/mailboxes/${m.id}/password`), { password: 'x' })).status, 400);
    assert.equal((await customer().post(E(t.ids.account, `/mailboxes/${m.id}/password`), {})).status, 400);
  });

  it('deletes a mailbox: row, Maildir, passwd line and map entry (delete_data=false keeps the Maildir)', async () => {
    const m = await mkbox('hapus');
    const home = homeOf(t.ids.account);
    assert.ok(await sysm.sys.exists(`${home}/mail/${domain}/hapus`));
    assert.equal((await customer().delete(E(t.ids.account, `/mailboxes/${m.id}`))).status, 200);
    assert.equal(await sysm.sys.exists(`${home}/mail/${domain}/hapus`), false);
    assert.equal(await passwdLine(`hapus@${domain}`), undefined);
    assert.doesNotMatch((await read(`${POSTFIX}/virtual_mailboxes`)) ?? '', /hapus@/);
    const k = await mkbox('simpan');
    await customer().delete(E(t.ids.account, `/mailboxes/${k.id}?delete_data=false`));
    assert.ok(await sysm.sys.exists(`${home}/mail/${domain}/simpan`));
    assert.equal((await customer().delete(E(t.ids.account, `/mailboxes/${m.id}`))).status, 404);
  });

  it('webmail link and client configuration (JSON, Thunderbird, Outlook, Apple)', async () => {
    const list = await customer().get(E(t.ids.account, '/mailboxes?search=info'));
    const id = list.body.items[0].id;
    const w = await customer().get(E(t.ids.account, `/mailboxes/${id}/webmail`));
    assert.match(w.body.url, /^https?:\/\//);
    assert.match(w.body.url, /_user=info%40/);
    const c = await customer().get(E(t.ids.account, `/mailboxes/${id}/client-config`));
    assert.equal(c.status, 200);
    assert.equal(c.body.downloads.length, 3);
    const tb = await customer().get(E(t.ids.account, `/mailboxes/${id}/client-config/thunderbird`));
    assert.match(tb.raw, /<clientConfig/);
    assert.match(String(tb.headers['content-disposition']), /attachment/);
    assert.match((await customer().get(E(t.ids.account, `/mailboxes/${id}/client-config/outlook`))).raw, /Autodiscover/i);
    assert.match((await customer().get(E(t.ids.account, `/mailboxes/${id}/client-config/apple`))).raw, /<plist/);
    assert.equal((await customer().get(E(t.ids.account, `/mailboxes/${id}/client-config/nope`))).status, 404);
  });

  it('overview reports limits, usage and per-domain routing', async () => {
    const res = await customer().get(E(t.ids.account, '/overview'));
    assert.equal(res.status, 200);
    assert.ok(res.body.mailboxes.used >= 3);
    assert.equal(res.body.mailboxes.limit, 50);
    assert.ok(res.body.domains.some((d: any) => d.domain === domain && d.effective_routing === 'local'));
    assert.equal(res.body.features.lists, true);
  });
});

describe('usage', () => {
  it('refreshes usage from doveadm and exposes it', async () => {
    dbm.run('UPDATE email_mailboxes SET usage_bytes = ?, message_count = 42 WHERE address = ?', 300 * 1048576, `info@${domain}`);
    const res = await customer().post(E(t.ids.account, '/usage/refresh'));
    assert.equal(res.status, 200);
    assert.ok(res.body.updated >= 1);
    const row = res.body.items.find((i: any) => i.address === `info@${domain}`);
    assert.equal(row.usage_mb, 300);
    assert.equal(row.message_count, 42);
    assert.ok(cmds('doveadm').some((c) => c.args.includes('quota')));
    assert.ok((await customer().get(E(t.ids.account, '/usage'))).body.items.length >= 3);
  });

  it('parses doveadm quota tables', () => {
    const rows = svc.parseQuotaTable('Username\tQuota name\tType\tValue\tLimit\t%\na@b.id\tUser quota\tSTORAGE\t2048\t1048576\t0\na@b.id\tUser quota\tMESSAGE\t17\t-\t0\n');
    assert.deepEqual(rows, [{ user: 'a@b.id', storageKb: 2048, messages: 17 }]);
    assert.deepEqual(svc.parseQuotaTable(''), []);
  });
});

describe('package limits', () => {
  it('enforces the per-mailbox quota cap of the package', async () => {
    assert.equal((await customer().post(E(t.ids.accountGamma, '/mailboxes'), { local: 'besar', domain: gammaDomain, password: PW, quota_mb: 5000 })).status, 400);
    assert.equal((await customer().post(E(t.ids.accountGamma, '/mailboxes'), { local: 'tanpabatas', domain: gammaDomain, password: PW, quota_mb: 0 })).status, 400, 'unlimited is not allowed under a capped package');
    const ok = await customer().post(E(t.ids.accountGamma, '/mailboxes'), { local: 'pas', domain: gammaDomain, password: PW });
    assert.equal(ok.status, 201);
    assert.ok(ok.body.quota_mb <= 1024);
  });

  it('stops at the maximum number of mailboxes', async () => {
    const limit = Number(dbm.get<any>("SELECT max_email_accounts FROM packages WHERE name = 'Starter'")!.max_email_accounts);
    let last = 0;
    for (let i = 0; i < limit + 2; i++) {
      const res = await customer().post(E(t.ids.accountGamma, '/mailboxes'), { local: `box${i}`, domain: gammaDomain, password: PW, quota_mb: 64 });
      last = res.status;
      if (res.status !== 201) {
        assert.ok(typeof res.body.error.message === 'string' && res.body.error.message.length > 5);
        break;
      }
    }
    assert.notEqual(last, 201, 'limit reached');
    assert.equal(dbm.scalar('SELECT COUNT(*) FROM email_mailboxes WHERE account_id = ?', t.ids.accountGamma), limit);
  });

  it('limits mailing lists (Starter: 1)', async () => {
    const a = await customer().post(E(t.ids.accountGamma, '/lists'), { local: 'berita', domain: gammaDomain, owner_email: `pemilik@${gammaDomain}` });
    assert.equal(a.status, 201, JSON.stringify(a.body));
    const b = await customer().post(E(t.ids.accountGamma, '/lists'), { local: 'promo', domain: gammaDomain, owner_email: `pemilik@${gammaDomain}` });
    assert.notEqual(b.status, 201);
    assert.ok(typeof b.body.error.message === 'string');
  });
});

describe('forwarders and default address', () => {
  it('creates an address forwarder with several destinations', async () => {
    const res = await customer().post(E(t.ids.account, '/forwarders'), { local: 'support', domain, destinations: [`cs@${domain}`, 'Budi@Gmail.com'] });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.type, 'address');
    assert.equal(res.body.source, `support@${domain}`);
    const aliases = (await read(`${POSTFIX}/virtual_aliases`)) ?? '';
    assert.match(aliases, new RegExp(`support@${esc(domain)}\\t`));
    assert.match(aliases, new RegExp(`cs@${esc(domain)}, `));
  });

  it('validates destinations, detects duplicates and loops (rolled back)', async () => {
    assert.equal((await customer().post(E(t.ids.account, '/forwarders'), { local: 'a', domain, destinations: [] })).status, 400);
    assert.equal((await customer().post(E(t.ids.account, '/forwarders'), { local: 'b', domain, destinations: ['bukan-email'] })).status, 400);
    assert.equal((await customer().post(E(t.ids.account, '/forwarders'), { local: 'support', domain, destinations: ['x@y.id'] })).status, 409);
    assert.equal((await customer().post(E(t.ids.account, '/forwarders'), { local: 'loop1', domain, destinations: [`loop2@${domain}`] })).status, 201);
    assert.equal((await customer().post(E(t.ids.account, '/forwarders'), { local: 'loop2', domain, destinations: [`loop1@${domain}`] })).status, 400, 'a -> b -> a is a mail loop');
    assert.equal((await customer().post(E(t.ids.account, '/forwarders'), { local: 'self', domain, destinations: [`self@${domain}`] })).status, 400);
    assert.equal(dbm.get('SELECT 1 FROM email_forwarders WHERE local = ?', 'loop2'), undefined);
  });

  it('updates and deletes forwarders; lists with search and type filter', async () => {
    const list = await customer().get(E(t.ids.account, '/forwarders?search=support'));
    assert.equal(list.body.items.length, 1);
    const id = list.body.items[0].id;
    const up = await customer().put(E(t.ids.account, `/forwarders/${id}`), { destinations: ['baru@example.com'] });
    assert.equal(up.status, 200);
    assert.deepEqual(up.body.destinations, ['baru@example.com']);
    assert.match((await read(`${POSTFIX}/virtual_aliases`)) ?? '', /baru@example\.com/);
    assert.equal((await customer().get(E(t.ids.account, '/forwarders?type=domain'))).body.items.length, 0);
    assert.equal((await customer().put(E(t.ids.account, `/forwarders/${id}`), {})).status, 400);
    assert.equal((await customer().delete(E(t.ids.account, `/forwarders/${id}`))).status, 200);
    assert.doesNotMatch((await read(`${POSTFIX}/virtual_aliases`)) ?? '', /baru@example/);
    assert.equal((await customer().get(E(t.ids.account, `/forwarders/${id}`))).status, 404);
  });

  it('domain forwarder forwards the whole domain and keeps existing mailboxes working', async () => {
    const res = await customer().post(E(t.ids.account, '/forwarders'), { type: 'domain', domain, target_domain: 'domain-lain.id' });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.target_domain, 'domain-lain.id');
    const aliases = (await read(`${POSTFIX}/virtual_aliases`)) ?? '';
    assert.match(aliases, new RegExp(`^@${esc(domain)}\\t@domain-lain\\.id$`, 'm'));
    assert.match(aliases, new RegExp(`^info@${esc(domain)}\\tinfo@${esc(domain)}$`, 'm'));
    assert.equal((await customer().post(E(t.ids.account, '/forwarders'), { type: 'domain', domain, target_domain: domain })).status, 400);
    await customer().delete(E(t.ids.account, `/forwarders/${res.body.id}`));
    assert.doesNotMatch((await read(`${POSTFIX}/virtual_aliases`)) ?? '', /^@/m);
  });

  it('default address: reject with message, discard, forward (catch-all) and its guards', async () => {
    const list = await customer().get(E(t.ids.account, '/default-address'));
    const d = list.body.items.find((x: any) => x.domain === domain);
    assert.equal(d.action, 'reject');
    const url = E(t.ids.account, `/default-address/${d.domain_id}`);
    const rej = await customer().put(url, { action: 'reject', message: 'Alamat tidak ada.' });
    assert.equal(rej.body.message, 'Alamat tidak ada.');
    assert.match((await read(`${POSTFIX}/recipient_access`)) ?? '', new RegExp(`^${esc(domain)}\\tREJECT Alamat tidak ada\\.$`, 'm'));
    await customer().put(url, { action: 'discard' });
    assert.match((await read(`${POSTFIX}/recipient_access`)) ?? '', new RegExp(`^${esc(domain)}\\tDISCARD`, 'm'));
    assert.equal((await customer().put(url, { action: 'forward' })).status, 400);
    assert.equal((await customer().put(url, { action: 'forward', target: `tidakada@${domain}` })).status, 400, 'local target must exist');
    assert.equal((await customer().put(url, { action: 'forward', target: `info@${domain}` })).status, 200);
    assert.match((await read(`${POSTFIX}/virtual_aliases`)) ?? '', new RegExp(`^@${esc(domain)}\\tinfo@`, 'm'));
    assert.equal((await customer().post(E(t.ids.account, '/forwarders'), { type: 'domain', domain, target_domain: 'x-lain.id' })).status, 409, 'catch-all already forwards the domain');
    await customer().put(url, { action: 'reject' });
    assert.doesNotMatch((await read(`${POSTFIX}/virtual_aliases`)) ?? '', new RegExp(`^@${esc(domain)}`, 'm'));
    assert.equal((await customer().put(E(t.ids.account, '/default-address/999999'), { action: 'reject' })).status, 404);
  });
});

describe('routing', () => {
  it('lists, changes and re-detects routing; remote domains leave the local maps', async () => {
    const list = await customer().get(E(t.ids.account, '/routing'));
    const d = list.body.items.find((x: any) => x.domain === domain);
    assert.equal(d.routing, 'auto');
    assert.equal(d.effective, 'local');
    const url = E(t.ids.account, `/routing/${d.domain_id}`);
    assert.equal((await customer().put(url, { routing: 'bogus' })).status, 400);
    const remote = await customer().put(url, { routing: 'remote' });
    assert.equal(remote.body.effective, 'remote');
    assert.doesNotMatch((await read(`${POSTFIX}/virtual_domains`)) ?? '', new RegExp(esc(domain)));
    assert.doesNotMatch((await read(`${POSTFIX}/virtual_mailboxes`)) ?? '', new RegExp(`@${esc(domain)}`));
    const backup = await customer().put(url, { routing: 'backup' });
    assert.equal(backup.body.effective, 'backup');
    assert.match((await read(`${POSTFIX}/relay_domains`)) ?? '', new RegExp(`^${esc(domain)}\\tOK$`, 'm'));
    const det = await customer().post(`${url}/detect`);
    assert.equal(det.status, 200);
    assert.ok(['local', 'remote', 'backup'].includes(det.body.detected));
    const auto = await customer().put(url, { routing: 'auto' });
    assert.equal(auto.body.routing, 'auto');
    assert.equal(auto.body.effective, 'local');
    assert.match((await read(`${POSTFIX}/virtual_domains`)) ?? '', new RegExp(esc(domain)));
    assert.equal((await customer().put(E(t.ids.account, '/routing/999999'), { routing: 'local' })).status, 404);
  });

  it('classifies MX sets', async () => {
    const { classify } = await import('../src/modules/email/routing.ts');
    assert.equal(classify([]), 'remote');
    assert.equal(classify([{ host: 'a', priority: 10, ip: null, local: true }]), 'local');
    assert.equal(classify([{ host: 'a', priority: 10, ip: null, local: false }, { host: 'b', priority: 20, ip: null, local: true }]), 'backup');
    assert.equal(classify([{ host: 'a', priority: 10, ip: null, local: false }]), 'remote');
  });
});

describe('autoresponders', () => {
  let boxId = 0;
  it('creates an autoresponder and writes a Sieve script', async () => {
    boxId = (await mkbox('cuti')).id;
    const res = await customer().post(E(t.ids.account, '/autoresponders'), {
      mailbox_id: boxId, subject: 'Sedang cuti', body: 'Saya sedang cuti hingga 5 Januari.', interval_days: 3, start_at: '2026-12-20 08:00', end_at: '2027-01-05 17:00',
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.address, `cuti@${domain}`);
    const sieve = (await read(`${homeOf(t.ids.account)}/mail/${domain}/cuti/.dovecot.sieve`)) ?? '';
    assert.match(sieve, /require \[/);
    assert.match(sieve, /vacation/);
    assert.match(sieve, /:days 3/);
    assert.match(sieve, /Sedang cuti/);
    assert.match(sieve, /2026-12-20T08:00:00\+07:00/);
    // the text: block of a scheduled vacation must still end with a bare "." line (not indented)
    assert.match(sieve, / text:\nSaya sedang cuti hingga 5 Januari\.\n\.\n;\n\}/);
    assert.doesNotMatch(sieve, /\n +\.\n/);
  });

  it('refuses a second autoresponder, invalid ranges and unknown mailboxes', async () => {
    assert.equal((await customer().post(E(t.ids.account, '/autoresponders'), { mailbox_id: boxId, subject: 'x', body: 'y' })).status, 409);
    const other = (await mkbox('cuti2')).id;
    assert.equal((await customer().post(E(t.ids.account, '/autoresponders'), { mailbox_id: other, subject: 'x', body: 'y', start_at: '2026-12-31 10:00', end_at: '2026-12-30 10:00' })).status, 400);
    assert.equal((await customer().post(E(t.ids.account, '/autoresponders'), { mailbox_id: other, subject: 'x', body: 'y', start_at: 'besok' })).status, 400);
    assert.equal((await customer().post(E(t.ids.account, '/autoresponders'), { mailbox_id: other, subject: '', body: 'y' })).status, 400);
    assert.equal((await customer().post(E(t.ids.account, '/autoresponders'), { mailbox_id: 999999, subject: 'x', body: 'y' })).status, 404);
  });

  it('updates, reports status, lists and deletes (script removed)', async () => {
    const list = await customer().get(E(t.ids.account, '/autoresponders?search=cuti'));
    const r = list.body.items.find((x: any) => x.mailbox_id === boxId);
    const url = E(t.ids.account, `/autoresponders/${r.id}`);
    const base = { subject: 'Cuti 2', body: 'Halo' };
    const up = await customer().put(url, { ...base, interval_days: 1, enabled: true, start_at: null, end_at: null });
    assert.equal(up.status, 200);
    assert.equal(up.body.status, 'active');
    assert.equal(up.body.start_at, null);
    assert.equal((await customer().put(url, { ...base, enabled: false })).body.status, 'disabled');
    assert.equal((await customer().put(url, { ...base, start_at: '2020-01-01 00:00', end_at: '2020-01-02 00:00' })).body.status, 'expired');
    assert.equal((await customer().put(url, { ...base, start_at: '2099-01-01 00:00' })).body.status, 'scheduled');
    assert.equal((await customer().get(url)).body.id, r.id);
    assert.equal((await customer().delete(url)).status, 200);
    assert.equal(await read(`${homeOf(t.ids.account)}/mail/${domain}/cuti/.dovecot.sieve`), null);
    assert.equal((await customer().delete(url)).status, 404);
  });
});

describe('filters', () => {
  let mid = 0;
  let f1 = 0;
  let f2 = 0;
  const body = (o: Record<string, unknown> = {}) => ({
    mailbox_id: mid, name: 'Pesanan', match_mode: 'any',
    conditions: [{ field: 'subject', op: 'contains', value: 'pesanan' }, { field: 'from', op: 'ends', value: '@toko.id' }],
    actions: [{ type: 'fileinto', value: 'Pesanan' }], ...o,
  });

  it('creates filters and generates Sieve (fileinto, header, size, redirect copy)', async () => {
    mid = (await mkbox('filter')).id;
    const a = await customer().post(E(t.ids.account, '/filters'), body());
    assert.equal(a.status, 201, JSON.stringify(a.body));
    f1 = a.body.id;
    const b = await customer().post(E(t.ids.account, '/filters'), {
      mailbox_id: mid, name: 'Besar', conditions: [{ field: 'size', op: 'over', value: '5000' }, { field: 'header', header: 'X-Spam-Flag', op: 'is', value: 'YES' }],
      actions: [{ type: 'redirect', value: 'arsip@example.com', copy: true }, { type: 'markread' }, { type: 'stop' }],
    });
    assert.equal(b.status, 201, JSON.stringify(b.body));
    f2 = b.body.id;
    const sieve = (await read(`${homeOf(t.ids.account)}/mail/${domain}/filter/.dovecot.sieve`)) ?? '';
    assert.match(sieve, /fileinto/);
    assert.match(sieve, /"Pesanan"/);
    assert.match(sieve, /anyof/);
    assert.match(sieve, /allof/);
    assert.match(sieve, /size :over 5000K/i);
    assert.match(sieve, /redirect :copy "arsip@example.com"/);
    assert.match(sieve, /X-Spam-Flag/);
    const script = await customer().get(E(t.ids.account, `/filters/script?mailbox_id=${mid}`));
    assert.equal(script.body.script, sieve);
  });

  it('validates conditions and actions', async () => {
    const bad = async (o: Record<string, unknown>) => assert.equal((await customer().post(E(t.ids.account, '/filters'), body(o))).status, 400, JSON.stringify(o));
    await bad({ name: '' });
    await bad({ conditions: [] });
    await bad({ actions: [] });
    await bad({ conditions: [{ field: 'header', op: 'is', value: 'x' }] });
    await bad({ conditions: [{ field: 'size', op: 'contains', value: '1' }] });
    await bad({ conditions: [{ field: 'subject', op: 'over', value: '1' }] });
    await bad({ conditions: [{ field: 'size', op: 'over', value: 'besar' }] });
    await bad({ actions: [{ type: 'fileinto', value: '../../etc' }] });
    await bad({ actions: [{ type: 'fileinto' }] });
    await bad({ actions: [{ type: 'redirect', value: 'bukan-email' }] });
    await bad({ actions: [{ type: 'redirect', value: `filter@${domain}` }] });
    await bad({ actions: [{ type: 'reject' }] });
    await bad({ actions: [{ type: 'reject', value: 'Tidak' }, { type: 'fileinto', value: 'X' }] });
    await bad({ actions: [{ type: 'kirim', value: 'x' }] });
    assert.equal((await customer().post(E(t.ids.account, '/filters'), body({ mailbox_id: 999999 }))).status, 404);
  });

  it('escapes hostile text in Sieve strings', async () => {
    const res = await customer().post(E(t.ids.account, '/filters'), body({ name: 'Injeksi', conditions: [{ field: 'subject', op: 'contains', value: 'a" ; discard; "b\\' }], actions: [{ type: 'markread' }] }));
    assert.equal(res.status, 201);
    const script = (await customer().get(E(t.ids.account, `/filters/script?mailbox_id=${mid}`))).body.script as string;
    assert.match(script, /a\\" ; discard; \\"b\\\\/);
    await customer().delete(E(t.ids.account, `/filters/${res.body.id}`));
  });

  it('lists, updates, reorders and deletes', async () => {
    const list = await customer().get(E(t.ids.account, `/filters?mailbox_id=${mid}`));
    assert.deepEqual(list.body.items.map((i: any) => i.id), [f1, f2]);
    const up = await customer().put(E(t.ids.account, `/filters/${f1}`), { name: 'Pesanan v2', match_mode: 'all', conditions: [{ field: 'subject', op: 'is', value: 'pesanan' }], actions: [{ type: 'discard' }], enabled: false });
    assert.equal(up.status, 200);
    assert.equal(up.body.enabled, false);
    assert.equal(up.body.match_mode, 'all');
    const re = await customer().post(E(t.ids.account, '/filters/reorder'), { mailbox_id: mid, order: [f2, f1] });
    assert.deepEqual(re.body.items.map((i: any) => i.id), [f2, f1]);
    assert.equal((await customer().post(E(t.ids.account, '/filters/reorder'), { mailbox_id: mid, order: [f2] })).status, 400);
    assert.equal((await customer().post(E(t.ids.account, '/filters/reorder'), { mailbox_id: mid, order: [f2, f2] })).status, 400);
    assert.equal((await customer().put(E(t.ids.account, `/filters/${f1}`), { ...body(), mailbox_id: 1234567 })).status, 400);
    assert.equal((await customer().delete(E(t.ids.account, `/filters/${f1}`))).status, 200);
    assert.equal((await customer().delete(E(t.ids.account, `/filters/${f1}`))).status, 404);
    assert.equal((await customer().get(E(t.ids.account, '/filters/script'))).status, 400);
  });

  it('caps the number of filters per mailbox at 50', async () => {
    const m = (await mkbox('banyakfilter')).id;
    for (let i = 0; i < 50; i++) dbm.insert('email_filters', { account_id: t.ids.account, mailbox_id: m, name: `f${i}`, position: i, conditions: [{ field: 'subject', op: 'contains', value: 'x' }] as never, actions: [{ type: 'markread' }] as never });
    assert.notEqual((await customer().post(E(t.ids.account, '/filters'), body({ mailbox_id: m }))).status, 201);
  });

  it('cascades: deleting the mailbox removes its filters and autoresponder', async () => {
    const m = await mkbox('cascade');
    await customer().post(E(t.ids.account, '/filters'), body({ mailbox_id: m.id }));
    await customer().post(E(t.ids.account, '/autoresponders'), { mailbox_id: m.id, subject: 'a', body: 'b' });
    await customer().delete(E(t.ids.account, `/mailboxes/${m.id}`));
    assert.equal(dbm.scalar('SELECT COUNT(*) FROM email_filters WHERE mailbox_id = ?', m.id), 0);
    assert.equal(dbm.scalar('SELECT COUNT(*) FROM email_autoresponders WHERE mailbox_id = ?', m.id), 0);
  });
});

describe('sieve generator', () => {
  it('returns null without rules and quotes strings safely', () => {
    assert.equal(sievem.buildMailboxSieve({ address: 'a@b.id', filters: [], responder: undefined, timezone: 'Asia/Jakarta' }), null);
    assert.equal(sievem.q('a"b\\c'), '"a\\"b\\\\c"');
    assert.equal(sievem.tzOffset('Asia/Jakarta'), '+07:00');
    assert.equal(sievem.tzOffset('Asia/Makassar'), '+08:00');
  });
});

describe('mailing lists', () => {
  let listId = 0;
  it('creates a list with members, hidden Dovecot user and Sieve fan-out', async () => {
    const res = await customer().post(E(t.ids.account, '/lists'), {
      local: 'pelanggan', domain, title: 'Info Pelanggan', owner_email: `info@${domain}`, post_policy: 'owner', subject_prefix: 'Pelanggan',
      members: ['siti@gmail.com', { email: 'agus@yahoo.co.id', name: 'Agus' }, 'SITI@gmail.com'],
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    listId = res.body.id;
    assert.equal(res.body.members_count, 2, 'duplicates collapse');
    assert.match((await read(`${POSTFIX}/virtual_mailboxes`)) ?? '', new RegExp(`pelanggan@${esc(domain)}`));
    assert.match((await read(`${POSTFIX}/virtual_aliases`)) ?? '', new RegExp(`pelanggan-owner@${esc(domain)}\\tinfo@`));
    assert.match((await read(PASSWD)) ?? '', new RegExp(`^pelanggan@${esc(domain)}:\\*:`, 'm'));
    const sieve = (await read(`${homeOf(t.ids.account)}/mail/${domain}/pelanggan/.dovecot.sieve`)) ?? '';
    assert.match(sieve, /redirect/);
    assert.match(sieve, /siti@gmail\.com/);
    assert.match(sieve, /agus@yahoo\.co\.id/);
    assert.match(sieve, /\[Pelanggan\] /);
  });

  it('rejects clashes with existing addresses including the -owner alias', async () => {
    assert.equal((await customer().post(E(t.ids.account, '/lists'), { local: 'pelanggan', domain, owner_email: `info@${domain}` })).status, 409);
    assert.equal((await customer().post(E(t.ids.account, '/lists'), { local: 'info', domain, owner_email: 'a@b.id' })).status, 409);
    assert.equal((await customer().post(E(t.ids.account, '/mailboxes'), { local: 'pelanggan-owner', domain, password: PW })).status, 409);
    assert.equal((await customer().post(E(t.ids.account, '/lists'), { local: 'z', domain, owner_email: 'salah' })).status, 400);
    assert.equal((await customer().post(E(t.ids.account, '/lists'), { local: 'z', domain, owner_email: 'a@b.id', post_policy: 'siapa-saja' })).status, 400);
  });

  it('adds and removes members (idempotent), searches, updates the list', async () => {
    const add = await customer().post(E(t.ids.account, `/lists/${listId}/members`), { members: ['baru@gmail.com', 'siti@gmail.com', { email: 'rina@gmail.com', name: 'Rina' }] });
    assert.equal(add.status, 201);
    assert.equal(add.body.added, 2);
    assert.equal(add.body.skipped, 1);
    assert.equal(add.body.total, 4);
    const mem = await customer().get(E(t.ids.account, `/lists/${listId}/members?search=rina`));
    assert.equal(mem.body.items.length, 1);
    assert.equal(mem.body.items[0].name, 'Rina');
    const path = `${homeOf(t.ids.account)}/mail/${domain}/pelanggan/.dovecot.sieve`;
    assert.match((await read(path)) ?? '', /baru@gmail\.com/);
    assert.equal((await customer().delete(E(t.ids.account, `/lists/${listId}/members/${mem.body.items[0].id}`))).status, 200);
    assert.doesNotMatch((await read(path)) ?? '', /rina@gmail/);
    assert.equal((await customer().delete(E(t.ids.account, `/lists/${listId}/members/${mem.body.items[0].id}`))).status, 404);
    assert.equal((await customer().post(E(t.ids.account, `/lists/${listId}/members`), { members: ['bukan-email'] })).status, 400);
    const up = await customer().patch(E(t.ids.account, `/lists/${listId}`), { post_policy: 'anyone', reply_to: 'sender', enabled: true, title: 'Baru' });
    assert.equal(up.body.post_policy, 'anyone');
    assert.equal(up.body.reply_to, 'sender');
    assert.equal((await customer().patch(E(t.ids.account, `/lists/${listId}`), {})).status, 400);
    assert.equal((await customer().get(E(t.ids.account, '/lists?search=Baru'))).body.items.length, 1);
    assert.equal((await customer().get(E(t.ids.account, `/lists/${listId}`))).body.members_count, 3);
  });

  it('deletes a list including its Maildir and hidden user', async () => {
    assert.equal((await customer().delete(E(t.ids.account, `/lists/${listId}`))).status, 200);
    assert.doesNotMatch((await read(PASSWD)) ?? '', /^pelanggan@/m);
    assert.doesNotMatch((await read(`${POSTFIX}/virtual_aliases`)) ?? '', /pelanggan-owner/);
    assert.equal(dbm.scalar('SELECT COUNT(*) FROM email_list_members WHERE list_id = ?', listId), 0);
    assert.equal((await customer().get(E(t.ids.account, `/lists/${listId}`))).status, 404);
  });
});

describe('authorization', () => {
  it('customer on a foreign account gets 404 for every endpoint family', async () => {
    const other = t.ids.accountBeta;
    for (const p of ['/overview', '/mailboxes', '/forwarders', '/default-address', '/routing', '/autoresponders', '/filters', '/lists', '/usage']) {
      assert.equal((await customer().get(E(other, p))).status, 404, p);
    }
    assert.equal((await customer().post(E(other, '/mailboxes'), { local: 'x', domain: 'x.id', password: PW })).status, 404);
    assert.equal((await customer().post(E(other, '/forwarders'), { local: 'x', domain: 'x.id', destinations: ['a@b.id'] })).status, 404);
    assert.equal((await customer().post(E(other, '/lists'), { local: 'x', domain: 'x.id', owner_email: 'a@b.id' })).status, 404);
  });

  it('cannot reach another account\'s objects through your own account id', async () => {
    const betaDomain = dbm.get<any>('SELECT primary_domain FROM accounts WHERE id = ?', t.ids.accountBeta)!.primary_domain;
    const created = await t.as('customer2').post(E(t.ids.accountBeta, '/mailboxes'), { local: 'rahasia', domain: betaDomain, password: PW, quota_mb: 100 });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = created.body.id;
    assert.equal((await customer().get(E(t.ids.account, `/mailboxes/${id}`))).status, 404);
    assert.equal((await customer().patch(E(t.ids.account, `/mailboxes/${id}`), { quota_mb: 1 })).status, 404);
    assert.equal((await customer().delete(E(t.ids.account, `/mailboxes/${id}`))).status, 404);
    assert.equal((await customer().post(E(t.ids.account, '/filters'), { mailbox_id: id, name: 'x', conditions: [{ field: 'subject', op: 'is', value: 'x' }], actions: [{ type: 'markread' }] })).status, 404);
    assert.equal((await customer().post(E(t.ids.account, '/autoresponders'), { mailbox_id: id, subject: 'x', body: 'y' })).status, 404);
    assert.equal((await customer().get(E(t.ids.account, `/mailboxes/${id}/client-config`))).status, 404);
  });

  it('reseller scope, customer on admin routes -> 403, anonymous -> 401', async () => {
    assert.equal((await t.as('admin').get(E(t.ids.accountBeta, '/mailboxes'))).status, 200);
    assert.equal((await t.as('admin').get(E(t.ids.account, '/mailboxes'))).status, 404);
    assert.equal((await t.as('admin2').get(E(t.ids.accountBeta, '/mailboxes'))).status, 404);
    assert.equal((await t.as('superAdmin').get(E(t.ids.account, '/mailboxes'))).status, 200);
    for (const p of ['/mailboxes', '/accounts', '/status']) assert.equal((await customer().get(`/api/admin/email${p}`)).status, 403, p);
    assert.equal((await customer().post('/api/admin/email/rebuild')).status, 403);
    assert.equal((await customer().post('/api/admin/email/usage/refresh')).status, 403);
    assert.equal((await t.anonymous.get(E(t.ids.account, '/mailboxes'))).status, 401);
    assert.equal((await t.anonymous.get('/api/admin/email/mailboxes')).status, 401);
  });

  it('reseller admin lists only mailboxes of their customers; status/rebuild are super-admin only', async () => {
    const mine = await t.as('admin').get('/api/admin/email/mailboxes?per_page=100');
    assert.equal(mine.status, 200);
    assert.ok(mine.body.items.length >= 1);
    assert.ok(mine.body.items.every((i: any) => i.account_id !== t.ids.account));
    const all = await t.as('superAdmin').get('/api/admin/email/mailboxes?per_page=100');
    assert.ok(all.body.total > mine.body.total);
    const f = await t.as('superAdmin').get(`/api/admin/email/mailboxes?account_id=${t.ids.account}&search=info&sort=usage&order=desc`);
    assert.ok(f.body.items.length >= 1);
    assert.ok(f.body.items.every((i: any) => i.account_id === t.ids.account && /info/.test(i.address)));
    assert.equal((await t.as('admin').get('/api/admin/email/status')).status, 403);
    assert.equal((await t.as('admin').post('/api/admin/email/rebuild')).status, 403);
    const acc = await t.as('admin').get('/api/admin/email/accounts');
    assert.equal(acc.status, 200);
    assert.ok(acc.body.items.every((i: any) => i.account_id !== t.ids.account));
    const accAll = await t.as('superAdmin').get('/api/admin/email/accounts?search=kreviademo');
    assert.equal(accAll.body.items[0].username, 'kreviademo');
    assert.ok(accAll.body.items[0].mailboxes >= 5);
  });
});

describe('hardening', () => {
  it('a domain forwarder is not overridden by a "reject with message" default address', async () => {
    const d = (await customer().get(E(t.ids.account, '/default-address'))).body.items.find((x: any) => x.domain === domain);
    assert.equal((await customer().put(E(t.ids.account, `/default-address/${d.domain_id}`), { action: 'reject', message: 'Alamat tidak ada.' })).status, 200);
    const fw = await customer().post(E(t.ids.account, '/forwarders'), { type: 'domain', domain, target_domain: 'pindahan.id' });
    assert.equal(fw.status, 201, JSON.stringify(fw.body));
    const access = (await read(`${POSTFIX}/recipient_access`)) ?? '';
    assert.doesNotMatch(access, new RegExp(`^${esc(domain)}\\tREJECT`, 'm'));
    assert.match(access, new RegExp(`^${esc(domain)}\\tDUNNO$`, 'm'));
    await customer().delete(E(t.ids.account, `/forwarders/${fw.body.id}`));
    assert.match((await read(`${POSTFIX}/recipient_access`)) ?? '', new RegExp(`^${esc(domain)}\\tREJECT Alamat tidak ada\\.$`, 'm'));
    await customer().put(E(t.ids.account, `/default-address/${d.domain_id}`), { action: 'reject' });
  });

  it('refuses to work through a symlinked mail folder (no root writes outside the home)', async () => {
    const fs = await import('node:fs/promises');
    const pathm = await import('node:path');
    const dom = dbm.get<any>('SELECT primary_domain FROM accounts WHERE id = ?', t.ids.accountBeta)!.primary_domain as string;
    const home = homeOf(t.ids.accountBeta);
    const outside = sysm.sys.path(`/srv/outside-${Date.now()}`);
    await fs.mkdir(outside, { recursive: true });
    await sysm.sys.mkdir(`${home}/mail`);
    const link = sysm.sys.path(`${home}/mail/${dom}`);
    await fs.rm(link, { recursive: true, force: true });
    try {
      await fs.symlink(pathm.resolve(outside), link, 'junction');
    } catch {
      return; // the platform does not allow creating links here
    }
    try {
      const res = await t.as('customer2').post(E(t.ids.accountBeta, '/mailboxes'), { local: 'linky', domain: dom, password: PW, quota_mb: 100 });
      assert.equal(res.status, 409, JSON.stringify(res.body));
      assert.equal(dbm.scalar('SELECT COUNT(*) FROM email_mailboxes WHERE address = ?', `linky@${dom}`), 0);
      assert.deepEqual(await fs.readdir(outside), []);
    } finally {
      await fs.rm(link, { recursive: true, force: true }).catch(() => undefined);
      await fs.unlink(link).catch(() => undefined);
    }
  });

  it('a read-only API token can read but never mutate', async () => {
    const { sha256 } = await import('../src/core/util.ts');
    const token = 'kp_readonly_email_test_token_0123456789ab';
    dbm.insert('api_tokens', { user_id: t.ids.customer, name: 'ro-email', token_hash: sha256(token), token_prefix: token.slice(0, 8), read_only: 1 });
    const h = { authorization: `Bearer ${token}` };
    assert.equal((await t.anonymous.get(E(t.ids.account, '/mailboxes'), h)).status, 200);
    assert.equal((await t.anonymous.post(E(t.ids.account, '/mailboxes'), { local: 'rotoken', domain, password: PW }, h)).status, 403);
    assert.equal((await t.anonymous.post(E(t.ids.account, '/forwarders'), { local: 'rotoken', domain, destinations: ['a@b.id'] }, h)).status, 403);
    assert.equal(dbm.scalar('SELECT COUNT(*) FROM email_mailboxes WHERE address = ?', `rotoken@${domain}`), 0);
  });

  it('features disabled in the package answer 403 feature_disabled', async () => {
    const pkgId = dbm.get<any>('SELECT package_id FROM accounts WHERE id = ?', t.ids.accountGamma)!.package_id;
    const before = dbm.get<any>('SELECT disabled_features FROM packages WHERE id = ?', pkgId)!.disabled_features;
    dbm.run('UPDATE packages SET disabled_features = ? WHERE id = ?', JSON.stringify(['mailing_lists', 'email_filters']), pkgId);
    try {
      const lists = await customer().get(E(t.ids.accountGamma, '/lists'));
      assert.equal(lists.status, 403);
      assert.equal(lists.body.error.code, 'feature_disabled');
      assert.equal((await customer().get(E(t.ids.accountGamma, '/filters'))).status, 403);
      assert.equal((await customer().get(E(t.ids.accountGamma, '/mailboxes'))).status, 200);
      const ov = await customer().get(E(t.ids.accountGamma, '/overview'));
      assert.equal(ov.body.features.lists, false);
      assert.equal(ov.body.features.filters, false);
    } finally {
      dbm.run('UPDATE packages SET disabled_features = ? WHERE id = ?', before, pkgId);
    }
  });

  it('mailbox list pages carry autoresponder/filter counters without per-row lookups', async () => {
    const res = await customer().get(E(t.ids.account, '/mailboxes?perPage=200'));
    assert.equal(res.status, 200);
    for (const m of res.body.items) {
      assert.equal(typeof m.has_autoresponder, 'boolean');
      assert.equal(typeof m.filters_count, 'number');
    }
  });
});

describe('suspended accounts', () => {
  it('are read-only (423 on writes, reads allowed)', async () => {
    const { DEMO_CUSTOMER_PASSWORD } = await import('../src/core/demo.ts');
    const agus = await t.login('agus', DEMO_CUSTOMER_PASSWORD);
    const id = t.ids.accountEpsilon;
    const dom = dbm.get<any>('SELECT primary_domain FROM accounts WHERE id = ?', id)!.primary_domain;
    assert.equal((await agus.get(E(id, '/mailboxes'))).status, 200);
    assert.equal((await agus.post(E(id, '/mailboxes'), { local: 'x', domain: dom, password: PW })).status, 423);
    assert.equal((await agus.post(E(id, '/forwarders'), { local: 'x', domain: dom, destinations: ['a@b.id'] })).status, 423);
    assert.equal((await agus.post(E(id, '/lists'), { local: 'x', domain: dom, owner_email: 'a@b.id' })).status, 423);
    assert.equal((await agus.post(E(id, '/filters'), {})).status, 423);
    assert.equal((await agus.post(E(id, '/autoresponders'), {})).status, 423);
    assert.equal((await agus.put(E(id, '/routing/1'), { routing: 'local' })).status, 423);
    assert.equal((await agus.put(E(id, '/default-address/1'), { action: 'reject' })).status, 423);
  });

  it('existing mailboxes of a suspended account cannot log in or send', async () => {
    const id = t.ids.accountEpsilon;
    const d = dbm.get<any>("SELECT * FROM domains WHERE account_id = ? AND type = 'primary'", id)!;
    dbm.insert('email_mailboxes', { account_id: id, domain_id: d.id, domain: d.name, local: 'info', address: `info@${d.name}`, password_hash: hashm.hashMailPassword(PW, 1000), quota_mb: 100 });
    await svc.rebuildMailConfig();
    assert.match((await passwdLine(`info@${d.name}`)) ?? '', /nologin=y/);
    assert.match((await read(`${POSTFIX}/sender_access`)) ?? '', new RegExp(`info@${esc(d.name)}\\tREJECT`));
  });
});

describe('admin tooling', () => {
  it('status reports services, files and totals (super admin)', async () => {
    const res = await t.as('superAdmin').get('/api/admin/email/status');
    assert.equal(res.status, 200);
    assert.equal(res.body.mode, 'sim');
    assert.equal(res.body.services.postfix, 'active');
    assert.ok(res.body.files.some((f: any) => f.path === PASSWD && f.exists));
    assert.ok(res.body.totals.mailboxes >= 5);
    assert.ok(res.body.last_rebuild.at);
  });

  it('rebuild job recreates deleted files', async () => {
    await sysm.sys.remove(PASSWD);
    await sysm.sys.remove(`${POSTFIX}/virtual_aliases`);
    const res = await t.as('superAdmin').post('/api/admin/email/rebuild');
    assert.equal(res.status, 202);
    const job = (await t.waitForJob(res.body.job.id)) as any;
    assert.equal(job.status, 'done', JSON.stringify(job));
    assert.match((await read(PASSWD)) ?? '', new RegExp(`info@${esc(domain)}:`));
    assert.notEqual(await read(`${POSTFIX}/virtual_aliases`), null);
  });

  it('is idempotent: a second rebuild changes nothing', async () => {
    await svc.rebuildMailConfig();
    const before = cmds('postmap').length;
    await svc.rebuildMailConfig();
    assert.equal(cmds('postmap').length, before, 'no postmap when files are unchanged');
  });

  it('contract exports used by other modules', () => {
    const account = dbm.get<any>('SELECT * FROM accounts WHERE id = ?', t.ids.account)!;
    assert.equal(svc.mailRoot(account), `${account.home_dir}/mail`);
    assert.ok(svc.listMailDomains(account).includes(domain));
    const info = svc.listMailboxes(account).find((b) => b.address === `info@${domain}`)!;
    assert.equal(info.maildir, `${account.home_dir}/mail/${domain}/info`);
    assert.equal(info.local, 'info');
  });

  it('rolls the database back and restores the files when postfix check fails', async () => {
    const orig = sysm.sys.exec;
    const before = (await read(`${POSTFIX}/virtual_mailboxes`)) ?? '';
    (sysm.sys as any).exec = async (cmd: string, args: string[], opts: unknown) => {
      if (cmd === 'postfix' && args[0] === 'check') throw new Error('postfix: fatal: bad config');
      return orig.call(sysm.sys, cmd, args, opts as never);
    };
    try {
      const res = await customer().post(E(t.ids.account, '/mailboxes'), { local: 'gagal', domain, password: PW });
      assert.equal(res.status, 500);
      assert.match(res.body.error.message, /dibatalkan/);
    } finally {
      (sysm.sys as any).exec = orig;
    }
    assert.equal(dbm.get('SELECT 1 FROM email_mailboxes WHERE local = ?', 'gagal'), undefined, 'DB row removed');
    assert.equal((await read(`${POSTFIX}/virtual_mailboxes`)) ?? '', before, 'file restored');
  });
});

describe('public autoconfig', () => {
  it('serves Thunderbird autoconfig and Outlook autodiscover for hosted domains only', async () => {
    const tb = await t.anonymous.get(`/api/public/email/autoconfig?emailaddress=info@${domain}`);
    assert.equal(tb.status, 200);
    assert.match(tb.raw, /<emailProvider/);
    assert.equal((await t.anonymous.get('/api/public/email/autoconfig?emailaddress=info@bukan-kami.id')).status, 404);
    assert.equal((await t.anonymous.get('/api/public/email/autoconfig')).status, 400);
    const od = await t.anonymous.get(`/api/public/email/autodiscover?emailaddress=info@${domain}`);
    assert.equal(od.status, 200);
    assert.match(od.raw, /Autodiscover/);
  });
});

describe('audit', () => {
  it('writes audit entries for mutations and never stores passwords', () => {
    const actions = dbm.all<any>("SELECT DISTINCT action FROM audit_log WHERE action LIKE 'email.%'").map((r) => r.action);
    for (const a of ['email.mailbox.create', 'email.mailbox.update', 'email.mailbox.password', 'email.mailbox.delete', 'email.forwarder.create', 'email.filter.create', 'email.autoresponder.create', 'email.list.create', 'email.routing.update', 'email.default_address.update']) {
      assert.ok(actions.includes(a), `${a} audited`);
    }
    const rows = dbm.all<any>("SELECT details FROM audit_log WHERE action LIKE 'email.%'");
    assert.ok(rows.every((r) => !String(r.details).includes(PW) && !String(r.details).includes('Sandi#Baru2027')));
  });
});

describe('seed', () => {
  it('inserts realistic demo data and is idempotent', async () => {
    const { seedEmail } = await import('../src/modules/email/seed.ts');
    const account = dbm.get<any>('SELECT * FROM accounts WHERE id = ?', t.ids.accountZeta)!;
    const ctx = { accounts: [account], log: () => undefined } as any;
    await seedEmail(ctx);
    const n = Number(dbm.scalar('SELECT COUNT(*) FROM email_mailboxes WHERE account_id = ?', account.id));
    assert.ok(n >= 5, `mailboxes seeded: ${n}`);
    assert.ok(Number(dbm.scalar('SELECT COUNT(*) FROM email_forwarders WHERE account_id = ?', account.id)) >= 2);
    assert.ok(Number(dbm.scalar('SELECT COUNT(*) FROM email_filters WHERE account_id = ?', account.id)) >= 1);
    assert.ok(Number(dbm.scalar('SELECT COUNT(*) FROM email_lists WHERE account_id = ?', account.id)) >= 1);
    assert.match((await read(PASSWD)) ?? '', new RegExp(`penjualan@${esc(account.primary_domain)}:`));
    await seedEmail(ctx);
    assert.equal(Number(dbm.scalar('SELECT COUNT(*) FROM email_mailboxes WHERE account_id = ?', account.id)), n);
  });
});
