import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { setupTest, type TestContext } from './helpers.ts';

let t: TestContext;
let db: typeof import('../src/core/db.ts');
let sysm: typeof import('../src/core/system.ts');
let webm: typeof import('../src/core/webserver.ts');
let heal: typeof import('../src/modules/php/heal.ts');
let settings: typeof import('../src/core/settings.ts');
let acc: number;
let dom: number;

const accRow = () => db.get<any>('SELECT php_version FROM accounts WHERE id = ?', acc).php_version;
const domRow = () => db.get<any>('SELECT php_version FROM domains WHERE id = ?', dom).php_version;

const mine = async () => (await heal.healPhpOrphans()).filter((r) => r.account_id === acc);

before(async () => {
  t = await setupTest({ only: ['php'] });
  db = await import('../src/core/db.ts');
  sysm = await import('../src/core/system.ts');
  webm = await import('../src/core/webserver.ts');
  heal = await import('../src/modules/php/heal.ts');
  settings = await import('../src/core/settings.ts');
  acc = t.ids.account;
  dom = db.get<any>(`SELECT id FROM domains WHERE account_id = ? AND type != 'alias' ORDER BY id LIMIT 1`, acc).id;
});
after(async () => {
  await t.close();
});

describe('php - orphan healing', () => {
  it('moves an account and a domain on a missing version to the default installed one, and renders them', async () => {
    settings.patchSetting<any>('server', { php_versions: ['8.3', '8.5'], default_php: '8.5' });
    db.run('UPDATE accounts SET php_version = ? WHERE id = ?', '8.4', acc);
    db.run('UPDATE domains SET php_version = ? WHERE id = ?', '8.1', dom);
    const res = (await heal.healPhpOrphans()).filter((r) => r.account_id === acc);
    assert.equal(res.length, 2);
    assert.equal(accRow(), '8.5');
    assert.equal(domRow(), null, 'the domain follows its account again');
    const name = db.get<any>('SELECT name FROM domains WHERE id = ?', dom).name;
    const username = db.get<any>('SELECT username FROM accounts WHERE id = ?', acc).username;
    assert.match((await sysm.sys.readFile(webm.siteConfPath(name))) ?? '', /8\.5/);
    assert.ok(await sysm.sys.exists(webm.poolConfPath(username, '8.5')));
    const audits = db.all<any>(`SELECT details FROM audit_log WHERE action = 'php.orphan_healed' AND account_id = ?`, acc);
    assert.equal(audits.length, 2);
    assert.ok(audits.some((a) => a.details.includes('"from":"8.4"') && a.details.includes('"to":"8.5"')));
  });

  it('keeps installed versions and is idempotent', async () => {
    db.run('UPDATE accounts SET php_version = ? WHERE id = ?', '8.3', acc);
    db.run('UPDATE domains SET php_version = NULL WHERE id = ?', dom);
    assert.deepEqual(await mine(), []);
    assert.equal(accRow(), '8.3');
    db.run('UPDATE accounts SET php_version = ? WHERE id = ?', '8.4', acc);
    assert.equal((await mine()).length, 1);
    assert.deepEqual(await mine(), []);
    assert.equal(accRow(), '8.5');
  });

  it('does nothing when the installed list is unknown (empty)', async () => {
    settings.patchSetting<any>('server', { php_versions: [] });
    db.run('UPDATE accounts SET php_version = ? WHERE id = ?', '8.1', acc);
    assert.deepEqual(await heal.healPhpOrphans(), []);
    assert.equal(accRow(), '8.1');
  });
});

describe('php - orphan healing scope and safety', () => {
  it('heals only the named account and waits while an apt or PHP job runs', async () => {
    settings.patchSetting<any>('server', { php_versions: ['8.3', '8.5'], default_php: '8.5' });
    db.run('UPDATE accounts SET php_version = ? WHERE id = ?', '8.4', acc);
    assert.deepEqual(await heal.healPhpOrphans({ render: false, username: 'no-such-user' }), []);
    assert.equal(accRow(), '8.4');
    const job = db.insert('jobs', { type: 'server.apt_upgrade', payload: '{}', status: 'running' });
    try {
      assert.deepEqual(await heal.healPhpOrphans({ render: false }), []);
      assert.equal(accRow(), '8.4');
    } finally {
      db.run('DELETE FROM jobs WHERE id = ?', job);
    }
    assert.ok((await heal.healPhpOrphans()).some((r) => r.account_id === acc));
    assert.equal(accRow(), '8.5');
  });
});

describe('php - dpkg status', () => {
  it('a held package counts as installed; only n/c states count as gone', async () => {
    const host = await import('../src/modules/php/host.ts');
    for (const s of ['ii ', 'hi ', 'iW ', 'it ']) assert.equal(host.dpkgInstalled(s), true, s);
    for (const s of ['un ', 'rc ', 'iU ', 'iF ', 'iH ', '']) assert.equal(host.dpkgInstalled(s), false, s);
    for (const s of ['un ', 'rc ', 'pn ']) assert.equal(host.dpkgGone(s), true, s);
    for (const s of ['hi ', 'ii ', 'iU ', 'iF ', 'iH ', '']) assert.equal(host.dpkgGone(s), false, s);
  });
});
