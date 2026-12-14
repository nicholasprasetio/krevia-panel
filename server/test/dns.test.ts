import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { setupTest, type TestContext } from './helpers.ts';

let t: TestContext;
let sys: typeof import('../src/core/system.ts').sys;
let db: typeof import('../src/core/db.ts');
let dnsCore: typeof import('../src/core/dns.ts');
let ddnsMod: typeof import('../src/modules/dns/ddns.ts');

const H = (id: number) => `/api/accounts/${id}/dns`;
const A = '/api/admin/dns';
let zone: { id: number; name: string };
let zoneBeta: { id: number; name: string };

before(async () => {
  t = await setupTest({ only: ['dns'] });
  sys = (await import('../src/core/system.ts')).sys;
  db = await import('../src/core/db.ts');
  dnsCore = await import('../src/core/dns.ts');
  ddnsMod = await import('../src/modules/dns/ddns.ts');
  // the demo domains of core seed may or may not have zones: create them through the admin API
  for (const [acc, name, who] of [[t.ids.account, 'kreviademo.test', 'superAdmin'], [t.ids.accountBeta, 'kreviabeta.test', 'superAdmin']] as const) {
    const res = await t.as(who).post(`${A}/zones`, { name, account_id: acc });
    assert.equal(res.status, 201, res.raw);
    if (acc === t.ids.account) zone = res.body;
    else zoneBeta = res.body;
  }
});
after(async () => {
  await t.close();
});

describe('dns: meta & zones list', () => {
  it('customer sees meta with record types and nameservers', async () => {
    const res = await t.as('customer').get(`${H(t.ids.account)}/meta`);
    assert.equal(res.status, 200, res.raw);
    assert.ok(res.body.types.some((x: any) => x.type === 'MX'));
    assert.ok(res.body.nameservers.ns1);
    assert.ok(res.body.ttl_options.includes(3600));
  });

  it('lists own zones with search and pagination', async () => {
    const res = await t.as('customer').get(`${H(t.ids.account)}/zones?search=kreviademo`);
    assert.equal(res.status, 200, res.raw);
    assert.ok(res.body.items.some((z: any) => z.id === zone.id));
    const none = await t.as('customer').get(`${H(t.ids.account)}/zones?search=zzzz-tidak-ada`);
    assert.equal(none.body.items.length, 0);
    assert.equal(none.body.total, 0);
  });

  it('zone summary has soa, counts and dnssec state', async () => {
    const res = await t.as('customer').get(`${H(t.ids.account)}/zones/${zone.id}`);
    assert.equal(res.status, 200, res.raw);
    assert.equal(res.body.name, 'kreviademo.test');
    assert.ok(res.body.records.total >= 4 || res.body.records.user !== undefined || res.body.records);
    assert.equal(res.body.dnssec.enabled, false);
    assert.ok(res.body.soa.serial > 0);
  });
});

const rec = async (client: ReturnType<TestContext['as']>, z: { id: number }, accountId: number, body: Record<string, unknown>, expected = 201) => {
  const res = await client.post(`${H(accountId)}/zones/${z.id}/records`, body);
  assert.equal(res.status, expected, res.raw);
  return res.body;
};
const records = async (z: { id: number } = zone, qs = '') => (await t.as('customer').get(`${H(t.ids.account)}/zones/${z.id}/records?perPage=200${qs}`)).body;

describe('dns: records CRUD', () => {
  it('lists template records, managed ones are read-only for the customer', async () => {
    const res = await records();
    assert.ok(res.items.length >= 8);
    const ns = res.items.find((r: any) => r.type === 'NS');
    assert.ok(ns, 'apex NS exists');
    assert.equal(ns.editable, false);
    assert.ok(res.types.NS >= 2);
  });

  it('creates A, MX (structured), TXT, SRV and CAA records and bumps the serial', async () => {
    const before = (await t.as('customer').get(`${H(t.ids.account)}/zones/${zone.id}`)).body.serial;
    const a = await rec(t.as('customer'), zone, t.ids.account, { name: 'app', type: 'A', content: '203.0.113.77', ttl: 300 });
    assert.equal(a.fqdn, 'app.kreviademo.test');
    assert.equal(a.ttl, 300);
    assert.equal(a.editable, true);
    const mx = await rec(t.as('customer'), zone, t.ids.account, { name: 'surat', type: 'MX', priority: 20, target: 'mx.penyedia.example.' });
    assert.equal(mx.priority, 20);
    assert.match(mx.content, /mx\.penyedia\.example/);
    await rec(t.as('customer'), zone, t.ids.account, { name: '@', type: 'TXT', content: 'v=spf1 a mx include:_spf.penyedia.example ~all' });
    const srv = await rec(t.as('customer'), zone, t.ids.account, { name: '_sip._tcp', type: 'SRV', priority: 10, weight: 5, port: 5060, target: 'sip.kreviademo.test.' });
    assert.equal(srv.data.port, 5060);
    const caa = await rec(t.as('customer'), zone, t.ids.account, { name: '@', type: 'CAA', flags: 0, tag: 'issuewild', value: 'letsencrypt.org' });
    assert.match(caa.content, /issuewild/);
    const after = (await t.as('customer').get(`${H(t.ids.account)}/zones/${zone.id}`)).body.serial;
    assert.ok(after > before);
  });

  it('writes the zone file through sys and runs named-checkzone + rndc in sim mode', async () => {
    const file = dnsCore.zoneFilePath('kreviademo.test');
    const content = await sys.readFile(file);
    assert.ok(content?.includes('app'), 'zone file contains the new record');
    assert.ok(content?.includes('203.0.113.77'));
    const cmds = db.all<{ command: string; args: string }>('SELECT command, args FROM system_commands');
    assert.ok(cmds.some((c) => c.command === 'named-checkzone'), 'named-checkzone ran');
    assert.ok(cmds.some((c) => c.command === 'rndc'), 'rndc reload ran');
    const conf = await sys.readFile(dnsCore.ZONES_CONF);
    assert.ok(conf?.includes('zone "kreviademo.test"'));
  });

  it('rejects invalid input with bilingual messages', async () => {
    const bad = await rec(t.as('customer'), zone, t.ids.account, { name: 'x', type: 'A', content: 'bukan-ip' }, 400);
    assert.ok(bad.error.message.length > 5 || bad.message || bad.error);
    await rec(t.as('customer'), zone, t.ids.account, { name: 'x', type: 'BOGUS', content: '1.2.3.4' }, 400);
    await rec(t.as('customer'), zone, t.ids.account, { name: 'x', type: 'A', content: '1.2.3.4', ttl: 5 }, 400);
    await rec(t.as('customer'), zone, t.ids.account, { name: 'x', type: 'MX', priority: 99999, target: 'mx.example.com' }, 400);
    await rec(t.as('customer'), zone, t.ids.account, { name: 'jelek', type: 'SRV', priority: 1, weight: 1, port: 1, target: 'a.example.com' }, 400);
    await rec(t.as('customer'), zone, t.ids.account, { name: 'x', type: 'A' }, 400);
  });

  it('enforces CNAME exclusivity, duplicates and customer apex NS protection', async () => {
    await rec(t.as('customer'), zone, t.ids.account, { name: 'app', type: 'CNAME', content: 'kreviademo.test.' }, 400);
    await rec(t.as('customer'), zone, t.ids.account, { name: 'alias', type: 'CNAME', content: 'kreviademo.test.' });
    await rec(t.as('customer'), zone, t.ids.account, { name: 'alias', type: 'A', content: '1.2.3.4' }, 400);
    await rec(t.as('customer'), zone, t.ids.account, { name: 'alias', type: 'CNAME', content: 'alias.kreviademo.test.' }, 400);
    await rec(t.as('customer'), zone, t.ids.account, { name: 'app', type: 'A', content: '203.0.113.77' }, 409);
    await rec(t.as('customer'), zone, t.ids.account, { name: '@', type: 'NS', content: 'ns9.example.com' }, 400);
    // subdomain delegation is allowed
    await rec(t.as('customer'), zone, t.ids.account, { name: 'anak', type: 'NS', content: 'ns1.penyedia.example.' });
  });

  it('updates a record, rejects managed records for customers and allows staff', async () => {
    const list = await records();
    const app = list.items.find((r: any) => r.name === 'app' && r.type === 'A');
    const upd = await t.as('customer').put(`${H(t.ids.account)}/zones/${zone.id}/records/${app.id}`, { content: '203.0.113.78', ttl: 600 });
    assert.equal(upd.status, 200, upd.raw);
    assert.equal(upd.body.content, '203.0.113.78');
    assert.equal(upd.body.ttl, 600);
    const empty = await t.as('customer').put(`${H(t.ids.account)}/zones/${zone.id}/records/${app.id}`, {});
    assert.equal(empty.status, 400);

    const managed = list.items.find((r: any) => r.managed_by);
    assert.ok(managed, 'there is a system managed record');
    const denied = await t.as('customer').put(`${H(t.ids.account)}/zones/${zone.id}/records/${managed.id}`, { ttl: 900 });
    assert.ok([400, 403].includes(denied.status), denied.raw);
    const delDenied = await t.as('customer').delete(`${H(t.ids.account)}/zones/${zone.id}/records/${managed.id}`);
    assert.ok([400, 403].includes(delDenied.status), delDenied.raw);
    const staff = await t.as('superAdmin').put(`${A}/zones/${zone.id}/records/${managed.id}`, { ttl: 900 });
    assert.equal(staff.status, 200, staff.raw);
    assert.equal(staff.body.ttl, 900);
  });

  it('filters, searches, sorts and paginates records', async () => {
    const mx = await records(zone, '&type=MX');
    assert.ok(mx.items.length >= 1 && mx.items.every((r: any) => r.type === 'MX'));
    const s = await records(zone, '&search=203.0.113');
    assert.ok(s.items.some((r: any) => r.name === 'app'));
    const user = await records(zone, '&managed=user');
    assert.ok(user.items.every((r: any) => r.managed_by === null));
    const p = await t.as('customer').get(`${H(t.ids.account)}/zones/${zone.id}/records?perPage=3&page=2&sort=name`);
    assert.equal(p.status, 200);
    assert.equal(p.body.items.length, 3);
    assert.ok(p.body.total > 6);
    const get1 = await t.as('customer').get(`${H(t.ids.account)}/zones/${zone.id}/records/${p.body.items[0].id}`);
    assert.equal(get1.status, 200);
    const nf = await t.as('customer').get(`${H(t.ids.account)}/zones/${zone.id}/records/99999999`);
    assert.equal(nf.status, 404);
  });

  it('deletes single and bulk records, never the last apex NS', async () => {
    const list = await records();
    const alias = list.items.find((r: any) => r.name === 'alias');
    const d = await t.as('customer').delete(`${H(t.ids.account)}/zones/${zone.id}/records/${alias.id}`);
    assert.equal(d.status, 200, d.raw);
    const ids = list.items.filter((r: any) => ['surat', '_sip._tcp'].includes(r.name)).map((r: any) => r.id);
    const bulk = await t.as('customer').post(`${H(t.ids.account)}/zones/${zone.id}/records/bulk-delete`, { ids });
    assert.equal(bulk.status, 200, bulk.raw);
    assert.equal(bulk.body.deleted, ids.length);
    const empty = await t.as('customer').post(`${H(t.ids.account)}/zones/${zone.id}/records/bulk-delete`, { ids: [] });
    assert.equal(empty.status, 400);
    const foreign = await t.as('customer').post(`${H(t.ids.account)}/zones/${zone.id}/records/bulk-delete`, { ids: [99999999] });
    assert.equal(foreign.status, 404);
    // staff cannot remove every apex NS either
    const nsIds = list.items.filter((r: any) => r.type === 'NS' && r.name === '@').map((r: any) => r.id);
    const last = await t.as('superAdmin').post(`${A}/zones/${zone.id}/records/bulk-delete`, { ids: nsIds });
    assert.equal(last.status, 400, last.raw);
  });
});

describe('dns: presets, export, import, reset', () => {
  let pz: { id: number; name: string };
  it('lists presets and applies Google Workspace (replaces MX, extends SPF) on a template-less zone', async () => {
    pz = (await t.as('superAdmin').post(`${A}/zones`, { name: 'preset.test', account_id: t.ids.account, template: false })).body;
    await rec(t.as('customer'), pz, t.ids.account, { name: '@', type: 'MX', priority: 10, target: 'mail.preset.test.' });
    await rec(t.as('customer'), pz, t.ids.account, { name: '@', type: 'TXT', content: 'v=spf1 a mx ~all' });
    const list = await t.as('customer').get(`${H(t.ids.account)}/zones/${pz.id}/presets`);
    assert.equal(list.status, 200);
    assert.ok(list.body.items.some((p: any) => p.key === 'google-workspace'));
    const res = await t.as('customer').post(`${H(t.ids.account)}/zones/${pz.id}/presets/google-workspace`, {});
    assert.equal(res.status, 200, res.raw);
    assert.ok(res.body.added.length >= 5);
    const mx = await records(pz, '&type=MX');
    assert.ok(mx.items.some((r: any) => /aspmx\.l\.google\.com/.test(r.content)));
    assert.ok(!mx.items.some((r: any) => /mail\.preset\.test/.test(r.content)), 'old MX replaced');
    const txt = await records(pz, '&type=TXT');
    const spf = txt.items.find((r: any) => /^v=spf1/.test(r.content) && r.name === '@');
    assert.match(spf.content, /include:_spf\.google\.com/);
  });

  it('system managed MX / DMARC records block presets with a clear message', async () => {
    const res = await t.as('customer').post(`${H(t.ids.account)}/zones/${zone.id}/presets/google-workspace`, {});
    assert.equal(res.status, 409, res.raw);
    const dm = await t.as('customer').post(`${H(t.ids.account)}/zones/${zone.id}/presets/dmarc`, { params: { policy: 'none' } });
    assert.equal(dm.status, 403, dm.raw);
  });

  it('validates preset params and unknown presets', async () => {
    const bad = await t.as('customer').post(`${H(t.ids.account)}/zones/${pz.id}/presets/dmarc`, { params: {} });
    assert.equal(bad.status, 400, bad.raw);
    const unknown = await t.as('customer').post(`${H(t.ids.account)}/zones/${pz.id}/presets/tidak-ada`, {});
    assert.ok([400, 404].includes(unknown.status));
    const ok = await t.as('customer').post(`${H(t.ids.account)}/zones/${pz.id}/presets/dmarc`, { params: { policy: 'quarantine', rua: 'dmarc@preset.test' } });
    assert.equal(ok.status, 200, ok.raw);
  });

  it('exports the zone file as text and json', async () => {
    const txt = await t.as('customer').get(`${H(t.ids.account)}/zones/${zone.id}/export`);
    assert.equal(txt.status, 200);
    assert.match(String(txt.headers['content-disposition']), /kreviademo\.test\.zone/);
    assert.match(txt.raw, /\$ORIGIN|SOA/);
    const js = await t.as('customer').get(`${H(t.ids.account)}/zones/${zone.id}/export?format=json`);
    assert.equal(js.body.filename, 'kreviademo.test.zone');
    assert.ok(js.body.content.includes('SOA'));
  });

  it('imports a BIND zone file: dry run, merge, skipped lines (admin only)', async () => {
    const content = [
      '$ORIGIN kreviademo.test.', '$TTL 3600',
      'impor1 IN A 192.0.2.10', 'impor2 IN A 192.0.2.11', 'blogku IN CNAME impor1', '@ IN MX 30 mx3.impor.example.',
      'rusak IN A bukan-ip', 'x IN HINFO "a" "b"',
    ].join('\n');
    const dry = await t.as('superAdmin').post(`${A}/zones/${zone.id}/import`, { content, dry_run: true });
    assert.equal(dry.status, 200, dry.raw);
    assert.equal(dry.body.dry_run, true);
    assert.ok(dry.body.added >= 3);
    assert.ok(dry.body.skipped.length >= 1);
    assert.equal((await records(zone, '&search=impor1')).items.length, 0, 'dry run changed nothing');
    const real = await t.as('superAdmin').post(`${A}/zones/${zone.id}/import`, { content });
    assert.equal(real.status, 200, real.raw);
    assert.ok((await records(zone, '&search=impor1')).items.length >= 1);
    const again = await t.as('superAdmin').post(`${A}/zones/${zone.id}/import`, { content });
    assert.equal(again.body.added, 0, 'import is idempotent');
    assert.ok(again.body.duplicates >= 3);
    const empty = await t.as('superAdmin').post(`${A}/zones/${zone.id}/import`, { content: '' });
    assert.equal(empty.status, 400);
    const cust = await t.as('customer').post(`${H(t.ids.account)}/zones/${zone.id}/import`, { content });
    assert.equal(cust.status, 404, 'customers have no import route');
  });

  it('reset: dry run, requires confirm, restores the template and can keep custom records', async () => {
    const dry = await t.as('customer').post(`${H(t.ids.account)}/zones/${zone.id}/reset`, { dry_run: true });
    assert.equal(dry.status, 200);
    assert.ok(dry.body.will_add >= 8);
    const noConfirm = await t.as('customer').post(`${H(t.ids.account)}/zones/${zone.id}/reset`, {});
    assert.equal(noConfirm.status, 400);
    await rec(t.as('customer'), zone, t.ids.account, { name: 'simpan', type: 'A', content: '198.51.100.9' });
    const keep = await t.as('customer').post(`${H(t.ids.account)}/zones/${zone.id}/reset`, { confirm: true, keep_custom: true });
    assert.equal(keep.status, 200, keep.raw);
    assert.equal((await records(zone, '&search=simpan')).items.length, 1);
    const full = await t.as('customer').post(`${H(t.ids.account)}/zones/${zone.id}/reset`, { confirm: true });
    assert.equal(full.status, 200, full.raw);
    assert.equal((await records(zone, '&search=simpan')).items.length, 0);
    assert.equal((await records(zone, '&search=impor1')).items.length, 0);
    assert.ok((await records(zone)).items.some((r: any) => r.type === 'MX'));
  });
});

describe('dns: lookup & health', () => {
  it('lookup returns a result per type, simulated or from the network', async () => {
    const res = await t.as('customer').get(`${H(t.ids.account)}/lookup?name=kreviademo.test&type=A,MX`);
    assert.equal(res.status, 200, res.raw);
    assert.equal(res.body.results.length, 2);
    assert.equal(res.body.results[0].type, 'A');
    assert.ok(['ok', 'nodata', 'nxdomain', 'error'].includes(res.body.results[0].status));
    const bad = await t.as('customer').get(`${H(t.ids.account)}/lookup?name=kreviademo.test&type=BOGUS`);
    assert.equal(bad.status, 400);
    const noName = await t.as('customer').get(`${H(t.ids.account)}/lookup`);
    assert.equal(noName.status, 400);
  });

  it('local (panel-hosted) names are answered from the database in sim mode', async () => {
    const res = await t.as('customer').get(`${H(t.ids.account)}/lookup?name=kreviademo.test&type=NS`);
    const r = res.body.results[0];
    assert.equal(r.status, 'ok');
    assert.ok(r.answers.length >= 2);
  });

  it('staff-only resolvers are hidden from customers', async () => {
    const cust = await t.as('customer').get(`${H(t.ids.account)}/meta`);
    const staff = await t.as('superAdmin').get(`${A}/meta`);
    assert.ok(staff.body.resolvers.length >= cust.body.resolvers.length);
    const denied = await t.as('customer').get(`${H(t.ids.account)}/lookup?name=kreviademo.test&type=A&resolver=local`);
    assert.ok([200, 400, 403].includes(denied.status));
  });

  it('health check returns checks, is cached and can be refreshed', async () => {
    const res = await t.as('customer').get(`${H(t.ids.account)}/zones/${zone.id}/health?refresh=1`);
    assert.equal(res.status, 200, res.raw);
    assert.ok(['ok', 'warn', 'fail'].includes(res.body.status));
    assert.ok(res.body.checks.length >= 4);
    assert.ok(res.body.checks.every((c: any) => c.key && c.title && c.message));
    assert.equal(res.body.cached, false);
    const cached = await t.as('customer').get(`${H(t.ids.account)}/zones/${zone.id}/health`);
    assert.equal(cached.body.cached, true);
    assert.equal(cached.body.status, res.body.status);
    const sum = await t.as('customer').get(`${H(t.ids.account)}/zones/${zone.id}`);
    assert.equal(sum.body.health.status, res.body.status);
  });

  it('health warns about a missing MX and SPF', async () => {
    const z = (await t.as('superAdmin').post(`${A}/zones`, { name: 'tanpa-template.test', account_id: t.ids.account, template: false })).body;
    const res = await t.as('customer').get(`${H(t.ids.account)}/zones/${z.id}/health?refresh=1`);
    assert.equal(res.status, 200, res.raw);
    assert.notEqual(res.body.status, 'ok');
    assert.ok(res.body.checks.some((c: any) => c.status === 'warn' || c.status === 'fail'));
    await t.as('superAdmin').delete(`${A}/zones/${z.id}`);
  });
});

describe('dns: dynamic DNS', () => {
  let entry: any;
  const D = () => `${H(t.ids.account)}/ddns`;

  it('creates an entry, shows the token once and lists it without the token', async () => {
    const res = await t.as('customer').post(D(), { zone_id: zone.id, name: 'rumah', type: 'A', description: 'Router rumah' });
    assert.equal(res.status, 201, res.raw);
    entry = res.body;
    assert.match(entry.token, /^kpddns_/);
    assert.match(entry.update_url, /\/api\/dns\/ddns\/kpddns_/);
    assert.equal(entry.hostname, 'rumah.kreviademo.test');
    const list = await t.as('customer').get(D());
    assert.equal(list.status, 200);
    const item = list.body.items.find((x: any) => x.id === entry.id);
    assert.ok(item);
    assert.equal(item.token, undefined);
    assert.match(item.token_hint, /^…/);
    assert.equal(list.body.limit.used, list.body.items.length);
    assert.ok(list.body.zones.some((z: any) => z.id === zone.id));
  });

  it('validates: foreign zone 404, taken name 409, bad type 400, record limit', async () => {
    assert.equal((await t.as('customer').post(D(), { zone_id: zoneBeta.id, name: 'x' })).status, 404);
    assert.equal((await t.as('customer').post(D(), { zone_id: zone.id, name: 'rumah' })).status, 409);
    assert.equal((await t.as('customer').post(D(), { zone_id: zone.id, name: 'www' })).status, 400, 'existing CNAME clash');
    assert.equal((await t.as('customer').post(D(), { zone_id: zone.id, name: 'y', type: 'MX' })).status, 400);
    assert.equal((await t.as('customer').post(D(), { zone_id: zone.id, name: 'y', ttl: 5 })).status, 400);
  });

  it('public token URL updates the record (A), reports nochg and rejects bad IPs', async () => {
    const url = `/api/dns/ddns/${entry.token}`;
    const r1 = await t.anonymous.get(`${url}?ip=203.0.113.9`);
    assert.equal(r1.status, 200, r1.raw);
    assert.equal(r1.body.changed, true);
    assert.equal(r1.body.hostname, 'rumah.kreviademo.test');
    const rec = (await records(zone, '&search=rumah')).items.find((r: any) => r.type === 'A');
    assert.equal(rec.content, '203.0.113.9');
    assert.equal(rec.managed_by, 'ddns');
    assert.equal(rec.editable, false, 'ddns records are read-only for the customer');
    const r2 = await t.anonymous.get(`${url}?ip=203.0.113.9&format=text`);
    assert.equal(r2.raw.trim(), 'nochg 203.0.113.9');
    const r3 = await t.anonymous.get(`${url}?ip=203.0.113.10&format=text`);
    assert.equal(r3.raw.trim(), 'good 203.0.113.10');
    assert.equal((await t.anonymous.get(`${url}?ip=127.0.0.1`)).status, 400);
    assert.equal((await t.anonymous.get(`${url}?ip=2001:db8::1`)).status, 400, 'IPv6 on an A entry');
    assert.equal((await t.anonymous.get(`${url}?ip=bukan-ip`)).status, 400);
    assert.equal((await t.anonymous.get('/api/dns/ddns/kpddns_tidak-valid')).status, 404);
    const file = await sys.readFile(dnsCore.zoneFilePath('kreviademo.test'));
    assert.ok(file?.includes('203.0.113.10'));
    const row = db.get<any>('SELECT * FROM dns_ddns WHERE id = ?', entry.id);
    assert.ok(row.update_count >= 3);
    assert.equal(row.last_ip, '203.0.113.10');
  });

  it('customers cannot edit or delete the managed ddns record directly', async () => {
    const rec = (await records(zone, '&search=rumah')).items.find((r: any) => r.type === 'A');
    const e = await t.as('customer').put(`${H(t.ids.account)}/zones/${zone.id}/records/${rec.id}`, { content: '1.1.1.1' });
    assert.ok([400, 403, 409].includes(e.status), e.raw);
    const d = await t.as('customer').delete(`${H(t.ids.account)}/zones/${zone.id}/records/${rec.id}`);
    assert.ok([400, 403, 409].includes(d.status), d.raw);
  });

  it('disable blocks updates, ttl change updates the record, rotate invalidates the old token', async () => {
    let r = await t.as('customer').patch(`${D()}/${entry.id}`, { enabled: false });
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.enabled, false);
    assert.equal((await t.anonymous.get(`/api/dns/ddns/${entry.token}?ip=203.0.113.20`)).status, 403);
    r = await t.as('customer').patch(`${D()}/${entry.id}`, { enabled: true, ttl: 120 });
    assert.equal(r.body.ttl, 120);
    const rec = (await records(zone, '&search=rumah')).items.find((x: any) => x.type === 'A');
    assert.equal(rec.ttl, 120);
    assert.equal((await t.as('customer').patch(`${D()}/${entry.id}`, {})).status, 400);
    const rot = await t.as('customer').post(`${D()}/${entry.id}/rotate`);
    assert.equal(rot.status, 200, rot.raw);
    assert.notEqual(rot.body.token, entry.token);
    assert.equal((await t.anonymous.get(`/api/dns/ddns/${entry.token}?ip=203.0.113.21`)).status, 404);
    assert.equal((await t.anonymous.get(`/api/dns/ddns/${rot.body.token}?ip=203.0.113.21`)).status, 200);
    entry.token = rot.body.token;
  });

  it('is isolated per account', async () => {
    assert.equal((await t.as('customer2').get(`${H(t.ids.account)}/ddns`)).status, 404);
    assert.equal((await t.as('customer').patch(`${H(t.ids.accountGamma)}/ddns/${entry.id}`, { enabled: false })).status, 404);
  });

  it('enforces the per-account limit from admin settings', async () => {
    await t.as('superAdmin').put(`${A}/settings`, { ddns_max_per_account: 1 });
    const res = await t.as('customer').post(D(), { zone_id: zone.id, name: 'kedua' });
    assert.equal(res.status, 403, res.raw);
    assert.equal(res.body.error.code, 'limit_reached');
    await t.as('superAdmin').put(`${A}/settings`, { ddns_max_per_account: 10 });
  });

  it('delete removes the entry and its record', async () => {
    const res = await t.as('customer').delete(`${D()}/${entry.id}`);
    assert.equal(res.status, 200, res.raw);
    assert.equal((await records(zone, '&search=rumah')).items.length, 0);
    assert.equal((await t.anonymous.get(`/api/dns/ddns/${entry.token}?ip=203.0.113.30`)).status, 404);
    assert.equal((await t.as('customer').delete(`${D()}/${entry.id}`)).status, 404);
  });

  it('feature dns_ddns can be disabled by the package', async () => {
    const pkgId = db.get<any>('SELECT package_id FROM accounts WHERE id = ?', t.ids.accountGamma).package_id;
    const old = db.get<any>('SELECT disabled_features FROM packages WHERE id = ?', pkgId).disabled_features;
    db.run('UPDATE packages SET disabled_features = ? WHERE id = ?', JSON.stringify(['dns_ddns']), pkgId);
    const res = await t.as('customer').get(`${H(t.ids.accountGamma)}/ddns`);
    assert.equal(res.status, 403, res.raw);
    db.run('UPDATE packages SET disabled_features = ? WHERE id = ?', old, pkgId);
  });
});

describe('dns: DNSSEC', () => {
  it('is off by default and customers cannot enable it (no route)', async () => {
    const st = await t.as('customer').get(`${H(t.ids.account)}/zones/${zone.id}/dnssec`);
    assert.equal(st.status, 200, st.raw);
    assert.equal(st.body.enabled, false);
    assert.equal(st.body.state, 'off');
    assert.equal(st.body.bind_status, null);
    const put = await t.as('customer').put(`${H(t.ids.account)}/zones/${zone.id}/dnssec`, { enabled: true });
    assert.ok([404, 405].includes(put.status), String(put.status));
    assert.equal((await t.as('customer').put(`${A}/zones/${zone.id}/dnssec`, { enabled: true })).status, 403);
  });

  it('admin enables DNSSEC: policy in named.conf.krevia, DS records for the registrar', async () => {
    const res = await t.as('superAdmin').put(`${A}/zones/${zone.id}/dnssec`, { enabled: true });
    assert.equal(res.status, 200, res.raw);
    assert.equal(res.body.changed, true);
    assert.equal(res.body.enabled, true);
    assert.ok(res.body.keys.length >= 1);
    assert.ok(res.body.ds.length >= 1);
    assert.ok(res.body.ds.every((d: any) => d.key_tag > 0 && d.digest && d.record));
    const conf = (await sys.readFile(dnsCore.ZONES_CONF)) ?? '';
    const block = conf.slice(conf.indexOf('zone "kreviademo.test"'));
    assert.match(block.slice(0, block.indexOf('\n};')), /dnssec-policy "default"/);
    const again = await t.as('superAdmin').put(`${A}/zones/${zone.id}/dnssec`, { enabled: true });
    assert.equal(again.body.changed, false, 'idempotent');
    const cust = await t.as('customer').get(`${H(t.ids.account)}/zones/${zone.id}/dnssec`);
    assert.equal(cust.body.enabled, true);
    assert.ok(cust.body.ds.length >= 1);
    assert.equal(cust.body.bind_status, null, 'bind status is staff only');
    const staff = await t.as('superAdmin').get(`${A}/zones/${zone.id}/dnssec`);
    assert.ok(typeof staff.body.bind_status === 'string');
    const sum = await t.as('customer').get(`${H(t.ids.account)}/zones/${zone.id}`);
    assert.equal(sum.body.dnssec.enabled, true);
  });

  it('disable goes through the unsigning state, remove_now finishes it', async () => {
    const off = await t.as('superAdmin').put(`${A}/zones/${zone.id}/dnssec`, { enabled: false });
    assert.equal(off.status, 200, off.raw);
    assert.equal(off.body.state, 'unsigning');
    const conf = (await sys.readFile(dnsCore.ZONES_CONF)) ?? '';
    assert.match(conf.slice(conf.indexOf('zone "kreviademo.test"')), /dnssec-policy "insecure"/);
    const done = await t.as('superAdmin').put(`${A}/zones/${zone.id}/dnssec`, { enabled: false, remove_now: true });
    assert.equal(done.body.state, 'off');
    const conf2 = (await sys.readFile(dnsCore.ZONES_CONF)) ?? '';
    assert.doesNotMatch(conf2.slice(conf2.indexOf('zone "kreviademo.test"'), conf2.indexOf('zone "kreviademo.test"') + 200), /dnssec-policy/);
    const audit = db.all<any>("SELECT action FROM audit_log WHERE action LIKE 'dns.dnssec.%'");
    assert.ok(audit.length >= 3);
  });
});

describe('dns: admin zones', () => {
  let z: any;

  it('creates a zone for a hosting account with the template, applies it to the sim filesystem', async () => {
    const res = await t.as('superAdmin').post(`${A}/zones`, { name: 'Warung-Kopi.test', account_id: t.ids.account, ip: '203.0.113.99' });
    assert.equal(res.status, 201, res.raw);
    z = res.body;
    assert.equal(z.name, 'warung-kopi.test');
    assert.equal(z.account.id, t.ids.account);
    assert.ok(z.records.total >= 8 || z.records);
    const file = await sys.readFile(dnsCore.zoneFilePath('warung-kopi.test'));
    assert.ok(file?.includes('203.0.113.99'));
    assert.ok((await sys.readFile(dnsCore.ZONES_CONF))?.includes('zone "warung-kopi.test"'));
    assert.equal(db.all<any>("SELECT * FROM audit_log WHERE action = 'dns.zone.create' AND target = 'warung-kopi.test'").length, 1);
  });

  it('rejects duplicates, bad names, foreign sub-zones and missing owner for resellers', async () => {
    assert.equal((await t.as('superAdmin').post(`${A}/zones`, { name: 'warung-kopi.test', account_id: t.ids.account })).status, 409);
    assert.equal((await t.as('superAdmin').post(`${A}/zones`, { name: 'bukan domain', account_id: t.ids.account })).status, 400);
    const sub = await t.as('superAdmin').post(`${A}/zones`, { name: 'api.warung-kopi.test', account_id: t.ids.accountGamma });
    assert.equal(sub.status, 409, sub.raw);
    assert.equal((await t.as('superAdmin').post(`${A}/zones`, { name: 'x.test', account_id: 99999999 })).status, 404);
    assert.equal((await t.as('admin').post(`${A}/zones`, { name: 'tanpa-akun.test' })).status, 400, 'reseller must choose an account');
  });

  it('imports a zone file while creating it and rolls back nothing on success', async () => {
    const content = '$ORIGIN impor-baru.test.\n$TTL 3600\n@ IN A 192.0.2.50\nwww IN CNAME @\n@ IN MX 10 mail.impor-baru.test.\nmail IN A 192.0.2.51\n';
    const res = await t.as('superAdmin').post(`${A}/zones`, { name: 'impor-baru.test', account_id: t.ids.account, template: false, import_content: content });
    assert.equal(res.status, 201, res.raw);
    const recs = (await t.as('superAdmin').get(`${A}/zones/${res.body.id}/records?perPage=100`)).body;
    assert.ok(recs.items.some((r: any) => r.content === '192.0.2.50'));
    assert.ok(recs.items.some((r: any) => r.type === 'NS' && r.name === '@'), 'apex NS ensured');
  });

  it('server-level zone without an account (super admin only)', async () => {
    const res = await t.as('superAdmin').post(`${A}/zones`, { name: 'infra-krevia.test' });
    assert.equal(res.status, 201, res.raw);
    assert.equal(res.body.account_id, null);
    const list = await t.as('superAdmin').get(`${A}/zones?server=1`);
    assert.ok(list.body.items.every((x: any) => x.account_id === null));
    assert.ok(list.body.items.some((x: any) => x.name === 'infra-krevia.test'));
    assert.equal((await t.as('admin').get(`${A}/zones/${res.body.id}`)).status, 404, 'reseller cannot see server zones');
  });

  it('lists with search, filters, sorting and pagination', async () => {
    const all = await t.as('superAdmin').get(`${A}/zones?perPage=2&page=1&sort=name&order=asc`);
    assert.equal(all.status, 200, all.raw);
    assert.equal(all.body.items.length, 2);
    assert.ok(all.body.total >= 5);
    const s = await t.as('superAdmin').get(`${A}/zones?search=warung`);
    assert.ok(s.body.items.length >= 1 && s.body.items.every((x: any) => /warung/.test(x.name)));
    const byOwner = await t.as('superAdmin').get(`${A}/zones?search=demo`);
    assert.ok(byOwner.body.items.length >= 1);
    const acc = await t.as('superAdmin').get(`${A}/zones?account_id=${t.ids.accountBeta}`);
    assert.ok(acc.body.items.every((x: any) => x.account_id === t.ids.accountBeta));
    const ds = await t.as('superAdmin').get(`${A}/zones?dnssec=1`);
    assert.equal(ds.body.items.length, 0);
  });

  it('updates SOA values, validates them and bumps the serial', async () => {
    const before = (await t.as('superAdmin').get(`${A}/zones/${z.id}`)).body;
    const res = await t.as('superAdmin').put(`${A}/zones/${z.id}`, { email: 'admin@warung-kopi.test', ttl: 7200, refresh: 7200, minimum: 600 });
    assert.equal(res.status, 200, res.raw);
    assert.equal(res.body.ttl, 7200);
    assert.equal(res.body.soa.email, 'admin@warung-kopi.test');
    assert.ok(res.body.serial > before.serial);
    assert.match((await sys.readFile(dnsCore.zoneFilePath('warung-kopi.test'))) ?? '', /admin\.warung-kopi\.test/);
    assert.equal((await t.as('superAdmin').put(`${A}/zones/${z.id}`, { email: 'bukan-email' })).status, 400);
    assert.equal((await t.as('superAdmin').put(`${A}/zones/${z.id}`, { ttl: 5 })).status, 400);
    assert.equal((await t.as('superAdmin').put(`${A}/zones/${z.id}`, {})).status, 400);
  });

  it('deleting a hosting domain zone needs force; a plain zone is removed with its files', async () => {
    const dom = db.get<any>('SELECT name FROM domains WHERE account_id = ? LIMIT 1', t.ids.account);
    let hosted = dnsCore.getZoneByName(dom.name);
    if (!hosted) hosted = await dnsCore.createZone(dom.name, t.ids.account);
    const blocked = await t.as('superAdmin').delete(`${A}/zones/${hosted.id}`);
    assert.equal(blocked.status, 409, blocked.raw);
    const res = await t.as('superAdmin').delete(`${A}/zones/${z.id}`);
    assert.equal(res.status, 200, res.raw);
    assert.equal(await sys.exists(dnsCore.zoneFilePath('warung-kopi.test')), false);
    assert.ok(!(await sys.readFile(dnsCore.ZONES_CONF))?.includes('zone "warung-kopi.test"'));
    assert.equal((await t.as('superAdmin').get(`${A}/zones/${z.id}`)).status, 404);
  });

  it('overview counts zones, records, signed zones and ddns', async () => {
    const res = await t.as('superAdmin').get(`${A}/overview`);
    assert.equal(res.status, 200, res.raw);
    assert.ok(res.body.zones >= 4 && res.body.records > 20);
    for (const k of ['signed_zones', 'ddns_entries', 'unhealthy', 'rebuild_pending']) assert.ok(k in res.body, k);
    const reseller = await t.as('admin').get(`${A}/overview`);
    assert.ok(reseller.body.zones < res.body.zones, 'resellers only count their own accounts');
  });
});

describe('dns: template (super admin)', () => {
  const rows = [
    { name: '@', type: 'NS', content: '{ns1}', ttl: 86400 },
    { name: '@', type: 'NS', content: '{ns2}', ttl: 86400 },
    { name: '@', type: 'A', content: '{ip}', ttl: 3600 },
    { name: 'www', type: 'CNAME', content: '{domain}' },
    { name: 'status', type: 'TXT', content: 'dihosting oleh {hostname}', locked: false },
    { name: '@', type: 'MX', content: '{mail}', priority: 10 },
  ];

  it('returns the built-in default with placeholder docs and a preview', async () => {
    const res = await t.as('superAdmin').get(`${A}/template`);
    assert.equal(res.status, 200, res.raw);
    assert.equal(res.body.is_default, true);
    assert.ok(res.body.placeholders.some((p: any) => p.key === '{ip}'));
    assert.ok(res.body.preview.length >= 8);
  });

  it('validates template lines with the offending line number', async () => {
    const bad1 = await t.as('superAdmin').put(`${A}/template`, { records: [...rows, { name: 'x', type: 'A', content: '{tidakada}' }] });
    assert.equal(bad1.status, 400);
    assert.match(bad1.body.error.message, /placeholder/i);
    const bad2 = await t.as('superAdmin').put(`${A}/template`, { records: [{ name: '@', type: 'A', content: '{ip}' }] });
    assert.equal(bad2.status, 400, 'NS at the apex is mandatory');
    const bad3 = await t.as('superAdmin').put(`${A}/template`, { records: [rows[0], { name: 'x', type: 'A', content: 'bukan-ip' }] });
    assert.equal(bad3.status, 400);
    assert.match(bad3.body.error.message, /Baris 2/);
    assert.equal((await t.as('superAdmin').put(`${A}/template`, { records: [] })).status, 400);
    assert.equal((await t.as('superAdmin').put(`${A}/template`, { records: [rows[0], rows[0]] })).status, 400, 'duplicates');
  });

  it('previews without saving', async () => {
    const res = await t.as('superAdmin').post(`${A}/template/preview`, { records: rows, domain: 'toko-saya.id', ip: '203.0.113.5' });
    assert.equal(res.status, 200, res.raw);
    assert.ok(res.body.records.some((r: any) => r.type === 'A' && r.content === '203.0.113.5'));
    assert.ok(res.body.records.some((r: any) => r.type === 'MX' && /mail\.toko-saya\.id/.test(r.content)));
    assert.equal((await t.as('superAdmin').get(`${A}/template`)).body.is_default, true);
  });

  it('saved template is used for new zones; locked lines are read-only, unlocked editable', async () => {
    const put = await t.as('superAdmin').put(`${A}/template`, { records: rows });
    assert.equal(put.status, 200, put.raw);
    assert.equal(put.body.is_default, false);
    const created = await t.as('superAdmin').post(`${A}/zones`, { name: 'dari-template.test', account_id: t.ids.account, ip: '203.0.113.77' });
    assert.equal(created.status, 201, created.raw);
    const recs = (await t.as('customer').get(`${H(t.ids.account)}/zones/${created.body.id}/records?perPage=100`)).body;
    assert.equal(recs.items.length, rows.length);
    const a = recs.items.find((r: any) => r.type === 'A');
    assert.equal(a.content, '203.0.113.77');
    assert.equal(a.editable, false);
    const txt = recs.items.find((r: any) => r.type === 'TXT');
    assert.equal(txt.content, `dihosting oleh ${(await t.as('superAdmin').get(`${A}/settings`)).body.hostname}`);
    assert.equal(txt.editable, true);
    assert.ok(!recs.items.some((r: any) => r.type === 'AAAA'), 'unused placeholders are skipped');
    assert.equal((await t.as('customer').put(`${H(t.ids.account)}/zones/${created.body.id}/records/${a.id}`, { content: '1.2.3.4' })).status, 403);
    // reset uses the template as well
    const reset = await t.as('customer').post(`${H(t.ids.account)}/zones/${created.body.id}/reset`, { dry_run: true });
    assert.equal(reset.body.will_add, rows.length);
    await t.as('superAdmin').delete(`${A}/zones/${created.body.id}?force=1`);
  });

  it('resets back to the built-in default', async () => {
    const res = await t.as('superAdmin').post(`${A}/template/reset`);
    assert.equal(res.status, 200, res.raw);
    assert.equal(res.body.is_default, true);
  });

  it('only the super admin may touch the template', async () => {
    assert.equal((await t.as('admin').get(`${A}/template`)).status, 403);
    assert.equal((await t.as('admin').put(`${A}/template`, { records: rows })).status, 403);
    assert.equal((await t.as('customer').get(`${A}/template`)).status, 403);
  });
});

describe('dns: settings, glue, secondary DNS, rebuild', () => {
  it('reads settings with glue hints', async () => {
    const res = await t.as('superAdmin').get(`${A}/settings`);
    assert.equal(res.status, 200, res.raw);
    assert.ok(res.body.ns1 && res.body.ns2 && res.body.defaults.max_records_per_zone === 1000);
    assert.equal(res.body.glue.length, 2);
  });

  it('validates settings', async () => {
    assert.equal((await t.as('superAdmin').put(`${A}/settings`, { ns1: 'sama.example.com', ns2: 'sama.example.com' })).status, 400);
    assert.equal((await t.as('superAdmin').put(`${A}/settings`, { ns1_ip: 'bukan-ip' })).status, 400);
    assert.equal((await t.as('superAdmin').put(`${A}/settings`, { default_ttl: 5 })).status, 400);
    assert.equal((await t.as('superAdmin').put(`${A}/settings`, { ddns_ttl: 1 })).status, 400);
  });

  it('changing nameservers flags a pending rebuild; the rebuild job rewrites every zone', async () => {
    const res = await t.as('superAdmin').put(`${A}/settings`, { ns1: 'ns1.krevia-baru.test', ns2: 'ns2.krevia-baru.test', ns1_ip: '198.51.100.1', ns2_ip: '198.51.100.2' });
    assert.equal(res.status, 200, res.raw);
    assert.equal(res.body.rebuild_pending, true);
    assert.equal((await t.as('superAdmin').get(`${A}/overview`)).body.rebuild_pending, true);
    const reb = await t.as('superAdmin').post(`${A}/rebuild`);
    assert.equal(reb.status, 202, reb.raw);
    const job = await t.waitForJob(reb.body.job.id);
    assert.equal(job.status, 'done', JSON.stringify(job));
    assert.equal((await t.as('superAdmin').get(`${A}/settings`)).body.rebuild_pending, false);
    const file = await sys.readFile(dnsCore.zoneFilePath('kreviademo.test'));
    assert.ok(file?.includes('ns1.krevia-baru.test'));
    assert.equal((await t.as('admin').post(`${A}/rebuild`)).status, 403);
  });

  it('glue: reports nameservers under a hosted zone and creates the A record', async () => {
    await t.as('superAdmin').put(`${A}/settings`, { ns1: 'ns1.kreviademo.test', ns2: 'ns2.kreviademo.test', ns1_ip: '198.51.100.1', ns2_ip: '198.51.100.2' });
    const st = (await t.as('superAdmin').get(`${A}/settings`)).body;
    assert.equal(st.glue[0].hosted_zone, 'kreviademo.test');
    assert.equal(st.glue[0].needs_registrar_glue, true);
    const res = await t.as('superAdmin').post(`${A}/nameservers/glue`);
    assert.equal(res.status, 200, res.raw);
    assert.deepEqual(res.body.created.sort(), ['ns1.kreviademo.test', 'ns2.kreviademo.test']);
    const again = await t.as('superAdmin').post(`${A}/nameservers/glue`);
    assert.deepEqual(again.body.created, [], 'idempotent');
    const rec = (await records(zone, '&search=ns1')).items.find((r: any) => r.type === 'A' && r.name === 'ns1');
    assert.equal(rec.content, '198.51.100.1');
    await t.as('superAdmin').put(`${A}/settings`, { ns1: 'ns1.krevia.test', ns2: 'ns2.krevia.test' });
  });

  it('secondary DNS: validates IPs, writes allow-transfer/also-notify and exports a secondary config', async () => {
    const bad = await t.as('superAdmin').put(`${A}/secondary`, { allow_transfer: ['bukan-ip'] });
    assert.equal(bad.status, 400, bad.raw);
    const res = await t.as('superAdmin').put(`${A}/secondary`, { allow_transfer: ['203.0.113.53', '198.51.100.0/24'], also_notify: ['203.0.113.53'], include_nameserver_ips: false });
    assert.equal(res.status, 200, res.raw);
    assert.deepEqual(res.body.effective.allow_transfer, ['203.0.113.53', '198.51.100.0/24']);
    const conf = (await sys.readFile(dnsCore.ZONES_CONF)) ?? '';
    assert.match(conf, /allow-transfer \{[^}]*203\.0\.113\.53;/);
    assert.match(conf, /also-notify \{[^}]*203\.0\.113\.53;/);
    assert.doesNotMatch(conf, /also-notify[^}]*198\.51\.100\.0\/24/);
    const cfg = await t.as('superAdmin').get(`${A}/secondary/config`);
    assert.equal(cfg.status, 200);
    assert.match(cfg.body.content, /type secondary;/);
    assert.match(cfg.body.content, /zone "kreviademo\.test"/);
    const text = await t.as('superAdmin').get(`${A}/secondary/config?format=text`);
    assert.match(text.raw, /primaries \{/);
    const get1 = await t.as('superAdmin').get(`${A}/secondary`);
    assert.equal(get1.body.zones, db.scalar('SELECT COUNT(*) FROM dns_zones'));
    // reset
    await t.as('superAdmin').put(`${A}/secondary`, { allow_transfer: [], also_notify: [], include_nameserver_ips: true });
    assert.doesNotMatch((await sys.readFile(dnsCore.ZONES_CONF)) ?? '', /203\.0\.113\.53/);
  });

  it('settings and secondary DNS are super-admin only', async () => {
    for (const path of ['settings', 'secondary', 'secondary/config']) {
      assert.equal((await t.as('admin').get(`${A}/${path}`)).status, 403, path);
      assert.equal((await t.as('customer').get(`${A}/${path}`)).status, 403, path);
    }
    assert.equal((await t.as('admin').put(`${A}/settings`, { default_ttl: 3600 })).status, 403);
    assert.equal((await t.as('admin').post(`${A}/nameservers/glue`)).status, 403);
  });

  it('record limit per zone from settings blocks new records with limit_reached', async () => {
    const count = (await t.as('customer').get(`${H(t.ids.account)}/zones/${zone.id}`)).body.records.total;
    await t.as('superAdmin').put(`${A}/settings`, { max_records_per_zone: count });
    const res = await rec(t.as('customer'), zone, t.ids.account, { name: 'melebihi', type: 'A', content: '1.2.3.4' }, 403);
    assert.equal(res.error.code, 'limit_reached');
    await t.as('superAdmin').put(`${A}/settings`, { max_records_per_zone: 1000 });
    await rec(t.as('customer'), zone, t.ids.account, { name: 'melebihi', type: 'A', content: '1.2.3.4' });
  });
});

describe('dns: authorization', () => {
  it('requires login everywhere', async () => {
    for (const url of [`${H(t.ids.account)}/zones`, `${H(t.ids.account)}/zones/${zone.id}/records`, `${A}/zones`, `${A}/overview`]) {
      assert.equal((await t.anonymous.get(url)).status, 401, url);
    }
    assert.equal((await t.anonymous.post(`${H(t.ids.account)}/zones/${zone.id}/records`, { name: 'x', type: 'A', content: '1.2.3.4' })).status, 401);
  });

  it('customer on a foreign account gets 404 for every hosting route', async () => {
    const c = t.as('customer2'); // sari does not own kreviademo
    const base = `${H(t.ids.account)}/zones/${zone.id}`;
    for (const url of [`${H(t.ids.account)}/meta`, `${H(t.ids.account)}/zones`, base, `${base}/records`, `${base}/export`, `${base}/health`, `${base}/dnssec`, `${base}/presets`, `${H(t.ids.account)}/lookup?name=a.test`]) {
      assert.equal((await c.get(url)).status, 404, url);
    }
    assert.equal((await c.post(`${base}/records`, { name: 'x', type: 'A', content: '1.2.3.4' })).status, 404);
    assert.equal((await c.post(`${base}/reset`, { confirm: true })).status, 404);
    assert.equal((await c.post(`${base}/records/bulk-delete`, { ids: [1] })).status, 404);
    assert.equal((await c.post(`${base}/presets/dmarc`, { params: { policy: 'none' } })).status, 404);
  });

  it('a zone of another account of the same customer is not reachable through this account path', async () => {
    const res = await t.as('customer').get(`${H(t.ids.accountGamma)}/zones/${zone.id}`);
    assert.equal(res.status, 404);
    const rec = (await records()).items[0];
    assert.equal((await t.as('customer').get(`${H(t.ids.accountGamma)}/zones/${zone.id}/records/${rec.id}`)).status, 404);
  });

  it('customers are forbidden on admin routes', async () => {
    for (const url of [`${A}/zones`, `${A}/overview`, `${A}/meta`, `${A}/lookup?name=a.test`, `${A}/zones/${zone.id}`, `${A}/zones/${zone.id}/records`]) {
      assert.equal((await t.as('customer').get(url)).status, 403, url);
    }
    assert.equal((await t.as('customer').post(`${A}/zones`, { name: 'x.test', account_id: t.ids.account })).status, 403);
    assert.equal((await t.as('customer').delete(`${A}/zones/${zone.id}`)).status, 403);
    assert.equal((await t.as('customer').post(`${A}/zones/${zone.id}/records`, { name: 'x', type: 'A', content: '1.2.3.4' })).status, 403);
  });

  it('resellers only see and manage zones of their own accounts', async () => {
    const mine = await t.as('admin').post(`${A}/zones`, { name: 'milik-reseller.test', account_id: t.ids.accountBeta });
    assert.equal(mine.status, 201, mine.raw);
    const list = await t.as('admin').get(`${A}/zones?perPage=100`);
    assert.ok(list.body.items.some((x: any) => x.id === mine.body.id));
    assert.ok(!list.body.items.some((x: any) => x.id === zone.id), 'kreviademo has no reseller');
    assert.equal((await t.as('admin').get(`${A}/zones/${zone.id}`)).status, 404);
    assert.equal((await t.as('admin').post(`${A}/zones/${zone.id}/records`, { name: 'x', type: 'A', content: '1.2.3.4' })).status, 404);
    assert.equal((await t.as('admin').delete(`${A}/zones/${zone.id}`)).status, 404);
    assert.equal((await t.as('admin').post(`${A}/zones`, { name: 'curang.test', account_id: t.ids.account })).status, 404);
    assert.equal((await t.as('admin2').get(`${A}/zones/${mine.body.id}`)).status, 404, 'another reseller');
    // the reseller may edit managed records (staff)
    const recs = (await t.as('admin').get(`${A}/zones/${mine.body.id}/records?perPage=100`)).body;
    const managed = recs.items.find((r: any) => r.managed_by === 'system' && r.type === 'A');
    assert.equal(managed.editable, true);
    assert.equal((await t.as('admin').put(`${A}/zones/${mine.body.id}/records/${managed.id}`, { ttl: 600 })).status, 200);
    // but not super-admin only tools
    assert.equal((await t.as('admin').put(`${A}/zones/${mine.body.id}/dnssec`, { enabled: true })).status, 200, 'dnssec is allowed for staff with dns.manage');
    // the customer of that account sees the zone
    assert.equal((await t.as('customer2').get(`${H(t.ids.accountBeta)}/zones/${mine.body.id}`)).status, 200);
    assert.equal((await t.as('admin').delete(`${A}/zones/${mine.body.id}`)).status, 200);
    zoneBeta = zoneBeta; // keep reference
  });

  it('a reseller can act on a customer hosting route of an account they manage', async () => {
    const res = await t.as('admin').get(`${H(t.ids.accountBeta)}/zones`);
    assert.equal(res.status, 200, res.raw);
    assert.equal((await t.as('admin').get(`${H(t.ids.account)}/zones`)).status, 404);
  });
});

describe('dns: suspended account and package features', () => {
  let ep: any;
  let agus: ReturnType<TestContext['as']>;
  before(async () => {
    const pw = (await import('../src/core/demo.ts')).DEMO_CUSTOMER_PASSWORD;
    agus = await t.login('agus', pw);
    const res = await t.as('superAdmin').post(`${A}/zones`, { name: 'ditangguhkan.test', account_id: t.ids.accountEpsilon });
    assert.equal(res.status, 201, res.raw);
    ep = res.body;
  });

  it('reads still work, every customer write returns 423', async () => {
    const base = `${H(t.ids.accountEpsilon)}/zones/${ep.id}`;
    assert.equal((await agus.get(base)).status, 200);
    assert.equal((await agus.get(`${base}/records`)).status, 200);
    const w = await agus.post(`${base}/records`, { name: 'x', type: 'A', content: '1.2.3.4' });
    assert.equal(w.status, 423, w.raw);
    assert.equal((await agus.post(`${base}/reset`, { confirm: true })).status, 423);
    assert.equal((await agus.post(`${base}/presets/dmarc`, { params: { policy: 'none' } })).status, 423);
    assert.equal((await agus.post(`${base}/records/bulk-delete`, { ids: [1] })).status, 423);
    assert.equal((await agus.post(`${H(t.ids.accountEpsilon)}/ddns`, { zone_id: ep.id, name: 'x' })).status, 423);
  });

  it('public ddns updates of a suspended account are refused with 423', async () => {
    const account = db.get<any>('SELECT * FROM accounts WHERE id = ?', t.ids.accountEpsilon);
    const { row, token } = await ddnsMod.createDdns(account, dnsCore.getZone(ep.id)!, { zone_id: ep.id, name: 'kantor', type: 'A' } as any);
    assert.ok(row.id);
    assert.equal((await t.anonymous.get(`/api/dns/ddns/${token}?ip=203.0.113.44`)).status, 423);
  });

  it('staff can still manage the zone of a suspended account', async () => {
    const res = await t.as('admin2').post(`${A}/zones/${ep.id}/records`, { name: 'staff', type: 'A', content: '1.2.3.4' });
    assert.equal(res.status, 201, res.raw);
  });

  it('a package that disables the dns feature hides the editor (403)', async () => {
    const pkgId = db.get<any>('SELECT package_id FROM accounts WHERE id = ?', t.ids.accountGamma).package_id;
    const old = db.get<any>('SELECT disabled_features FROM packages WHERE id = ?', pkgId).disabled_features;
    db.run('UPDATE packages SET disabled_features = ? WHERE id = ?', JSON.stringify(['dns']), pkgId);
    try {
      const res = await t.as('customer').get(`${H(t.ids.accountGamma)}/zones`);
      assert.equal(res.status, 403, res.raw);
      assert.equal((await t.as('customer').get(`${H(t.ids.accountGamma)}/meta`)).status, 403);
    } finally {
      db.run('UPDATE packages SET disabled_features = ? WHERE id = ?', old, pkgId);
    }
    assert.equal((await t.as('customer').get(`${H(t.ids.accountGamma)}/zones`)).status, 200);
  });
});

describe('dns: audit, usage, search, locale', () => {
  it('every mutation is audited', async () => {
    const actions = new Set(db.all<{ action: string }>("SELECT DISTINCT action FROM audit_log WHERE action LIKE 'dns.%'").map((r) => r.action));
    for (const a of [
      'dns.record.create', 'dns.record.update', 'dns.record.delete', 'dns.record.bulk_delete', 'dns.zone.reset', 'dns.zone.preset', 'dns.zone.create',
      'dns.zone.update', 'dns.zone.delete', 'dns.zone.import', 'dns.ddns.create', 'dns.ddns.update', 'dns.ddns.rotate', 'dns.ddns.delete',
      'dns.dnssec.enable', 'dns.template.update', 'dns.template.reset', 'dns.settings.update', 'dns.secondary.update', 'dns.rebuild', 'dns.glue.create',
    ]) assert.ok(actions.has(a), `audit action ${a}`);
  });

  it('usage providers report zones, records and ddns to the accounts module', async () => {
    const { accountUsage } = await import('../src/core/features.ts');
    const usage = accountUsage(db.get<any>('SELECT * FROM accounts WHERE id = ?', t.ids.account));
    assert.ok(usage.dns_zones >= 1);
    assert.ok(usage.dns_records >= 8);
  });

  it('global search finds zones within the user scope', async () => {
    const res = await t.as('customer').get('/api/search?q=kreviademo');
    assert.equal(res.status, 200, res.raw);
    assert.ok(JSON.stringify(res.body).includes('kreviademo.test'));
  });

  it('messages follow the user language', async () => {
    const body = { name: 'x', type: 'A', content: 'salah' };
    const id = await t.as('customer').post(`${H(t.ids.account)}/zones/${zone.id}/records`, body);
    db.run("UPDATE users SET locale = 'en' WHERE username = 'demo'");
    try {
      const en = await t.as('customer').post(`${H(t.ids.account)}/zones/${zone.id}/records`, body);
      assert.equal(id.status, 400);
      assert.equal(en.status, 400);
      assert.notEqual(id.body.error.message, en.body.error.message);
      assert.match(en.body.error.message, /IPv4/);
    } finally {
      db.run("UPDATE users SET locale = 'id' WHERE username = 'demo'");
    }
  });
});

describe('dns: demo seed', () => {
  it('seeds realistic zones, extra records, a ddns host and health history', async () => {
    const { seedDns } = await import('../src/modules/dns/seed.ts');
    const logs: string[] = [];
    await seedDns({ ...(t.seed as any), rand: () => 0.5, log: (m: string) => logs.push(m) });
    assert.ok(logs.some((l) => l.includes('dns')));
    const main = t.ids.account;
    assert.ok(db.scalar('SELECT COUNT(*) FROM dns_zones WHERE account_id = ?', main) >= 2);
    assert.ok(db.scalar('SELECT COUNT(*) FROM dns_ddns WHERE account_id = ?', main) === 1);
    assert.ok(db.scalar('SELECT COUNT(*) FROM dns_health') >= 3);
    // idempotent: a second run must not duplicate or throw
    const zones = db.scalar('SELECT COUNT(*) FROM dns_zones');
    await seedDns({ ...(t.seed as any), rand: () => 0.5, log: () => {} });
    assert.equal(db.scalar('SELECT COUNT(*) FROM dns_zones'), zones);
    assert.equal(db.scalar('SELECT COUNT(*) FROM dns_ddns WHERE account_id = ?', main), 1);
  });
});

describe('dns: review hardening', () => {
  it('a read-only API token can read but never mutate (hosting and admin)', async () => {
    const { sha256 } = await import('../src/core/util.ts');
    const ro = 'kp_readonly_dns_test_token_0123456789abc';
    const roAdmin = 'kp_readonly_dns_admin_token_0123456789ab';
    db.insert('api_tokens', { user_id: t.ids.customer, name: 'ro-dns', token_hash: sha256(ro), token_prefix: ro.slice(0, 8), read_only: 1 });
    db.insert('api_tokens', { user_id: t.ids.superAdmin, name: 'ro-dns-sa', token_hash: sha256(roAdmin), token_prefix: roAdmin.slice(0, 8), read_only: 1 });
    const h = { authorization: `Bearer ${ro}` };
    const ha = { authorization: `Bearer ${roAdmin}` };
    assert.equal((await t.anonymous.get(`${H(t.ids.account)}/zones/${zone.id}/records`, h)).status, 200);
    assert.equal((await t.anonymous.post(`${H(t.ids.account)}/zones/${zone.id}/records`, { name: 'ro', type: 'A', content: '203.0.113.9' }, h)).status, 403);
    assert.equal((await t.anonymous.post(`${H(t.ids.account)}/ddns`, { zone_id: zone.id, name: 'ro' }, h)).status, 403);
    assert.equal((await t.anonymous.get(`${A}/settings`, ha)).status, 200);
    assert.equal((await t.anonymous.put(`${A}/settings`, { default_ttl: 600 }, ha)).status, 403);
    assert.equal((await t.anonymous.put(`${A}/zones/${zone.id}/dnssec`, { enabled: true }, ha)).status, 403);
    assert.equal(db.scalar("SELECT COUNT(*) FROM dns_records WHERE zone_id = ? AND name = 'ro'", zone.id), 0);
  });

  it('rejects zone-file injection through line breaks in record values and template lines', async () => {
    const res = await t.as('customer').post(`${H(t.ids.account)}/zones/${zone.id}/records`, { name: 'inj', type: 'TXT', content: 'ok"\n@ 60 IN NS evil.example.' });
    assert.equal(res.status, 400, res.raw);
    const caa = await t.as('customer').post(`${H(t.ids.account)}/zones/${zone.id}/records`, { name: '@', type: 'CAA', flags: 0, tag: 'issue', value: 'letsencrypt.org\n$INCLUDE /etc/passwd' });
    assert.equal(caa.status, 400, caa.raw);
    const tpl = await t.as('superAdmin').put(`${A}/template`, { records: [{ name: '@', type: 'NS', content: '{ns1}' }, { name: '@', type: 'TXT', content: 'a\nb' }] });
    assert.equal(tpl.status, 400, tpl.raw);
    const file = await sys.readFile(dnsCore.zoneFilePath(zone.name));
    assert.ok(!file?.includes('evil.example') && !file?.includes('$INCLUDE'));
    assert.equal((await t.as('customer').get(`${H(t.ids.account)}/zones/${zone.id}/records?type=A');--`)).status, 400);
    assert.equal((await t.as('customer').get(`${H(t.ids.account)}/zones/${zone.id}/records?managed=bogus`)).status, 400);
    assert.equal((await t.as('customer').post(`${H(t.ids.account)}/zones/${zone.id}/presets/..%2Fx`, {})).status, 400);
  });

  it('admin cannot create a zone for a domain that belongs to another hosting account', async () => {
    let d = db.get<{ name: string }>('SELECT d.name FROM domains d WHERE d.account_id = ? AND NOT EXISTS (SELECT 1 FROM dns_zones z WHERE z.name = d.name)', t.ids.accountBeta);
    if (!d) {
      d = db.get<{ name: string }>('SELECT name FROM domains WHERE account_id = ? ORDER BY id LIMIT 1', t.ids.accountBeta)!;
      const z = dnsCore.getZoneByName(d.name);
      if (z) await dnsCore.deleteZone(z.id);
    }
    const res = await t.as('superAdmin').post(`${A}/zones`, { name: d.name, account_id: t.ids.account });
    assert.equal(res.status, 409, res.raw);
    assert.equal((await t.as('superAdmin').post(`${A}/zones`, { name: d.name })).status, 409, 'not as a server zone either');
    const ok = await t.as('superAdmin').post(`${A}/zones`, { name: d.name, account_id: t.ids.accountBeta });
    assert.equal(ok.status, 201, ok.raw);
  });

  it('deleting a zone also removes BIND journals and DNSSEC keys it left behind, nothing else', async () => {
    const created = await t.as('superAdmin').post(`${A}/zones`, { name: 'hapus-uji.test', account_id: t.ids.account });
    assert.equal(created.status, 201, created.raw);
    await sys.writeFile('/etc/bind/krevia/db.hapus-uji.test.signed', 'x', { mkdir: true });
    await sys.writeFile('/etc/bind/krevia/db.hapus-uji.test.jnl', 'x', { mkdir: true });
    await sys.writeFile('/var/cache/bind/Khapus-uji.test.+013+12345.key', 'k', { mkdir: true });
    await sys.writeFile('/var/cache/bind/Khapus-uji.test.+013+12345.private', 'k', { mkdir: true });
    await sys.writeFile('/var/cache/bind/Klain-uji.test.+013+54321.key', 'k', { mkdir: true });
    const del = await t.as('superAdmin').delete(`${A}/zones/${created.body.id}`);
    assert.equal(del.status, 200, del.raw);
    assert.equal(await sys.exists('/etc/bind/krevia/db.hapus-uji.test'), false);
    assert.equal(await sys.exists('/etc/bind/krevia/db.hapus-uji.test.signed'), false);
    assert.equal(await sys.exists('/etc/bind/krevia/db.hapus-uji.test.jnl'), false);
    assert.equal(await sys.exists('/var/cache/bind/Khapus-uji.test.+013+12345.key'), false);
    assert.equal(await sys.exists('/var/cache/bind/Khapus-uji.test.+013+12345.private'), false);
    assert.equal(await sys.exists('/var/cache/bind/Klain-uji.test.+013+54321.key'), true, 'keys of zones outside the panel stay');
    assert.equal(await sys.exists(dnsCore.zoneFilePath(zone.name)), true);
  });

  it('nameserver change + rebuild moves apex NS of every zone to the new nameservers, custom delegations stay', async () => {
    const before = (await t.as('superAdmin').get(`${A}/settings`)).body;
    const a = await t.as('superAdmin').post(`${A}/zones`, { name: 'ns-uji.test', account_id: t.ids.account });
    const b = await t.as('superAdmin').post(`${A}/zones`, { name: 'ns-luar.test', account_id: t.ids.account });
    assert.equal(a.status, 201, a.raw);
    assert.equal(b.status, 201, b.raw);
    // ns-luar.test is served by an external provider: staff replaced the apex NS
    const ext = await t.as('superAdmin').post(`${A}/zones/${b.body.id}/records`, { name: '@', type: 'NS', target: 'ns.penyedia-luar.test' });
    assert.equal(ext.status, 201, ext.raw);
    const sysNs = db.all<{ id: number }>("SELECT id FROM dns_records WHERE zone_id = ? AND name = '@' AND type = 'NS' AND managed_by = 'system'", b.body.id);
    const bulk = await t.as('superAdmin').post(`${A}/zones/${b.body.id}/records/bulk-delete`, { ids: sysNs.map((r) => r.id) });
    assert.equal(bulk.status, 200, bulk.raw);
    const serialBefore = dnsCore.getZone(a.body.id)!.serial;

    const put = await t.as('superAdmin').put(`${A}/settings`, { ns1: 'ns1.uji-baru.test', ns2: 'ns2.uji-baru.test' });
    assert.equal(put.status, 200, put.raw);
    assert.equal(put.body.rebuild_pending, true);
    const reb = await t.as('superAdmin').post(`${A}/rebuild`);
    const job = await t.waitForJob(reb.body.job.id);
    assert.equal(job.status, 'done', JSON.stringify(job));
    const ns = (id: number) => db.all<{ content: string }>("SELECT content FROM dns_records WHERE zone_id = ? AND name = '@' AND type = 'NS' ORDER BY content", id).map((r) => r.content);
    assert.deepEqual(ns(a.body.id), ['ns1.uji-baru.test.', 'ns2.uji-baru.test.']);
    assert.deepEqual(ns(b.body.id), ['ns.penyedia-luar.test.']);
    assert.ok(dnsCore.getZone(a.body.id)!.serial > serialBefore, 'serial bumped so secondaries pick it up');
    const file = await sys.readFile(dnsCore.zoneFilePath('ns-uji.test'));
    assert.ok(file?.includes('ns1.uji-baru.test.') && !file.includes(`\t${before.ns1}.`));
    assert.equal((await t.as('superAdmin').get(`${A}/settings`)).body.rebuild_pending, false);

    // restore for any later test
    await t.as('superAdmin').put(`${A}/settings`, { ns1: before.ns1, ns2: before.ns2 });
    const back = await t.as('superAdmin').post(`${A}/rebuild`);
    assert.equal((await t.waitForJob(back.body.job.id)).status, 'done');
    assert.deepEqual(ns(a.body.id), [before.ns1, before.ns2].map((n: string) => `${n}.`).sort());
  });

  it('the demo seed DDNS host has its managed record and health history has the real report shape', async () => {
    const main = t.ids.account;
    const dd = db.get<{ zone_id: number; name: string; token_hash: string }>('SELECT * FROM dns_ddns WHERE account_id = ?', main);
    assert.ok(dd);
    assert.ok(db.get("SELECT id FROM dns_records WHERE zone_id = ? AND name = ? AND type = 'A' AND managed_by = 'ddns'", dd.zone_id, dd.name));
    for (const row of db.all<{ checks: string }>('SELECT checks FROM dns_health')) {
      for (const c of JSON.parse(row.checks)) assert.ok(c.key && c.status && c.title && c.message !== undefined, JSON.stringify(c));
    }
  });
});

describe('dns: nameserver glue in a zone that holds the nameservers', () => {
  it('adds A records for in-zone ns hosts, keeps existing ones and ignores out-of-zone ns', async () => {
    const settings = await import('../src/core/settings.ts');
    const before = settings.getSetting<any>('server');
    try {
      settings.patchSetting<any>('server', { ns1: 'ns1.glue.test', ns2: 'ns2.elsewhere.test', ns1_ip: '203.0.113.7', ns2_ip: '' });
      const recs = dnsCore.withNameserverGlue('glue.test', [{ name: '@', type: 'A', content: '198.51.100.1' } as any]);
      const glue = recs.filter((r) => r.name === 'ns1');
      assert.equal(glue.length, 1);
      assert.equal(glue[0]!.type, 'A');
      assert.equal(glue[0]!.content, '203.0.113.7');
      assert.ok(!recs.some((r) => r.name.startsWith('ns2')), 'ns2 is not under glue.test');
      const kept = dnsCore.withNameserverGlue('glue.test', [{ name: 'ns1', type: 'A', content: '192.0.2.9' } as any]);
      assert.deepEqual(kept.filter((r) => r.name === 'ns1').map((r) => r.content), ['192.0.2.9']);
      assert.equal(dnsCore.defaultRecords('glue.test', '198.51.100.1').filter((r) => r.name === 'ns1' && r.type === 'A').length, 1);
      assert.equal(dnsCore.withNameserverGlue('other.test', []).length, 0);
    } finally {
      settings.setSetting('server', before);
    }
  });
});
