import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { setupTest, type TestContext } from './helpers.ts';

let t: TestContext;
let db: typeof import('../src/core/db.ts');
let sys: typeof import('../src/core/system.ts').sys;
let ws: typeof import('../src/core/webserver.ts');
let lp: typeof import('../src/modules/metrics/logparse.ts');
let accountres: typeof import('../src/modules/metrics/accountres.ts');
let events: typeof import('../src/core/events.ts');
let demoPassword: string;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const m = (id: number) => `/api/accounts/${id}/metrics`;
const A = '/api/admin/metrics';

function domainOf(accountId: number): string {
  return db.get<{ primary_domain: string }>('SELECT primary_domain FROM accounts WHERE id = ?', accountId)!.primary_domain;
}

const UA_CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const UA_ANDROID = 'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const UA_BOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';

/** A 202 { job } answer: wait for the job and return its result like a synchronous 200 answer. */
async function viaJob(p: Promise<{ status: number; body: any }>) {
  const res = await p;
  assert.equal(res.status, 202, JSON.stringify(res.body));
  assert.ok(res.body.job?.id, 'job id');
  const job: any = await t.waitForJob(res.body.job.id);
  assert.equal(job.status, 'done', String(job.error));
  return { status: 200, body: job.result };
}
const ingestNow = () => viaJob(t.as('superAdmin').post(`${A}/ingest`));

function line(ip: string, ts: number, method: string, path: string, status: number, bytes: number, ref: string, ua: string) {
  return lp.formatAccessLine({ ts, ip, method, path, status, bytes, referrer: ref, ua });
}

before(async () => {
  t = await setupTest({ only: ['metrics'] });
  db = await import('../src/core/db.ts');
  sys = (await import('../src/core/system.ts')).sys;
  ws = await import('../src/core/webserver.ts');
  lp = await import('../src/modules/metrics/logparse.ts');
  accountres = await import('../src/modules/metrics/accountres.ts');
  events = await import('../src/core/events.ts');
  demoPassword = (await import('../src/core/demo.ts')).DEMO_CUSTOMER_PASSWORD;
});
after(async () => {
  await t.close();
});

describe('metrics: parsers and ranges', () => {
  it('parses a combined access log line', () => {
    const h = lp.parseAccessLine('36.68.1.2 - - [10/Oct/2025:13:55:36 +0700] "GET /produk?id=3 HTTP/1.1" 200 5123 "https://www.google.com/" "Mozilla/5.0"');
    assert.ok(h);
    assert.equal(h.ip, '36.68.1.2');
    assert.equal(h.path, '/produk');
    assert.equal(h.status, 200);
    assert.equal(h.bytes, 5123);
    assert.equal(new Date(h.ts).toISOString(), '2025-10-10T06:55:36.000Z');
  });
  it('rejects garbage lines and bad IPs', () => {
    assert.equal(lp.parseAccessLine('garbage'), null);
    assert.equal(lp.parseAccessLine('not-an-ip - - [10/Oct/2025:13:55:36 +0700] "GET / HTTP/1.1" 200 1 "-" "x"'), null);
  });
  it('classifies user agents', async () => {
    const { parseUa } = await import('../src/modules/metrics/ua.ts');
    assert.deepEqual([parseUa(UA_CHROME).browser, parseUa(UA_CHROME).os, parseUa(UA_CHROME).device], ['Chrome', 'Windows', 'desktop']);
    assert.equal(parseUa(UA_ANDROID).device, 'mobile');
    assert.equal(parseUa(UA_BOT).bot, 'Googlebot');
    assert.equal(parseUa('-').bot, 'Tanpa User-Agent');
  });
  it('rejects invalid ranges', async () => {
    const c = t.as('customer');
    for (const q of ['range=nope', 'from=2026-01-01', 'from=2026-02-01&to=2026-01-01', 'from=2024-01-01&to=2026-01-01', 'from=2026-13-01&to=2026-13-02']) {
      const res = await c.get(`${m(t.ids.account)}/visitors?${q}`);
      assert.equal(res.status, 400, q);
    }
  });
  it('parses real Linux tool output (captured on Ubuntu 26.04, procps-ng 4.0.4)', async () => {
    const host = await import('../src/modules/metrics/host.ts');
    const usage = await import('../src/modules/metrics/usage.ts');
    const ps = host.parsePs([
      '      1       0     0 root                             Ss         7        1 15352  24212    1 19.6 /sbin/init',
      '     81       1   989 systemd-resolve                  Ss         6        0 14408  22416    1  1.8 /usr/lib/systemd/systemd-resolved',
      ' 20011    1500  1001 kreviademo                       S       3600       42 81920 262144    1  2.5 php-fpm: pool kreviademo',
    ].join('\n'));
    assert.equal(ps.length, 3);
    assert.deepEqual([ps[0].pid, ps[0].uid, ps[0].user, ps[0].rss_mb, ps[0].name], [1, 0, 'root', 15, 'init']);
    assert.equal(ps[2].name, 'php-fpm (pool)');
    assert.equal(ps[2].cputimes, 42);
    const df = host.parseDf([
      'Filesystem     1024-blocks      Used  Available Capacity Mounted on',
      '/dev/sdd        1055762868   1651376 1000408020       1% /',
      'C:\              497775612 372275976  125499636      75% /mnt/c',
    ].join('\n'));
    assert.deepEqual(df.map((d) => [d.mount, d.percent]), [['/', 1], ['/mnt/c', 75]]);
    assert.equal(df[0].total_mb, Math.round(1055762868 / 1024));
    const du = usage.parseDu('0\t/home/u/tmp\n296\t/home/u/public_html\n296\t/home/u\n');
    assert.deepEqual(du.at(-1), { kb: 296, path: '/home/u' });
    const q = usage.parseRepquota([
      '*** Report for user quotas on device /dev/sda2',
      'Block grace time: 7days; Inode grace time: 7days',
      '                        Block limits                File limits',
      'User            used    soft    hard  grace    used  soft  hard  grace',
      '----------------------------------------------------------------------',
      '#0        --  1653404       0       0          51234     0     0',
      '#1001     --   204800 1048576 1048576           5120     0     0',
      '#1002     +-  2100000 2000000 2200000  6days    9000     0     0',
      '',
      '*** Report for user quotas on device /dev/sdb1',
      '#1001     --     1024       0       0             10     0     0',
    ].join('\n'));
    assert.deepEqual(q.get(1001), { kb: 205824, inodes: 5130 }, 'summed over filesystems');
    assert.deepEqual(q.get(1002), { kb: 2100000, inodes: 9000 }, 'grace column skipped');
  });
});

describe('metrics: sim traffic and ingestion', () => {
  it('super admin ingests synthetic traffic written to the sandbox logs', async () => {
    const res = await ingestNow();
    assert.equal(res.status, 200);
    assert.ok(res.body.domains >= 5);
    assert.ok(res.body.simulated > 0);
    assert.ok(res.body.hits > 0);
    assert.deepEqual(res.body.errors, []);
    const text = await sys.readFile(ws.accessLogPath(domainOf(t.ids.account)));
    assert.ok(text && text.includes('HTTP/1.1'), 'access log was written through sys');
    const again = await ingestNow();
    assert.ok(again.body.hits < res.body.hits, 'second run only picks up what happened since');
    assert.ok(db.get('SELECT * FROM audit_log WHERE action = ?', 'metrics.ingest'));
  });

  it('customer sees visitors for their own account', async () => {
    const res = await t.as('customer').get(`${m(t.ids.account)}/visitors?range=today`);
    assert.equal(res.status, 200);
    assert.equal(res.body.interval, 'hour');
    assert.equal(res.body.series.length, 24);
    assert.ok(res.body.totals.hits >= 0);
    assert.ok('previous' in res.body && 'status' in res.body.totals);
    const week = await t.as('customer').get(`${m(t.ids.account)}/visitors?range=7d`);
    assert.equal(week.body.interval, 'day');
    assert.equal(week.body.series.length, 7);
  });

  it('refuses an hourly chart for long ranges and unknown domains', async () => {
    const c = t.as('customer');
    assert.equal((await c.get(`${m(t.ids.account)}/visitors?range=90d&interval=hour`)).status, 400);
    assert.equal((await c.get(`${m(t.ids.account)}/visitors?domain=unknown-example.com`)).status, 404);
    assert.equal((await c.get(`${m(t.ids.account)}/visitors?domain=${domainOf(t.ids.accountBeta)}`)).status, 404);
    assert.equal((await c.get(`${m(t.ids.account)}/visitors/top?kind=bogus`)).status, 400);
  });
});

describe('metrics: real log parsing (sim traffic disabled)', () => {
  let site: string;
  let logPath: string;
  const now = Date.now();

  before(async () => {
    const res = await t.as('superAdmin').put(`${A}/settings`, { sim_traffic: false });
    assert.equal(res.status, 200);
    assert.equal(res.body.sim_traffic, false);
    site = domainOf(t.ids.accountBeta);
    logPath = ws.accessLogPath(site);
    await ingestNow();
    const id = db.get<{ id: number }>('SELECT id FROM domains WHERE name = ?', site)!.id;
    lp.purgeDomain(id);
    await sys.writeFile(logPath, '');
  });

  it('aggregates hits, uniques, pages, referrers, bots and 404s', async () => {
    const ts = now - 60_000;
    const lines = [
      line('36.68.1.10', ts, 'GET', '/produk', 200, 5000, 'https://www.google.com/', UA_CHROME),
      line('36.68.1.10', ts + 1000, 'GET', '/assets/app.css', 200, 1000, '-', UA_CHROME),
      line('36.68.1.10', ts + 2000, 'GET', '/produk', 304, 0, '-', UA_CHROME),
      line('66.249.66.1', ts + 3000, 'GET', '/robots.txt', 200, 200, '-', UA_BOT),
      line('114.122.5.5', ts + 4000, 'GET', '/hilang', 404, 150, '-', UA_ANDROID),
      line('114.122.5.5', ts + 5000, 'POST', '/checkout', 500, 600, 'https://m.facebook.com/', UA_ANDROID),
    ];
    await sys.appendFile(logPath, 'this is not a log line\n' + lines.join('\n') + '\n');
    const res = await ingestNow();
    assert.equal(res.status, 200);
    assert.equal(res.body.hits, 6);
    assert.equal(res.body.skipped, 1);

    const r = await t.as('customer2').get(`${m(t.ids.accountBeta)}/visitors?range=7d&domain=${site}`);
    assert.equal(r.status, 200);
    const tot = r.body.totals;
    assert.equal(tot.hits, 6);
    assert.equal(tot.uniques, 2, 'bots are not counted as unique visitors');
    assert.equal(tot.bots, 1);
    assert.equal(tot.bandwidth_bytes, 6950);
    assert.deepEqual(tot.status, { s2xx: 3, s3xx: 1, s4xx: 1, s5xx: 1 });
    assert.equal(tot.pages, 2, 'human GET/POST page hits below 400 that are not assets');

    const pages = await t.as('customer2').get(`${m(t.ids.accountBeta)}/visitors/top?kind=page&range=7d&domain=${site}`);
    assert.ok(pages.body.items.some((i: any) => i.key === '/produk'));
    assert.ok(!pages.body.items.some((i: any) => i.key === '/assets/app.css'));
    const refs = await t.as('customer2').get(`${m(t.ids.accountBeta)}/visitors/top?kind=referrer&range=7d`);
    assert.deepEqual(refs.body.items.map((i: any) => i.key).sort(), ['google.com', 'm.facebook.com']);
    const bots = await t.as('customer2').get(`${m(t.ids.accountBeta)}/visitors/top?kind=bot&range=7d`);
    assert.equal(bots.body.items[0].key, 'Googlebot');
    const browsers = await t.as('customer2').get(`${m(t.ids.accountBeta)}/visitors/top?kind=browser&range=7d`);
    assert.equal(browsers.body.items[0].key, 'Chrome');
    const ips = await t.as('customer2').get(`${m(t.ids.accountBeta)}/visitors/top?kind=ip&range=7d`);
    assert.equal(ips.body.items[0].key, '36.68.1.10');
    assert.equal(ips.body.items[0].hits, 3);
    assert.equal(ips.body.items.find((i: any) => i.key === '66.249.66.1').bot, true);
    const nf = await t.as('customer2').get(`${m(t.ids.accountBeta)}/visitors/not-found?range=7d&search=hil`);
    assert.equal(nf.body.total, 1);
    assert.equal(nf.body.items[0].key, '/hilang');
    const st = await t.as('customer2').get(`${m(t.ids.accountBeta)}/visitors/top?kind=status&range=7d`);
    assert.equal(st.body.items.find((i: any) => i.key === '404').hits, 1);
  });

  it('is incremental: no new data means no new hits, a partial last line waits', async () => {
    const none = await ingestNow();
    assert.equal(none.body.hits, 0);
    const full = line('180.244.1.1', now - 30_000, 'GET', '/kontak', 200, 2000, '-', UA_CHROME);
    await sys.appendFile(logPath, full.slice(0, 40));
    assert.equal((await ingestNow()).body.hits, 0);
    await sys.appendFile(logPath, full.slice(40) + '\n');
    assert.equal((await ingestNow()).body.hits, 1);
  });

  it('follows log rotation and truncation', async () => {
    const sum = () => db.get<{ h: number }>('SELECT SUM(hits) h FROM metrics_daily WHERE account_id = ?', t.ids.accountBeta)!.h;
    const before = sum();
    await sys.appendFile(logPath, line('180.244.1.2', now - 20_000, 'GET', '/a', 200, 100, '-', UA_CHROME) + '\n');
    await sys.rename(logPath, `${logPath}.1`);
    await sys.writeFile(logPath, line('180.244.1.3', now - 10_000, 'GET', '/b', 200, 100, '-', UA_CHROME) + '\n');
    const rot = await ingestNow();
    assert.equal(rot.body.hits, 2, 'unread tail of the rotated file + the new file');
    await sys.writeFile(logPath, line('180.244.1.4', now - 5_000, 'GET', '/c', 200, 100, '-', UA_CHROME) + '\n');
    const trunc = await ingestNow();
    assert.equal(trunc.body.hits, 1);
    assert.equal(sum() - before, 3);
  });

  it('serves bandwidth per day and per domain, with limit and history', async () => {
    const c = t.as('customer2');
    const res = await c.get(`${m(t.ids.accountBeta)}/bandwidth`);
    assert.equal(res.status, 200);
    assert.match(res.body.month, /^\d{4}-\d{2}$/);
    assert.ok(res.body.total_bytes >= 6950);
    assert.ok(res.body.days.length >= 28);
    assert.equal(res.body.domains[0].domain, site);
    assert.ok(res.body.limit_mb > 0 && res.body.percent !== null);
    assert.ok(res.body.projected_mb >= 0);
    assert.equal((await c.get(`${m(t.ids.accountBeta)}/bandwidth?month=2026-13`)).status, 400);
    const old = await c.get(`${m(t.ids.accountBeta)}/bandwidth?month=2020-01`);
    assert.equal(old.body.total_bytes, 0);
    const hist = await c.get(`${m(t.ids.accountBeta)}/bandwidth/history?months=3`);
    assert.equal(hist.body.items.length, 3);
    assert.ok(hist.body.items[2].bytes >= 6950);
    assert.equal((await c.get(`${m(t.ids.accountBeta)}/bandwidth/history?months=99`)).status, 400);
  });

  it('shows raw logs with filters and rejects bad filters', async () => {
    const c = t.as('customer2');
    const all = await c.get(`${m(t.ids.accountBeta)}/logs/access?domain=${site}&lines=50`);
    assert.equal(all.status, 200);
    assert.equal(all.body.exists, true);
    assert.ok(all.body.items.length >= 1);
    assert.equal(all.body.items[0].method, 'GET');
    const none = await c.get(`${m(t.ids.accountBeta)}/logs/access?domain=${site}&search=KONTAK`);
    assert.equal(none.body.items.length, 0, 'the /kontak line is in the rotated file');
    const byIp = await c.get(`${m(t.ids.accountBeta)}/logs/access?domain=${site}&ip=180.244.1.4`);
    assert.equal(byIp.body.items.length, 1);
    assert.equal(byIp.body.items[0].status, 200);
    assert.equal((await c.get(`${m(t.ids.accountBeta)}/logs/access?domain=${site}&status=abc`)).status, 400);
    assert.equal((await c.get(`${m(t.ids.accountBeta)}/logs/access?domain=${site}&lines=5000`)).status, 400);
    assert.equal((await c.get(`${m(t.ids.accountBeta)}/logs/access`)).status, 400, 'domain is required');
    assert.equal((await c.get(`${m(t.ids.accountBeta)}/logs/access?domain=${domainOf(t.ids.account)}`)).status, 404);
  });

  it('shows the error log and filters by level', async () => {
    const c = t.as('customer2');
    await sys.writeFile(
      ws.errorLogPath(site),
      [
        `2026/03/01 10:00:00 [error] 1#1: *1 open() "/home/x/public_html/a" failed (2: No such file or directory), client: 1.2.3.4, server: ${site}`,
        '2026/03/01 10:00:05 [warn] 1#1: *2 an upstream response is buffered to a temporary file',
        'free form line',
      ].join('\n') + '\n',
    );
    const res = await c.get(`${m(t.ids.accountBeta)}/logs/error?domain=${site}`);
    assert.equal(res.body.items.length, 3);
    assert.equal(res.body.items[0].level, 'error');
    assert.equal(res.body.items[0].time, '2026-03-01 10:00:00');
    const lv = await c.get(`${m(t.ids.accountBeta)}/logs/error?domain=${site}&level=warn`);
    assert.equal(lv.body.items.length, 1);
    assert.equal((await c.get(`${m(t.ids.accountBeta)}/logs/error?domain=${site}&level=bogus`)).status, 400);
  });

  it('lists and downloads log files, never anything outside the list', async () => {
    const c = t.as('customer2');
    const files = await c.get(`${m(t.ids.accountBeta)}/logs/files?domain=${site}`);
    assert.equal(files.status, 200);
    const names = files.body.items.map((f: any) => f.file);
    assert.ok(names.includes(`${site}.access.log`) && names.includes(`${site}.access.log.1`) && names.includes(`${site}.error.log`));
    assert.equal(files.body.items.find((f: any) => f.file === `${site}.access.log.1`).rotated, true);
    const dl = await c.get(`${m(t.ids.accountBeta)}/logs/download?domain=${site}`);
    assert.equal(dl.status, 200);
    assert.match(String(dl.headers['content-disposition']), /attachment; filename="[^"]+\.access\.log"/);
    assert.ok(dl.raw.includes('180.244.1.4'));
    for (const file of ['../../outside.txt', `${site}.access.log/../x`, 'other.access.log']) {
      assert.equal((await c.get(`${m(t.ids.accountBeta)}/logs/download?domain=${site}&file=${encodeURIComponent(file)}`)).status, 404, file);
    }
    assert.ok(db.get('SELECT 1 FROM audit_log WHERE action = ?', 'metrics.log_download'));
  });

  it('cleans up aggregates when a domain is deleted', async () => {
    const d = db.get<any>('SELECT * FROM domains WHERE name = ?', site)!;
    const account = db.get<any>('SELECT * FROM accounts WHERE id = ?', d.account_id)!;
    assert.ok(db.scalar('SELECT COUNT(*) FROM metrics_daily WHERE domain_id = ?', d.id) > 0);
    await events.emit('domain.deleting', { domain: d, account });
    assert.equal(db.scalar('SELECT COUNT(*) FROM metrics_daily WHERE domain_id = ?', d.id), 0);
    assert.equal(db.scalar('SELECT COUNT(*) FROM metrics_ips WHERE domain_id = ?', d.id), 0);
    assert.equal(db.scalar('SELECT COUNT(*) FROM metrics_log_state WHERE domain_id = ?', d.id), 0);
  });

  after(async () => {
    await t.as('superAdmin').put(`${A}/settings`, { sim_traffic: true });
  });

  it('a run budget that ends mid-line neither skips nor double counts, even across a rotation', async () => {
    const ing = await import('../src/modules/metrics/ingest.ts');
    const id = db.get<{ id: number }>('SELECT id FROM domains WHERE name = ?', site)!.id;
    const siteRow = ing.listSites({ domainId: id })[0];
    await ing.ingestSite(siteRow);
    const sum = () => db.get<{ h: number }>('SELECT SUM(hits) h FROM metrics_daily WHERE domain_id = ?', id)!.h;
    const before = sum();
    const l = (n: number) => line(`180.244.2.${n}`, now - 4_000 + n, 'GET', `/budget-${n}`, 200, 10, '-', UA_CHROME);
    await sys.appendFile(logPath, [l(1), l(2), l(3)].join('\n') + '\n');
    await sys.rename(logPath, `${logPath}.1`);
    await sys.writeFile(logPath, l(4) + '\n');
    const small = await ing.ingestSite(siteRow, l(1).length + 20);
    assert.equal(small.hits, 1);
    assert.equal(small.skipped, 0, 'the cut line is retried, not skipped');
    const rest = await ing.ingestSite(siteRow);
    assert.equal(rest.hits, 3, 'rest of the rotated file + the new file');
    assert.equal(rest.skipped, 0);
    assert.equal(sum() - before, 4);
    assert.equal((await ing.ingestSite(siteRow)).hits, 0);
  });
});

describe('metrics: authorization', () => {
  const customerRoutes = [
    'overview', 'visitors', 'visitors/top?kind=page', 'visitors/not-found', 'bandwidth', 'bandwidth/history', 'logs/files',
    'logs/access?domain=x.example.com', 'logs/error?domain=x.example.com', 'logs/download?domain=x.example.com', 'resources', 'resources/processes', 'disk',
  ];

  it('a customer gets 404 on every route of a foreign account', async () => {
    for (const r of customerRoutes) assert.equal((await t.as('customer').get(`${m(t.ids.accountBeta)}/${r}`)).status, 404, r);
    for (const r of ['disk/refresh', 'refresh']) assert.equal((await t.as('customer').post(`${m(t.ids.accountBeta)}/${r}`)).status, 404, r);
  });

  it('anonymous users get 401', async () => {
    assert.equal((await t.anonymous.get(`${m(t.ids.account)}/overview`)).status, 401);
    assert.equal((await t.anonymous.get(`${A}/server`)).status, 401);
  });

  it('customers cannot reach the admin area', async () => {
    const c = t.as('customer');
    for (const r of ['server', 'server/history', 'services', 'processes', 'top-accounts', 'bandwidth', 'process-log', 'settings']) {
      assert.equal((await c.get(`${A}/${r}`)).status, 403, r);
    }
    assert.equal((await c.post(`${A}/ingest`)).status, 403);
    assert.equal((await c.post(`${A}/usage/refresh`)).status, 403);
    assert.equal((await c.put(`${A}/settings`, { sim_traffic: false })).status, 403);
    assert.equal((await c.post(`${A}/processes/1234/kill`, {})).status, 403);
    assert.equal((await c.post(`${A}/accounts/${t.ids.account}/kill-processes`, {})).status, 403);
  });

  it('server-wide routes are for the super admin only, reseller routes are scoped', async () => {
    const r = t.as('admin');
    for (const x of ['server', 'services', 'processes', 'settings']) assert.equal((await r.get(`${A}/${x}`)).status, 403, x);
    const top = await r.get(`${A}/top-accounts?by=disk&limit=50`);
    assert.equal(top.status, 200);
    assert.deepEqual(top.body.items.map((i: any) => i.username).sort(), ['kreviabeta', 'kreviadelta']);
    const bw = await r.get(`${A}/bandwidth`);
    assert.deepEqual(bw.body.items.map((i: any) => i.username).sort(), ['kreviabeta', 'kreviadelta']);
    const all = await t.as('superAdmin').get(`${A}/top-accounts?limit=100`);
    assert.ok(all.body.items.length >= 6);
    assert.equal((await r.get(`${m(t.ids.accountBeta)}/overview`)).status, 200);
    assert.equal((await r.get(`${m(t.ids.account)}/overview`)).status, 404);
  });

  it('a feature disabled in the package returns 403 for customers only', async () => {
    const acc = db.get<{ package_id: number }>('SELECT package_id FROM accounts WHERE id = ?', t.ids.accountGamma)!;
    const orig = db.get<{ disabled_features: string }>('SELECT disabled_features FROM packages WHERE id = ?', acc.package_id)!.disabled_features;
    db.run('UPDATE packages SET disabled_features = ? WHERE id = ?', JSON.stringify(['logs', 'visitors']), acc.package_id);
    try {
      assert.equal((await t.as('customer').get(`${m(t.ids.accountGamma)}/logs/files`)).status, 403);
      assert.equal((await t.as('customer').get(`${m(t.ids.accountGamma)}/visitors`)).status, 403);
      assert.equal((await t.as('superAdmin').get(`${m(t.ids.accountGamma)}/logs/files`)).status, 200);
      const ov = await t.as('customer').get(`${m(t.ids.accountGamma)}/overview`);
      assert.equal(ov.status, 200);
      assert.equal(ov.body.features.logs, false);
      assert.equal(ov.body.visitors, null);
    } finally {
      db.run('UPDATE packages SET disabled_features = ? WHERE id = ?', orig, acc.package_id);
    }
  });

  it('suspended accounts: reads work, writes answer 423 for the customer', async () => {
    const agus = await t.login('agus', demoPassword);
    assert.equal((await agus.get(`${m(t.ids.accountEpsilon)}/disk`)).status, 200);
    assert.equal((await agus.post(`${m(t.ids.accountEpsilon)}/disk/refresh`)).status, 423);
    assert.equal((await agus.post(`${m(t.ids.accountEpsilon)}/refresh`)).status, 423);
    assert.equal((await viaJob(t.as('superAdmin').post(`${m(t.ids.accountEpsilon)}/disk/refresh`))).status, 200);
  });
});

describe('metrics: overview and disk usage', () => {
  it('overview returns usage, visitors and resources', async () => {
    const res = await t.as('customer').get(`${m(t.ids.account)}/overview`);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.features, { visitors: true, bandwidth: true, logs: true, resource_usage: true });
    assert.equal(res.body.visitors.last_7_days.length, 7);
    assert.ok('disk' in res.body && res.body.bandwidth.limit_mb > 0);
  });

  it('refreshes disk usage by walking the sandbox home (du recorded) and stores the breakdown', async () => {
    const res = await viaJob(t.as('customer').post(`${m(t.ids.account)}/disk/refresh`));
    assert.equal(res.status, 200);
    assert.ok(res.body.used_mb > 0);
    assert.ok(res.body.breakdown.some((b: any) => b.name === 'public_html'));
    assert.equal(res.body.method, 'walk');
    const row = db.get<any>('SELECT * FROM accounts WHERE id = ?', t.ids.account)!;
    assert.equal(row.disk_used_mb, res.body.used_mb);
    assert.ok(row.usage_updated_at);
    assert.ok(db.get("SELECT 1 FROM system_commands WHERE command = 'du' AND account_id = ?", t.ids.account));
    const info = await t.as('customer').get(`${m(t.ids.account)}/disk`);
    assert.equal(info.body.used_mb, res.body.used_mb);
    assert.ok(info.body.breakdown.length >= 1);
    assert.ok(info.body.limit_mb > 0 && info.body.percent > 0);
    assert.ok(db.get('SELECT 1 FROM audit_log WHERE action = ? AND account_id = ?', 'metrics.disk_refresh', t.ids.account));
    assert.equal((await t.as('customer').post(`${m(t.ids.account)}/disk/refresh`)).status, 429, 'too fast');
    const audit = db.get<any>('SELECT * FROM audit_log WHERE action = ? AND account_id = ? ORDER BY id DESC', 'metrics.disk_refresh', t.ids.account);
    assert.ok(audit, 'audited');
  });

  it('counts real files of the sandbox home', async () => {
    const acc = db.get<any>('SELECT * FROM accounts WHERE id = ?', t.ids.accountGamma)!;
    const first = await viaJob(t.as('customer').post(`${m(t.ids.accountGamma)}/disk/refresh`));
    await sys.writeFile(`${acc.home_dir}/public_html/big.bin`, Buffer.alloc(5 * 1024 * 1024, 1));
    await sleep(3100);
    const second = await viaJob(t.as('customer').post(`${m(t.ids.accountGamma)}/disk/refresh`));
    assert.ok(second.body.used_mb >= first.body.used_mb + 5, `${first.body.used_mb} -> ${second.body.used_mb}`);
    assert.ok(second.body.inodes_used > first.body.inodes_used);
  });

  it('notifies the owner once when disk passes a limit', async () => {
    db.run('UPDATE accounts SET overrides = ? WHERE id = ?', JSON.stringify({ disk_mb: 20 }), t.ids.accountGamma);
    await sleep(3100);
    const res = await viaJob(t.as('customer').post(`${m(t.ids.accountGamma)}/disk/refresh`));
    assert.equal(res.status, 200);
    const rows = db.all<any>('SELECT * FROM notifications WHERE user_id = ? AND title = ?', t.ids.customer, 'Penyimpanan penuh');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].level, 'danger');
    assert.ok(rows[0].link.includes(`/hosting/${t.ids.accountGamma}/metrics`));
    assert.equal(db.scalar('SELECT COUNT(*) FROM metrics_alerts WHERE account_id = ? AND kind = ?', t.ids.accountGamma, 'disk100'), 1);
    db.run('UPDATE accounts SET overrides = ? WHERE id = ?', '{}', t.ids.accountGamma);
  });

  it('refresh processes the account logs now', async () => {
    const res = await t.as('customer').post(`${m(t.ids.account)}/refresh`);
    assert.equal(res.status, 200);
    assert.ok(res.body.domains >= 1);
    assert.equal(typeof res.body.bandwidth_used_mb, 'number');
    assert.equal((await t.as('customer').post(`${m(t.ids.account)}/refresh`)).status, 429);
  });

  it('admin refreshes usage for all accounts', async () => {
    const res = await viaJob(t.as('superAdmin').post(`${A}/usage/refresh`));
    assert.equal(res.status, 200);
    assert.ok(res.body.accounts >= 6);
    assert.ok(db.scalar('SELECT COUNT(*) FROM accounts WHERE usage_updated_at IS NOT NULL') >= 6);
  });

  it('long work runs as jobs; a second request while one is pending returns the same job', async () => {
    const jobs = await import('../src/core/jobs.ts');
    const future = new Date(Date.now() + 3_600_000);
    const pending = jobs.enqueue('metrics.usage_refresh', {}, { title: 'test', runAfter: future });
    const res = await t.as('superAdmin').post(`${A}/usage/refresh`);
    assert.equal(res.status, 202);
    assert.equal(res.body.job.id, pending);
    const scan = jobs.enqueue('metrics.disk_scan', { accountId: t.ids.accountGamma }, { title: 'test', accountId: t.ids.accountGamma, runAfter: future });
    const again = await t.as('customer').post(`${m(t.ids.accountGamma)}/disk/refresh`);
    assert.equal(again.status, 202);
    assert.equal(again.body.job.id, scan);
    assert.equal((await t.as('customer').get(`/api/jobs/${scan}`)).status, 200, 'the owner can poll the job');
    db.run('DELETE FROM jobs WHERE id IN (?, ?)', pending, scan);
  });
});

describe('metrics: resource usage', () => {
  before(async () => {
    await accountres.sampleAccounts();
  });

  it('returns the series, current sample, limits and limit hits', async () => {
    const res = await t.as('customer').get(`${m(t.ids.account)}/resources?range=24h`);
    assert.equal(res.status, 200);
    assert.ok(res.body.current);
    assert.ok(res.body.points.length >= 1);
    assert.ok(res.body.summary.n >= 1);
    assert.equal(res.body.sample_interval_seconds, 300);
    assert.ok('cpu' in res.body.limit_hits);
    assert.ok(res.body.limits.cpu_percent >= 0);
    assert.equal((await t.as('customer').get(`${m(t.ids.account)}/resources?range=99y`)).status, 400);
  });

  it('lists the account processes and only its own', async () => {
    const res = await t.as('customer').get(`${m(t.ids.account)}/resources/processes`);
    assert.equal(res.status, 200);
    assert.ok(res.body.items.length >= 2);
    assert.ok(res.body.items.every((p: any) => p.command.includes('kreviademo')));
    assert.ok(db.get("SELECT 1 FROM system_commands WHERE command = 'ps'"));
    const other = await t.as('customer2').get(`${m(t.ids.accountBeta)}/resources/processes`);
    assert.ok(other.body.items.every((p: any) => !p.command.includes('kreviademo')));
  });
});

describe('metrics: server monitoring and process manager', () => {
  it('returns live server statistics', async () => {
    const res = await t.as('superAdmin').get(`${A}/server`);
    assert.equal(res.status, 200);
    assert.equal(res.body.mode, 'sim');
    assert.ok(res.body.cpu.cores >= 1);
    assert.ok(res.body.mem.total_mb > 0 && res.body.mem.percent >= 0);
    assert.equal(res.body.load.length, 3);
    assert.ok(res.body.uptime_s > 0);
    assert.ok(res.body.disks.length >= 1 && res.body.disks[0].mount === '/');
    assert.ok(res.body.net.rx_bytes > 0);
    assert.ok(res.body.processes.total > 10);
    assert.ok(db.get("SELECT 1 FROM system_commands WHERE command = 'df'"));
  });

  it('samples into history and validates the range', async () => {
    assert.equal((await t.as('superAdmin').post(`${A}/server/sample`)).status, 200);
    const res = await t.as('superAdmin').get(`${A}/server/history?range=1h`);
    assert.equal(res.status, 200);
    assert.ok(res.body.points.length >= 1);
    assert.ok('cpu' in res.body.points[0] && 'mem_used_mb' in res.body.points[0]);
    assert.equal((await t.as('superAdmin').get(`${A}/server/history?range=2y`)).status, 400);
  });

  it('lists services with resource use', async () => {
    const res = await t.as('superAdmin').get(`${A}/services`);
    const by = Object.fromEntries(res.body.items.map((s: any) => [s.key, s]));
    assert.equal(by.nginx.running, true);
    assert.ok(by['php-fpm'].processes >= 2);
    assert.ok(by.mariadb.mem_mb > 0);
    assert.equal(by['krevia-panel'].running, true);
  });

  it('lists, searches, sorts and paginates processes', async () => {
    const c = t.as('superAdmin');
    const all = await c.get(`${A}/processes?perPage=5&sort=mem&order=desc`);
    assert.equal(all.status, 200);
    assert.equal(all.body.items.length, 5);
    assert.ok(all.body.total > 10 && all.body.pages > 1);
    assert.ok(all.body.items[0].mem_mb >= all.body.items[1].mem_mb);
    const s = await c.get(`${A}/processes?search=${encodeURIComponent('pool kreviademo')}`);
    assert.ok(s.body.items.length >= 2);
    assert.ok(s.body.items.every((p: any) => p.user === 'kreviademo' && typeof p.account_id === 'number'));
    const u = await c.get(`${A}/processes?user=mysql`);
    assert.ok(u.body.items.length >= 1 && u.body.items.every((p: any) => p.user === 'mysql'));
    const init = (await c.get(`${A}/processes?perPage=200&sort=pid`)).body.items.find((p: any) => p.pid === 1);
    assert.equal(init.protected, true);
  });

  it('kills a process (recorded), refuses protected ones and validates input', async () => {
    const c = t.as('superAdmin');
    const worker = (await c.get(`${A}/processes?search=${encodeURIComponent('pool kreviagamma')}`)).body.items[0];
    assert.ok(worker);
    assert.equal((await c.post(`${A}/processes/${worker.pid}/kill`, { signal: 'NOPE' })).status, 400);
    assert.equal((await c.post(`${A}/processes/${worker.pid}/kill`, { command: 'something else' })).status, 409);
    const ok = await c.post(`${A}/processes/${worker.pid}/kill`, { signal: 'KILL', command: worker.command });
    assert.equal(ok.status, 200);
    const cmd = db.get<any>("SELECT * FROM system_commands WHERE command = 'kill' ORDER BY id DESC");
    assert.ok(cmd && cmd.args.includes('KILL') && cmd.args.includes(String(worker.pid)));
    const gone = await c.get(`${A}/processes?search=${encodeURIComponent('pool kreviagamma')}&perPage=100`);
    assert.ok(!gone.body.items.some((p: any) => p.pid === worker.pid));
    assert.equal((await c.post(`${A}/processes/${worker.pid}/kill`, {})).status, 404);
    assert.equal((await c.post(`${A}/processes/1/kill`, {})).status, 403);
    assert.equal((await c.post(`${A}/processes/2/kill`, {})).status, 403);
    assert.equal((await c.post(`${A}/processes/abc/kill`, {})).status, 400);
    assert.equal((await c.post(`${A}/processes/99999999/kill`, {})).status, 400);
    assert.ok(db.get('SELECT 1 FROM audit_log WHERE action = ?', 'metrics.process_kill'));
  });

  it('stops every process of an account for staff with the permission', async () => {
    db.run('UPDATE users SET permissions = ? WHERE id = ?', JSON.stringify(['metrics.view']), t.ids.admin);
    assert.equal((await t.as('admin').post(`${A}/accounts/${t.ids.accountBeta}/kill-processes`, {})).status, 403);
    db.run('UPDATE users SET permissions = ? WHERE id = ?', JSON.stringify(['metrics.view', 'metrics.processes']), t.ids.admin);
    const ok = await t.as('admin').post(`${A}/accounts/${t.ids.accountBeta}/kill-processes`, {});
    assert.equal(ok.status, 200);
    assert.ok(ok.body.killed >= 2);
    assert.ok(db.get("SELECT 1 FROM system_commands WHERE command = 'pkill'"));
    assert.equal((await t.as('admin').post(`${A}/accounts/${t.ids.accountEpsilon}/kill-processes`, {})).status, 404);
    assert.equal((await t.as('superAdmin').post(`${A}/accounts/${t.ids.accountZeta}/kill-processes`, {})).status, 200);
  });

  it('ranks top accounts', async () => {
    const c = t.as('superAdmin');
    for (const by of ['disk', 'bandwidth', 'cpu', 'memory', 'visitors']) {
      const res = await c.get(`${A}/top-accounts?by=${by}&limit=3`);
      assert.equal(res.status, 200, by);
      assert.ok(res.body.items.length <= 3 && res.body.items.length >= 1);
    }
    assert.equal((await c.get(`${A}/top-accounts?by=bogus`)).status, 400);
    const disk = (await c.get(`${A}/top-accounts?by=disk&limit=10`)).body.items;
    for (let i = 1; i < disk.length; i++) assert.ok(disk[i - 1].disk_mb >= disk[i].disk_mb);
  });

  it('shows bandwidth per account for a month with search and validation', async () => {
    const c = t.as('superAdmin');
    const res = await c.get(`${A}/bandwidth`);
    assert.equal(res.status, 200);
    assert.ok(res.body.total_bytes > 0 && res.body.items.length >= 5);
    assert.ok(res.body.items[0].bytes >= res.body.items[1].bytes);
    const q = await c.get(`${A}/bandwidth?search=kreviademo`);
    assert.equal(q.body.items.length, 1);
    assert.equal((await c.get(`${A}/bandwidth?month=abc`)).status, 400);
  });

  it('serves the daily process log', async () => {
    const c = t.as('superAdmin');
    const res = await c.get(`${A}/process-log`);
    assert.equal(res.status, 200);
    assert.ok(res.body.items.length >= 1);
    assert.ok('cpu_avg' in res.body.items[0] && 'samples' in res.body.items[0]);
    const one = await c.get(`${A}/process-log?username=kreviademo`);
    assert.ok(one.body.items.every((i: any) => i.username === 'kreviademo'));
    assert.equal((await c.get(`${A}/process-log?date=yesterday`)).status, 400);
    const r = await t.as('admin').get(`${A}/process-log`);
    assert.ok(r.body.items.every((i: any) => ['kreviabeta', 'kreviadelta'].includes(i.username)));
  });

  it('reads and validates settings', async () => {
    const c = t.as('superAdmin');
    const cur = await c.get(`${A}/settings`);
    assert.equal(cur.status, 200);
    assert.equal(typeof cur.body.sample_days, 'number');
    assert.equal((await c.put(`${A}/settings`, { sample_days: 1 })).status, 400);
    assert.equal((await c.put(`${A}/settings`, { bogus: 1 })).status, 400);
    const ok = await c.put(`${A}/settings`, { sample_days: 45, notify_limits: false });
    assert.equal(ok.body.sample_days, 45);
    assert.equal(ok.body.notify_limits, false);
    await c.put(`${A}/settings`, { sample_days: 30, notify_limits: true });
    assert.ok(db.get('SELECT 1 FROM audit_log WHERE action = ?', 'metrics.settings'));
  });
});

describe('metrics: demo seed', () => {
  it('fills realistic history for the demo accounts', async () => {
    const { seedMetrics } = await import('../src/modules/metrics/seed.ts');
    await seedMetrics({ ...(t.seed as any), rand: () => 0.5, log: () => {} });
    const res = await t.as('customer').get(`${m(t.ids.account)}/visitors?range=30d`);
    assert.equal(res.status, 200);
    assert.ok(res.body.totals.hits > 2000, `hits ${res.body.totals.hits}`);
    assert.ok(res.body.totals.uniques > 100);
    assert.equal(res.body.series.length, 30);
    const pages = await t.as('customer').get(`${m(t.ids.account)}/visitors/top?kind=page&range=30d`);
    assert.ok(pages.body.items.length >= 5);
    const nf = await t.as('customer').get(`${m(t.ids.account)}/visitors/not-found?range=30d`);
    assert.ok(nf.body.total >= 3);
    const hist = await t.as('superAdmin').get(`${A}/server/history?range=24h`);
    assert.ok(hist.body.points.length > 100);
    const disk = await t.as('customer').get(`${m(t.ids.account)}/disk`);
    assert.ok(disk.body.used_mb > 50);
    const resu = await t.as('customer').get(`${m(t.ids.account)}/resources?range=3d`);
    assert.ok(resu.body.points.length > 50);
  });
});
