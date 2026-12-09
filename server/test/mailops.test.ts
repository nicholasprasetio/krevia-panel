import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { setupTest, type TestContext } from './helpers.ts';

let t: TestContext;
let dbm: typeof import('../src/core/db.ts');
let sysm: typeof import('../src/core/system.ts');
let common: typeof import('../src/modules/mailops/common.ts');
let deliveries: typeof import('../src/modules/mailops/deliveries.ts');
let queue: typeof import('../src/modules/mailops/queue.ts');
let spam: typeof import('../src/modules/mailops/spam.ts');
let deliv: typeof import('../src/modules/mailops/deliverability.ts');
let events: typeof import('../src/core/events.ts');
let mod: typeof import('../src/modules/mailops/index.ts');

const PW = 'Sandi#Kuat2026';
const S = (id: number, p = '') => `/api/accounts/${id}/spam${p}`;
const D = (id: number, p = '') => `/api/accounts/${id}/deliverability${p}`;
const T = (id: number, p = '') => `/api/accounts/${id}/track-delivery${p}`;
let domain = '';
let domainId = 0;
let gammaDomain = '';
let betaDomain = '';
let betaDomainId = 0;

before(async () => {
  t = await setupTest({ only: ['mailops', 'email'] });
  dbm = await import('../src/core/db.ts');
  sysm = await import('../src/core/system.ts');
  common = await import('../src/modules/mailops/common.ts');
  deliveries = await import('../src/modules/mailops/deliveries.ts');
  queue = await import('../src/modules/mailops/queue.ts');
  spam = await import('../src/modules/mailops/spam.ts');
  deliv = await import('../src/modules/mailops/deliverability.ts');
  events = await import('../src/core/events.ts');
  mod = await import('../src/modules/mailops/index.ts');
  const dom = (id: number) => dbm.get<any>("SELECT id, name FROM domains WHERE account_id = ? AND type = 'primary'", id)!;
  domain = dom(t.ids.account).name;
  domainId = dom(t.ids.account).id;
  gammaDomain = dom(t.ids.accountGamma).name;
  betaDomain = dom(t.ids.accountBeta).name;
  betaDomainId = dom(t.ids.accountBeta).id;
});
after(async () => {
  await t.close();
});

const customer = () => t.as('customer');
const read = (p: string) => sysm.sys.readFile(p);
const cmds = (command: string) => dbm.all<any>('SELECT * FROM system_commands WHERE command = ? ORDER BY id', command);
const SETTINGS = '/etc/rspamd/local.d/settings.conf';
const SIEVE = '/etc/dovecot/krevia/sieve-before/00-krevia-spam.sieve';
const ago = (min: number) => new Date(Date.now() - min * 60_000);
const ts = (d: Date) => d.toISOString().replace('Z', '+00:00');
const line = (min: number, prog: string, text: string) => `${ts(ago(min))} server1 postfix/${prog}[1234]: ${text}`;
const logLines = async (lines: string[]) => {
  await deliveries.appendLogLines(lines);
  return deliveries.refreshDeliveries();
};

// =====================================================================================================
describe('spam filter', () => {
  it('shows defaults for the whole account and every mail domain', async () => {
    const res = await customer().get(S(t.ids.account));
    assert.equal(res.status, 200);
    assert.equal(res.body.defaults.threshold, 6);
    assert.equal(res.body.limits.threshold_max, 30);
    const acc = res.body.targets.find((x: any) => x.kind === 'account');
    assert.equal(acc.threshold, 6);
    assert.equal(acc.custom, false);
    assert.equal(acc.source, 'default');
    assert.ok(res.body.targets.some((x: any) => x.kind === 'domain' && x.label === domain));
  });

  it('updates account settings and renders the Rspamd settings + Sieve files', async () => {
    const res = await customer().put(S(t.ids.account), { threshold: 4.5, move_to_junk: false, auto_delete: true, auto_delete_score: 12 });
    assert.equal(res.status, 200);
    const acc = res.body.targets.find((x: any) => x.kind === 'account');
    assert.equal(acc.threshold, 4.5);
    assert.equal(acc.move_to_junk, false);
    assert.equal(acc.custom, true);
    const conf = (await read(SETTINGS))!;
    assert.match(conf, new RegExp(`kp_a${t.ids.account} \\{`));
    assert.match(conf, /"add header" = 4\.5;/);
    assert.match(conf, /reject = 12;/);
    assert.ok(conf.includes(`"@${domain}"`));
    const sieve = (await read(SIEVE))!;
    assert.match(sieve, /fileinto :create "Junk"/);
    assert.ok(sieve.includes(`"${domain}"`), 'domain with move_to_junk=false is skipped in the global script');
    assert.ok(cmds('rspamadm').some((c) => c.args.includes('configtest')));
    assert.ok(cmds('/usr/bin/sievec').length > 0);
    assert.ok(cmds('systemctl').some((c) => c.args.includes('reload') && c.args.includes('rspamd')));
  });

  it('validates thresholds and targets', async () => {
    assert.equal((await customer().put(S(t.ids.account), { threshold: 0 })).status, 400);
    assert.equal((await customer().put(S(t.ids.account), { threshold: 99 })).status, 400);
    const bad = await customer().put(S(t.ids.account), { threshold: 8, auto_delete: true, auto_delete_score: 7 });
    assert.equal(bad.status, 400);
    assert.equal((await customer().put(S(t.ids.account), { target: '@bukan-milik-saya.com', threshold: 5 })).status, 400);
    assert.equal((await customer().put(S(t.ids.account), { target: 'orang@bukan-milik-saya.com', threshold: 5 })).status, 400);
    assert.equal((await customer().put(S(t.ids.account), { target: '@', threshold: 5 })).status, 400);
  });

  it('supports domain and mailbox overrides and resets them', async () => {
    const box = await customer().post(`/api/accounts/${t.ids.account}/email/mailboxes`, { local: 'sales', domain, password: PW, quota_mb: 256 });
    assert.equal(box.status, 201, JSON.stringify(box.body));
    const address = `sales@${domain}`;
    let res = await customer().put(S(t.ids.account), { target: `@${domain}`, threshold: 8, move_to_junk: true });
    assert.equal(res.status, 200);
    assert.equal(res.body.targets.find((x: any) => x.target === `@${domain}`).threshold, 8);
    res = await customer().put(S(t.ids.account), { target: address, enabled: false });
    const mb = res.body.targets.find((x: any) => x.target === address);
    assert.equal(mb.enabled, false);
    assert.equal(mb.threshold, 8, 'inherits the domain value');
    assert.equal(mb.source, 'mailbox');
    const conf = (await read(SETTINGS))!;
    assert.ok(conf.includes(`"${address}"`));
    assert.match(conf, /"add header" = 1000;/);
    // reset
    res = await customer().delete(S(t.ids.account) + `?target=${encodeURIComponent(address)}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.targets.find((x: any) => x.target === address).custom, false);
    assert.equal((await customer().delete(S(t.ids.account) + `?target=${encodeURIComponent(`@${domain}`)}`)).status, 200);
    assert.equal((await customer().delete(S(t.ids.account) + '?target=%40hacker.com')).status, 400);
    // restore account defaults
    assert.equal((await customer().delete(S(t.ids.account))).status, 200);
    assert.equal((await customer().get(S(t.ids.account))).body.targets[0].custom, false);
  });

  it('manages allow and block lists', async () => {
    let res = await customer().post(S(t.ids.account, '/lists'), { kind: 'allow', pattern: 'Pelanggan@Gmail.com', note: 'Klien' });
    assert.equal(res.status, 201);
    assert.equal(res.body.pattern, 'pelanggan@gmail.com');
    const again = await customer().post(S(t.ids.account, '/lists'), { kind: 'allow', pattern: 'pelanggan@gmail.com' });
    assert.equal(again.status, 200);
    assert.equal(again.body.existing, true);
    res = await customer().post(S(t.ids.account, '/lists'), { kind: 'deny', patterns: ['*@spam-murah.biz', 'promo.cepat.kaya.top', 'x@jahat.ru'] });
    assert.equal(res.status, 201);
    assert.deepEqual(res.body.items.map((i: any) => i.pattern).sort(), ['@promo.cepat.kaya.top', '@spam-murah.biz', 'x@jahat.ru']);
    // conflicts, invalid, own domain
    assert.equal((await customer().post(S(t.ids.account, '/lists'), { kind: 'deny', pattern: 'pelanggan@gmail.com' })).status, 409);
    assert.equal((await customer().post(S(t.ids.account, '/lists'), { kind: 'deny', pattern: 'bukan email' })).status, 400);
    assert.equal((await customer().post(S(t.ids.account, '/lists'), { kind: 'deny', pattern: `@${domain}` })).status, 400);
    assert.equal((await customer().post(S(t.ids.account, '/lists'), { kind: 'block', pattern: 'a@b.co' })).status, 400);
    assert.equal((await customer().post(S(t.ids.account, '/lists'), { kind: 'allow' })).status, 400);
    // listing, filtering, search
    let list = await customer().get(S(t.ids.account, '/lists'));
    assert.equal(list.body.total, 4);
    list = await customer().get(S(t.ids.account, '/lists?kind=deny&search=spam-murah'));
    assert.equal(list.body.total, 1);
    list = await customer().get(S(t.ids.account, '/lists?perPage=2&page=2'));
    assert.equal(list.body.items.length, 2);
    // rendered into Rspamd
    const conf = (await read(SETTINGS))!;
    assert.match(conf, /from = \["pelanggan@gmail\.com"\];/);
    assert.match(conf, /_deny \{/);
    const overview = await customer().get(S(t.ids.account));
    assert.deepEqual(overview.body.lists, { allow: 1, deny: 3 });
    // remove
    const first = (await customer().get(S(t.ids.account, '/lists?kind=allow'))).body.items[0];
    assert.equal((await customer().delete(S(t.ids.account, `/lists/${first.id}`))).status, 200);
    assert.equal((await customer().delete(S(t.ids.account, `/lists/${first.id}`))).status, 404);
    assert.ok(!(await read(SETTINGS))!.includes('pelanggan@gmail.com'));
  });

  it('explains what happens to a sender (test endpoint)', async () => {
    const r = (sender: string, recipient?: string) => customer().post(S(t.ids.account, '/test'), { sender, recipient });
    assert.equal((await r('x@jahat.ru')).body.outcome, 'blocked');
    assert.equal((await r('siapa@spam-murah.biz')).body.outcome, 'blocked');
    assert.equal((await r('teman@kantor.id')).body.outcome, 'filtered');
    await customer().post(S(t.ids.account, '/lists'), { kind: 'allow', pattern: '@kantor.id' });
    const allowed = await r('teman@kantor.id');
    assert.equal(allowed.body.outcome, 'allowed');
    assert.ok(allowed.body.message.id.includes('daftar izin'));
    await customer().put(S(t.ids.account), { enabled: false });
    assert.equal((await r('teman@lain.id')).body.outcome, 'disabled');
    await customer().delete(S(t.ids.account));
    assert.equal((await r('???')).status, 400);
  });

  it('model: allow list beats deny list, effective settings inherit', () => {
    const entries = [{ kind: 'deny' as const, pattern: '@a.com' }, { kind: 'allow' as const, pattern: 'ok@a.com' }];
    assert.equal(spam.matchList(entries, 'ok@a.com')?.kind, 'allow');
    assert.equal(spam.matchList(entries, 'bad@a.com')?.kind, 'deny');
    assert.equal(spam.matchList(entries, 'x@b.com'), null);
    assert.equal(spam.normalizePattern('*@Contoh.ID'), '@contoh.id');
    assert.equal(spam.normalizePattern('bukan valid'), null);
  });
});

// =====================================================================================================
describe('deliverability', () => {
  const dkimPath = () => `/var/lib/rspamd/dkim`;

  it('lists a report per mail domain with the records to publish', async () => {
    const res = await customer().get(D(t.ids.account));
    assert.equal(res.status, 200);
    const r = res.body.items.find((x: any) => x.domain === domain);
    assert.ok(r);
    assert.equal(r.zone.local, true);
    assert.ok(r.records.some((x: any) => x.purpose === 'spf'));
    assert.ok(r.records.some((x: any) => x.purpose === 'dmarc' && x.host === `_dmarc.${domain}`));
    assert.equal((await customer().get(D(t.ids.account, `/${domainId}`))).status, 200);
  });

  it('enables DKIM: key file, signing config and a TXT record in the zone', async () => {
    await customer().delete(D(t.ids.account, `/${domainId}/dkim`)); // start clean (the domain may have been provisioned already)
    const res = await customer().post(D(t.ids.account, `/${domainId}/dkim`), { bits: 1024, selector: 'default' });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.key.selector, 'default');
    assert.equal(res.body.key.host, `default._domainkey.${domain}`);
    assert.match(res.body.key.value, /^v=DKIM1; k=rsa; p=[A-Za-z0-9+/=]+$/);
    assert.equal(res.body.published, true);
    assert.equal(res.body.report.dkim.status, 'ok');
    const pem = await read(`${dkimPath()}/${domain}.default.key`);
    assert.ok(pem?.includes('BEGIN PRIVATE KEY'));
    const conf = (await read('/etc/rspamd/local.d/dkim_signing.conf'))!;
    assert.ok(conf.includes(`"${domain}" {`));
    assert.ok(conf.includes(`${domain}.default.key`));
    const txt = dbm.all<any>("SELECT * FROM dns_records WHERE name = 'default._domainkey' AND type = 'TXT' AND zone_id = (SELECT id FROM dns_zones WHERE name = ?)", domain);
    assert.equal(txt.length, 1);
    assert.equal(txt[0].managed_by, 'mailops');
    assert.equal(JSON.stringify(res.body).includes('PRIVATE'), false, 'the private key is never returned');
  });

  it('refuses to enable DKIM twice and validates the key length', async () => {
    assert.equal((await customer().post(D(t.ids.account, `/${domainId}/dkim`), {})).status, 409);
    assert.equal((await customer().post(D(t.ids.account, `/${domainId}/dkim/rotate`), { bits: 777 })).status, 400);
    assert.equal((await customer().post(D(t.ids.account, `/${domainId}/dkim/rotate`), { selector: 'Bad Selector!' })).status, 400);
    assert.equal((await customer().post(D(t.ids.account, `/${domainId}/dkim/rotate`), { selector: 'default' })).status, 409);
  });

  it('rotates the key and keeps the old one for the grace period', async () => {
    const res = await customer().post(D(t.ids.account, `/${domainId}/dkim/rotate`), { bits: 1024 });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.notEqual(res.body.key.selector, 'default');
    assert.equal(res.body.previous.selector, 'default');
    assert.ok(res.body.previous.retire_after);
    const keys = dbm.all<any>('SELECT selector, status FROM mailops_dkim_keys WHERE domain = ? ORDER BY id', domain);
    assert.deepEqual(keys.map((k) => k.status), ['retired', 'active']);
    assert.ok(await read(`${dkimPath()}/${domain}.default.key`), 'old key file kept while its DNS record is still published');
    assert.equal(dbm.all<any>("SELECT 1 FROM dns_records WHERE type = 'TXT' AND name LIKE '%._domainkey' AND zone_id = (SELECT id FROM dns_zones WHERE name = ?)", domain).length >= 2, true);
    // after the grace period the retired key is purged (DNS + file)
    dbm.run("UPDATE mailops_dkim_keys SET retire_after = '2000-01-01 00:00:00' WHERE status = 'retired'");
    assert.equal(await deliv.purgeRetiredKeys(), 1);
    assert.equal(await read(`${dkimPath()}/${domain}.default.key`), null);
  });

  it('builds and publishes SPF', async () => {
    const res = await customer().put(D(t.ids.account, `/${domainId}/spf`), { includes: ['_spf.google.com'], ip4: ['203.0.113.7'], policy: 'fail' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.match(res.body.value, /^v=spf1 a mx /);
    assert.ok(res.body.value.includes('include:_spf.google.com'));
    assert.ok(res.body.value.includes('ip4:203.0.113.7'));
    assert.ok(res.body.value.endsWith('-all'));
    assert.equal(res.body.published, true);
    assert.equal(res.body.report.spf.status, 'ok');
    const spf = dbm.all<any>("SELECT content FROM dns_records WHERE type = 'TXT' AND content LIKE 'v=spf1%' AND zone_id = (SELECT id FROM dns_zones WHERE name = ?)", domain);
    assert.equal(spf.length, 1, 'exactly one SPF record');
    assert.ok(spf[0].content.includes('_spf.google.com'));
  });

  it('rejects invalid SPF input', async () => {
    const p = D(t.ids.account, `/${domainId}/spf`);
    assert.equal((await customer().put(p, { includes: ['not a domain'] })).status, 400);
    assert.equal((await customer().put(p, { ip4: ['999.1.1.1'] })).status, 400);
    assert.equal((await customer().put(p, { ip6: ['1.2.3.4'] })).status, 400);
    assert.equal((await customer().put(p, { policy: 'allow' })).status, 400);
    const many = Array.from({ length: 10 }, (_, i) => `i${i}.example.com`);
    const tooMany = await customer().put(p, { includes: many });
    assert.equal(tooMany.status, 400);
    assert.ok(tooMany.body.error.message.includes('10'));
  });

  it('builds and publishes DMARC', async () => {
    const p = D(t.ids.account, `/${domainId}/dmarc`);
    const res = await customer().put(p, { policy: 'quarantine', pct: 50, rua: [`dmarc@${domain}`], adkim: 's' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.value, `v=DMARC1; p=quarantine; pct=50; rua=mailto:dmarc@${domain}; adkim=s`);
    assert.equal(res.body.published, true);
    assert.equal((await customer().put(p, { policy: 'drop' })).status, 400);
    assert.equal((await customer().put(p, { pct: 0 })).status, 400);
    assert.equal((await customer().put(p, { rua: ['bukan-email'] })).status, 400);
  });

  it('repair fixes missing records and is idempotent', async () => {
    const z = dbm.get<any>('SELECT id FROM dns_zones WHERE name = ?', domain)!;
    dbm.run("DELETE FROM dns_records WHERE zone_id = ? AND type = 'TXT' AND (content LIKE 'v=spf1%' OR content LIKE 'v=DMARC1%' OR content LIKE 'v=DKIM1%')", z.id);
    const broken = await customer().get(D(t.ids.account, `/${domainId}`));
    assert.notEqual(broken.body.overall, 'ok');
    const res = await customer().post(D(t.ids.account, `/${domainId}/repair`));
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.fixed.map((f: any) => f.item).sort(), ['dkim', 'dmarc', 'spf']);
    assert.equal(res.body.report.overall, 'ok');
    const again = await customer().post(D(t.ids.account, `/${domainId}/repair`));
    assert.deepEqual(again.body.fixed, []);
  });

  it('disables DKIM completely', async () => {
    const res = await customer().delete(D(t.ids.account, `/${domainId}/dkim`));
    assert.equal(res.status, 200);
    assert.ok(res.body.removed >= 1);
    assert.equal(dbm.all<any>('SELECT 1 FROM mailops_dkim_keys WHERE domain = ?', domain).length, 0);
    assert.ok(!(await read('/etc/rspamd/local.d/dkim_signing.conf'))!.includes(`"${domain}" {`));
  });

  it('SPF analysis and check helpers', () => {
    assert.equal(deliv.checkSpf(null).status, 'external');
    assert.equal(deliv.checkSpf([]).status, 'missing');
    assert.equal(deliv.checkSpf(['v=spf1 a mx -all', 'v=spf1 mx -all']).status, 'error');
    assert.equal(deliv.checkSpf(['v=spf1 +all']).status === 'ok', false);
    assert.equal(deliv.checkDmarc([]).status, 'missing');
    assert.equal(deliv.parseTags('v=DMARC1; p=reject; pct=100').p, 'reject');
  });

  it('domains of another account answer 404', async () => {
    assert.equal((await customer().get(D(t.ids.account, `/${betaDomainId}`))).status, 404);
    assert.equal((await customer().put(D(t.ids.account, `/${betaDomainId}/spf`), {})).status, 404);
    assert.equal((await customer().post(D(t.ids.account, `/${betaDomainId}/dkim`), {})).status, 404);
    assert.equal((await customer().get(D(t.ids.account, '/999999'))).status, 404);
  });

  it('a domain created later is provisioned by the domain.created hook', async () => {
    const info = dbm.get<any>("SELECT * FROM domains WHERE account_id = ? AND type = 'primary'", t.ids.accountGamma)!;
    const account = dbm.get<any>('SELECT * FROM accounts WHERE id = ?', t.ids.accountGamma)!;
    await disableGamma();
    await events.emit('domain.created', { domain: info, account });
    assert.equal(dbm.all<any>("SELECT 1 FROM mailops_dkim_keys WHERE domain = ? AND status = 'active'", gammaDomain).length, 1);
    assert.ok((await read('/etc/rspamd/local.d/dkim_signing.conf'))!.includes(`"${gammaDomain}"`));
    // deleting the domain removes the keys and the key files again
    await events.emit('domain.deleting', { domain: info, account });
    assert.equal(dbm.all<any>('SELECT 1 FROM mailops_dkim_keys WHERE domain = ?', gammaDomain).length, 0);
  });
});

async function disableGamma() {
  await deliv.disableDkim(gammaDomain);
}

// =====================================================================================================
describe('track delivery', () => {
  const U = `info@${'__D__'}`;
  it('parses real Postfix lines into delivery rows', async () => {
    const me = `info@${domain}`;
    const q1 = 'AAAA111111';
    const q2 = 'BBBB222222';
    const q3 = 'CCCC333333';
    const q4 = 'DDDD444444';
    const r = await logLines([
      line(60, 'cleanup', `${q1}: message-id=<abc123@${domain}>`),
      line(60, 'qmgr', `${q1}: from=<${me}>, size=2048, nrcpt=1 (queue active)`),
      line(59, 'smtp', `${q1}: to=<budi@gmail.com>, relay=gmail-smtp-in.l.google.com[142.250.4.27]:25, delay=1.2, delays=0.1/0.01/0.5/0.59, dsn=2.0.0, status=sent (250 2.0.0 OK 1733558400 abc - gsmtp)`),
      line(50, 'qmgr', `${q2}: from=<${me}>, size=4096, nrcpt=1 (queue active)`),
      line(50, 'smtp', `${q2}: to=<redaksi@kompas.com>, relay=mx.kompas.com[103.119.54.5]:25, delay=2, delays=0.1/0/1/0.9, dsn=4.7.1, status=deferred (host mx.kompas.com[103.119.54.5] said: 451 4.7.1 Greylisted, please try again later (in reply to RCPT TO command))`),
      line(40, 'qmgr', `${q3}: from=<${me}>, size=1000, nrcpt=1 (queue active)`),
      line(40, 'smtp', `${q3}: to=<tidak.ada@gmail.com>, relay=gmail-smtp-in.l.google.com[142.250.4.27]:25, delay=1, delays=0.1/0/0.5/0.4, dsn=5.1.1, status=bounced (host gmail-smtp-in.l.google.com[142.250.4.27] said: 550-5.1.1 The email account that you tried to reach does not exist. (in reply to RCPT TO command))`),
      line(30, 'qmgr', `${q4}: from=<pelanggan@gmail.com>, size=7000, nrcpt=1 (queue active)`),
      line(30, 'lmtp', `${q4}: to=<${me}>, relay=server1[private/dovecot-lmtp], delay=0.1, delays=0.05/0/0/0.05, dsn=2.0.0, status=sent (250 2.0.0 <${me}> xyz Saved)`),
      line(20, 'smtpd', `NOQUEUE: reject: RCPT from unknown[45.1.2.3]: 550 5.1.1 <ghost@${domain}>: Recipient address rejected: User unknown in virtual mailbox table; from=<spam@jahat.ru> to=<ghost@${domain}> proto=ESMTP helo=<mail.jahat.ru>`),
      'garbage line without structure',
    ]);
    assert.ok(r.parsed >= 9);
    const rows = dbm.all<any>('SELECT * FROM mailops_deliveries ORDER BY logged_at');
    assert.equal(rows.length, 5);
    const sent = rows.find((x) => x.queue_id === q1);
    assert.equal(sent.status, 'sent');
    assert.equal(sent.direction, 'outbound');
    assert.equal(sent.sender, me);
    assert.equal(sent.relay, 'gmail-smtp-in.l.google.com');
    assert.equal(sent.size, 2048);
    assert.equal(sent.message_id, `abc123@${domain}`);
    assert.equal(sent.sender_account_id, t.ids.account);
    assert.equal(rows.find((x) => x.queue_id === q4).direction, 'inbound');
    assert.equal(rows.find((x) => x.queue_id === q4).recipient_account_id, t.ids.account);
    assert.equal(rows.find((x) => x.status === 'rejected').direction, 'inbound');
    // reading again does not duplicate anything
    assert.equal((await deliveries.refreshDeliveries()).lines, 0);
    void U;
  });

  it('updates a deferred delivery when the retry succeeds', async () => {
    await logLines([line(10, 'smtp', `BBBB222222: to=<redaksi@kompas.com>, relay=mx.kompas.com[103.119.54.5]:25, delay=620, delays=0.1/0/1/619, dsn=2.0.0, status=sent (250 2.0.0 OK)`)]);
    const row = dbm.get<any>("SELECT * FROM mailops_deliveries WHERE queue_id = 'BBBB222222'")!;
    assert.equal(row.status, 'sent');
    assert.equal(row.attempts, 2);
    // a late "deferred" line never downgrades a sent message
    await logLines([line(5, 'smtp', `BBBB222222: to=<redaksi@kompas.com>, relay=mx.kompas.com[1.1.1.1]:25, delay=1, delays=0/0/0/1, dsn=4.0.0, status=deferred (again)`)]);
    assert.equal(dbm.get<any>("SELECT status FROM mailops_deliveries WHERE queue_id = 'BBBB222222'")!.status, 'sent');
  });

  it('understands the classic syslog timestamp and orig_to / expired lines', () => {
    const p = deliveries.parseLine(`${new Date().toLocaleString('en-US', { month: 'short' })} ${String(new Date().getDate()).padStart(2, ' ')} 10:00:00 srv postfix/smtp[1]: ZZZZ999999: to=<a@b.com>, orig_to=<alias@${domain}>, relay=b.com[1.2.3.4]:25, delay=1, delays=1/0/0/0, dsn=2.0.0, status=sent (ok)`);
    assert.equal(p?.kind, 'delivery');
    assert.equal((p as any).origTo, `alias@${domain}`);
    const e = deliveries.parseLine(line(1, 'qmgr', 'ZZZZ999999: from=<a@b.com>, status=expired, returned to sender'));
    assert.equal(e?.kind, 'expired');
    assert.equal(deliveries.parseLine('Jan  1 00:00:00 srv sshd[1]: Accepted'), null);
  });

  it('lists deliveries for the account with filters, summary and pagination', async () => {
    let res = await customer().get(T(t.ids.account));
    assert.equal(res.status, 200);
    assert.equal(res.body.total, 5);
    assert.deepEqual(res.body.summary, { sent: 3, deferred: 0, bounced: 1, rejected: 1, expired: 0 });
    assert.ok(res.body.items[0].time >= res.body.items[1].time, 'newest first');
    res = await customer().get(T(t.ids.account, '?status=bounced'));
    assert.equal(res.body.total, 1);
    assert.equal(res.body.items[0].to, 'tidak.ada@gmail.com');
    assert.equal(res.body.items[0].dsn, '5.1.1');
    assert.ok(res.body.items[0].hint.id.includes('tidak ditemukan'));
    assert.equal((await customer().get(T(t.ids.account, '?status=bounced,rejected'))).body.total, 2);
    assert.equal((await customer().get(T(t.ids.account, '?direction=inbound'))).body.total, 2);
    assert.equal((await customer().get(T(t.ids.account, '?search=kompas'))).body.total, 1);
    assert.equal((await customer().get(T(t.ids.account, `?domain=${domain}`))).body.total, 5);
    assert.equal((await customer().get(T(t.ids.account, '?domain=lain.id'))).body.total, 0);
    const today = new Date().toISOString().slice(0, 10);
    assert.equal((await customer().get(T(t.ids.account, `?from=${today}&to=${today}`))).body.total >= 0, true);
    assert.equal((await customer().get(T(t.ids.account, '?from=2001-01-01&to=2001-01-02'))).body.total, 0);
    res = await customer().get(T(t.ids.account, '?perPage=2&page=3'));
    assert.equal(res.body.items.length, 1);
    assert.equal(res.body.pages, 3);
    assert.equal((await customer().get(T(t.ids.account, '?status=nonsense'))).status, 400);
    assert.equal((await customer().get(T(t.ids.account, '?from=kemarin'))).status, 400);
  });

  it('shows one delivery with related recipients and hides foreign data', async () => {
    const row = (await customer().get(T(t.ids.account, '?status=rejected'))).body.items[0];
    const one = await customer().get(T(t.ids.account, `/${row.id}`));
    assert.equal(one.status, 200);
    assert.equal(one.body.status, 'rejected');
    assert.ok(Array.isArray(one.body.related));
    // another customer sees nothing of it
    assert.equal((await t.as('customer2').get(T(t.ids.accountBeta))).body.total, 0);
    assert.equal((await t.as('customer2').get(T(t.ids.accountBeta, `/${row.id}`))).status, 404);
    assert.equal((await customer().get(T(t.ids.account, '/999999'))).status, 404);
  });

  it('survives log rotation and reads the rotated remainder', async () => {
    const before = dbm.get<any>('SELECT COUNT(*) n FROM mailops_deliveries')!.n;
    await sysm.sys.writeFile(common.MAIL_LOG, `${line(2, 'smtp', `NEWR000001: to=<baru@gmail.com>, relay=g.com[1.1.1.1]:25, delay=1, delays=1/0/0/0, dsn=2.0.0, status=sent (ok)`)}\n`);
    const r = await deliveries.refreshDeliveries();
    assert.equal(r.rotated, true);
    assert.equal(dbm.get<any>('SELECT COUNT(*) n FROM mailops_deliveries')!.n, before + 1);
  });

  it('prunes old deliveries by retention', () => {
    dbm.run("UPDATE mailops_deliveries SET logged_at = '2020-01-01 00:00:00' WHERE queue_id = 'NEWR000001'");
    assert.equal(deliveries.pruneDeliveries(), 1);
  });

  it('explains common failure reasons', () => {
    const ex = (dsn: string, reason: string, status = 'bounced') => {
      const msg = deliveries.explainReason(dsn, reason, status);
      return typeof msg === 'string' ? msg : (msg?.id ?? '');
    };
    assert.ok(ex('4.7.1', 'Greylisted').includes('greylisting'));
    assert.ok(ex('5.7.1', 'blocked using zen.spamhaus.org').includes('RBL'));
    assert.ok(ex('4.2.2', 'Mailbox full').includes('penuh'));
    assert.ok(ex('4.4.1', 'connect to x: Connection timed out', 'deferred').includes('tidak dapat dihubungi'));
    assert.equal(deliveries.explainReason('2.0.0', 'OK', 'sent'), null);
  });
});

// =====================================================================================================
describe('mail queue (admin)', () => {
  const seedQ = (id: string, name = 'deferred', rcpt = 'a@gmail.com', ageH = 2) =>
    dbm.run('INSERT INTO mailops_sim_queue (queue_id, queue_name, arrival_time, size, sender, recipients, body) VALUES (?, ?, ?, ?, ?, ?, ?)', id, name, Math.floor(Date.now() / 1000) - ageH * 3600, 5000, `info@${domain}`, JSON.stringify([{ address: rcpt, delay_reason: 'connect timed out' }]), `Subject: Halo\nFrom: info@${domain}\nTo: ${rcpt}\n\nIsi pesan rahasia.\n`);
  const A = '/api/admin/mail/queue';

  it('lists, filters and paginates the queue', async () => {
    seedQ('Q1AAAA0001');
    seedQ('Q1AAAA0002', 'deferred', 'b@yahoo.co.id', 5);
    seedQ('Q1AAAA0003', 'hold', 'c@gmail.com', 9);
    const res = await t.as('superAdmin').get(A);
    assert.equal(res.status, 200);
    assert.equal(res.body.total, 3);
    assert.equal(res.body.counts.deferred, 2);
    assert.equal(res.body.counts.hold, 1);
    assert.equal(res.body.items[0].queue_id, 'Q1AAAA0001', 'newest first');
    assert.equal(res.body.items[0].reason, 'connect timed out');
    assert.equal((await t.as('superAdmin').get(`${A}?queue=hold`)).body.total, 1);
    assert.equal((await t.as('superAdmin').get(`${A}?search=yahoo`)).body.total, 1);
    assert.equal((await t.as('superAdmin').get(`${A}?domain=${domain}`)).body.total, 3);
    assert.equal((await t.as('superAdmin').get(`${A}?perPage=2`)).body.pages, 2);
    assert.equal((await t.as('superAdmin').get(`${A}?queue=bogus`)).status, 400);
  });

  it('views a message (headers + body) and audits it', async () => {
    const res = await t.as('superAdmin').get(`${A}/Q1AAAA0001`);
    assert.equal(res.status, 200);
    assert.ok(res.body.headers.some((h: any) => h.name === 'Subject' && h.value === 'Halo'));
    assert.ok(res.body.body.includes('Isi pesan'));
    assert.ok(cmds('postcat').some((c) => c.args.includes('Q1AAAA0001')));
    assert.ok(dbm.get<any>("SELECT 1 FROM audit_log WHERE action = 'mailops.queue.view'"));
    assert.equal((await t.as('superAdmin').get(`${A}/NOTEXIST99`)).status, 404);
    assert.equal((await t.as('superAdmin').get(`${A}/bad..id`)).status, 400);
  });

  it('holds, releases and deletes messages with postsuper', async () => {
    let res = await t.as('superAdmin').post(`${A}/actions`, { action: 'hold', ids: ['Q1AAAA0001', 'NOTEXIST99'] });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.done, ['Q1AAAA0001']);
    assert.equal(res.body.failed[0].queue_id, 'NOTEXIST99');
    assert.equal(dbm.get<any>("SELECT queue_name FROM mailops_sim_queue WHERE queue_id = 'Q1AAAA0001'")!.queue_name, 'hold');
    const hold = cmds('postsuper').find((c) => c.args.includes('-h'));
    assert.ok(hold);
    res = await t.as('superAdmin').post(`${A}/actions`, { action: 'release', ids: ['Q1AAAA0001'] });
    assert.deepEqual(res.body.done, ['Q1AAAA0001']);
    assert.equal(dbm.get<any>("SELECT queue_name FROM mailops_sim_queue WHERE queue_id = 'Q1AAAA0001'")!.queue_name, 'deferred');
    res = await t.as('superAdmin').post(`${A}/actions`, { action: 'delete', ids: ['Q1AAAA0003'] });
    assert.deepEqual(res.body.done, ['Q1AAAA0003']);
    assert.equal(dbm.get<any>("SELECT COUNT(*) n FROM mailops_sim_queue WHERE queue_id = 'Q1AAAA0003'")!.n, 0);
    assert.ok(cmds('postsuper').some((c) => c.args.includes('-d')));
  });

  it('validates queue ids and actions', async () => {
    const post = (b: unknown) => t.as('superAdmin').post(`${A}/actions`, b);
    assert.equal((await post({ action: 'delete', ids: ['-f; rm -rf /'] })).status, 400);
    assert.equal((await post({ action: 'delete', ids: [] })).status, 400);
    assert.equal((await post({ action: 'explode', ids: ['Q1AAAA0001'] })).status, 400);
    assert.equal((await post({ action: 'delete' })).status, 400);
    assert.throws(() => queue.assertQueueIds(['abc']), /queue ID/);
  });

  it('acts on everything matching a filter', async () => {
    seedQ('Q1AAAA0004', 'deferred', 'target@spamtarget.com');
    seedQ('Q1AAAA0005', 'deferred', 'target2@spamtarget.com');
    const res = await t.as('superAdmin').post(`${A}/actions`, { action: 'delete', matching: { search: 'spamtarget.com' } });
    assert.equal(res.body.matched, 2);
    assert.equal(res.body.done.length, 2);
    assert.equal((await t.as('superAdmin').post(`${A}/actions`, { action: 'delete', matching: { search: 'tidak-ada-sama-sekali' } })).body.matched, 0);
  });

  it('flush delivers some messages and writes the delivery to the log', async () => {
    for (const id of ['F1AAAA000A', 'F1AAAA000B', 'F1AAAA000C', 'F1AAAA000D']) seedQ(id, 'deferred', `x@${id.toLowerCase()}.com`);
    const res = await t.as('superAdmin').post(`${A}/flush`, {});
    assert.equal(res.status, 200);
    assert.ok(res.body.delivered >= 1);
    assert.ok(cmds('postqueue').some((c) => c.args.includes('-f')));
    assert.ok(dbm.get<any>("SELECT 1 FROM mailops_deliveries WHERE queue_id LIKE 'F1AAAA000%' AND status = 'sent'"));
  });

  it('deliver-now works per message and purge needs confirmation', async () => {
    seedQ('G1AAAA000A', 'deferred', 'p@one.com');
    const res = await t.as('superAdmin').post(`${A}/actions`, { action: 'deliver', ids: ['G1AAAA000A'] });
    assert.equal(res.status, 200);
    assert.ok(cmds('postqueue').some((c) => c.args.includes('-i') && c.args.includes('G1AAAA000A')));
    seedQ('H1AAAA000A', 'deferred', 'p@two.com');
    assert.equal((await t.as('superAdmin').post(`${A}/purge`, { queue: 'deferred' })).status, 400);
    const purge = await t.as('superAdmin').post(`${A}/purge`, { queue: 'all', confirm: true });
    assert.equal(purge.status, 200);
    assert.ok(purge.body.removed >= 1);
    assert.equal((await t.as('superAdmin').get(A)).body.total, 0);
    assert.ok(cmds('postsuper').some((c) => c.args.includes('ALL')));
  });

  it('expires old simulated messages and logs them as expired', async () => {
    seedQ('E1AAAA000A', 'deferred', 'old@gmail.com', 24 * 9);
    await logLines([line(500, 'smtp', `E1AAAA000A: to=<old@gmail.com>, relay=g.com[1.1.1.1]:25, delay=1, delays=1/0/0/0, dsn=4.4.1, status=deferred (timeout)`)]);
    assert.equal(await queue.expireSimQueue(), 1);
    assert.equal(dbm.get<any>("SELECT status FROM mailops_deliveries WHERE queue_id = 'E1AAAA000A'")!.status, 'expired');
  });

  it('parses postqueue -j / postcat output', () => {
    const m = queue.parsePostcat('*** ENVELOPE RECORDS deferred/A/ABC ***\nmessage_size:           1234             1               1               0            1234\nsender: a@b.c\n*** MESSAGE CONTENTS deferred/A/ABC ***\nSubject: Tes\n lanjut\nFrom: a@b.c\n\nBody here\n*** HEADER EXTRACTED deferred/A/ABC ***\n', 'ABC123');
    assert.equal(m.size, 1234);
    assert.equal(m.headers[0].value, 'Tes lanjut');
    assert.equal(m.body.trim(), 'Body here');
  });
});

// =====================================================================================================
describe('mail server settings (admin)', () => {
  const A = '/api/admin/mail/settings';
  const su = () => t.as('superAdmin');

  it('returns defaults and never any secret', async () => {
    const res = await su().get(A);
    assert.equal(res.status, 200);
    assert.equal(res.body.settings.max_message_size_mb, 50);
    assert.equal(res.body.settings.relay.has_password, false);
    assert.equal('password' in res.body.settings.relay, false);
    assert.ok(res.body.settings.rbls.length >= 2);
  });

  it('applies message size, queue lifetime, scores, RBLs and greylisting', async () => {
    const res = await su().put(A, { max_message_size_mb: 25, queue_lifetime_days: 3, reject_score: 12, add_header_score: 5, greylisting: true, greylist_score: 3, rbls: [{ name: 'spamhaus_zen', host: 'zen.spamhaus.org', enabled: true, weight: 5 }, { name: 'uceprotect', host: 'dnsbl-1.uceprotect.net', enabled: false, weight: 1 }] });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.settings.max_message_size_mb, 25);
    const postconf = cmds('postconf').filter((c) => c.args.includes('-e'));
    const text = postconf.map((c) => c.args).join(' ');
    assert.ok(text.includes('message_size_limit=26214400'));
    assert.ok(text.includes('maximal_queue_lifetime=3d'));
    assert.ok(cmds('postfix').some((c) => c.args.includes('check')));
    const cf = (await read('/etc/postfix/krevia/mailops.cf'))!;
    assert.ok(cf.includes('message_size_limit = 26214400'));
    const actions = (await read('/etc/rspamd/local.d/actions.conf'))!;
    assert.ok(actions.includes('reject = 12;') && actions.includes('add_header = 5;') && actions.includes('greylist = 3;'));
    assert.ok((await read('/etc/rspamd/local.d/greylist.conf'))!.includes('enabled = true;'));
    const rbl = (await read('/etc/rspamd/local.d/rbl.conf'))!;
    assert.ok(rbl.includes('zen.spamhaus.org') && rbl.includes('dnsbl-1.uceprotect.net'));
    assert.ok((await read('/etc/rspamd/local.d/groups.conf'))!.includes('weight = 5.0;'));
    assert.ok(!(await read('/etc/rspamd/local.d/groups.conf'))!.includes('uceprotect'), 'disabled RBLs get no score');
  });

  it('rejects inconsistent or invalid settings', async () => {
    assert.equal((await su().put(A, { max_message_size_mb: 0 })).status, 400);
    assert.equal((await su().put(A, { max_message_size_mb: 9999 })).status, 400);
    assert.equal((await su().put(A, { add_header_score: 10, reject_score: 8 })).status, 400);
    assert.equal((await su().put(A, { greylist_score: 20 })).status, 400);
    assert.equal((await su().put(A, { rbls: [{ name: 'a', host: 'x.org', enabled: true, weight: 1 }] })).status, 400);
    assert.equal((await su().put(A, { rbls: [{ name: 'dup_one', host: 'x.org', enabled: true, weight: 1 }, { name: 'dup_one', host: 'y.org', enabled: true, weight: 1 }] })).status, 400);
    assert.equal((await su().put(A, { rbls: [{ name: 'okname', host: 'bad host!', enabled: true, weight: 1 }] })).status, 400);
    assert.equal((await su().put(A, { relay: { enabled: true, host: '', port: 587 } })).status, 400);
    assert.equal((await su().put(A, { relay: { port: 70000 } })).status, 400);
    assert.equal((await su().put(A, { relay: { username: 'a b' } })).status, 400);
    assert.equal((await su().put(A, { dkim_bits: 512 })).status, 400);
    assert.equal(common.mailopsSettings().max_message_size_mb, 25, 'invalid requests change nothing');
  });

  it('configures a smarthost relay with a stored credential and removes it again', async () => {
    const res = await su().put(A, { relay: { enabled: true, host: 'smtp.relay-contoh.id', port: 587, username: 'kirim', password: 'RahasiaSMTP-123', tls: 'encrypt' } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.settings.relay.has_password, true);
    assert.equal(JSON.stringify(res.body).includes('RahasiaSMTP'), false);
    const sasl = (await read('/etc/postfix/krevia/sasl_passwd'))!;
    assert.ok(sasl.includes('[smtp.relay-contoh.id]:587 kirim:RahasiaSMTP-123'));
    const text = cmds('postconf').map((c) => c.args).join(' ');
    assert.ok(text.includes('relayhost=[smtp.relay-contoh.id]:587'));
    assert.ok(text.includes('smtp_sasl_auth_enable=yes'));
    assert.ok(cmds('postmap').some((c) => c.args.includes('sasl_passwd')));
    // the secret never lands in the command log
    assert.equal(dbm.all<any>('SELECT args FROM system_commands').some((c) => String(c.args).includes('RahasiaSMTP')), false);
    // changing only the port keeps the password
    await su().put(A, { relay: { port: 465 } });
    assert.ok((await read('/etc/postfix/krevia/sasl_passwd'))!.includes(':465 kirim:RahasiaSMTP-123'));
    // disabling the relay deletes the credentials
    const off = await su().put(A, { relay: { enabled: false } });
    assert.equal(off.status, 200);
    assert.equal(await read('/etc/postfix/krevia/sasl_passwd'), null);
    assert.equal(off.body.settings.relay.has_password, false);
    assert.ok(cmds('postconf').map((c) => c.args).join(' ').includes('relayhost='));
  });

  it('only the super admin may touch the settings', async () => {
    assert.equal((await t.as('customer').get(A)).status, 403);
    assert.equal((await t.as('customer').put(A, { max_message_size_mb: 10 })).status, 403);
    assert.equal((await t.as('admin').get(A)).status, 403);
    assert.equal((await t.as('admin').put(A, { max_message_size_mb: 10 })).status, 403);
    assert.equal((await t.anonymous.get(A)).status, 401);
  });

  it('force-apply rewrites everything and reports changed files', async () => {
    const res = await su().post('/api/admin/mail/apply', { force: true });
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.ok(Array.isArray(res.body.changed));
    assert.equal((await t.as('admin').post('/api/admin/mail/apply', {})).status, 403);
  });

  it('writeTransaction restores files when validation fails', async () => {
    const path = '/etc/rspamd/local.d/zz-test.conf';
    await sysm.sys.writeFile(path, 'oud;\n', { mkdir: true });
    await assert.rejects(
      common.writeTransaction('Uji', [{ path, content: 'baru;\n' }], { validate: async () => { throw new Error('syntax error line 1'); } }),
      (e: any) => e.status === 500 && /rolled back/.test(e.message) && /dikembalikan/.test(e.msg.id),
    );
    assert.equal(await read(path), 'oud;\n');
    const fresh = '/etc/rspamd/local.d/zz-new.conf';
    await assert.rejects(common.writeTransaction('Uji', [{ path: fresh, content: 'x;\n' }], { validate: async () => { throw new Error('nope'); } }));
    assert.equal(await read(fresh), null, 'a file that did not exist before is removed again');
    assert.deepEqual(await common.writeTransaction('Uji', [{ path, content: 'oud;\n' }]), [], 'unchanged content is not rewritten');
  });
});

// =====================================================================================================
describe('outbound limits (admin)', () => {
  const A = '/api/admin/mail/limits';
  const su = () => t.as('superAdmin');

  it('renders default, package and override rates into the ratelimit config', async () => {
    const res = await su().put(A, { scope: 'domain', target: domain.toUpperCase(), per_hour: 2500, note: 'Kampanye' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.target, domain);
    const conf = (await read('/etc/rspamd/local.d/ratelimit.conf'))!;
    assert.ok(conf.includes('kp_mailbox_default'));
    assert.ok(conf.includes('"2500 / 1h"'));
    assert.ok(conf.includes(domain));
    assert.ok(conf.includes('kp_domain_default'));
    const list = await su().get(A);
    assert.equal(list.body.overrides.length, 1);
    assert.ok(list.body.package_limits.length >= 1);
    assert.equal(list.body.defaults.per_mailbox_per_hour, 300);
  });

  it('supports mailbox overrides and unlimited (0)', async () => {
    const address = `sales@${domain}`;
    const r = await su().put(A, { scope: 'mailbox', target: address, per_hour: 50 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok((await read('/etc/rspamd/local.d/ratelimit.conf'))!.includes(`'${address}'`));
    const upd = await su().put(A, { scope: 'mailbox', target: address, per_hour: 0 });
    assert.equal(upd.body.per_hour, 0);
    assert.equal((await su().get(A)).body.overrides.length, 2, 'upsert, not duplicate');
  });

  it('validates targets and numbers', async () => {
    assert.equal((await su().put(A, { scope: 'mailbox', target: 'hantu@' + domain, per_hour: 5 })).status, 404);
    assert.equal((await su().put(A, { scope: 'domain', target: 'tidak-ada.id', per_hour: 5 })).status, 404);
    assert.equal((await su().put(A, { scope: 'mailbox', target: 'bukan-email', per_hour: 5 })).status, 400);
    assert.equal((await su().put(A, { scope: 'domain', target: domain, per_hour: -1 })).status, 400);
    assert.equal((await su().put(A, { scope: 'team', target: domain, per_hour: 1 })).status, 400);
  });

  it('removes overrides and changes the default limits through settings', async () => {
    const list = (await su().get(A)).body.overrides;
    for (const o of list) assert.equal((await su().delete(`${A}/${o.id}`)).status, 200);
    assert.equal((await su().delete(`${A}/${list[0].id}`)).status, 404);
    assert.ok(!(await read('/etc/rspamd/local.d/ratelimit.conf'))!.includes('2500'));
    await su().put('/api/admin/mail/settings', { outbound: { per_mailbox_per_hour: 0, per_domain_per_hour: 0, use_package_limits: false } });
    assert.ok((await read('/etc/rspamd/local.d/ratelimit.conf'))!.includes('tidak ada batas'));
    await su().put('/api/admin/mail/settings', { outbound: { per_mailbox_per_hour: 300, per_domain_per_hour: 1000, use_package_limits: true } });
  });

  it('is super admin only', async () => {
    assert.equal((await t.as('admin').get(A)).status, 403);
    assert.equal((await t.as('customer').put(A, { scope: 'domain', target: domain, per_hour: 1 })).status, 403);
  });
});

// =====================================================================================================
describe('rspamd, logs and overview (admin)', () => {
  const su = () => t.as('superAdmin');

  it('reports Rspamd status and statistics', async () => {
    const res = await su().get('/api/admin/mail/rspamd');
    assert.equal(res.status, 200);
    assert.equal(res.body.running, true);
    assert.match(res.body.version, /Rspamd/);
    assert.match(res.body.web_url, /^https:\/\/.+\/rspamd\/$/);
    assert.equal(typeof res.body.stats.scanned, 'number');
  });

  it('sets the web UI password without leaking it', async () => {
    assert.equal((await su().post('/api/admin/mail/rspamd/password', { password: 'pendek' })).status, 400);
    assert.equal((await su().post('/api/admin/mail/rspamd/password', { password: 'ada"kutip-di-sini' })).status, 400);
    const res = await su().post('/api/admin/mail/rspamd/password', { password: 'KataSandiPanjang-2026' });
    assert.equal(res.status, 200);
    const file = (await read('/etc/rspamd/local.d/worker-controller.inc'))!;
    assert.ok(file.includes('password = "$2$'));
    assert.ok(!file.includes('KataSandiPanjang'));
    assert.equal(dbm.all<any>('SELECT args FROM system_commands WHERE command = ?', 'rspamadm').some((c) => String(c.args).includes('KataSandiPanjang')), false);
    assert.equal((await su().get('/api/admin/mail/rspamd')).body.controller_password_set, true);
  });

  it('views and filters the mail log', async () => {
    await deliveries.appendLogLines([line(1, 'smtpd', 'warning: hostname evil.example does not resolve to address 1.2.3.4'), line(1, 'smtp', 'TESTLOG001: to=<z@z.com>, relay=z[1.1.1.1]:25, delay=1, delays=1/0/0/0, dsn=2.0.0, status=sent (ok)')]);
    const all = await su().get('/api/admin/mail/log?lines=50');
    assert.equal(all.status, 200);
    assert.ok(all.body.lines.length >= 2);
    const probs = await su().get('/api/admin/mail/log?level=problems');
    assert.ok(probs.body.lines.every((l: string) => /warning|error|reject|bounced|deferred|expired|fatal|panic/i.test(l)));
    assert.equal((await su().get('/api/admin/mail/log?search=TESTLOG001')).body.lines.length, 1);
    assert.equal((await su().get('/api/admin/mail/log?lines=10')).body.lines.length <= 10, true);
    assert.equal((await su().get('/api/admin/mail/log?lines=99999')).status, 400);
    assert.equal((await su().get('/api/admin/mail/log?program=a;b')).status, 400);
    assert.equal((await t.as('admin').get('/api/admin/mail/log')).status, 403);
  });

  it('gives an overview with health checks, queue and delivery counters', async () => {
    const res = await su().get('/api/admin/mail/overview');
    assert.equal(res.status, 200);
    assert.equal(res.body.mode, 'sim');
    assert.ok(res.body.checks.length >= 6);
    assert.ok(res.body.checks.every((c: any) => c.ok === true));
    assert.equal(typeof res.body.queue.total, 'number');
    assert.ok(res.body.deliveries_24h.sent >= 1);
    assert.equal(typeof res.body.dkim.domains, 'number');
    assert.equal((await t.as('customer').get('/api/admin/mail/overview')).status, 403);
  });
});

// =====================================================================================================
describe('staff views and authorization', () => {
  it('a customer cannot reach a foreign account (404) on every endpoint family', async () => {
    const b = t.ids.accountBeta;
    for (const url of [S(b), S(b, '/lists'), D(b), T(b)]) assert.equal((await customer().get(url)).status, 404, url);
    assert.equal((await customer().put(S(b), { threshold: 5 })).status, 404);
    assert.equal((await customer().post(S(b, '/lists'), { kind: 'allow', pattern: 'a@b.co' })).status, 404);
    assert.equal((await customer().post(S(b, '/test'), { sender: 'a@b.co' })).status, 404);
    assert.equal((await customer().post(D(b, `/${betaDomainId}/repair`))).status, 404);
  });

  it('the owner and the reseller can use their account; foreign resellers cannot', async () => {
    assert.equal((await t.as('customer2').get(S(t.ids.accountBeta))).status, 200);
    assert.equal((await t.as('admin').get(S(t.ids.accountBeta))).status, 200);
    assert.equal((await t.as('admin').get(D(t.ids.accountBeta))).status, 200);
    assert.equal((await t.as('admin').get(S(t.ids.account))).status, 404, 'kreviademo has no reseller');
    assert.equal((await t.as('admin2').get(S(t.ids.accountBeta))).status, 404);
    assert.equal((await t.as('superAdmin').get(S(t.ids.account))).status, 200);
    assert.equal((await t.anonymous.get(S(t.ids.account))).status, 401);
  });

  it('package features can disable spam filter / deliverability / tracking', async () => {
    const pkg = dbm.get<any>('SELECT package_id FROM accounts WHERE id = ?', t.ids.accountGamma)!.package_id;
    const old = dbm.get<any>('SELECT disabled_features FROM packages WHERE id = ?', pkg)!.disabled_features;
    dbm.run('UPDATE packages SET disabled_features = ? WHERE id = ?', JSON.stringify(['spam_filter', 'email_deliverability', 'track_delivery']), pkg);
    try {
      assert.equal((await customer().get(S(t.ids.accountGamma))).status, 403);
      assert.equal((await customer().get(D(t.ids.accountGamma))).status, 403);
      assert.equal((await customer().get(T(t.ids.accountGamma))).status, 403);
      assert.equal((await t.as('superAdmin').get(S(t.ids.accountGamma))).status, 200, 'staff bypass');
    } finally {
      dbm.run('UPDATE packages SET disabled_features = ? WHERE id = ?', old, pkg);
    }
    assert.equal((await customer().get(S(t.ids.accountGamma))).status, 200);
  });

  it('a suspended account is read-only for its customer (423)', async () => {
    const demo = await import('../src/core/demo.ts');
    const agus = await t.login('agus', demo.DEMO_CUSTOMER_PASSWORD);
    const e = t.ids.accountEpsilon;
    assert.equal((await agus.get(S(e))).status, 200);
    assert.equal((await agus.put(S(e), { threshold: 5 })).status, 423);
    assert.equal((await agus.post(S(e, '/lists'), { kind: 'allow', pattern: 'a@b.co' })).status, 423);
    assert.equal((await agus.delete(S(e))).status, 423);
    const dom = dbm.get<any>("SELECT id FROM domains WHERE account_id = ? AND type = 'primary'", e)!.id;
    assert.equal((await agus.post(D(e, `/${dom}/dkim`), {})).status, 423);
    assert.equal((await agus.put(D(e, `/${dom}/spf`), {})).status, 423);
    assert.equal((await agus.post(D(e, `/${dom}/repair`))).status, 423);
  });

  it('staff deliveries are scoped to the reseller', async () => {
    const betaMe = `info@${betaDomain}`;
    await logLines([
      line(8, 'qmgr', `SCOPE00001: from=<${betaMe}>, size=900, nrcpt=1 (queue active)`),
      line(8, 'smtp', `SCOPE00001: to=<x@gmail.com>, relay=g.com[1.1.1.1]:25, delay=1, delays=1/0/0/0, dsn=2.0.0, status=sent (ok)`),
    ]);
    const su = await t.as('superAdmin').get('/api/admin/mail/deliveries?search=SCOPE00001');
    assert.equal(su.body.total, 1);
    const reseller = await t.as('admin').get('/api/admin/mail/deliveries?search=SCOPE00001');
    assert.equal(reseller.body.total, 1, 'reseller of kreviabeta sees it');
    const other = await t.as('admin2').get('/api/admin/mail/deliveries?search=SCOPE00001');
    assert.equal(other.body.total, 0, 'a different reseller does not');
    assert.equal((await t.as('customer').get('/api/admin/mail/deliveries')).status, 403);
    assert.equal((await t.as('superAdmin').get(`/api/admin/mail/deliveries?account_id=${t.ids.accountBeta}&search=SCOPE00001`)).body.total, 1);
    assert.equal((await t.as('superAdmin').get('/api/admin/mail/deliveries?status=bad')).status, 400);
    assert.equal((await t.as('customer2').get(T(t.ids.accountBeta, '?search=SCOPE00001'))).body.total, 1);
  });

  it('deliverability overview lists domains in scope and repairs them with a job', async () => {
    const su = await t.as('superAdmin').get('/api/admin/mail/deliverability');
    assert.equal(su.status, 200);
    assert.ok(su.body.total >= 5);
    assert.ok(su.body.items.every((i: any) => i.domain && i.overall && i.account_username));
    assert.equal(typeof su.body.summary.ok, 'number');
    const res = await t.as('admin').get('/api/admin/mail/deliverability');
    assert.ok(res.body.items.length >= 1);
    assert.ok(res.body.items.every((i: any) => ['kreviabeta', 'kreviadelta'].includes(i.account_username)), 'reseller only sees own accounts');
    assert.equal((await t.as('superAdmin').get('/api/admin/mail/deliverability?search=kreviademo')).body.items.every((i: any) => i.account_username === 'kreviademo'), true);
    assert.equal((await t.as('customer').get('/api/admin/mail/deliverability')).status, 403);
    // repair one domain as reseller; foreign domain is a 404
    assert.equal((await t.as('admin').post(`/api/admin/mail/deliverability/${betaDomainId}/repair`)).status, 200);
    assert.equal((await t.as('admin').post(`/api/admin/mail/deliverability/${domainId}/repair`)).status, 404);
    assert.equal((await t.as('admin2').post(`/api/admin/mail/deliverability/${betaDomainId}/repair`)).status, 404);
    // bulk repair as a job
    const z = dbm.get<any>('SELECT id FROM dns_zones WHERE name = ?', betaDomain)!;
    dbm.run("DELETE FROM dns_records WHERE zone_id = ? AND content LIKE 'v=DMARC1%'", z.id);
    const bulk = await t.as('admin').post('/api/admin/mail/deliverability/repair', {});
    assert.equal(bulk.status, 202, JSON.stringify(bulk.body));
    assert.ok(bulk.body.queued >= 1);
    const job = await t.waitForJob(bulk.body.job.id);
    assert.equal(job.status, 'done');
    assert.equal((await t.as('admin').get('/api/admin/mail/deliverability?status=error,missing')).body.items.some((i: any) => i.domain === betaDomain), false);
    // a reseller cannot sneak in foreign ids
    const sneaky = await t.as('admin').post('/api/admin/mail/deliverability/repair', { domain_ids: [domainId] });
    assert.equal(sneaky.body.queued, 0);
  });
});

// =====================================================================================================
describe('hooks and housekeeping', () => {
  it('cleans up keys, lists and overrides when an account is deleted', async () => {
    const acc = dbm.get<any>('SELECT * FROM accounts WHERE id = ?', t.ids.accountDelta)!;
    const d = dbm.get<any>("SELECT * FROM domains WHERE account_id = ? AND type = 'primary'", acc.id)!;
    await deliv.enableDkim(acc, d, { bits: 1024, rotate: true });
    dbm.run("INSERT INTO mailops_spam_lists (account_id, kind, pattern) VALUES (?, 'deny', '@x.biz')", acc.id);
    dbm.run("INSERT INTO mailops_limit_overrides (scope, target, per_hour) VALUES ('domain', ?, 10)", d.name);
    const key = dbm.get<any>('SELECT * FROM mailops_dkim_keys WHERE account_id = ?', acc.id)!;
    assert.ok(await read(key.key_path));
    await events.emit('account.deleting', { account: acc });
    assert.equal(await read(key.key_path), null);
    assert.equal(dbm.all<any>('SELECT 1 FROM mailops_dkim_keys WHERE account_id = ?', acc.id).length, 0);
    assert.equal(dbm.all<any>('SELECT 1 FROM mailops_spam_lists WHERE account_id = ?', acc.id).length, 0);
    assert.equal(dbm.all<any>('SELECT 1 FROM mailops_limit_overrides WHERE target = ?', d.name).length, 0);
  });

  it('package changes re-render the rate limits', async () => {
    const before = cmds('rspamadm').length;
    const acc = dbm.get<any>('SELECT * FROM accounts WHERE id = ?', t.ids.account)!;
    dbm.run('UPDATE packages SET max_emails_per_hour = 777 WHERE id = ?', acc.package_id);
    await events.emit('account.package_changed', { account: acc, oldPackageId: null, newPackageId: acc.package_id });
    assert.ok(cmds('rspamadm').length > before);
    assert.ok((await read('/etc/rspamd/local.d/ratelimit.conf'))!.includes('"777 / 1h"'));
  });

  it('the sim traffic generator writes parseable Postfix lines', async () => {
    const before = dbm.get<any>('SELECT COUNT(*) n FROM mailops_deliveries')!.n;
    const n = await deliveries.simulateTraffic({ count: 60, seed: 3, from: new Date(Date.now() - 6 * 3600_000) });
    assert.ok(n >= 60);
    const r = await deliveries.refreshDeliveries();
    assert.ok(r.stored >= 40);
    assert.ok(dbm.get<any>('SELECT COUNT(*) n FROM mailops_deliveries')!.n > before + 30);
    const statuses = new Set(dbm.all<any>('SELECT DISTINCT status FROM mailops_deliveries').map((x) => x.status));
    assert.ok(statuses.has('sent') && statuses.has('rejected'));
  });

  it('seed() fills a realistic demo for kreviademo', async () => {
    dbm.run('DELETE FROM mailops_deliveries');
    dbm.run('DELETE FROM mailops_sim_queue');
    dbm.run('DELETE FROM mailops_spam_lists');
    dbm.run('DELETE FROM mailops_spam_settings');
    await mod.default.seed!({
      superAdmin: t.seed.superAdmin,
      admins: t.seed.admins,
      customers: t.seed.customers,
      packages: t.seed.packages,
      accounts: t.seed.accounts,
      rand: () => 0.5,
      log: () => undefined,
    });
    const overview = await customer().get(S(t.ids.account));
    assert.equal(overview.body.targets[0].threshold, 5);
    assert.ok(overview.body.lists.allow >= 3 && overview.body.lists.deny >= 3);
    const track = await customer().get(T(t.ids.account, '?perPage=5'));
    assert.ok(track.body.total > 100, `deliveries: ${track.body.total}`);
    assert.ok(track.body.summary.sent > 50 && track.body.summary.rejected > 0);
    const q = await t.as('superAdmin').get('/api/admin/mail/queue');
    assert.ok(q.body.total >= 4);
    assert.ok(q.body.items.some((i: any) => i.queue === 'hold'));
    const rep = await customer().get(D(t.ids.account));
    assert.ok(rep.body.items.every((i: any) => i.dkim.selector));
  });
});

// =====================================================================================================
describe('review hardening', () => {
  it('DKIM signing never hands out cross-tenant signatures', async () => {
    const conf = (await read('/etc/rspamd/local.d/dkim_signing.conf')) ?? (await import('../src/modules/mailops/dkim.ts')).renderDkimConf();
    assert.ok(conf.includes('allow_username_mismatch = false;'));
    assert.ok(conf.includes('sign_local = false;'));
    assert.ok(!conf.includes('allow_username_mismatch = true'));
  });

  it('the per-domain rate limit selector extracts the domain capture', async () => {
    const rs = await import('../src/modules/mailops/rspamd.ts');
    const conf = rs.renderRatelimit();
    assert.ok(conf.includes(".regexp('.*@(.*)').last"), conf);
  });

  it('parses postscreen and smtpd NOQUEUE rejects', () => {
    const ps = deliveries.parseLine(`${ts(ago(1))} server1 postfix/postscreen[77]: NOQUEUE: reject: RCPT from [45.9.8.7]:51234: 550 5.7.1 Service unavailable; client [45.9.8.7] blocked using zen.spamhaus.org; from=<spam@jahat.ru>, to=<info@${domain}>, proto=ESMTP, helo=<x>`);
    assert.equal(ps?.kind, 'reject');
    assert.equal((ps as any).to, `info@${domain}`);
    assert.equal((ps as any).sender, 'spam@jahat.ru');
    const sm = deliveries.parseLine(`${ts(ago(1))} server1 postfix/smtpd[77]: NOQUEUE: reject: RCPT from unknown[45.9.8.7]: 554 5.7.1 Service unavailable; from=<a@b.ru> to=<c@${domain}> proto=ESMTP helo=<x>`);
    assert.equal(sm?.kind, 'reject');
    assert.equal((sm as any).client, 'unknown[45.9.8.7]');
  });

  it('relay: IPv6 literal and SMTPS port are rendered the way Postfix expects', async () => {
    const pf = await import('../src/modules/mailops/postfix.ts');
    const s = { ...common.SETTING_DEFAULTS, relay: { enabled: true, host: '2001:db8::25', port: 465, username: 'u', tls: 'may' as const } };
    const p = pf.managedParams(s, true);
    assert.equal(p.relayhost, '[ipv6:2001:db8::25]:465');
    assert.equal(p.smtp_tls_wrappermode, 'yes');
    assert.equal(p.smtp_tls_security_level, 'encrypt');
    const off = pf.managedParams(common.SETTING_DEFAULTS, false);
    assert.equal(off.relayhost, '');
    assert.equal(off.smtp_tls_wrappermode, 'no');
  });

  it('a bulk list add over the limit leaves nothing behind', async () => {
    const id = t.ids.accountGamma;
    dbm.run('DELETE FROM mailops_spam_lists WHERE account_id = ?', id);
    dbm.tx(() => {
      for (let i = 0; i < 498; i++) dbm.run("INSERT INTO mailops_spam_lists (account_id, kind, pattern) VALUES (?, 'deny', ?)", id, `@spam${i}.biz`);
    });
    const res = await customer().post(S(id, '/lists'), { kind: 'deny', patterns: ['@a1.biz', '@a2.biz', '@a3.biz'] });
    assert.equal(res.status, 403, JSON.stringify(res.body));
    assert.equal(Number(dbm.scalar('SELECT COUNT(*) FROM mailops_spam_lists WHERE account_id = ?', id)), 498);
    const ok = await customer().post(S(id, '/lists'), { kind: 'deny', patterns: ['@a1.biz', '@a2.biz'] });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.items.length, 2);
    dbm.run('DELETE FROM mailops_spam_lists WHERE account_id = ?', id);
  });

  it('validates query strings on account and admin lists', async () => {
    assert.equal((await customer().get(S(t.ids.account, '/lists?kind=semua'))).status, 400);
    assert.equal((await customer().get(D(t.ids.account, '?live=yes'))).status, 400);
    assert.equal((await customer().get(T(t.ids.account, '?from=kemarin'))).status, 400);
    const su = t.as('superAdmin');
    assert.equal((await su.get('/api/admin/mail/queue?queue=bogus')).status, 400);
    assert.equal((await su.get('/api/admin/mail/queue?queue=deferred')).status, 200);
    assert.equal((await su.get('/api/admin/mail/deliveries?from=kemarin')).status, 400);
    assert.equal((await su.get('/api/admin/mail/deliveries?direction=sideways')).status, 400);
    assert.equal((await su.get('/api/admin/mail/deliverability?status=bad')).status, 400);
    assert.equal((await su.get('/api/admin/mail/deliverability?status=ok,missing')).status, 200);
  });

  it('a deleted account takes its delivery history link with it', async () => {
    const acc = dbm.get<any>('SELECT * FROM accounts WHERE id = ?', t.ids.accountDelta)!;
    dbm.run("INSERT INTO mailops_deliveries (queue_id, logged_at, direction, sender, recipient, sender_account_id, recipient_account_id, status) VALUES ('DELACC0001', datetime('now'), 'outbound', 'a@delta.id', 'b@gmail.com', ?, ?, 'sent')", acc.id, acc.id);
    await events.emit('account.deleting', { account: acc });
    const row = dbm.get<any>("SELECT * FROM mailops_deliveries WHERE queue_id = 'DELACC0001'")!;
    assert.equal(row.sender_account_id, null);
    assert.equal(row.recipient_account_id, null);
  });
});
