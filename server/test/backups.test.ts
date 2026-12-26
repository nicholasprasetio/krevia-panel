import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { after, before, describe, it } from 'node:test';
import { setupTest, type TestContext } from './helpers.ts';

let t: TestContext;
let dbm: typeof import('../src/core/db.ts');
let sysm: typeof import('../src/core/system.ts');
let lib: typeof import('../src/modules/backups/lib.ts');
let arch: typeof import('../src/modules/backups/archive.ts');
let eng: typeof import('../src/modules/backups/engine.ts');
let sched: typeof import('../src/modules/backups/scheduler.ts');
let s3m: typeof import('../src/modules/backups/s3.ts');
let cp: typeof import('../src/modules/backups/cpanel.ts');
let dbsvc: typeof import('../src/modules/databases/service.ts');
let prov: typeof import('../src/core/provision.ts');
let tarm: typeof import('tar');
let demoPw = '';

const B = (id: number, p = '') => `/api/accounts/${id}/backups${p}`;
const A = (p = '') => `/api/admin/backups${p}`;
const customer = () => t.as('customer');
const home = () => dbm.get<any>('SELECT home_dir FROM accounts WHERE id = ?', t.ids.account)!.home_dir as string;
const cmds = (c: string) => dbm.all<any>('SELECT * FROM system_commands WHERE command = ? ORDER BY id', c);

async function job(res: { status: number; body: any }, expect = 'done') {
  assert.ok(res.status === 202 || res.status === 200, `status ${res.status} ${JSON.stringify(res.body)}`);
  const j: any = await t.waitForJob(res.body.job.id);
  assert.equal(j.status, expect, `job ${j.type}: ${j.error ?? ''}`);
  return j;
}
async function makeBackup(type = 'full', accountId = t.ids.account, who: 'customer' | 'superAdmin' = 'customer', extra: object = {}) {
  const res = await t.as(who).post(B(accountId), { type, ...extra });
  await job(res);
  return res.body.backup.id as number;
}

async function purge(accountId = t.ids.account) {
  for (const b of dbm.all<any>("SELECT * FROM backups WHERE account_id = ? AND kind IN ('manual','uploaded')", accountId)) await eng.deleteBackup(b);
}

before(async () => {
  t = await setupTest({ only: ['backups', 'databases', 'email', 'domains'] });
  dbm = await import('../src/core/db.ts');
  sysm = await import('../src/core/system.ts');
  lib = await import('../src/modules/backups/lib.ts');
  arch = await import('../src/modules/backups/archive.ts');
  eng = await import('../src/modules/backups/engine.ts');
  sched = await import('../src/modules/backups/scheduler.ts');
  s3m = await import('../src/modules/backups/s3.ts');
  cp = await import('../src/modules/backups/cpanel.ts');
  dbsvc = await import('../src/modules/databases/service.ts');
  prov = await import('../src/core/provision.ts');
  tarm = await import('tar');
  demoPw = (await import('../src/core/demo.ts')).DEMO_CUSTOMER_PASSWORD;
  await sysm.sys.writeFile(`${home()}/public_html/halo.txt`, 'halo dunia');
  await sysm.sys.writeFile(`${home()}/public_html/css/style.css`, 'body{color:#222}');
});
after(async () => {
  await t.close();
});

describe('backups: creating, listing and downloading', () => {
  let id = 0;
  it('creates a full backup as a job and produces a tar.gz with manifest + homedir', async () => {
    const res = await customer().post(B(t.ids.account), { type: 'full', note: 'Sebelum update tema' });
    assert.equal(res.status, 202);
    assert.equal(res.body.backup.status, 'creating');
    await job(res);
    id = res.body.backup.id;
    const row = lib.getBackup(id)!;
    assert.equal(row.status, 'ready');
    assert.ok(row.size_bytes > 100 && row.sha256?.length === 64);
    const file = lib.localFile(row.file!);
    assert.ok(existsSync(file));
    const mf = await arch.readManifest(file);
    assert.equal(mf?.account.username, 'kreviademo');
    assert.ok(mf!.includes.files && mf!.includes.dns);
    const scan = await arch.scanArchive(file);
    assert.ok(scan.entries.some((e) => e.path === 'public_html/halo.txt'));
    assert.ok(!scan.entries.some((e) => e.path.startsWith('tmp') || e.path.startsWith('backups')), 'tmp/backups are excluded');
    assert.ok(cmds('tar').some((c) => JSON.parse(c.args).includes('--create')), 'tar command recorded');
  });

  it('lists with pagination, filters and limit info', async () => {
    const res = await customer().get(B(t.ids.account) + '?type=full&perPage=5');
    assert.equal(res.status, 200);
    assert.ok(res.body.items.some((b: any) => b.id === id && b.has_local === true && b.type === 'full'));
    assert.equal(res.body.perPage, 5);
    assert.ok('max' in res.body.limit && res.body.limit.used >= 1);
    assert.equal(res.body.items[0].file, undefined, 'server file paths are not exposed');
    const none = await customer().get(B(t.ids.account) + '?type=dns');
    assert.equal(none.body.total, 0);
    const search = await customer().get(B(t.ids.account) + '?search=tema');
    assert.equal(search.body.total, 1);
  });

  it('summary reports totals and the last backup', async () => {
    const res = await customer().get(B(t.ids.account, '/summary'));
    assert.equal(res.status, 200);
    assert.ok(res.body.ready >= 1 && res.body.total_bytes > 0 && res.body.last_backup);
  });

  it('downloads the archive (gzip bytes, attachment)', async () => {
    const res = await t.app.inject({ method: 'GET', url: B(t.ids.account, `/${id}/download`), headers: { cookie: customer().cookie, 'x-kp-client': 'test' } });
    assert.equal(res.statusCode, 200);
    assert.match(String(res.headers['content-disposition']), /attachment; filename="kreviademo-full-/);
    assert.equal(res.rawPayload[0], 0x1f);
    assert.equal(res.rawPayload[1], 0x8b);
    assert.ok(gunzipSync(res.rawPayload).length > 512);
  });

  it('rejects invalid types and exclude paths', async () => {
    assert.equal((await customer().post(B(t.ids.account), { type: 'everything' })).status, 400);
    assert.equal((await customer().post(B(t.ids.account), { type: 'files', excludes: ['../outside'] })).status, 400);
    assert.equal((await customer().post(B(t.ids.account), { type: 'files', excludes: ['/abs/path'] })).status, 400);
  });

  it('partial types: files excludes mail, dns only has metadata', async () => {
    const fid = await makeBackup('files');
    const scan = await arch.scanArchive(lib.localFile(lib.getBackup(fid)!.file!));
    assert.ok(!scan.entries.some((e) => e.path.startsWith('mail')));
    const did = await makeBackup('dns');
    const file = lib.localFile(lib.getBackup(did)!.file!);
    const d = await arch.readManifest(file);
    assert.ok(d!.dns.length >= 1 && !d!.includes.files);
    assert.equal((await arch.scanArchive(file)).entries.length, 0);
  });

  it('custom excludes are honoured', async () => {
    await sysm.sys.writeFile(`${home()}/public_html/cache/big.tmp`, 'x');
    const eid = await makeBackup('files', t.ids.account, 'customer', { excludes: ['public_html/cache'] });
    const scan = await arch.scanArchive(lib.localFile(lib.getBackup(eid)!.file!));
    assert.ok(!scan.entries.some((e) => e.path.includes('cache')));
    assert.ok(scan.entries.some((e) => e.path === 'public_html/halo.txt'));
  });

  it('detail shows restores; delete removes the file and row', async () => {
    const d = await customer().get(B(t.ids.account, `/${id}`));
    assert.equal(d.status, 200);
    assert.ok(Array.isArray(d.body.restores));
    const nid = await makeBackup('files');
    const f = lib.localFile(lib.getBackup(nid)!.file!);
    assert.ok(existsSync(f));
    const del = await customer().delete(B(t.ids.account, `/${nid}`));
    assert.equal(del.status, 200);
    assert.ok(!existsSync(f));
    assert.equal((await customer().get(B(t.ids.account, `/${nid}`))).status, 404);
  });
});

describe('backups: restore', () => {
  let fullId = 0;
  before(async () => {
    fullId = await makeBackup('full');
  });

  it('file/folder restore from the archive browser lands in the home with the same content', async () => {
    const br = await customer().get(B(t.ids.account, `/${fullId}/browse?path=public_html`));
    assert.equal(br.status, 200);
    assert.ok(br.body.items.some((i: any) => i.name === 'halo.txt' && i.type === 'file'));
    assert.ok(br.body.items.some((i: any) => i.name === 'css' && i.type === 'dir'));
    assert.equal((await customer().get(B(t.ids.account, `/${fullId}/browse?path=../up`))).status, 400);

    await sysm.sys.remove(`${home()}/public_html/halo.txt`);
    await sysm.sys.writeFile(`${home()}/public_html/css/style.css`, 'rusak');
    const res = await customer().post(B(t.ids.account, `/${fullId}/restore/files`), { paths: ['public_html/halo.txt', 'public_html/css'], overwrite: true });
    await job(res);
    assert.equal(await sysm.sys.readFile(`${home()}/public_html/halo.txt`), 'halo dunia');
    assert.equal(await sysm.sys.readFile(`${home()}/public_html/css/style.css`), 'body{color:#222}');
    assert.ok(cmds('cp').some((c) => JSON.parse(c.args).includes('-a')), 'cp -a recorded (runs as the account user in linux)');
    const list = await customer().get(B(t.ids.account, '/restores'));
    assert.ok(list.body.items.some((r: any) => r.id === res.body.restore.id && r.status === 'done' && r.kind === 'file'));
    const one = await customer().get(B(t.ids.account, `/restores/${res.body.restore.id}`));
    assert.match(one.body.log, /dipulihkan/);
  });

  it('does not overwrite without overwrite=true and can restore into another folder', async () => {
    await sysm.sys.writeFile(`${home()}/public_html/halo.txt`, 'versi baru');
    await job(await customer().post(B(t.ids.account, `/${fullId}/restore/files`), { paths: ['public_html/halo.txt'], overwrite: false }));
    assert.equal(await sysm.sys.readFile(`${home()}/public_html/halo.txt`), 'versi baru');
    await job(await customer().post(B(t.ids.account, `/${fullId}/restore/files`), { paths: ['public_html/halo.txt'], into: 'dipulihkan' }));
    assert.equal(await sysm.sys.readFile(`${home()}/dipulihkan/public_html/halo.txt`), 'halo dunia');
  });

  it('rejects traversal in restore paths and warns about missing ones', async () => {
    assert.equal((await customer().post(B(t.ids.account, `/${fullId}/restore/files`), { paths: ['../../up/two'] })).status, 400);
    assert.equal((await customer().post(B(t.ids.account, `/${fullId}/restore/files`), { paths: ['/abs/path'] })).status, 400);
    const res = await customer().post(B(t.ids.account, `/${fullId}/restore/files`), { paths: ['tidak/ada.txt'] });
    await job(res);
    const r = await customer().get(B(t.ids.account, `/restores/${res.body.restore.id}`));
    assert.ok(r.body.result.warnings.some((w: string) => /tidak ada/.test(w)));
  });

  it('full restore (files + databases + dns) and single database restore', async () => {
    const acc = prov.getAccount(t.ids.account)!;
    const db = await dbsvc.createDatabaseWithUser(acc, { nameHint: 'toko' });
    await sysm.sys.writeFile(`${home()}/public_html/halo.txt`, 'versi baru');
    const bid = await makeBackup('full');
    assert.ok(lib.getBackup(bid)!.includes.includes(db.database));
    await sysm.sys.remove(`${home()}/public_html/halo.txt`);
    const res = await customer().post(B(t.ids.account, `/${bid}/restore`), { parts: ['files', 'databases', 'dns'] });
    await job(res);
    assert.equal(await sysm.sys.readFile(`${home()}/public_html/halo.txt`), 'versi baru');
    const r = await customer().get(B(t.ids.account, `/restores/${res.body.restore.id}`));
    assert.equal(r.body.status, 'done');
    assert.ok(r.body.result.databases.every((d: any) => d.ok) && r.body.result.dns.zones >= 1);

    const one = await customer().post(B(t.ids.account, `/${bid}/restore/database`), { engine: 'mysql', name: db.database });
    await job(one);
    assert.equal((await customer().get(B(t.ids.account, `/restores/${one.body.restore.id}`))).body.status, 'done');
    const alt = await customer().post(B(t.ids.account, `/${bid}/restore/database`), { engine: 'mysql', name: db.database, as: `${acc.username}_salinan` });
    await job(alt);
    assert.ok(dbsvc.listAccountDatabases(acc).some((d) => d.name === `${acc.username}_salinan`));
  });

  it('single database restore: foreign names and unknown databases are refused', async () => {
    const bid = (await customer().get(B(t.ids.account) + '?type=full')).body.items[0].id;
    const name = lib.getBackup(bid)!.includes.match(/kreviademo_[a-z0-9_]+/)![0];
    assert.equal((await customer().post(B(t.ids.account, `/${bid}/restore/database`), { engine: 'mysql', name, as: 'orang_lain' })).status, 400);
    assert.equal((await customer().post(B(t.ids.account, `/${bid}/restore/database`), { engine: 'mysql', name: 'kreviademo_hantu' })).status, 404);
  });

  it('dns restore removes user records added later and brings back deleted ones', async () => {
    const dns = await import('../src/core/dns.ts');
    const zone = dns.getZoneByName(prov.getAccount(t.ids.account)!.primary_domain)!;
    const rec = await dns.addRecord(zone.id, { name: 'blog', type: 'A', content: '203.0.113.10' });
    const bid = await makeBackup('dns');
    await dns.deleteRecord(rec.id);
    await dns.addRecord(zone.id, { name: 'baru', type: 'A', content: '203.0.113.99' });
    await job(await customer().post(B(t.ids.account, `/${bid}/restore`), { parts: ['dns'] }));
    const names = dns.listRecords(zone.id).map((r) => `${r.name}:${r.content}`);
    assert.ok(names.includes('blog:203.0.113.10'));
    assert.ok(!names.includes('baru:203.0.113.99'));
  });

  it('refuses to restore a backup that is not ready', async () => {
    const bid = dbm.insert('backups', { account_id: t.ids.account, username: 'kreviademo', type: 'full', kind: 'manual', status: 'failed', error: 'x' });
    assert.equal((await customer().post(B(t.ids.account, `/${bid}/restore`), {})).status, 409);
    assert.equal((await customer().get(B(t.ids.account, `/${bid}/download`))).status, 409);
  });
});

describe('backups: authorization, limits and suspended accounts', () => {
  it('customer cannot reach a foreign account (404) nor another account backup id', async () => {
    assert.equal((await customer().get(B(t.ids.accountBeta))).status, 404);
    assert.equal((await customer().post(B(t.ids.accountBeta), { type: 'full' })).status, 404);
    await purge();
    const bid = await makeBackup('files');
    assert.equal((await t.as('customer2').get(B(t.ids.accountBeta, `/${bid}`))).status, 404);
    assert.equal((await t.as('customer2').get(B(t.ids.account, `/${bid}`))).status, 404);
    assert.equal((await t.as('customer2').get(B(t.ids.account, `/${bid}/download`))).status, 404);
    assert.equal((await t.anonymous.get(B(t.ids.account))).status, 401);
  });

  it('reseller scope: admin manages own accounts only, admin2 sees nothing of them', async () => {
    assert.equal((await t.as('admin').get(B(t.ids.accountBeta))).status, 200);
    assert.equal((await t.as('admin2').get(B(t.ids.accountBeta))).status, 404);
    assert.equal((await t.as('admin').get(B(t.ids.account))).status, 404);
  });

  it('customer cannot delete scheduled backups; staff can', async () => {
    const id = dbm.insert('backups', { account_id: t.ids.account, username: 'kreviademo', type: 'full', kind: 'scheduled', status: 'ready', customer_visible: 1 });
    assert.equal((await customer().delete(B(t.ids.account, `/${id}`))).status, 403);
    assert.equal((await t.as('superAdmin').delete(B(t.ids.account, `/${id}`))).status, 200);
  });

  it('hides scheduled backups when the policy does not allow customer restore', async () => {
    const id = dbm.insert('backups', { account_id: t.ids.account, username: 'kreviademo', type: 'full', kind: 'scheduled', status: 'ready', customer_visible: 0 });
    assert.equal((await customer().get(B(t.ids.account, `/${id}`))).status, 404);
    assert.ok(!(await customer().get(B(t.ids.account))).body.items.some((b: any) => b.id === id));
    assert.equal((await t.as('superAdmin').get(B(t.ids.account, `/${id}`))).status, 200);
    dbm.run('DELETE FROM backups WHERE id = ?', id);
  });

  it('enforces the package limit max_backups on customers (staff bypass)', async () => {
    const used = eng.customerBackupCount(t.ids.accountGamma);
    dbm.run('UPDATE accounts SET overrides = ? WHERE id = ?', JSON.stringify({ max_backups: used + 1 }), t.ids.accountGamma);
    const first = await customer().post(B(t.ids.accountGamma), { type: 'dns' });
    await job(first);
    const res = await customer().post(B(t.ids.accountGamma), { type: 'dns' });
    assert.equal(res.status, 403);
    await job(await t.as('superAdmin').post(B(t.ids.accountGamma), { type: 'dns' }));
  });

  it('only one heavy operation per account at a time (409)', async () => {
    const id = dbm.insert('backups', { account_id: t.ids.accountDelta, username: 'kreviadelta', type: 'full', kind: 'manual', status: 'creating' });
    assert.equal((await t.as('admin').post(B(t.ids.accountDelta), { type: 'dns' })).status, 409);
    dbm.run('DELETE FROM backups WHERE id = ?', id);
  });

  it('read-only API tokens can read but never mutate; bad list filters are rejected', async () => {
    const token = 'kp_robackupstest0123456789abcdef';
    const { sha256 } = await import('../src/core/util.ts');
    dbm.insert('api_tokens', { user_id: t.ids.customer, name: 'baca saja', token_hash: sha256(token), token_prefix: token.slice(0, 8), read_only: 1 });
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-kp-client': 'test' };
    assert.equal((await t.app.inject({ method: 'GET', url: B(t.ids.account), headers })).statusCode, 200);
    assert.equal((await t.app.inject({ method: 'POST', url: B(t.ids.account), headers, payload: JSON.stringify({ type: 'dns' }) })).statusCode, 403);
    assert.equal((await t.app.inject({ method: 'POST', url: A('/policies'), headers, payload: JSON.stringify({ name: 'x' }) })).statusCode, 403);
    dbm.run('DELETE FROM api_tokens WHERE token_hash = ?', sha256(token));
    assert.equal((await customer().get(B(t.ids.account, '?type=semua'))).status, 400);
    assert.equal((await t.as('superAdmin').get(A('/backups?kind=apa'))).status, 400);
    assert.equal((await t.as('superAdmin').get(A('/runs?policyId=abc'))).status, 400);
  });

  it('suspended account: customer writes answer 423, reads still work', async () => {
    const agus = await t.login('agus', demoPw);
    assert.equal((await agus.get(B(t.ids.accountEpsilon))).status, 200);
    assert.equal((await agus.post(B(t.ids.accountEpsilon), { type: 'full' })).status, 423);
    assert.equal((await agus.delete(B(t.ids.accountEpsilon, '/1'))).status, 423);
  });

  it('customer on admin routes -> 403; anonymous -> 401', async () => {
    for (const p of ['/summary', '/destinations', '/policies', '/runs', '/backups', '/restores', '/settings', '/import/inbox']) {
      assert.equal((await customer().get(A(p))).status, 403, p);
    }
    assert.equal((await t.anonymous.get(A('/summary'))).status, 401);
    assert.equal((await customer().post(A('/destinations'), {})).status, 403);
    assert.equal((await customer().post(A('/import'), {})).status, 403);
  });

  it('feature flag: a package without the backups feature blocks customers', async () => {
    const pkg = dbm.get<any>('SELECT package_id FROM accounts WHERE id = ?', t.ids.accountGamma)!.package_id;
    dbm.run("UPDATE packages SET disabled_features = '[\"backups\"]' WHERE id = ?", pkg);
    assert.equal((await customer().get(B(t.ids.accountGamma))).status, 403);
    dbm.run("UPDATE packages SET disabled_features = '[]' WHERE id = ?", pkg);
  });
});

describe('backups: upload', () => {
  const multipart = (name: string, data: Buffer) => {
    const boundary = '----kpbackuptest';
    const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/gzip\r\n\r\n`);
    return { payload: Buffer.concat([head, data, Buffer.from(`\r\n--${boundary}--\r\n`)]), type: `multipart/form-data; boundary=${boundary}` };
  };
  const up = async (accountId: number, name: string, data: Buffer, who = customer()) => {
    const mp = multipart(name, data);
    const res = await t.app.inject({ method: 'POST', url: B(accountId, '/upload'), headers: { cookie: who.cookie, 'content-type': mp.type, 'x-kp-client': 'test' }, payload: mp.payload });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
  };

  it('accepts an own Krevia backup, refuses garbage and backups of other accounts', async () => {
    await purge();
    const id = await makeBackup('dns');
    const data = readFileSync(lib.localFile(lib.getBackup(id)!.file!));
    const ok = await up(t.ids.account, 'cadangan.tar.gz', data);
    assert.equal(ok.status, 201);
    assert.equal(ok.body.kind, 'uploaded');
    assert.equal((await up(t.ids.account, 'sampah.tar.gz', Buffer.from('bukan arsip'))).status, 400);
    assert.equal((await up(t.ids.account, 'x.zip', data)).status, 400);
    const gid = await makeBackup('dns', t.ids.accountGamma, 'superAdmin');
    const foreign = readFileSync(lib.localFile(lib.getBackup(gid)!.file!));
    assert.equal((await up(t.ids.account, 'asing.tar.gz', foreign)).status, 400);
    assert.equal((await up(t.ids.accountBeta, 'x.tar.gz', data)).status, 404);
  });

  it('restoring an uploaded (crafted) archive never injects foreign or malformed mail/DNS data', async () => {
    await purge();
    const demoDom = dbm.get<any>('SELECT primary_domain FROM accounts WHERE id = ?', t.ids.account)!.primary_domain as string;
    const betaDom = dbm.get<any>('SELECT primary_domain FROM accounts WHERE id = ?', t.ids.accountBeta)!.primary_domain as string;
    const mf = {
      format: 'krevia-backup', version: 1, created_at: '2026-12-01 00:00:00', type: 'full',
      account: { username: 'kreviademo', primary_domain: demoDom, php_version: '8.5', package: null, ip_address: null, home_dir: '/home/kreviademo' },
      domains: [{ name: 'jahat.id;include /etc', type: 'addon', document_root: 'x;}', parent: null }],
      dns: [{ zone: betaDom, ttl: 3600, records: [{ name: '@', type: 'A', content: '203.0.113.66', ttl: 3600, priority: null, managed_by: null }] }],
      mailboxes: [
        { address: `aman@${demoDom}`, local: 'aman', domain: demoDom, quota_mb: 100, password_hash: '{SHA512-CRYPT}$6$garam$hash' },
        { address: `ceo@${betaDom}`, local: 'ceo', domain: demoDom, quota_mb: 100, password_hash: '{SHA512-CRYPT}$6$a$b' },
        { address: 'x', local: 'sisip', domain: demoDom, quota_mb: 100, password_hash: '{PLAIN}a\nroot@evil.id:{PLAIN}b:0:0::/root::' },
        { address: `asing@${betaDom}`, local: 'asing', domain: betaDom, quota_mb: 100, password_hash: '{SHA512-CRYPT}$6$a$b' },
      ],
      forwarders: [{ address: `fw@${demoDom}`, local: 'fw', domain: demoDom, destinations: ['ok@gmail.com', 'evil\n@x.id', '|/bin/sh -c id'] }],
      databases: [], includes: { files: false, mail: true, databases: false, dns: true },
    };
    const dir = mkdtempSync(join(tmpdir(), 'kpcraft-'));
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(mf));
    const f = join(dir, 'craft.tar.gz');
    await tarm.create({ gzip: true, file: f, cwd: dir, portable: true }, ['manifest.json']);
    const u = await up(t.ids.account, 'craft.tar.gz', readFileSync(f));
    assert.equal(u.status, 201, JSON.stringify(u.body));
    const j = await job(await customer().post(B(t.ids.account, `/${u.body.id}/restore`), { parts: ['email', 'dns'] }));
    assert.ok(j.result.warnings.length >= 2, 'skips are reported');
    const mb = (a: string) => dbm.get<any>('SELECT * FROM email_mailboxes WHERE address = ?', a);
    assert.equal(mb(`aman@${demoDom}`)?.password_hash, '{SHA512-CRYPT}$6$garam$hash');
    assert.ok(mb(`ceo@${demoDom}`), 'address rebuilt from local part + own domain');
    assert.equal(mb(`ceo@${betaDom}`), undefined, 'no mailbox on a foreign domain');
    assert.equal(mb(`asing@${betaDom}`), undefined);
    assert.equal(mb(`sisip@${demoDom}`).password_hash, '{SHA512-CRYPT}!', 'multi-line hash refused');
    assert.equal(mb(`sisip@${demoDom}`).login_enabled, 0);
    assert.equal(dbm.get("SELECT id FROM email_mailboxes WHERE password_hash LIKE '%' || char(10) || '%'"), undefined);
    assert.deepEqual(JSON.parse(dbm.get<any>('SELECT destinations FROM email_forwarders WHERE address = ?', `fw@${demoDom}`)!.destinations), ['ok@gmail.com']);
    const passwd = (await sysm.sys.readFile('/etc/dovecot/krevia/passwd')) ?? '';
    assert.ok(!passwd.includes('evil.id'), 'nothing injected into the Dovecot passwd file');
    assert.equal(dbm.get("SELECT r.id FROM dns_records r JOIN dns_zones z ON z.id = r.zone_id WHERE z.name = ? AND r.content = '203.0.113.66'", betaDom), undefined, 'foreign zone untouched');
    assert.equal(dbm.get("SELECT id FROM domains WHERE name LIKE '%;%'"), undefined);
    dbm.run("DELETE FROM email_mailboxes WHERE address IN (?, ?, ?)", `aman@${demoDom}`, `ceo@${demoDom}`, `sisip@${demoDom}`);
    dbm.run('DELETE FROM email_forwarders WHERE address = ?', `fw@${demoDom}`);
    await purge();
  });

  it('restoring a crafted manifest respects mailbox/forwarder limits, the quota cap and hash cost limits', async () => {
    await purge();
    const demoDom = dbm.get<any>('SELECT primary_domain FROM accounts WHERE id = ?', t.ids.account)!.primary_domain as string;
    const limits = (await import('../src/core/features.ts')).accountLimits(dbm.get<any>('SELECT * FROM accounts WHERE id = ?', t.ids.account)!);
    const maxMb = limits.max_email_accounts;
    assert.ok(maxMb > 0 && maxMb < 500, 'demo package has a mailbox limit');
    const mailboxes: any[] = [
      { local: 'bcost', domain: demoDom, quota_mb: 5_000_000, password_hash: '{BLF-CRYPT}$2y$31$abcdefghijklmnopqrstuuabcdefghijklmnopqrstuvwxyz01234' },
      { local: 'rounds', domain: demoDom, quota_mb: 100, password_hash: '{SHA512-CRYPT}$6$rounds=999999999$salt$hash' },
      { local: 'plain', domain: demoDom, quota_mb: 100, password_hash: '{PLAIN}secret' },
    ];
    for (let i = 0; i < maxMb + 20; i++) mailboxes.push({ local: `flood${i}`, domain: demoDom, quota_mb: 100, password_hash: '{SHA512-CRYPT}$6$salt$hash' });
    const mf = {
      format: 'krevia-backup', version: 1, created_at: '2026-12-01 00:00:00', type: 'full',
      account: { username: 'kreviademo', primary_domain: demoDom, php_version: '8.5', package: null, ip_address: null, home_dir: '/home/kreviademo' },
      domains: [], dns: [], mailboxes, forwarders: [], databases: [], includes: { files: false, mail: true, databases: false, dns: false },
    };
    const before = Number(dbm.scalar('SELECT COUNT(*) FROM email_mailboxes WHERE account_id = ?', t.ids.account));
    const dir = mkdtempSync(join(tmpdir(), 'kpcraft-'));
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(mf));
    const f = join(dir, 'craft2.tar.gz');
    await tarm.create({ gzip: true, file: f, cwd: dir, portable: true }, ['manifest.json']);
    const u = await up(t.ids.account, 'craft2.tar.gz', readFileSync(f));
    assert.equal(u.status, 201, JSON.stringify(u.body));
    await job(await customer().post(B(t.ids.account, `/${u.body.id}/restore`), { parts: ['email'] }));
    const total = Number(dbm.scalar('SELECT COUNT(*) FROM email_mailboxes WHERE account_id = ?', t.ids.account));
    assert.ok(total <= maxMb, `mailboxes ${total} must not exceed the package limit ${maxMb} (was ${before})`);
    const row = (l: string) => dbm.get<any>('SELECT * FROM email_mailboxes WHERE address = ?', `${l}@${demoDom}`);
    const cap = limits.email_quota_mb > 0 ? limits.email_quota_mb : limits.disk_mb > 0 ? limits.disk_mb : 10_000_000;
    if (row('bcost')) {
      assert.ok(row('bcost').quota_mb <= cap, 'quota clamped');
      assert.equal(row('bcost').password_hash, '{SHA512-CRYPT}!', 'bcrypt cost 31 refused');
      assert.equal(row('bcost').login_enabled, 0);
    }
    if (row('rounds')) assert.equal(row('rounds').password_hash, '{SHA512-CRYPT}!', 'huge sha512 rounds refused');
    if (row('plain')) assert.equal(row('plain').password_hash, '{SHA512-CRYPT}!');
    assert.ok(lib.mailHashAcceptable('{BLF-CRYPT}$2y$10$abcdefghijklmnopqrstuuabcdefghijklmnopqrstuvwxyz01234'));
    assert.ok(!lib.mailHashAcceptable('{BLF-CRYPT}$2y$31$abc'));
    assert.ok(!lib.mailHashAcceptable('{ARGON2ID}$argon2id$v=19$m=4194304,t=40,p=64$x$y'));
    dbm.run("DELETE FROM email_mailboxes WHERE account_id = ? AND (local LIKE 'flood%' OR local IN ('bcost','rounds','plain'))", t.ids.account);
    await purge();
  });

  it('validators for untrusted archive content', () => {
    assert.equal(lib.safeDomainName('toko-baru.id'), 'toko-baru.id');
    for (const bad of ['evil.id;include', 'a.id\n}', 'a b.id', '']) assert.equal(lib.safeDomainName(bad), null, bad);
    assert.equal(lib.safeDocroot('/public_html/blog/'), 'public_html/blog');
    for (const bad of ['public_html/x;}', 'a/../../etc', 'a b', 'x\nroot /', '{x}']) assert.equal(lib.safeDocroot(bad), null, bad);
    assert.ok(lib.MAIL_HASH_RE.test('{SHA512-CRYPT}$6$abc$def'));
    for (const bad of ['{PLAIN}a\nb', '{PLAIN}a:b', 'plain', '{X}a b', '{SHA512-CRYPT}$6$a\tb']) assert.ok(!lib.MAIL_HASH_RE.test(bad), bad);
    assert.equal(lib.safeForwardDest('budi@gmail.com'), 'budi@gmail.com');
    assert.equal(lib.safeForwardDest('@tokolain.id'), '@tokolain.id');
    for (const bad of ['|/bin/sh', 'a@b\nc', ':fail:', 'x', '@bad;dom']) assert.equal(lib.safeForwardDest(bad), null, bad);
    assert.equal(lib.safeMailLocal('info'), 'info');
    assert.equal(lib.safeMailLocal('a:b'), null);
  });
});

describe('backups: destinations', () => {
  let localId = 0;
  it('local destination: validation, create, test', async () => {
    const su = t.as('superAdmin');
    assert.equal((await su.post(A('/destinations'), { name: 'Bahaya', type: 'local', config: { path: '/etc' } })).status, 400);
    assert.equal((await su.post(A('/destinations'), { name: 'Bahaya2', type: 'local', config: { path: '/home/orang' } })).status, 400);
    assert.equal((await su.post(A('/destinations'), { name: 'Bahaya3', type: 'local', config: { path: '/mnt/../etc' } })).status, 400);
    const res = await su.post(A('/destinations'), { name: 'Disk Eksternal', type: 'local', config: { path: '/mnt/backup-test' }, reseller_visible: true });
    assert.equal(res.status, 201);
    localId = res.body.id;
    assert.equal((await su.post(A('/destinations'), { name: 'disk eksternal', type: 'local', config: { path: '/mnt/lain' } })).status, 409);
    const test = await su.post(A(`/destinations/${localId}/test`), {});
    assert.equal(test.body.ok, true);
    assert.equal((await su.get(A('/destinations'))).body.items[0].last_test_ok, true);
  });

  it('only super admin manages destinations; resellers only see visible ones', async () => {
    assert.equal((await t.as('admin').post(A('/destinations'), { name: 'x', type: 'local', config: { path: '/mnt/x' } })).status, 403);
    assert.equal((await t.as('admin').put(A(`/destinations/${localId}`), { enabled: false })).status, 403);
    assert.equal((await t.as('admin').delete(A(`/destinations/${localId}`))).status, 403);
    const list = await t.as('admin').get(A('/destinations'));
    assert.equal(list.status, 200);
    assert.deepEqual(Object.keys(list.body.items[0]).sort(), ['id', 'name', 'type']);
  });

  it('sftp: generates a key pair, never returns the private key, pins the host key (TOFU)', async () => {
    const su = t.as('superAdmin');
    const res = await su.post(A('/destinations'), { name: 'NAS Kantor', type: 'sftp', config: { host: 'nas.example.com', port: 22, username: 'backup', remote_dir: '/volume1/krevia' } });
    assert.equal(res.status, 201);
    assert.match(res.body.generated_public_key, /^ssh-ed25519 AAAA/);
    assert.ok(!JSON.stringify(res.body).includes('PRIVATE KEY'));
    assert.equal(res.body.has_secret, true);
    const first = await su.post(A(`/destinations/${res.body.id}/test`), {});
    assert.equal(first.body.ok, false);
    assert.equal(first.body.needs_host_key, true);
    assert.match(first.body.fingerprint, /^SHA256:/);
    const second = await su.post(A(`/destinations/${res.body.id}/test`), { accept_host_key: true });
    assert.equal(second.body.ok, true);
    assert.ok(cmds('ssh').length >= 1 && cmds('ssh-keyscan').length >= 1);
    assert.ok(dbm.get<any>('SELECT config FROM backup_destinations WHERE id = ?', res.body.id)!.config.includes('known_hosts'));
    const bad = await su.post(A('/destinations'), { name: 'Rusak', type: 'sftp', config: { host: 'bad host;x', username: 'b', remote_dir: '' } });
    assert.equal(bad.status, 400);
    const bad2 = await su.post(A('/destinations'), { name: 'Rusak2', type: 'sftp', config: { host: 'ok.example.com', username: 'b', remote_dir: '../../x' } });
    assert.equal(bad2.status, 400);
  });

  it('s3: secret key is required, encrypted at rest and never returned; simulated test works', async () => {
    const su = t.as('superAdmin');
    assert.equal((await su.post(A('/destinations'), { name: 'S3 tanpa rahasia', type: 's3', config: { bucket: 'abc-bucket', access_key: 'AKIA1' } })).status, 400);
    const res = await su.post(A('/destinations'), { name: 'Wasabi', type: 's3', config: { endpoint: 'https://s3.ap-southeast-1.wasabisys.com', region: 'ap-southeast-1', bucket: 'krevia-bucket', access_key: 'AKIAEXAMPLE', secret_key: 'SuperSecretKey123' } });
    assert.equal(res.status, 201);
    assert.ok(!JSON.stringify(res.body).includes('SuperSecretKey123'));
    const row = dbm.get<any>('SELECT * FROM backup_destinations WHERE id = ?', res.body.id)!;
    assert.ok(!row.secrets.includes('SuperSecretKey123') && !row.config.includes('SuperSecretKey123'));
    assert.equal(lib.unseal<any>(row.secrets, {}).secret_key, 'SuperSecretKey123');
    assert.equal((await su.post(A(`/destinations/${res.body.id}/test`), {})).body.ok, true);
    assert.equal((await su.put(A(`/destinations/${res.body.id}`), { config: { region: 'ap-southeast-1', bucket: 'krevia-bucket', access_key: 'AKIANEW' } })).status, 200);
    assert.equal(lib.unseal<any>(dbm.get<any>('SELECT secrets FROM backup_destinations WHERE id = ?', res.body.id)!.secrets, {}).secret_key, 'SuperSecretKey123', 'secret kept when not resent');
    assert.equal((await su.post(A('/destinations'), { name: 'Metadata', type: 's3', config: { endpoint: 'http://169.254.169.254', bucket: 'abc-bucket', access_key: 'AKIA1', secret_key: 'abcdef' } })).status, 400);
  });

  it('refuses to delete a destination that is in use', async () => {
    const su = t.as('superAdmin');
    const p = await su.post(A('/policies'), { name: 'Pakai lokal', scope: 'accounts', account_ids: [t.ids.account], time: '03:00', destination_id: localId });
    assert.equal(p.status, 201);
    assert.equal((await su.delete(A(`/destinations/${localId}`))).status, 409);
    assert.equal((await su.delete(A(`/policies/${p.body.id}`))).status, 200);
    assert.equal((await su.delete(A(`/destinations/${localId}`))).status, 200);
  });
});

describe('backups: S3 client (SigV4 + multipart against a fake server)', () => {
  let server: Server;
  let port = 0;
  const objects = new Map<string, Buffer>();
  const parts = new Map<string, Buffer[]>();

  before(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const url = new URL(req.url!, `http://${req.headers.host}`);
        const auth = String(req.headers.authorization ?? '');
        if (!auth.startsWith('AWS4-HMAC-SHA256 Credential=AKIATEST/') || !req.headers['x-amz-content-sha256'] || !req.headers['x-amz-date']) {
          res.writeHead(403, { 'content-type': 'application/xml' }).end('<Error><Code>InvalidAccessKeyId</Code><Message>bad</Message></Error>');
          return;
        }
        const body = Buffer.concat(chunks);
        const key = decodeURIComponent(url.pathname);
        if (req.method === 'HEAD') return void res.writeHead(url.pathname === '/krevia-test' ? 200 : 404).end();
        if (req.method === 'POST' && url.searchParams.has('uploads')) return void res.writeHead(200).end('<InitiateMultipartUploadResult><UploadId>up1</UploadId></InitiateMultipartUploadResult>');
        if (req.method === 'PUT' && url.searchParams.has('partNumber')) {
          const arr = parts.get(key) ?? [];
          arr[Number(url.searchParams.get('partNumber')) - 1] = body;
          parts.set(key, arr);
          return void res.writeHead(200, { etag: `"etag${url.searchParams.get('partNumber')}"` }).end();
        }
        if (req.method === 'POST' && url.searchParams.has('uploadId')) {
          objects.set(key, Buffer.concat(parts.get(key) ?? []));
          return void res.writeHead(200).end('<CompleteMultipartUploadResult><Key>x</Key></CompleteMultipartUploadResult>');
        }
        if (req.method === 'PUT') return void (objects.set(key, body), res.writeHead(200).end());
        if (req.method === 'DELETE') return void (objects.delete(key), res.writeHead(204).end());
        if (req.method === 'GET' && url.searchParams.get('list-type') === '2') {
          const prefix = `/krevia-test/${url.searchParams.get('prefix') ?? ''}`;
          const xml = [...objects].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => `<Contents><Key>${k.slice('/krevia-test/'.length)}</Key><Size>${v.length}</Size><LastModified>2026-12-01T00:00:00Z</LastModified></Contents>`).join('');
          return void res.writeHead(200).end(`<ListBucketResult><IsTruncated>false</IsTruncated>${xml}</ListBucketResult>`);
        }
        if (req.method === 'GET') return objects.has(key) ? void res.writeHead(200).end(objects.get(key)) : void res.writeHead(404).end('<Error><Code>NoSuchKey</Code><Message>no</Message></Error>');
        res.writeHead(400).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as any).port;
  });
  after(() => void server.close());

  it('matches the AWS documented SigV4 example signature', () => {
    const h = s3m.signV4({
      method: 'GET', host: 'examplebucket.s3.amazonaws.com', path: '/test.txt', headers: { Range: 'bytes=0-9' }, payloadHash: s3m.EMPTY_SHA256,
      accessKey: 'AKIAIOSFODNN7EXAMPLE', secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', region: 'us-east-1', date: new Date('2013-05-24T00:00:00Z'),
    });
    assert.match(h.authorization, /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
    assert.match(h.authorization, /SignedHeaders=host;range;x-amz-content-sha256;x-amz-date/);
  });

  it('never follows redirects (SSRF guard) and refuses metadata/link-local endpoints', async () => {
    let hit = 0;
    const target = createServer((_q, r) => {
      hit++;
      r.end('<x/>');
    });
    await new Promise<void>((r) => target.listen(0, '127.0.0.1', r));
    const redir = createServer((_q, r) => {
      r.writeHead(302, { location: `http://127.0.0.1:${(target.address() as any).port}/latest/meta-data` });
      r.end();
    });
    await new Promise<void>((r) => redir.listen(0, '127.0.0.1', r));
    try {
      const c = new s3m.S3Client({ endpoint: `http://127.0.0.1:${(redir.address() as any).port}`, region: 'us-east-1', bucket: 'b', access_key: 'a', secret_key: 's', path_style: true });
      await assert.rejects(c.head());
      assert.equal(hit, 0, 'redirect target never contacted');
    } finally {
      target.close();
      redir.close();
    }
    const su = t.as('superAdmin');
    for (const endpoint of ['http://169.254.169.254', 'http://2852039166', 'http://[fe80::1]:9000', 'file:///etc/passwd']) {
      assert.equal((await su.post(A('/destinations'), { name: `SSRF ${endpoint.length}${hit}`, type: 's3', config: { endpoint, bucket: 'krevia-x', access_key: 'abc', secret_key: 'secret' } })).status, 400, endpoint);
    }
    assert.equal((await su.post(A('/destinations'), { name: 'SFTP meta', type: 'sftp', config: { host: '169.254.169.254', username: 'backup', generate_key: true } })).status, 400);
    assert.equal((await su.post(A('/destinations'), { name: 'Tmp', type: 'local', config: { path: '/tmp/krevia-backup' } })).status, 400, 'world-writable dirs refused');
  });

  it('encodes keys per RFC 3986', () => {
    assert.equal(s3m.encodePath('a b/c+d/é!'), 'a%20b/c%2Bd/%C3%A9%21');
  });

  it('puts small files with one PUT and large files with multipart; get/list/delete round-trip', async () => {
    const client = new s3m.S3Client({ endpoint: `http://127.0.0.1:${port}`, region: 'us-east-1', bucket: 'krevia-test', prefix: 'srv', access_key: 'AKIATEST', secret_key: 'secret', path_style: true });
    const dir = mkdtempSync(join(tmpdir(), 's3t-'));
    const small = join(dir, 'kecil.bin');
    writeFileSync(small, Buffer.from('kecil'));
    await client.putFile(small, 'user/kecil.bin');
    assert.equal(objects.get('/krevia-test/srv/user/kecil.bin')!.toString(), 'kecil');
    const big = join(dir, 'besar.bin');
    const data = Buffer.alloc(10_000, 7);
    writeFileSync(big, data);
    const saved = { ...s3m.s3Tuning };
    s3m.s3Tuning.multipartThreshold = 1000;
    s3m.s3Tuning.partSize = 4096;
    try {
      await client.putFile(big, 'user/besar.bin');
    } finally {
      Object.assign(s3m.s3Tuning, saved);
    }
    assert.equal(parts.get('/krevia-test/srv/user/besar.bin')!.length, 3);
    assert.ok(objects.get('/krevia-test/srv/user/besar.bin')!.equals(data));
    const back = join(dir, 'kembali.bin');
    await client.getFile('user/besar.bin', back);
    assert.ok(readFileSync(back).equals(data));
    const list = await client.list('user/');
    assert.deepEqual(list.map((i) => i.key).sort(), ['user/besar.bin', 'user/kecil.bin']);
    await client.deleteObject('user/kecil.bin');
    assert.ok(!objects.has('/krevia-test/srv/user/kecil.bin'));
    await client.head();
  });

  it('maps credential errors to friendly messages and runs a policy to S3 (multipart, retention, remote restore)', async () => {
    const su = t.as('superAdmin');
    const ok = await su.post(A('/destinations'), { name: 'Fake S3', type: 's3', config: { endpoint: `http://127.0.0.1:${port}`, region: 'us-east-1', bucket: 'krevia-test', prefix: 'srv2', access_key: 'AKIATEST', secret_key: 'secret' } });
    assert.equal(ok.status, 201);
    const t1 = await su.post(A(`/destinations/${ok.body.id}/test`), {});
    assert.equal(t1.body.ok, true, t1.body.message);
    const bad = await su.post(A('/destinations'), { name: 'Fake S3 salah', type: 's3', config: { endpoint: `http://127.0.0.1:${port}`, region: 'us-east-1', bucket: 'krevia-test', access_key: 'SALAH', secret_key: 'secret' } });
    const r = await su.post(A(`/destinations/${bad.body.id}/test`), {});
    assert.equal(r.body.ok, false);
    assert.match(r.body.message, /Kredensial S3 ditolak/);

    const saved = { ...s3m.s3Tuning };
    s3m.s3Tuning.multipartThreshold = 1000;
    s3m.s3Tuning.partSize = 2048;
    try {
      const p = await su.post(A('/policies'), { name: 'Ke S3', scope: 'accounts', account_ids: [t.ids.account], type: 'files', time: '04:00', destination_id: ok.body.id, keep_local: false, retention: 1 });
      assert.equal(p.status, 201);
      for (let i = 0; i < 2; i++) await job(await su.post(A(`/policies/${p.body.id}/run`)));
      const rows = dbm.all<any>("SELECT * FROM backups WHERE policy_id = ? AND status = 'ready'", p.body.id);
      assert.equal(rows.length, 1, 'retention keeps only the newest');
      assert.equal(rows[0].remote_state, 'uploaded');
      assert.equal(rows[0].file, null, 'local copy dropped');
      assert.ok([...objects.keys()].some((k) => k.startsWith('/krevia-test/srv2/kreviademo/')));
      await sysm.sys.remove(`${home()}/public_html/halo.txt`);
      await job(await customer().post(B(t.ids.account, `/${rows[0].id}/restore/files`), { paths: ['public_html/halo.txt'] }));
      assert.equal(await sysm.sys.readFile(`${home()}/public_html/halo.txt`), 'versi baru');
      const dl = await t.app.inject({ method: 'GET', url: B(t.ids.account, `/${rows[0].id}/download`), headers: { cookie: customer().cookie, 'x-kp-client': 'test' } });
      assert.equal(dl.statusCode, 200);
      assert.equal(dl.rawPayload[0], 0x1f);
      const br = await customer().get(B(t.ids.account, `/${rows[0].id}/browse?path=public_html`));
      assert.equal(br.status, 200);
      assert.ok(br.body.items.some((x: any) => x.name === 'halo.txt'));
      assert.ok(existsSync(lib.remoteIndexFile(rows[0])), 'browse index of a remote-only backup is kept locally');
      assert.equal((await customer().get(B(t.ids.account, `/${rows[0].id}/browse?path=public_html`))).status, 200);
      assert.equal((await customer().delete(B(t.ids.account, `/${rows[0].id}`))).status, 403, 'scheduled backups are admin managed');
      const keyName = String(rows[0].remote_key).split('/').pop();
      assert.equal((await su.delete(A(`/backups/${rows[0].id}`))).status, 200);
      assert.ok(![...objects.keys()].some((k) => k.endsWith(`/${keyName}`)), 'remote object deleted too');
      assert.ok(!existsSync(lib.remoteIndexFile(rows[0])), 'local browse index removed with the backup');
    } finally {
      Object.assign(s3m.s3Tuning, saved);
    }
  });
});

describe('backups: policies, runs and scheduler', () => {
  let policyId = 0;
  let destId = 0;
  before(async () => {
    const d = await t.as('superAdmin').post(A('/destinations'), { name: 'Folder Kebijakan', type: 'local', config: { path: '/mnt/policy-test' }, reseller_visible: true });
    destId = d.body.id;
  });

  it('validates policy input', async () => {
    const su = t.as('superAdmin');
    const bad = await su.post(A('/policies'), { name: 'x', time: '25:99' });
    assert.equal(bad.status, 400);
    assert.ok(bad.body.error.fields);
    assert.equal((await su.post(A('/policies'), { name: 'Retensi nol', time: '02:00', retention: 0 })).status, 400);
    assert.equal((await su.post(A('/policies'), { name: 'Akun kosong', time: '02:00', scope: 'accounts', account_ids: [] })).status, 400);
    assert.equal((await su.post(A('/policies'), { name: 'Tujuan hantu', time: '02:00', destination_id: 99999 })).status, 400);
    assert.equal((await su.post(A('/policies'), { name: 'Jenis salah', time: '02:00', type: 'semua' })).status, 400);
  });

  it('creates, updates, runs now: backups land in the destination with retention applied', async () => {
    const su = t.as('superAdmin');
    const res = await su.post(A('/policies'), { name: 'Harian demo', scope: 'accounts', account_ids: [t.ids.account], type: 'files', schedule: 'daily', time: '02:30', retention: 2, destination_id: destId, keep_local: true, allow_customer_restore: true });
    assert.equal(res.status, 201);
    policyId = res.body.id;
    assert.ok(res.body.next_run_at, 'next run is calculated');
    assert.equal(res.body.accounts_count, 1);
    const upd = await su.put(A(`/policies/${policyId}`), { retention: 2, name: 'Harian demo v2' });
    assert.equal(upd.status, 200);
    assert.equal(upd.body.name, 'Harian demo v2');
    for (let i = 0; i < 3; i++) await job(await su.post(A(`/policies/${policyId}/run`)));
    const rows = dbm.all<any>("SELECT * FROM backups WHERE policy_id = ? AND status = 'ready' ORDER BY id", policyId);
    assert.equal(rows.length, 2, 'retention=2');
    assert.ok(rows.every((r) => r.remote_state === 'uploaded' && r.kind === 'scheduled' && r.customer_visible === 1));
    const dest = sysm.sys.path('/mnt/policy-test/kreviademo');
    assert.ok(existsSync(dest) && readFileSync(join(dest, String(rows[0].remote_key).split('/').pop()!)).length > 50);
    const runs = await su.get(A(`/runs?policyId=${policyId}`));
    assert.equal(runs.body.total, 3);
    assert.equal(runs.body.items[0].status, 'done');
    const detail = await su.get(A(`/runs/${runs.body.items[0].id}`));
    assert.match(detail.body.log, /kreviademo: OK/);
    assert.equal(detail.body.backups.length, 1);
    assert.equal((await customer().get(B(t.ids.account) + '?kind=scheduled&search=kreviademo')).body.total >= 2, true, 'customers see allowed scheduled backups');
  });

  it('cannot run the same policy twice at once and refuses empty scopes', async () => {
    const su = t.as('superAdmin');
    const empty = await su.post(A('/policies'), { name: 'Kosong', scope: 'accounts', account_ids: [t.ids.accountEpsilon], exclude_account_ids: [t.ids.accountEpsilon], time: '01:00' });
    assert.equal(empty.status, 201);
    assert.equal((await su.post(A(`/policies/${empty.body.id}/run`))).status, 400);
    const r = await su.post(A(`/policies/${policyId}/run`));
    assert.equal(r.status, 202);
    assert.equal((await su.post(A(`/policies/${policyId}/run`))).status, 409);
    await job(r);
  });

  it('scheduler tick queues due policies once and moves next_run_at forward', async () => {
    dbm.run("UPDATE backup_policies SET next_run_at = '2000-01-01 00:00:00' WHERE id = ?", policyId);
    assert.equal(sched.schedulerTick(), 1);
    const p = lib.getPolicy(policyId)!;
    assert.ok(p.next_run_at! > lib.nowSql());
    const run = dbm.get<any>("SELECT * FROM backup_runs WHERE policy_id = ? AND trigger = 'scheduled' ORDER BY id DESC", policyId)!;
    await t.waitForJob(run.job_id);
    assert.equal(sched.schedulerTick(), 0);
    dbm.run('UPDATE backup_policies SET enabled = 0 WHERE id = ?', policyId);
    dbm.run("UPDATE backup_policies SET next_run_at = '2000-01-01 00:00:00' WHERE id = ?", policyId);
    assert.equal(sched.schedulerTick(), 0, 'disabled policies never run');
  });

  it('next run calculation honours daily/weekly/monthly and the time zone', () => {
    const after = new Date('2026-12-08T10:00:00Z'); // Tuesday 17:00 in Jakarta
    const d = lib.nextRunAt({ schedule: 'daily', weekday: 0, monthday: 1, time: '02:00' }, after, 'Asia/Jakarta');
    assert.equal(d.toISOString(), '2026-12-08T19:00:00.000Z');
    const w = lib.nextRunAt({ schedule: 'weekly', weekday: 0, monthday: 1, time: '03:30' }, after, 'Asia/Jakarta');
    assert.equal(w.toISOString(), '2026-12-12T20:30:00.000Z');
    const mo = lib.nextRunAt({ schedule: 'monthly', weekday: 0, monthday: 31, time: '00:00' }, new Date('2027-02-01T00:00:00Z'), 'UTC');
    assert.equal(mo.toISOString(), '2027-02-28T00:00:00.000Z');
  });

  it('reseller policies: own scope only, private from other resellers, destinations limited', async () => {
    const ad = t.as('admin');
    const foreign = await ad.post(A('/policies'), { name: 'Curang', scope: 'accounts', account_ids: [t.ids.accountEpsilon], time: '02:00' });
    assert.equal(foreign.status, 400);
    const own = await ad.post(A('/policies'), { name: 'Klien saya', scope: 'all', time: '05:00', destination_id: destId });
    assert.equal(own.status, 201);
    assert.equal(own.body.accounts_count, 2);
    const hidden = await t.as('superAdmin').post(A('/destinations'), { name: 'Rahasia', type: 'local', config: { path: '/mnt/rahasia' }, reseller_visible: false });
    assert.equal((await ad.post(A('/policies'), { name: 'Curang2', scope: 'all', time: '05:00', destination_id: hidden.body.id })).status, 400);
    assert.equal((await t.as('admin2').get(A(`/policies/${own.body.id}`))).status, 404);
    assert.equal((await t.as('admin2').put(A(`/policies/${own.body.id}`), { name: 'x' })).status, 404);
    assert.equal((await t.as('admin2').delete(A(`/policies/${own.body.id}`))).status, 404);
    assert.ok((await ad.get(A('/policies'))).body.items.every((p: any) => p.owner.username === 'reseller'));
    await job(await ad.post(A(`/policies/${own.body.id}/run`)));
    const rows = dbm.all<any>('SELECT account_id FROM backups WHERE policy_id = ?', own.body.id).map((r) => r.account_id).sort();
    assert.deepEqual(rows, [t.ids.accountBeta, t.ids.accountDelta].sort());
    const bk = await ad.get(A('/backups'));
    assert.ok(bk.body.items.length >= 2 && bk.body.items.every((b: any) => [t.ids.accountBeta, t.ids.accountDelta].includes(b.account_id)));
    assert.equal((await t.as('admin2').get(A('/backups'))).body.total, 0);
    const fb = dbm.get<any>('SELECT id FROM backups WHERE policy_id = ?', own.body.id)!;
    assert.equal((await t.as('admin2').get(A(`/backups/${fb.id}`))).status, 404);
    assert.equal((await ad.get(A(`/backups/${fb.id}`))).status, 200);
    assert.equal((await ad.delete(A(`/policies/${own.body.id}`))).status, 200);
  });

  it('failed accounts are reported in the run and staff are notified', async () => {
    const su = t.as('superAdmin');
    const p = await su.post(A('/policies'), { name: 'Akun rusak', scope: 'accounts', account_ids: [t.ids.account, t.ids.accountGamma], type: 'files', time: '06:00', destination_id: destId });
    dbm.run('UPDATE backup_destinations SET enabled = 0 WHERE id = ?', destId);
    await job(await su.post(A(`/policies/${p.body.id}/run`)));
    dbm.run('UPDATE backup_destinations SET enabled = 1 WHERE id = ?', destId);
    const run = dbm.get<any>('SELECT * FROM backup_runs WHERE policy_id = ?', p.body.id)!;
    assert.equal(run.status, 'failed', run.log);
    assert.equal(run.failed_count, 2);
    assert.match(run.log, /dinonaktifkan/);
    assert.ok(dbm.get<any>("SELECT id FROM notifications WHERE title LIKE '%Akun rusak%' AND level = 'danger'"));
  });
});

describe('backups: restore a terminated account', () => {
  it('recreates the account from an orphan backup (files, database, mailbox, dns, domains)', async () => {
    const su = t.as('superAdmin');
    const pkg = dbm.get<any>('SELECT id FROM packages ORDER BY id LIMIT 1')!.id;
    const { account } = await prov.createAccount({ username: 'kreviaphoenix', domain: 'phoenix-demo.id', ownerId: t.ids.customer, resellerId: null, packageId: pkg, password: 'Sandi#Kuat2026' });
    await sysm.sys.writeFile(`${account.home_dir}/public_html/index.html`, '<h1>Phoenix</h1>');
    await sysm.sys.writeFile(`${account.home_dir}/mail/phoenix-demo.id/info/cur/1.msg`, 'Subject: hi');
    const db = await dbsvc.createDatabaseWithUser(account, { nameHint: 'app' });
    const dom = dbm.get<any>('SELECT id FROM domains WHERE account_id = ?', account.id)!;
    dbm.insert('email_mailboxes', { account_id: account.id, domain_id: dom.id, domain: 'phoenix-demo.id', local: 'info', address: 'info@phoenix-demo.id', password_hash: '{SHA512-CRYPT}$6$salt$hash', quota_mb: 500 });
    const addon = await prov.createDomain(account, { type: 'addon', name: 'phoenix-extra.id' });
    assert.ok(addon.domain.id);
    const res = await su.post(B(account.id), { type: 'full' });
    await job(res);
    const backupId = res.body.backup.id;

    await prov.terminateAccount(prov.getAccount(account.id)!);
    assert.equal(prov.getAccount(account.id), undefined);
    assert.equal(lib.getBackup(backupId)!.account_id, null, 'backup survives the account');
    assert.equal((await su.get(A('/backups?orphan=1'))).body.items[0].orphan, true);
    assert.equal((await customer().post(A(`/backups/${backupId}/restore-account`), {})).status, 403);
    assert.equal((await su.post(A(`/backups/${backupId}/restore-account`), { owner_id: 999999, package_id: pkg })).status, 400);

    const decoy = dbm.insert('backups', { account_id: null, username: 'kreviaphoenix', owner_id: t.ids.customer2, type: 'full', kind: 'scheduled', status: 'failed' });
    const r = await su.post(A(`/backups/${backupId}/restore-account`), { owner_id: t.ids.customer, package_id: pkg });
    const j = await job(r);
    const restored = prov.getAccount(j.result.account_id)!;
    assert.equal(restored.username, 'kreviaphoenix');
    assert.equal(restored.owner_id, t.ids.customer);
    assert.equal(await sysm.sys.readFile(`${restored.home_dir}/public_html/index.html`), '<h1>Phoenix</h1>');
    assert.equal(await sysm.sys.readFile(`${restored.home_dir}/mail/phoenix-demo.id/info/cur/1.msg`), 'Subject: hi');
    assert.ok(dbsvc.listAccountDatabases(restored).some((d) => d.name === db.database));
    assert.ok(dbm.get('SELECT id FROM email_mailboxes WHERE address = ?', 'info@phoenix-demo.id'));
    assert.ok(dbm.get('SELECT id FROM domains WHERE name = ? AND account_id = ?', 'phoenix-extra.id', restored.id));
    assert.equal(lib.getBackup(backupId)!.account_id, restored.id, 'backup re-linked to the new account');
    assert.equal(lib.getBackup(backupId)!.owner_id, restored.owner_id);
    assert.equal(lib.getBackup(decoy)!.account_id, null, 'orphans of an unrelated old account with the same username stay orphans');
    dbm.run('DELETE FROM backups WHERE id = ?', decoy);

    const reveal = await su.post(A(`/restores/${r.body.restore.id}/credentials`));
    assert.equal(reveal.status, 200);
    assert.ok(reveal.body.account_password && reveal.body.account_password.length >= 12);
    assert.equal((await su.post(A(`/restores/${r.body.restore.id}/credentials`))).status, 404, 'credentials are shown once');
    const listed = await su.get(A('/restores'));
    assert.ok(listed.body.items.some((x: any) => x.id === r.body.restore.id && x.kind === 'account' && x.status !== 'failed'));
    assert.equal((await su.post(A(`/backups/${backupId}/restore-account`), { owner_id: t.ids.customer, package_id: pkg })).status, 409);
  });

  it('refuses when the username or domain is already taken', async () => {
    const pkg = dbm.get<any>('SELECT id FROM packages ORDER BY id LIMIT 1')!.id;
    const id = dbm.insert('backups', { account_id: null, username: 'kreviademo', primary_domain: 'krevia-demo.id', type: 'full', kind: 'scheduled', status: 'ready', file: 'x/y.tar.gz' });
    const res = await t.as('superAdmin').post(A(`/backups/${id}/restore-account`), { owner_id: t.ids.customer, package_id: pkg });
    assert.equal(res.status, 409);
    dbm.run('DELETE FROM backups WHERE id = ?', id);
  });
});

describe('backups: restore applies the domain registration policy', () => {
  it('re-creates own addon domains but never one under another tenant domain or a reserved name (no skipPolicy)', async () => {
    const su = t.as('superAdmin');
    const pkg = dbm.get<any>('SELECT id FROM packages ORDER BY id LIMIT 1')!.id;
    const betaDom = dbm.get<any>('SELECT primary_domain FROM accounts WHERE id = ?', t.ids.accountBeta)!.primary_domain as string;
    const settings = await import('../src/core/settings.ts');
    const host = settings.getSetting<any>('server').hostname as string;
    const { account } = await prov.createAccount({ username: 'kreviapolicy', domain: 'policy-demo.id', ownerId: t.ids.customer, resellerId: null, packageId: pkg, password: 'Sandi#Kuat2026' });
    await prov.createDomain(account, { type: 'addon', name: 'policy-extra.id' });
    // planted with skipPolicy to stand in for a crafted manifest / an old backup taken before the policy existed
    await prov.createDomain(account, { type: 'addon', name: `mail.${betaDom}`, skipPolicy: true });
    await prov.createDomain(account, { type: 'addon', name: `panel.${host}`, skipPolicy: true });
    const res = await su.post(B(account.id), { type: 'full' });
    await job(res);
    await prov.terminateAccount(prov.getAccount(account.id)!);
    const r = await su.post(A(`/backups/${res.body.backup.id}/restore-account`), { owner_id: t.ids.customer, package_id: pkg });
    const j = await job(r);
    const restored = prov.getAccount(j.result.account_id)!;
    assert.ok(dbm.get('SELECT id FROM domains WHERE name = ? AND account_id = ?', 'policy-extra.id', restored.id), 'own addon restored');
    assert.equal(dbm.get('SELECT id FROM domains WHERE name = ?', `mail.${betaDom}`), undefined, 'no domain under another tenant');
    assert.equal(dbm.get('SELECT id FROM domains WHERE name = ?', `panel.${host}`), undefined, 'no domain under the panel hostname');
    const warn = JSON.stringify(j.result.warnings ?? j.result.result?.warnings ?? []);
    assert.ok(warn.includes(`mail.${betaDom}`) && warn.includes(`panel.${host}`), warn);
    await prov.terminateAccount(restored);
  });
});

describe('backups: cPanel import', () => {
  const OLD_PASS_HASH = '$6$abcdefgh$' + 'x'.repeat(86);
  const file = 'cpmove-olduser.tar.gz';

  before(async () => {
    const root = mkdtempSync(join(tmpdir(), 'cpmove-'));
    const top = join(root, 'cpmove-olduser');
    const w = (rel: string, content: string) => {
      const p = join(top, rel);
      mkdirSync(join(p, '..'), { recursive: true });
      writeFileSync(p, content);
    };
    w('homedir/public_html/index.php', '<?php echo "Toko Lama";');
    w('homedir/public_html/wp-content/uploads/foto.jpg', 'JPEG');
    w('homedir/public_html/blog/index.html', '<h1>Blog</h1>');
    w('homedir/mail/toko-lama.id/info/cur/1.msg', 'Subject: halo');
    w('homedir/mail/cur/ignored.msg', 'x');
    w('homedir/.cpanel/datastore/x', 'cpanel');
    w('homedir/etc/toko-lama.id/shadow', `info:${OLD_PASS_HASH}:19000::::::\nlama:*:19000::::::\n`);
    w('homedir/etc/toko-lama.id/quota', 'info:2147483648\n');
    w('mysql/olduser_blog.sql', 'CREATE TABLE posts (id INT);\nINSERT INTO posts VALUES (1);\n');
    w('mysql.sql', "GRANT USAGE ON *.* TO 'olduser_blog'@'localhost' IDENTIFIED BY PASSWORD '*ABCDEF';\nGRANT ALL PRIVILEGES ON `olduser\\_blog`.* TO 'olduser_blog'@'localhost';\n");
    w('va/toko-lama.id', 'sales: info@toko-lama.id, owner@gmail.com\n*: info@toko-lama.id\nbad: |/usr/bin/evil\n');
    w('userdata/main', 'addon_domains:\n  tokoextra.id: tokoextra.toko-lama.id\nmain_domain: toko-lama.id\nparked_domains:\n  - parkir-lama.id\nsub_domains:\n  - blog.toko-lama.id\n  - tokoextra.toko-lama.id\n');
    w('userdata/blog.toko-lama.id', 'documentroot: /home/olduser/public_html/blog\nservername: blog.toko-lama.id\n');
    w('userdata/tokoextra.toko-lama.id', 'documentroot: /home/olduser/public_html/tokoextra\n');
    w('dnszones/toko-lama.id.db', '$TTL 14400\n@ IN SOA ns1.old.net. hostmaster.toko-lama.id. ( 2026010101 3600 1800 1209600 86400 )\n@ IN NS ns1.old.net.\n@ IN A 192.0.2.10\nwww IN CNAME toko-lama.id.\nshop 3600 IN A 192.0.2.10\napi IN A 198.51.100.7\n@ IN MX 0 mail.toko-lama.id.\n@ IN TXT "v=spf1 +a +mx ~all"\nverify IN TXT ( "google-site-verification=abc" "def" )\ncpanel IN A 192.0.2.10\n');
    w('cp/olduser', 'DNS=toko-lama.id\nIP=192.0.2.10\nPLAN=Paket Lama\n');
    const fsx = await import('node:fs');
    try {
      fsx.symlinkSync('index.php', join(top, 'homedir', 'public_html', 'link-aman'));
      fsx.symlinkSync('/outside-home/secret-target', join(top, 'homedir', 'public_html', 'link-jahat'));
    } catch {
      /* symlinks may need extra privileges on Windows */
    }
    mkdirSync(lib.inboxDir(), { recursive: true });
    await tarm.create({ gzip: true, file: join(lib.inboxDir(), file), cwd: root }, ['cpmove-olduser']);
  });

  it('parsers: zone files, grants, forwarders, userdata, shadow hashes', () => {
    const recs = cp.parseZoneFile('$TTL 3600\n@ IN SOA a. b. ( 1 2 3 4 5 )\nwww IN CNAME @\nmail IN A 1.2.3.4 ; komentar\n@ IN MX 10 mx.example.com.\ntxt IN TXT ( "a b" "c" )\n_sip._tcp IN SRV 10 5 5060 sip\n', 'example.com');
    assert.deepEqual(recs.find((r) => r.name === 'www'), { name: 'www', type: 'CNAME', ttl: 3600, priority: null, content: 'example.com.' });
    assert.equal(recs.find((r) => r.name === 'txt')!.content, 'a bc');
    assert.equal(recs.find((r) => r.type === 'MX')!.priority, 10);
    assert.equal(recs.find((r) => r.type === 'SRV')!.content, '5 5060 sip.example.com.');
    const g = cp.parseGrants("GRANT USAGE ON *.* TO 'u_a'@'localhost' IDENTIFIED BY PASSWORD '*AA';\nGRANT SELECT, INSERT ON `u\\_db`.* TO 'u_a'@'localhost';");
    assert.deepEqual(g, [{ username: 'u_a', databases: [{ name: 'u_db', privileges: ['SELECT', 'INSERT'] }] }]);
    assert.deepEqual(cp.parseForwarders('a: x@y.com, |/bin/sh\nb: :fail: no\n'), [{ address: 'a', destinations: ['x@y.com'] }]);
    assert.equal(cp.parseUserdataMain('main_domain: a.com\naddon_domains:\n  b.com: b.a.com\nsub_domains:\n  - b.a.com\n  - c.a.com\n').subs.length, 2);
    assert.equal(cp.convertShadowHash('$6$s$h'), '{SHA512-CRYPT}$6$s$h');
    assert.equal(cp.convertShadowHash('*'), '');
  });

  it('analysis reads the tarball without creating anything', async () => {
    const res = await t.as('superAdmin').post(A('/import/analyze'), { file });
    const j = await job(res);
    const s = j.result;
    assert.equal(s.cpanel_user, 'olduser');
    assert.equal(s.main_domain, 'toko-lama.id');
    assert.equal(s.ip, '192.0.2.10');
    assert.deepEqual(s.addon_domains.map((a: any) => a.domain), ['tokoextra.id']);
    assert.deepEqual(s.sub_domains.map((x: any) => x.name), ['blog.toko-lama.id']);
    assert.deepEqual(s.parked_domains, ['parkir-lama.id']);
    assert.deepEqual(s.databases.map((d: any) => d.name), ['olduser_blog']);
    assert.equal(s.db_users[0].username, 'olduser_blog');
    assert.ok(s.mailboxes.some((x: any) => x.address === 'info@toko-lama.id' && x.has_password && x.quota_mb === 2048));
    assert.ok(s.forwarders.some((f: any) => f.address === 'sales@toko-lama.id'));
    assert.ok(!s.forwarders.some((f: any) => f.destinations.some((d: string) => d.startsWith('|'))));
    assert.deepEqual(s.dns_zones, ['toko-lama.id']);
    assert.ok(s.suggested_username.length >= 3);
    assert.equal(dbm.get('SELECT id FROM accounts WHERE primary_domain = ?', 'toko-lama.id'), undefined);
  });

  it('inbox management: list, safe names; customers and resellers without the permission are locked out', async () => {
    const su = t.as('superAdmin');
    const list = await su.get(A('/import/inbox'));
    assert.ok(list.body.items.some((i: any) => i.name === file));
    assert.equal((await su.post(A('/import/analyze'), { file: '../../outside/file.tar.gz' })).status, 400);
    assert.equal((await su.post(A('/import/analyze'), { file: 'tidak-ada.tar.gz' })).status, 404);
    assert.equal((await su.post(A('/import/analyze'), { file: 'x.zip' })).status, 400);
    assert.equal((await t.as('admin').post(A('/import/analyze'), { file })).status, 403);
    assert.equal((await customer().post(A('/import/analyze'), { file })).status, 403);
  });

  it('imports into a new account: files, mail, domains, database, dns; unsafe items dropped', async () => {
    const su = t.as('superAdmin');
    const pkg = dbm.get<any>('SELECT id FROM packages ORDER BY id LIMIT 1')!.id;
    const base = { file, owner_id: t.ids.customer, package_id: pkg, username: 'tokolama', domain: 'toko-lama.id' };
    assert.equal((await su.post(A('/import'), { ...base, username: 'root' })).status, 400);
    assert.equal((await su.post(A('/import'), { ...base, username: 'kreviademo' })).status, 409);
    assert.equal((await su.post(A('/import'), { ...base, domain: 'krevia-demo.id' })).status, 409);
    assert.equal((await su.post(A('/import'), { ...base, owner_id: 999999 })).status, 400);

    const res = await su.post(A('/import'), { ...base, keep_source: true });
    const j = await job(res);
    const acc = prov.getAccount(j.result.account_id)!;
    assert.equal(acc.username, 'tokolama');
    assert.equal(acc.owner_id, t.ids.customer);
    const h = acc.home_dir;
    assert.equal(await sysm.sys.readFile(`${h}/public_html/index.php`), '<?php echo "Toko Lama";');
    assert.equal(await sysm.sys.readFile(`${h}/public_html/wp-content/uploads/foto.jpg`), 'JPEG');
    assert.equal(await sysm.sys.readFile(`${h}/mail/toko-lama.id/info/cur/1.msg`), 'Subject: halo');
    assert.ok(!(await sysm.sys.exists(`${h}/.cpanel`)) && !(await sysm.sys.exists(`${h}/etc`)), 'cPanel internals dropped');
    assert.ok(!(await sysm.sys.exists(`${h}/mail/cur`)), 'cPanel default mailbox skipped');
    assert.ok(!(await sysm.sys.exists(`${h}/public_html/link-jahat`)), 'absolute symlink dropped');
    const doms = dbm.all<any>('SELECT name, type, document_root FROM domains WHERE account_id = ? ORDER BY name', acc.id).map((d) => `${d.type}:${d.name}:${d.document_root ?? ''}`);
    assert.ok(doms.includes('addon:tokoextra.id:public_html/tokoextra'), doms.join(','));
    assert.ok(doms.some((d) => d.startsWith('subdomain:blog.toko-lama.id:public_html/blog')));
    assert.ok(doms.some((d) => d.startsWith('alias:parkir-lama.id')));
    assert.ok(dbsvc.listAccountDatabases(acc).some((d) => d.name === 'tokolama_blog'));
    assert.ok(dbm.get('SELECT id FROM db_users WHERE username = ? AND account_id = ?', 'tokolama_blog', acc.id));
    const mb = dbm.get<any>('SELECT * FROM email_mailboxes WHERE address = ?', 'info@toko-lama.id')!;
    assert.equal(mb.account_id, acc.id);
    assert.equal(mb.password_hash, `{SHA512-CRYPT}${OLD_PASS_HASH}`);
    assert.equal(mb.quota_mb, (await import('../src/core/features.ts')).accountLimits(acc).email_quota_mb, 'imported quota is clamped to the package mailbox quota');
    assert.ok(dbm.get("SELECT id FROM email_forwarders WHERE address = 'sales@toko-lama.id'"));
    assert.ok(!dbm.get("SELECT id FROM email_forwarders WHERE address LIKE 'bad@%'"));
    const dns = await import('../src/core/dns.ts');
    const recs = dns.listRecords(dns.getZoneByName('toko-lama.id')!.id);
    assert.equal(recs.find((r) => r.name === 'shop' && r.type === 'A')!.content, acc.ip_address, 'records on the old server IP follow the new IP');
    assert.ok(recs.some((r) => r.name === 'api' && r.content === '198.51.100.7'));
    assert.ok(recs.some((r) => r.name === 'verify' && r.content === 'google-site-verification=abcdef'));
    assert.ok(!recs.some((r) => r.name === 'cpanel'));
    assert.equal(recs.filter((r) => r.type === 'MX').length, 1);
    const reveal = await su.post(A(`/restores/${res.body.restore.id}/credentials`));
    assert.ok(reveal.body.account_password && reveal.body.db_users.some((u: any) => u.username === 'tokolama_blog'));
    assert.ok(existsSync(join(lib.inboxDir(), file)), 'keep_source keeps the tarball');
    const rr = await su.get(A(`/restores/${res.body.restore.id}`));
    assert.equal(rr.body.kind, 'import');
    assert.match(rr.body.log, /Akun tokolama dibuat/);
  });

  it('deletes the source tarball after a successful import unless keep_source is set', async () => {
    const su = t.as('superAdmin');
    const pkg = dbm.get<any>('SELECT id FROM packages ORDER BY id LIMIT 1')!.id;
    dbm.run("DELETE FROM domains WHERE name IN ('tokoextra.id','parkir-lama.id')");
    const res = await su.post(A('/import'), { file, owner_id: t.ids.customer, package_id: pkg, username: 'tokobaru', domain: 'toko-baru.id' });
    await job(res);
    assert.ok(!existsSync(join(lib.inboxDir(), file)));
  });

  it('rejects archives that are not cPanel backups', async () => {
    const su = t.as('superAdmin');
    const dir = mkdtempSync(join(tmpdir(), 'notcp-'));
    mkdirSync(join(dir, 'foo'));
    writeFileSync(join(dir, 'foo', 'a.txt'), 'x');
    await tarm.create({ gzip: true, file: join(lib.inboxDir(), 'bukan-cpanel.tar.gz'), cwd: dir }, ['foo']);
    const j = await job(await su.post(A('/import/analyze'), { file: 'bukan-cpanel.tar.gz' }), 'failed');
    assert.match(j.error, /bukan backup cPanel/);
  });

  it('hostile userdata/shadow cannot inject domains, docroots or passwd lines', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cpjahat-'));
    const top = join(root, 'cpmove-jahat');
    const w = (rel: string, content: string) => {
      mkdirSync(join(top, rel, '..'), { recursive: true });
      writeFileSync(join(top, rel), content);
    };
    w('homedir/public_html/index.html', 'ok');
    w('userdata/main', 'addon_domains:\n  evil.id;include: evil.jahat.id\nmain_domain: jahat.id\nparked_domains:\n  - parkir{x}.id\nsub_domains:\n  - blog.jahat.id\n');
    w('userdata/blog.jahat.id', 'documentroot: /home/jahat/public_html/x;}root\n');
    w('homedir/etc/jahat.id/shadow', 'bos:$6$a$b\tinjected\n');
    w('cp/jahat', 'DNS=jahat.id\n');
    await tarm.create({ gzip: true, file: join(lib.inboxDir(), 'cpmove-jahat.tar.gz'), cwd: root }, ['cpmove-jahat']);
    const pkg = dbm.get<any>('SELECT id FROM packages ORDER BY id LIMIT 1')!.id;
    const j = await job(await t.as('superAdmin').post(A('/import'), { file: 'cpmove-jahat.tar.gz', owner_id: t.ids.customer, package_id: pkg, username: 'jahatimp', domain: 'jahat.id' }));
    const acc = prov.getAccount(j.result.account_id)!;
    const doms = dbm.all<any>('SELECT name, document_root FROM domains WHERE account_id = ?', acc.id);
    assert.ok(!doms.some((d) => /[;{}]/.test(d.name) || /[;{}]/.test(d.document_root ?? '')), JSON.stringify(doms));
    assert.ok(doms.some((d) => d.name === 'blog.jahat.id'), 'valid subdomain still created with the default docroot');
    assert.ok(j.result.warnings.some((x: string) => /tidak valid/.test(x)));
    const mb = dbm.get<any>('SELECT * FROM email_mailboxes WHERE address = ?', 'bos@jahat.id')!;
    assert.equal(mb.password_hash, '{SHA512-CRYPT}!');
    assert.equal(mb.login_enabled, 0);
    await prov.terminateAccount(acc);
  });
});

describe('backups: settings, summary, hooks and housekeeping', () => {
  it('settings are super admin only and validated', async () => {
    const su = t.as('superAdmin');
    assert.equal((await t.as('admin').get(A('/settings'))).status, 403);
    assert.equal((await su.put(A('/settings'), { default_retention: 0 })).status, 400);
    const ok = await su.put(A('/settings'), { default_retention: 14, notify_email: 'ops@prasetiokreasi.id' });
    assert.equal(ok.body.default_retention, 14);
    assert.equal((await su.get(A('/settings'))).body.notify_email, 'ops@prasetiokreasi.id');
  });

  it('disabling backups blocks customer backups but not staff', async () => {
    const su = t.as('superAdmin');
    await su.put(A('/settings'), { enabled: false });
    assert.equal((await customer().post(B(t.ids.account), { type: 'dns' })).status, 403);
    await job(await su.post(B(t.ids.account), { type: 'dns' }));
    await su.put(A('/settings'), { enabled: true });
  });

  it('low disk space refuses new backups', async () => {
    const su = t.as('superAdmin');
    await purge();
    await su.put(A('/settings'), { min_free_mb: 100_000_000 });
    const r = await customer().post(B(t.ids.account), { type: 'dns' });
    assert.equal(r.status, 500);
    assert.match(r.body.error.message, /Ruang disk|disk/i);
    await su.put(A('/settings'), { min_free_mb: 1024 });
  });

  it('admin summary works for super admin and reseller', async () => {
    const s = await t.as('superAdmin').get(A('/summary'));
    assert.equal(s.status, 200);
    assert.ok(s.body.backups > 0 && s.body.total_bytes > 0 && 'disk_free_bytes' in s.body);
    const r = await t.as('admin').get(A('/summary'));
    assert.equal(r.status, 200);
    assert.equal(r.body.disk_free_bytes, null);
  });

  it('account termination keeps backups (orphans) and removes the account from policies', async () => {
    const pkg = dbm.get<any>('SELECT id FROM packages ORDER BY id LIMIT 1')!.id;
    const { account } = await prov.createAccount({ username: 'kreviahapus', domain: 'hapus-demo.id', ownerId: t.ids.customer, resellerId: null, packageId: pkg, password: 'Sandi#Kuat2026' });
    const pid = dbm.insert('backup_policies', { name: 'Uji hapus', owner_id: t.ids.superAdmin, scope: 'accounts', account_ids: [account.id, t.ids.account], time: '02:00' });
    const bid = await makeBackup('files', account.id, 'superAdmin');
    await prov.terminateAccount(prov.getAccount(account.id)!);
    assert.equal(lib.getBackup(bid)!.account_id, null);
    assert.equal(lib.getBackup(bid)!.username, 'kreviahapus');
    assert.ok(lib.getBackup(bid)!.orphaned_at, 'termination time recorded for orphan retention');
    assert.deepEqual(JSON.parse(lib.getPolicy(pid)!.account_ids), [t.ids.account]);
  });

  it('housekeeping purges orphan backups past the retention period', async () => {
    await t.as('superAdmin').put(A('/settings'), { orphan_retention_days: 5 });
    const old = dbm.insert('backups', { account_id: null, username: 'lama', type: 'full', kind: 'scheduled', status: 'ready', created_at: '2020-01-01 00:00:00' });
    const fresh = dbm.insert('backups', { account_id: null, username: 'baru', type: 'full', kind: 'scheduled', status: 'ready' });
    const oldButJustOrphaned = dbm.insert('backups', { account_id: null, username: 'barudihapus', type: 'full', kind: 'scheduled', status: 'ready', created_at: '2020-01-01 00:00:00', orphaned_at: dbm.scalar("SELECT datetime('now')") });
    const r = await sched.housekeeping();
    assert.ok(r.orphans >= 1);
    assert.equal(lib.getBackup(old), undefined);
    assert.ok(lib.getBackup(fresh));
    assert.ok(lib.getBackup(oldButJustOrphaned), 'retention counts from the termination, not from the backup date');
    dbm.run('DELETE FROM backups WHERE id IN (?, ?)', fresh, oldButJustOrphaned);
  });

  it('interrupted work is marked failed on restart', () => {
    const id = dbm.insert('backups', { account_id: t.ids.account, username: 'kreviademo', type: 'full', kind: 'manual', status: 'creating' });
    eng.recoverInterrupted();
    assert.equal(lib.getBackup(id)!.status, 'failed');
  });

  it('audit log records mutations (without secrets)', () => {
    const rows = dbm.all<any>("SELECT action, details FROM audit_log WHERE action LIKE 'backups.%'");
    const actions = new Set(rows.map((r) => r.action));
    for (const a of ['backups.create', 'backups.delete', 'backups.restore_files', 'backups.destination_create', 'backups.policy_create', 'backups.import', 'backups.restore_account', 'backups.upload']) assert.ok(actions.has(a), a);
    assert.ok(!rows.some((r) => /SuperSecretKey123|PRIVATE KEY/.test(r.details)));
  });

  it('seed inserts realistic Indonesian demo data', async () => {
    for (const tbl of ['backup_restores', 'backup_runs', 'backups', 'backup_policies', 'backup_destinations']) dbm.run(`DELETE FROM ${tbl}`);
    const mod = (await import('../src/modules/backups/index.ts')).default;
    await mod.seed!({ superAdmin: { id: t.ids.superAdmin } as any, admins: t.seed.admins, customers: t.seed.customers, packages: t.seed.packages, accounts: t.seed.accounts, rand: Math.random, log: () => {} });
    assert.ok(dbm.scalar('SELECT COUNT(*) FROM backup_destinations') >= 3);
    assert.ok(dbm.scalar('SELECT COUNT(*) FROM backup_policies') >= 2);
    assert.ok(dbm.scalar("SELECT COUNT(*) FROM backups WHERE status = 'ready' AND account_id = ?", t.ids.account) >= 4);
    assert.ok(dbm.scalar('SELECT COUNT(*) FROM backup_runs') >= 3);
    const res = await customer().get(B(t.ids.account));
    assert.ok(res.body.items.some((b: any) => /WordPress/.test(b.note ?? '')));
    assert.ok(!JSON.stringify((await t.as('superAdmin').get(A('/destinations'))).body).includes('demo-secret-not-real'));
  });
});
