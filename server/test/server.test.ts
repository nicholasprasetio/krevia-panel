import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { setupTest, type TestContext } from './helpers.ts';

let t: TestContext;
let db: typeof import('../src/core/db.ts');
let sys: typeof import('../src/core/system.ts').sys;
const A = '/api/admin/server';

const commands = (like: string) => db.all<any>('SELECT * FROM system_commands WHERE command = ? ORDER BY id', like);
const audits = (action: string) => db.all<any>('SELECT * FROM audit_log WHERE action = ?', action);

before(async () => {
  t = await setupTest({ only: ['server'] });
  db = await import('../src/core/db.ts');
  sys = (await import('../src/core/system.ts')).sys;
});
after(async () => {
  await t.close();
});

describe('server: authorization', () => {
  const gets = ['info', 'services', 'services/nginx', 'hostname', 'nameservers', 'time', 'resolvers', 'interfaces', 'updates', 'updates/history', 'packages', 'nginx', 'cron', 'logs', 'logs/syslog', 'logrotate', 'reboot'];
  for (const p of gets) {
    it(`GET ${p}: anonymous 401, customer 403, reseller 403, super admin 200`, async () => {
      assert.equal((await t.anonymous.get(`${A}/${p}`)).status, 401);
      assert.equal((await t.as('customer').get(`${A}/${p}`)).status, 403);
      assert.equal((await t.as('admin').get(`${A}/${p}`)).status, 403);
      assert.equal((await t.as('superAdmin').get(`${A}/${p}`)).status, 200);
    });
  }
  it('mutations are closed to customers and resellers', async () => {
    for (const [method, path] of [
      ['post', 'services/nginx/restart'], ['put', 'hostname'], ['put', 'nginx'], ['post', 'reboot'], ['post', 'updates/upgrade'],
      ['post', 'packages/install'], ['post', 'ips'], ['put', 'time'], ['put', 'resolvers'], ['put', 'logrotate'],
    ] as const) {
      for (const who of ['customer', 'admin'] as const) {
        const res = await (t.as(who) as any)[method](`${A}/${path}`, {});
        assert.equal(res.status, 403, `${who} ${method} ${path}`);
      }
    }
  });
  it('IP list needs the server.ips privilege for resellers', async () => {
    assert.equal((await t.as('customer').get(`${A}/ips`)).status, 403);
    assert.equal((await t.as('admin').get(`${A}/ips`)).status, 403);
    assert.equal((await t.as('superAdmin').get(`${A}/ips`)).status, 200);
  });
});

describe('server: info & services', () => {
  it('reports host information', async () => {
    const res = await t.as('superAdmin').get(`${A}/info`);
    assert.equal(res.body.panel.mode, 'sim');
    assert.ok(res.body.os.name && res.body.os.kernel);
    assert.ok(res.body.cpu.cores >= 1);
    assert.ok(res.body.memory.total_mb > 0);
    assert.ok(Array.isArray(res.body.disks) && res.body.disks.length >= 1);
    assert.ok(res.body.uptime_seconds > 3600);
    assert.equal(typeof res.body.reboot_required, 'boolean');
  });

  it('lists every managed service including one pool per PHP version', async () => {
    const res = await t.as('superAdmin').get(`${A}/services`);
    const keys = res.body.items.map((s: any) => s.key);
    for (const k of ['nginx', 'mariadb', 'postgresql', 'postfix', 'dovecot', 'named', 'pure-ftpd', 'rspamd', 'redis-server', 'fail2ban', 'clamav-daemon', 'ufw']) assert.ok(keys.includes(k), k);
    const versions = (await import('../src/core/settings.ts')).getSetting<any>('server').php_versions as string[];
    assert.ok(versions.length > 0);
    for (const v of versions) assert.ok(keys.includes(`php${v}-fpm`), `php${v}-fpm`);
    assert.equal(res.body.summary.total, res.body.items.length);
    assert.ok(res.body.items.every((s: any) => s.label.id && s.label.en));
  });

  it('critical services need confirmation to stop, then stop/start/restart', async () => {
    const stop = await t.as('superAdmin').post(`${A}/services/nginx/stop`, {});
    assert.equal(stop.status, 400);
    assert.equal(stop.body.error.confirm_required, true);
    assert.equal((await t.as('superAdmin').get(`${A}/services/nginx`)).body.state, 'active');

    const ok = await t.as('superAdmin').post(`${A}/services/nginx/stop`, { confirm: true });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.service.active, false);
    assert.equal(ok.body.service.state, 'inactive');

    const start = await t.as('superAdmin').post(`${A}/services/nginx/start`, {});
    assert.equal(start.body.service.state, 'active');
    const restart = await t.as('superAdmin').post(`${A}/services/nginx/restart`, {});
    assert.equal(restart.status, 200);
    assert.ok(commands('systemctl').some((c) => JSON.parse(c.args).join(' ') === 'restart nginx'));
    assert.ok(commands('nginx').some((c) => JSON.parse(c.args).join(' ') === '-t'), 'config is validated before restart');
    assert.ok(audits('server.service_restart').length >= 1);
  });

  it('non-critical services stop without confirmation; enable/disable toggle autostart', async () => {
    assert.equal((await t.as('superAdmin').post(`${A}/services/fail2ban/stop`, {})).body.service.active, false);
    assert.equal((await t.as('superAdmin').post(`${A}/services/fail2ban/disable`, {})).body.service.enabled, false);
    assert.equal((await t.as('superAdmin').post(`${A}/services/fail2ban/enable`, {})).body.service.enabled, true);
    assert.equal((await t.as('superAdmin').post(`${A}/services/fail2ban/start`, {})).body.service.active, true);
  });

  it('rejects unknown services/actions and reload of non-reloadable services', async () => {
    assert.equal((await t.as('superAdmin').post(`${A}/services/bogus/restart`, {})).status, 404);
    assert.equal((await t.as('superAdmin').get(`${A}/services/bogus`)).status, 404);
    assert.equal((await t.as('superAdmin').post(`${A}/services/nginx/explode`, {})).status, 400);
    assert.equal((await t.as('superAdmin').post(`${A}/services/mariadb/reload`, {})).status, 400);
    assert.equal((await t.as('superAdmin').post(`${A}/services/nginx/reload`, {})).status, 200);
  });

  it('service journal is available', async () => {
    const res = await t.as('superAdmin').get(`${A}/services/nginx/log?lines=20`);
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body.lines));
    assert.equal((await t.as('superAdmin').get(`${A}/services/nginx/log?lines=0`)).status, 400);
  });
});

describe('server: hostname, nameservers, time, resolvers', () => {
  it('validates the hostname', async () => {
    for (const bad of ['localhost', 'Server One.example.com', '-bad.example.com', 'a..b.com', 'x.123']) {
      const res = await t.as('superAdmin').put(`${A}/hostname`, { hostname: bad });
      assert.equal(res.status, 400, bad);
      assert.ok(res.body.error.fields.hostname);
    }
    const same = await t.as('superAdmin').get(`${A}/hostname`);
    assert.equal((await t.as('superAdmin').put(`${A}/hostname`, { hostname: same.body.hostname })).status, 400);
  });

  it('changes the hostname, /etc/hosts and Postfix', async () => {
    const res = await t.as('superAdmin').put(`${A}/hostname`, { hostname: 'Panel1.Krevia.ID' });
    assert.equal(res.status, 200);
    assert.equal(res.body.hostname, 'panel1.krevia.id');
    assert.ok(res.body.warnings.length >= 1);
    assert.equal((await sys.readFile('/etc/hostname'))?.trim(), 'panel1.krevia.id');
    const hosts = (await sys.readFile('/etc/hosts')) ?? '';
    assert.match(hosts, /127\.0\.1\.1 panel1\.krevia\.id panel1/);
    assert.equal((hosts.match(/BEGIN Krevia Panel hostname/g) ?? []).length, 1);
    assert.ok(commands('hostnamectl').some((c) => JSON.parse(c.args).includes('panel1.krevia.id')));
    assert.ok(commands('postconf').some((c) => JSON.parse(c.args).includes('myhostname=panel1.krevia.id')));
    assert.equal((await t.as('superAdmin').get(`${A}/hostname`)).body.hostname, 'panel1.krevia.id');
    // idempotent hosts block: change again, still one block
    await t.as('superAdmin').put(`${A}/hostname`, { hostname: 'server1.krevia.id' });
    assert.equal((((await sys.readFile('/etc/hosts')) ?? '').match(/BEGIN Krevia Panel hostname/g) ?? []).length, 1);
    assert.equal(audits('server.hostname').length, 2);
  });

  it('updates nameservers with validation', async () => {
    const bad = await t.as('superAdmin').put(`${A}/nameservers`, { ns1: 'ns1.krevia.id', ns2: 'ns1.krevia.id' });
    assert.equal(bad.status, 400);
    assert.equal((await t.as('superAdmin').put(`${A}/nameservers`, { ns1: 'x', ns2: 'ns2.krevia.id' })).status, 400);
    const ok = await t.as('superAdmin').put(`${A}/nameservers`, { ns1: 'ns1.krevia.id', ns2: 'ns2.krevia.id', ns1_ip: '103.150.10.20', ns2_ip: '103.150.10.21' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.ns2_ip, '103.150.10.21');
    assert.equal((await t.as('superAdmin').put(`${A}/nameservers`, { ns1: 'ns1.krevia.id', ns2: 'ns2.krevia.id', ns1_ip: 'nope' })).status, 400);
  });

  it('changes timezone and NTP servers', async () => {
    const before = await t.as('superAdmin').get(`${A}/time`);
    assert.ok(before.body.timezones.includes('Asia/Jakarta'));
    assert.equal((await t.as('superAdmin').put(`${A}/time`, { timezone: 'Mars/Olympus' })).status, 400);
    assert.equal((await t.as('superAdmin').put(`${A}/time`, { ntp_servers: ['bad host!'] })).status, 400);
    assert.equal((await t.as('superAdmin').put(`${A}/time`, {})).status, 400);
    const ok = await t.as('superAdmin').put(`${A}/time`, { timezone: 'Asia/Makassar', ntp_servers: ['0.id.pool.ntp.org', '1.id.pool.ntp.org'], ntp_enabled: true });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.timezone, 'Asia/Makassar');
    assert.deepEqual(ok.body.ntp_servers, ['0.id.pool.ntp.org', '1.id.pool.ntp.org']);
    assert.match((await sys.readFile('/etc/systemd/timesyncd.conf.d/60-krevia.conf')) ?? '', /NTP=0\.id\.pool\.ntp\.org 1\.id\.pool\.ntp\.org/);
    assert.ok(commands('timedatectl').some((c) => JSON.parse(c.args).join(' ') === 'set-timezone Asia/Makassar'));
    assert.equal((await t.as('superAdmin').post(`${A}/time/sync`, {})).status, 200);
  });

  it('validates and applies DNS resolvers', async () => {
    const r = (b: unknown) => t.as('superAdmin').put(`${A}/resolvers`, b);
    assert.equal((await r({ nameservers: [] })).status, 400);
    assert.equal((await r({ nameservers: ['999.1.1.1'] })).status, 400);
    assert.equal((await r({ nameservers: ['0.0.0.0'] })).status, 400);
    assert.equal((await r({ nameservers: ['1.1.1.1', '1.1.1.1'] })).status, 400);
    assert.equal((await r({ nameservers: ['1.1.1.1', '8.8.8.8', '9.9.9.9', '8.8.4.4'] })).status, 400);
    const ok = await r({ nameservers: ['9.9.9.9', '2606:4700:4700::1111'], search: ['krevia.id'] });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.nameservers, ['9.9.9.9', '2606:4700:4700::1111']);
    const file = (await sys.readFile('/etc/systemd/resolved.conf.d/60-krevia.conf')) ?? '';
    assert.match(file, /DNS=9\.9\.9\.9 2606:4700:4700::1111/);
    assert.match(file, /Domains=krevia\.id/);
    assert.deepEqual((await t.as('superAdmin').get(`${A}/resolvers`)).body.nameservers, ['9.9.9.9', '2606:4700:4700::1111']);
  });

  it('lists interfaces', async () => {
    const res = await t.as('superAdmin').get(`${A}/interfaces`);
    assert.ok(res.body.items.some((i: any) => i.name === 'lo'));
    assert.ok(res.body.items.some((i: any) => i.addresses.length));
  });
});

describe('server: IP addresses', () => {
  let freeId = 0;
  let sharedId = 0;

  it('lists the pool with the primary server IP and a summary', async () => {
    const res = await t.as('superAdmin').get(`${A}/ips`);
    assert.equal(res.status, 200);
    const main = res.body.items.find((i: any) => i.is_main);
    assert.ok(main && main.is_shared);
    assert.ok(main.accounts_using >= 1);
    assert.equal(res.body.summary.total, res.body.total);
    assert.equal(res.body.main_address, main.address);
  });

  it('adds shared and dedicated addresses with validation', async () => {
    const c = (b: unknown) => t.as('superAdmin').post(`${A}/ips`, b);
    for (const bad of ['not-an-ip', '127.0.0.1', '0.0.0.0', '224.0.0.1', '::1', '']) assert.equal((await c({ address: bad })).status, 400, bad);
    const shared = await c({ address: '103.150.10.31', is_shared: true, note: 'IP bersama' });
    assert.equal(shared.status, 201);
    sharedId = shared.body.id;
    const ded = await c({ address: '103.150.10.32', is_shared: false, note: 'IP khusus' });
    assert.equal(ded.status, 201);
    assert.equal(ded.body.is_shared, false);
    freeId = ded.body.id;
    assert.equal((await c({ address: '103.150.10.32' })).status, 409);
    const v6 = await c({ address: '2001:0DB8:0:0:0:0:0:5', is_shared: true });
    assert.equal(v6.status, 201);
    assert.equal(v6.body.address, '2001:db8::5');
    assert.equal(v6.body.version, 6);
  });

  it('can configure an address on an interface (netplan + ip addr add)', async () => {
    const res = await t.as('superAdmin').post(`${A}/ips`, { address: '103.150.10.33', is_shared: false, configure: true, interface: 'eth0', prefix: 24 });
    assert.equal(res.status, 201);
    assert.equal(res.body.bound, true);
    assert.equal(res.body.interface, 'eth0');
    const yaml = (await sys.readFile('/etc/netplan/60-krevia-ips.yaml')) ?? '';
    assert.match(yaml, /- 103\.150\.10\.33\/24/);
    assert.ok(commands('ip').some((c) => JSON.parse(c.args).join(' ') === 'addr add 103.150.10.33/24 dev eth0'));
    assert.ok(commands('netplan').length >= 1);
    assert.equal((await t.as('superAdmin').post(`${A}/ips`, { address: '103.150.10.34', configure: true, interface: 'nope0' })).status, 400);
    // removing it again cleans netplan and the live address
    const del = await t.as('superAdmin').delete(`${A}/ips/${res.body.id}`);
    assert.equal(del.status, 200);
    assert.equal(await sys.exists('/etc/netplan/60-krevia-ips.yaml'), false);
    assert.ok(commands('ip').some((c) => JSON.parse(c.args).join(' ') === 'addr del 103.150.10.33/24 dev eth0'));
  });

  it('filters and searches the pool', async () => {
    const free = await t.as('superAdmin').get(`${A}/ips?status=free`);
    assert.ok(free.body.items.every((i: any) => !i.is_shared && !i.account_id));
    assert.ok(free.body.items.some((i: any) => i.id === freeId));
    const q = await t.as('superAdmin').get(`${A}/ips?search=103.150.10.31`);
    assert.equal(q.body.total, 1);
    assert.equal((await t.as('superAdmin').get(`${A}/ips?perPage=1&page=2`)).body.items.length, 1);
  });

  it('edits notes and the shared/dedicated flag; protects the primary IP', async () => {
    const note = await t.as('superAdmin').patch(`${A}/ips/${sharedId}`, { note: 'Cadangan' });
    assert.equal(note.body.note, 'Cadangan');
    assert.equal((await t.as('superAdmin').patch(`${A}/ips/${sharedId}`, { is_shared: false })).body.is_shared, false);
    assert.equal((await t.as('superAdmin').patch(`${A}/ips/${sharedId}`, { is_shared: true })).body.is_shared, true);
    const main = (await t.as('superAdmin').get(`${A}/ips`)).body.items.find((i: any) => i.is_main);
    assert.equal((await t.as('superAdmin').patch(`${A}/ips/${main.id}`, { is_shared: false })).status, 409);
    assert.equal((await t.as('superAdmin').delete(`${A}/ips/${main.id}`)).status, 409);
    assert.equal((await t.as('superAdmin').patch(`${A}/ips/999999`, { note: 'x' })).status, 404);
  });

  it('assigns a dedicated IP to an account, moves DNS A records and rebuilds the vhosts', async () => {
    const before = db.get<any>('SELECT ip_address FROM accounts WHERE id = ?', t.ids.account).ip_address;
    const cmdsBefore = commands('nginx').length;
    const res = await t.as('superAdmin').post(`${A}/ips/${freeId}/assign`, { account_id: t.ids.account });
    assert.equal(res.status, 200);
    assert.equal(res.body.account.ip_address, '103.150.10.32');
    assert.equal(res.body.ip.account_id, t.ids.account);
    assert.equal(db.get<any>('SELECT ip_address FROM accounts WHERE id = ?', t.ids.account).ip_address, '103.150.10.32');
    assert.ok(commands('nginx').length > cmdsBefore, 'nginx re-tested after the rebuild');
    const stale = db.get<any>(`SELECT COUNT(*) c FROM dns_records r JOIN dns_zones z ON z.id = r.zone_id WHERE z.account_id = ? AND r.type = 'A' AND r.content = ?`, t.ids.account, before);
    assert.equal(stale.c, 0);
    const moved = db.get<any>(`SELECT COUNT(*) c FROM dns_records r JOIN dns_zones z ON z.id = r.zone_id WHERE z.account_id = ? AND r.type = 'A' AND r.content = '103.150.10.32'`, t.ids.account);
    assert.ok(moved.c >= 1);
    assert.ok(audits('server.ip_assign').length >= 1);
    const info = await t.as('customer').get(`/api/accounts/${t.ids.account}/ip`);
    assert.equal(info.body.address, '103.150.10.32');
    assert.equal(info.body.dedicated, true);
  });

  it('refuses double assignment, shared IPs, IPv6 and suspended accounts', async () => {
    assert.equal((await t.as('superAdmin').post(`${A}/ips/${freeId}/assign`, { account_id: t.ids.accountGamma })).status, 409);
    assert.equal((await t.as('superAdmin').post(`${A}/ips/${sharedId}/assign`, { account_id: t.ids.accountGamma })).status, 400);
    const v6 = (await t.as('superAdmin').get(`${A}/ips?search=2001`)).body.items[0];
    assert.equal((await t.as('superAdmin').patch(`${A}/ips/${v6.id}`, { is_shared: false })).status, 200);
    assert.equal((await t.as('superAdmin').post(`${A}/ips/${v6.id}/assign`, { account_id: t.ids.accountGamma })).status, 400);
    const spare = (await t.as('superAdmin').post(`${A}/ips`, { address: '103.150.10.35', is_shared: false })).body;
    // staff may still manage a suspended account (only customers are blocked by loadAccount)
    const susp = await t.as('superAdmin').post(`${A}/ips/${spare.id}/assign`, { account_id: t.ids.accountEpsilon });
    assert.equal(susp.status, 200);
    assert.equal((await t.as('superAdmin').post(`${A}/ips/${spare.id}/release`, {})).status, 200);
    assert.equal((await t.as('superAdmin').post(`${A}/ips/${spare.id}/assign`, { account_id: 999999 })).status, 404);
    assert.equal((await t.as('superAdmin').post(`${A}/ips/${spare.id}/assign`, {})).status, 400);
    assert.equal((await t.as('superAdmin').delete(`${A}/ips/${freeId}`)).status, 409, 'IP in use cannot be deleted');
  });

  it('resellers need the privilege and only reach their own accounts', async () => {
    const admin = db.get<any>('SELECT permissions FROM users WHERE id = ?', t.ids.admin);
    const perms = JSON.parse(admin.permissions) as string[];
    db.run('UPDATE users SET permissions = ? WHERE id = ?', JSON.stringify([...perms, 'server.ips']), t.ids.admin);
    try {
      const list = await t.as('admin').get(`${A}/ips`);
      assert.equal(list.status, 200);
      assert.ok(list.body.items.every((i: any) => !i.is_shared), 'resellers only see dedicated IPs');
      assert.ok(!list.body.items.some((i: any) => i.account?.username === 'kreviademo'), 'foreign assignments stay hidden');
      const spare = list.body.items.find((i: any) => !i.account_id && i.version === 4);
      assert.ok(spare);
      assert.equal((await t.as('admin').post(`${A}/ips/${spare.id}/assign`, { account_id: t.ids.account })).status, 404, 'foreign account');
      assert.equal((await t.as('admin').post(`${A}/ips/${freeId}/assign`, { account_id: t.ids.accountBeta })).status, 404, 'IP held by someone else');
      const ok = await t.as('admin').post(`${A}/ips/${spare.id}/assign`, { account_id: t.ids.accountBeta });
      assert.equal(ok.status, 200);
      assert.equal(ok.body.account.ip_address, spare.address);
      assert.equal((await t.as('admin').post(`${A}/ips/${spare.id}/release`, {})).status, 200);
      assert.equal(db.get<any>('SELECT ip_address FROM accounts WHERE id = ?', t.ids.accountBeta).ip_address, (await t.as('superAdmin').get(`${A}/ips`)).body.main_address);
      assert.equal((await t.as('admin').post(`${A}/ips`, { address: '103.150.10.99' })).status, 403, 'creating IPs stays super admin only');
      assert.equal((await t.as('admin').post(`${A}/ips/${spare.id}/assign`, { account_id: t.ids.accountEpsilon })).status, 404, 'other reseller account');
    } finally {
      db.run('UPDATE users SET permissions = ? WHERE id = ?', admin.permissions, t.ids.admin);
    }
  });

  it('releases a dedicated IP back to the shared address', async () => {
    const res = await t.as('superAdmin').post(`${A}/ips/${freeId}/release`, {});
    assert.equal(res.status, 200);
    const main = (await t.as('superAdmin').get(`${A}/ips`)).body.main_address;
    assert.equal(res.body.account.ip_address, main);
    assert.equal(res.body.ip.account_id, null);
    assert.equal((await t.as('superAdmin').post(`${A}/ips/${freeId}/release`, {})).status, 404);
    assert.equal((await t.as('customer').get(`/api/accounts/${t.ids.account}/ip`)).body.dedicated, false);
  });

  it('customers only see their own account IP', async () => {
    assert.equal((await t.as('customer').get(`/api/accounts/${t.ids.accountBeta}/ip`)).status, 404);
    assert.equal((await t.as('customer2').get(`/api/accounts/${t.ids.accountBeta}/ip`)).status, 200);
    assert.equal((await t.anonymous.get(`/api/accounts/${t.ids.account}/ip`)).status, 401);
  });
});

describe('server: updates and packages', () => {
  const run = async (res: any) => {
    assert.ok([200, 202].includes(res.status), JSON.stringify(res.body));
    const job = await t.waitForJob(res.body.job.id, 20_000);
    assert.equal(job.status, 'done', job.error ?? '');
    return job;
  };

  it('shows pending updates split into security and regular', async () => {
    const res = await t.as('superAdmin').get(`${A}/updates`);
    assert.ok(res.body.counts.total >= 5);
    assert.ok(res.body.counts.security >= 1 && res.body.counts.security < res.body.counts.total);
    const p = res.body.upgradable[0];
    assert.ok(p.name && p.candidate && typeof p.security === 'boolean');
  });

  it('refreshes package lists as a job with streamed output', async () => {
    const res = await t.as('superAdmin').post(`${A}/updates/check`, {});
    assert.equal(res.status, 202);
    const job = await run(res);
    assert.match(job.log, /Reading package lists/);
    assert.ok(commands('apt-get').some((c) => JSON.parse(c.args).join(' ') === 'update'));
    assert.ok((await t.as('superAdmin').get(`${A}/updates`)).body.checked_at);
  });

  it('allows only one apt job at a time', async () => {
    const id = db.insert('jobs', { type: 'server.apt_upgrade', title: 'x', status: 'running' });
    try {
      assert.equal((await t.as('superAdmin').post(`${A}/updates/check`, {})).status, 409);
      assert.equal((await t.as('superAdmin').post(`${A}/packages/install`, { names: ['htop'] })).status, 409);
      assert.equal((await t.as('superAdmin').post(`${A}/reboot`, { hostname: 'server1.krevia.id' })).status, 409);
    } finally {
      db.run('DELETE FROM jobs WHERE id = ?', id);
    }
  });

  it('installs security updates only, then everything', async () => {
    const before = (await t.as('superAdmin').get(`${A}/updates`)).body.counts;
    const job = await run(await t.as('superAdmin').post(`${A}/updates/upgrade`, { security_only: true }));
    assert.equal((job.result as any).upgraded, before.security);
    const mid = (await t.as('superAdmin').get(`${A}/updates`)).body;
    assert.equal(mid.counts.security, 0);
    assert.equal(mid.counts.total, before.total - before.security);
    assert.equal(mid.reboot_required, true, 'kernel update needs a reboot');
    assert.ok(mid.reboot_packages.length >= 1);
    assert.ok(commands('apt-get').some((c) => JSON.parse(c.args).includes('--only-upgrade')));
    await run(await t.as('superAdmin').post(`${A}/updates/upgrade`, {}));
    assert.equal((await t.as('superAdmin').get(`${A}/updates`)).body.counts.total, 0);
    assert.equal((await t.as('superAdmin').post(`${A}/updates/upgrade`, {})).status, 409);
    const hist = await t.as('superAdmin').get(`${A}/updates/history`);
    assert.ok(hist.body.items.length >= 3);
    assert.ok(audits('server.updates_upgrade').length >= 2);
  });

  it('upgrades selected packages and validates the names', async () => {
    assert.equal((await t.as('superAdmin').post(`${A}/updates/upgrade`, { packages: ['Bad Name!'] })).status, 400);
    assert.equal((await t.as('superAdmin').post(`${A}/updates/upgrade`, { packages: ['not-upgradable'] })).status, 400);
  });

  it('toggles automatic security updates', async () => {
    const on = await t.as('superAdmin').put(`${A}/updates/auto`, { enabled: true });
    assert.equal(on.body.auto_security_updates, true);
    assert.match((await sys.readFile('/etc/apt/apt.conf.d/20auto-upgrades')) ?? '', /Unattended-Upgrade "1"/);
    assert.equal((await t.as('superAdmin').put(`${A}/updates/auto`, { enabled: false })).body.auto_security_updates, false);
    assert.equal((await t.as('superAdmin').put(`${A}/updates/auto`, {})).status, 400);
  });

  it('lists, searches and paginates installed packages', async () => {
    const all = await t.as('superAdmin').get(`${A}/packages?perPage=10`);
    assert.equal(all.body.items.length, 10);
    assert.ok(all.body.total > 30 && all.body.pages > 1);
    const nginx = await t.as('superAdmin').get(`${A}/packages?search=nginx`);
    assert.ok(nginx.body.items.length >= 1 && nginx.body.items.every((p: any) => /nginx/i.test(p.name + p.summary)));
    assert.equal(nginx.body.items.find((p: any) => p.name === 'nginx')?.protected, true);
    const desc = await t.as('superAdmin').get(`${A}/packages?sort=name&order=desc&perPage=3`);
    assert.ok(desc.body.items[0].name > desc.body.items[2].name);
  });

  it('installs and removes packages with safety checks', async () => {
    assert.equal((await t.as('superAdmin').post(`${A}/packages/install`, { names: [] })).status, 400);
    assert.equal((await t.as('superAdmin').post(`${A}/packages/install`, { names: ['--help'] })).status, 400);
    assert.equal((await t.as('superAdmin').post(`${A}/packages/install`, { names: ['tidak-ada-paket'] })).status, 400);
    await run(await t.as('superAdmin').post(`${A}/packages/install`, { names: ['htop', 'ncdu'] }));
    const found = await t.as('superAdmin').get(`${A}/packages?search=htop`);
    assert.equal(found.body.items.length, 1);
    assert.equal((await t.as('superAdmin').post(`${A}/packages/install`, { names: ['htop'] })).status, 409, 'already installed');
    assert.equal((await t.as('superAdmin').post(`${A}/packages/remove`, { names: ['htop'] })).status, 400, 'needs confirmation');
    const prot = await t.as('superAdmin').post(`${A}/packages/remove`, { names: ['nginx'], confirm: true });
    assert.equal(prot.status, 409);
    assert.ok(prot.body.error.protected.includes('nginx'));
    assert.equal((await t.as('superAdmin').post(`${A}/packages/remove`, { names: ['not-installed-pkg'], confirm: true })).status, 400);
    const rm = await t.as('superAdmin').post(`${A}/packages/remove`, { names: ['htop'], confirm: true });
    assert.deepEqual(rm.body.will_remove, ['htop']);
    await run(rm);
    assert.equal((await t.as('superAdmin').get(`${A}/packages?search=htop`)).body.items.length, 0);
    assert.ok(audits('server.package_install').length >= 1 && audits('server.package_remove').length >= 1);
  });
});

describe('server: nginx global settings', () => {
  it('returns the defaults', async () => {
    const res = await t.as('superAdmin').get(`${A}/nginx`);
    assert.equal(res.body.settings.client_max_body_size, '128m');
    assert.equal(res.body.settings.server_tokens, false);
    assert.ok(res.body.version);
    assert.equal(res.body.files.global, '/etc/nginx/conf.d/00-krevia-global.conf');
  });

  it('validates every field', async () => {
    const put = (b: unknown) => t.as('superAdmin').put(`${A}/nginx`, b);
    for (const bad of [
      { client_max_body_size: '64x' }, { client_max_body_size: '99999g' }, { client_max_body_size: '0m' }, { gzip_comp_level: 12 },
      { worker_connections: 10 }, { worker_processes: 'many' }, { keepalive_timeout: -1 }, { server_names_hash_bucket_size: 100 },
      { unknown_field: 1 }, {},
    ]) assert.equal((await put(bad)).status, 400, JSON.stringify(bad));
    for (const custom of ['include /etc/passwd;', 'server { listen 81; }', 'map $a $b {', '}', 'load_module modules/x.so;', 'lua_package_path "/x";']) {
      const res = await put({ custom_http: custom });
      assert.equal(res.status, 400, custom);
      assert.ok(res.body.error.fields.custom_http, custom);
    }
  });

  it('writes the managed files, tests and reloads nginx', async () => {
    const nBefore = commands('nginx').length;
    const res = await t.as('superAdmin').put(`${A}/nginx`, {
      client_max_body_size: '512M', gzip: true, gzip_comp_level: 6, keepalive_timeout: 20, server_tokens: false,
      worker_connections: 4096, worker_processes: 4, custom_http: 'map $http_upgrade $connection_upgrade { default upgrade; "" close; }',
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.settings.client_max_body_size, '512M');
    const global = (await sys.readFile('/etc/nginx/conf.d/00-krevia-global.conf')) ?? '';
    assert.match(global, /client_max_body_size 512M;/);
    assert.match(global, /gzip_comp_level 6;/);
    assert.match(global, /server_tokens off;/);
    assert.match(global, /keepalive_timeout 20s;/);
    const main = (await sys.readFile('/etc/nginx/nginx.conf')) ?? '';
    assert.match(main, /worker_processes 4;/);
    assert.match(main, /worker_connections 4096;/);
    assert.match(main, /include \/etc\/nginx\/conf\.d\/\*\.conf;/);
    assert.match((await sys.readFile('/etc/nginx/conf.d/90-krevia-custom.conf')) ?? '', /map \$http_upgrade/);
    const ngx = commands('nginx');
    assert.ok(ngx.slice(nBefore).some((c) => JSON.parse(c.args).join(' ') === '-t'));
    assert.ok(commands('systemctl').some((c) => JSON.parse(c.args).join(' ') === 'reload nginx'));
    assert.deepEqual(audits('server.nginx_update').at(-1) && Object.keys(JSON.parse(audits('server.nginx_update').at(-1).details)).includes('custom_http'), true);
  });

  it('turning gzip off drops the gzip tuning directives', async () => {
    await t.as('superAdmin').put(`${A}/nginx`, { gzip: false });
    const global = (await sys.readFile('/etc/nginx/conf.d/00-krevia-global.conf')) ?? '';
    assert.match(global, /gzip off;/);
    assert.doesNotMatch(global, /gzip_types/);
  });

  it('previews without writing, tests, and resets to defaults', async () => {
    const prev = await t.as('superAdmin').post(`${A}/nginx/preview`, { client_max_body_size: '1g' });
    assert.match(prev.body.global, /client_max_body_size 1g;/);
    assert.doesNotMatch((await sys.readFile('/etc/nginx/conf.d/00-krevia-global.conf')) ?? '', /1g/);
    const test = await t.as('superAdmin').post(`${A}/nginx/test`, {});
    assert.equal(test.body.ok, true);
    assert.equal((await t.as('superAdmin').post(`${A}/nginx/reset`, {})).status, 400, 'needs confirm');
    const reset = await t.as('superAdmin').post(`${A}/nginx/reset`, { confirm: true });
    assert.equal(reset.body.settings.client_max_body_size, '128m');
    assert.equal(reset.body.settings.gzip, true);
    assert.equal(((await sys.readFile('/etc/nginx/conf.d/90-krevia-custom.conf')) ?? '').includes('map $http_upgrade'), false);
  });

  it('backs up a foreign nginx.conf once before taking it over', async () => {
    await sys.writeFile('/etc/nginx/nginx.conf', 'user nobody;\nevents {}\nhttp {}\n', { mkdir: true });
    await sys.remove('/etc/nginx/nginx.conf.krevia-orig').catch(() => {});
    await t.as('superAdmin').put(`${A}/nginx`, { keepalive_timeout: 25 });
    assert.match((await sys.readFile('/etc/nginx/nginx.conf.krevia-orig')) ?? '', /user nobody/);
    await t.as('superAdmin').put(`${A}/nginx`, { keepalive_timeout: 26 });
    assert.match((await sys.readFile('/etc/nginx/nginx.conf.krevia-orig')) ?? '', /user nobody/, 'backup not overwritten by our own file');
  });
});

describe('server: config rollback helper', () => {
  it('restores previous content (and removes new files) when validation fails', async () => {
    const { applyFiles } = await import('../src/modules/server/common.ts');
    await sys.writeFile('/etc/krevia-test/a.conf', 'old\n', { mkdir: true });
    const res = await applyFiles(
      [{ path: '/etc/krevia-test/a.conf', content: 'new\n' }, { path: '/etc/krevia-test/b.conf', content: 'brand new\n' }],
      async () => ({ ok: false, output: 'syntax error' }),
    );
    assert.equal(res.ok, false);
    assert.equal(await sys.readFile('/etc/krevia-test/a.conf'), 'old\n');
    assert.equal(await sys.readFile('/etc/krevia-test/b.conf'), null);
    await assert.rejects(() => applyFiles([{ path: '/etc/krevia-test/a.conf', content: 'x\n' }], async () => { throw new Error('boom'); }));
    assert.equal(await sys.readFile('/etc/krevia-test/a.conf'), 'old\n');
  });
});

describe('server: logs', () => {
  it('lists only allowlisted log files', async () => {
    const res = await t.as('superAdmin').get(`${A}/logs`);
    const keys = res.body.items.map((l: any) => l.key);
    for (const k of ['syslog', 'auth', 'nginx-error', 'mail', 'panel']) assert.ok(keys.includes(k), k);
    assert.ok(keys.some((k: string) => /^php\d\.\d-fpm$/.test(k)));
    const syslog = res.body.items.find((l: any) => l.key === 'syslog');
    assert.equal(syslog.exists, true);
    assert.ok(syslog.size > 0 && syslog.modified_at);
  });

  it('tails, limits and searches', async () => {
    const tailRes = await t.as('superAdmin').get(`${A}/logs/syslog?lines=25`);
    assert.equal(tailRes.body.lines.length, 25);
    assert.ok(tailRes.body.size > 0);
    const found = await t.as('superAdmin').get(`${A}/logs/mail?search=postfix&lines=500`);
    assert.ok(found.body.lines.length > 0 && found.body.lines.every((l: string) => /postfix/i.test(l)));
    assert.equal(found.body.matched >= found.body.lines.length, true);
    const none = await t.as('superAdmin').get(`${A}/logs/syslog?search=zzz-no-such-text-zzz`);
    assert.deepEqual(none.body.lines, []);
    const inv = await t.as('superAdmin').get(`${A}/logs/syslog?search=a&invert=1&lines=2000`);
    assert.ok(inv.body.lines.every((l: string) => !/a/i.test(l)));
    const cs = await t.as('superAdmin').get(`${A}/logs/syslog?search=ZZ&case_sensitive=1`);
    assert.equal(cs.body.lines.length, 0);
    assert.equal((await t.as('superAdmin').get(`${A}/logs/syslog?lines=abc`)).status, 400);
    assert.ok((await t.as('superAdmin').get(`${A}/logs/syslog?lines=999999`)).body.lines.length <= 2000);
  });

  it('refuses unknown keys and path tricks', async () => {
    for (const key of ['passwd', '..%2F..%2Fetc%2Fpasswd', '%2Fetc%2Fshadow', 'syslog.1', 'nginx-access%00']) {
      assert.equal((await t.as('superAdmin').get(`${A}/logs/${key}`)).status, 404, key);
      assert.equal((await t.as('superAdmin').get(`${A}/logs/${key}/download`)).status, 404, key);
    }
    assert.equal((await t.as('superAdmin').get(`${A}/logs/syslog?search=${'x'.repeat(300)}`)).status, 400);
  });

  it('downloads a log as an attachment and audits it', async () => {
    const res = await t.as('superAdmin').get(`${A}/logs/nginx-error/download`);
    assert.equal(res.status, 200);
    assert.match(String(res.headers['content-disposition']), /attachment; filename="nginx-error-\d{4}-\d{2}-\d{2}\.log"/);
    assert.match(String(res.headers['content-type']), /text\/plain/);
    assert.ok(res.raw.length > 100);
    assert.equal(audits('server.log_download').length, 1);
  });

  it('configures log rotation', async () => {
    const def = await t.as('superAdmin').get(`${A}/logrotate`);
    assert.equal(def.body.settings.frequency, 'daily');
    assert.equal((await t.as('superAdmin').put(`${A}/logrotate`, { frequency: 'hourly' })).status, 400);
    assert.equal((await t.as('superAdmin').put(`${A}/logrotate`, { rotate: 0 })).status, 400);
    const ok = await t.as('superAdmin').put(`${A}/logrotate`, { frequency: 'weekly', rotate: 8, compress: false, maxsize_mb: 250 });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.settings.rotate, 8);
    const file = (await sys.readFile('/etc/logrotate.d/krevia')) ?? '';
    assert.match(file, /\/var\/log\/krevia\/domains\/\*\.log \{/);
    assert.match(file, /weekly/);
    assert.match(file, /rotate 8/);
    assert.match(file, /maxsize 250M/);
    assert.doesNotMatch(file, /compress/);
    assert.match(file, /kill -USR1/);
    assert.ok(commands('logrotate').some((c) => JSON.parse(c.args).includes('-d')));
  });
});

describe('server: system cron', () => {
  it('reads system cron files, cron.d and timers', async () => {
    const res = await t.as('superAdmin').get(`${A}/cron`);
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body.entries) && res.body.entries.length > 0);
    assert.ok(res.body.entries.every((e: any) => e.source && (e.command || e.schedule)));
  });
});

describe('server: reboot', () => {
  it('requires the hostname to be typed', async () => {
    const info = await t.as('superAdmin').get(`${A}/reboot`);
    assert.equal(info.body.reboot_required, true);
    const wrong = await t.as('superAdmin').post(`${A}/reboot`, { hostname: 'wrong.example.com' });
    assert.equal(wrong.status, 400);
    assert.ok(wrong.body.error.fields.hostname);
    assert.equal((await t.as('superAdmin').post(`${A}/reboot`, {})).status, 400);
    assert.equal(commands('systemctl').filter((c) => JSON.parse(c.args)[0] === 'reboot').length, 0);
  });

  it('schedules and cancels a delayed reboot', async () => {
    const host = (await t.as('superAdmin').get(`${A}/hostname`)).body.hostname;
    assert.equal((await t.as('superAdmin').delete(`${A}/reboot`)).status, 409);
    const res = await t.as('superAdmin').post(`${A}/reboot`, { hostname: host.toUpperCase(), delay_minutes: 10 });
    assert.equal(res.status, 200);
    assert.equal(res.body.immediate, false);
    assert.ok(res.body.scheduled_at);
    assert.ok(commands('shutdown').some((c) => JSON.parse(c.args)[0] === '-r'));
    assert.equal((await t.as('superAdmin').get(`${A}/reboot`)).body.scheduled_at, res.body.scheduled_at);
    assert.equal((await t.as('superAdmin').delete(`${A}/reboot`)).status, 200);
    assert.equal((await t.as('superAdmin').get(`${A}/reboot`)).body.scheduled_at, null);
    assert.ok(commands('shutdown').some((c) => JSON.parse(c.args)[0] === '-c'));
    assert.equal((await t.as('superAdmin').post(`${A}/reboot`, { hostname: host, delay_minutes: 5000 })).status, 400);
  });

  it('reboots immediately: uptime resets, reboot flag clears, services come back', async () => {
    await t.as('superAdmin').post(`${A}/services/fail2ban/stop`, {});
    const host = (await t.as('superAdmin').get(`${A}/hostname`)).body.hostname;
    const before = (await t.as('superAdmin').get(`${A}/info`)).body.uptime_seconds;
    const res = await t.as('superAdmin').post(`${A}/reboot`, { hostname: host });
    assert.equal(res.status, 200);
    assert.equal(res.body.immediate, true);
    assert.ok(commands('systemctl').some((c) => JSON.parse(c.args)[0] === 'reboot'));
    const info = (await t.as('superAdmin').get(`${A}/info`)).body;
    assert.ok(info.uptime_seconds < before && info.uptime_seconds < 60);
    assert.equal(info.reboot_required, false);
    assert.equal((await t.as('superAdmin').get(`${A}/services/fail2ban`)).body.active, true);
    assert.equal(audits('server.reboot').length, 2);
  });
});

describe('server: demo seed', () => {
  it('inserts realistic demo data', async () => {
    const mod = (await import('../src/modules/server/index.ts')).default;
    const nipBefore = db.scalar('SELECT COUNT(*) FROM ip_addresses');
    await mod.seed!({ ...(t.seed as any), rand: Math.random, log: () => {} });
    assert.ok(db.scalar('SELECT COUNT(*) FROM ip_addresses') > nipBefore);
    const zeta = db.get<any>('SELECT ip_address FROM accounts WHERE id = ?', t.ids.accountZeta);
    const row = db.get<any>('SELECT * FROM ip_addresses WHERE account_id = ?', t.ids.accountZeta);
    assert.equal(row?.address, zeta.ip_address);
    assert.equal(row.is_shared, 0);
    const res = await t.as('superAdmin').get(`${A}/services`);
    assert.equal(res.body.items.find((s: any) => s.key === 'clamav-daemon').active, false);
    assert.equal((await t.as('superAdmin').get(`${A}/info`)).body.reboot_required, true);
    assert.ok((await t.as('superAdmin').get(`${A}/updates/history`)).body.items.length >= 3);
    assert.match((await sys.readFile('/etc/nginx/conf.d/00-krevia-global.conf')) ?? '', /client_max_body_size 256m;/);
  });
});

describe('server: review hardening', () => {
  const tokenFor = async (opts: { readOnly?: boolean; accountId?: number | null }) => {
    const { sha256, randomToken } = await import('../src/core/util.ts');
    const token = `kp_${randomToken(24)}`;
    db.insert('api_tokens', { user_id: t.ids.superAdmin, name: 'review', token_hash: sha256(token), token_prefix: token.slice(0, 8), read_only: opts.readOnly ? 1 : 0, account_id: opts.accountId ?? null });
    return { authorization: `Bearer ${token}` };
  };

  it('read-only API tokens can read but never mutate', async () => {
    const h = await tokenFor({ readOnly: true });
    assert.equal((await t.anonymous.get(`${A}/info`, h)).status, 200);
    assert.equal((await t.anonymous.put(`${A}/nginx`, { gzip: false }, h)).status, 403);
    assert.equal((await t.anonymous.post(`${A}/services/nginx/reload`, {}, h)).status, 403);
    assert.equal((await t.anonymous.post(`${A}/reboot`, { hostname: 'x.example.com' }, h)).status, 403);
  });

  it('API tokens restricted to one hosting account cannot reach server-wide routes', async () => {
    const h = await tokenFor({ accountId: t.ids.account });
    assert.equal((await t.anonymous.get(`${A}/info`, h)).status, 403);
    assert.equal((await t.anonymous.put(`${A}/hostname`, { hostname: 'evil.example.com' }, h)).status, 403);
  });

  it('custom nginx snippets cannot smuggle forbidden directives past the validator', async () => {
    for (const custom_http of [
      'gzip_vary on; include /etc/shadow;',
      'add_header X-A "a#b"; include /etc/passwd;',
      'add_header X-A a#b; load_module /tmp/x.so;',
      'log_format x $request; access_log /etc/cron.d/x x;',
      'error_log /root/.ssh/authorized_keys;',
      'server { listen 8081; root /; }',
      'add_header X-A "unterminated;',
      'limit_req_zone $binary_remote_addr zone=a:10m rate=5r/s',
    ]) {
      const res = await t.as('superAdmin').put(`${A}/nginx`, { custom_http });
      assert.equal(res.status, 400, custom_http);
      assert.ok(res.body.error.fields?.custom_http, custom_http);
    }
    const ok = await t.as('superAdmin').put(`${A}/nginx`, { custom_http: 'upstream app_backend {\n    server 127.0.0.1:3000;\n    keepalive 8;\n}\nlog_format krevia_json escape=json \'{"host":"${host}"}\';' });
    assert.equal(ok.status, 200);
    assert.match((await sys.readFile('/etc/nginx/conf.d/90-krevia-custom.conf')) ?? '', /upstream app_backend/);
    assert.equal((await t.as('superAdmin').post(`${A}/nginx/reset`, { confirm: false })).status, 400, 'confirm must be true');
    assert.equal((await t.as('superAdmin').post(`${A}/nginx/reset`, { confirm: true })).status, 200);
  });

  it('refuses installs that would remove other packages and guards the apt command line', async () => {
    const res = await t.as('superAdmin').post(`${A}/packages/install`, { names: ['exim4-daemon-light'] });
    assert.equal(res.status, 409);
    assert.ok(res.body.error.would_remove.includes('postfix'));
    assert.ok(res.body.error.protected.includes('postfix'));
    const ok = await t.as('superAdmin').post(`${A}/packages/install`, { names: ['tree'] });
    assert.equal(ok.status, 202);
    assert.deepEqual(ok.body.will_install, ['tree']);
    const { waitForJob } = await import('../src/core/jobs.ts');
    await waitForJob(ok.body.job.id);
    const last = commands('apt-get').map((c) => JSON.parse(c.args) as string[]).filter((a) => !a.includes('-s')).pop()!;
    assert.ok(last.includes('--no-remove') && last.indexOf('--') < last.indexOf('tree'), last.join(' '));
    const upg = commands('apt-get').map((c) => JSON.parse(c.args) as string[]).find((a) => a.includes('-s') && a.includes('upgrade'));
    assert.ok(upg?.includes('--with-new-pkgs'), 'kernel updates are not kept back');
  });

  it('a reboot only starts services that are enabled at boot', async () => {
    await t.as('superAdmin').post(`${A}/services/redis-server/stop`, {});
    await t.as('superAdmin').post(`${A}/services/redis-server/disable`, {});
    const host = (await t.as('superAdmin').get(`${A}/hostname`)).body.hostname;
    assert.equal((await t.as('superAdmin').post(`${A}/reboot`, { hostname: host })).status, 200);
    const st = (await t.as('superAdmin').get(`${A}/services/redis-server`)).body;
    assert.equal(st.active, false);
    assert.equal(st.enabled, false);
    await t.as('superAdmin').post(`${A}/services/redis-server/enable`, {});
    assert.equal((await t.as('superAdmin').post(`${A}/services/redis-server/start`, {})).body.service.active, true);
  });

  it('a reseller only sees counts for the IPs in their scope', async () => {
    const admin = db.get<any>('SELECT permissions FROM users WHERE id = ?', t.ids.admin);
    db.run('UPDATE users SET permissions = ? WHERE id = ?', JSON.stringify([...JSON.parse(admin.permissions), 'server.ips']), t.ids.admin);
    try {
      const res = await t.as('admin').get(`${A}/ips`);
      assert.equal(res.status, 200);
      assert.equal(res.body.summary.shared, 0);
      assert.equal(res.body.summary.total, res.body.total);
      assert.equal((await t.as('admin').get(`${A}/ips/abc/assign`)).status, 404, 'no such GET route');
      assert.equal((await t.as('admin').post(`${A}/ips/abc/assign`, { account_id: t.ids.accountBeta })).status, 400, 'id param validated');
    } finally {
      db.run('UPDATE users SET permissions = ? WHERE id = ?', admin.permissions, t.ids.admin);
    }
  });

  it('log downloads send exactly Content-Length bytes and queries are validated', async () => {
    const res = await t.as('superAdmin').get(`${A}/logs/syslog/download`);
    assert.equal(res.status, 200);
    assert.equal(Number(res.headers['content-length']), Buffer.byteLength(res.raw));
    assert.equal((await t.as('superAdmin').get(`${A}/logs/syslog?invert=maybe`)).status, 400);
    assert.equal((await t.as('superAdmin').get(`${A}/services/nginx/log?lines=0`)).status, 400);
    assert.equal((await t.as('superAdmin').get(`${A}/packages?upgradable=perhaps`)).status, 400);
  });
});
