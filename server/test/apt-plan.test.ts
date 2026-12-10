import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { setupTest, type TestContext } from './helpers.ts';

// Fixtures are real `apt-get -s` outputs captured on Ubuntu 26.04 (apt 3.2): 59 upgrades, 2 new dependencies,
// 6 kept back by plain `upgrade`, 3 deferred by phasing (apt list --upgradable shows 62 = 59 + 3 phased).
const fx = (n: string) => readFileSync(new URL(`./fixtures/apt/${n}`, import.meta.url), 'utf8');

let t: TestContext;
let up: typeof import('../src/modules/server/updates.ts');
const A = '/api/admin/server';

before(async () => {
  t = await setupTest({ only: ['server'] });
  up = await import('../src/modules/server/updates.ts');
});
after(async () => {
  await t.close();
});

describe('apt plan: parsing real apt-get -s output', () => {
  it('plain upgrade: 53 Inst, 6 kept back, 3 phased', () => {
    const text = fx('upgrade.txt');
    assert.equal(up.parseInst(text).length, 53);
    assert.deepEqual(up.parseKeptBack(text), ['libegl-mesa0', 'libgbm1', 'libgl1-mesa-dri', 'libglx-mesa0', 'mesa-libgallium', 'mesa-vulkan-drivers']);
    assert.deepEqual(up.parsePhased(text), ['libldap-common', 'libldap2', 'tmux']);
  });

  it('--with-new-pkgs upgrade (what the panel installs): 61 Inst incl. 2 new dependencies, nothing kept back', () => {
    const text = fx('upgrade-with-new-pkgs.txt');
    const list = up.parseInst(text);
    assert.equal(list.length, 61);
    assert.deepEqual(list.filter((p) => p.new).map((p) => p.name).sort(), ['libllvm22', 'libz3-4']);
    assert.deepEqual(up.parseKeptBack(text), []);
    assert.deepEqual(up.parsePhased(text), ['libldap-common', 'libldap2', 'tmux']);
    assert.equal(list.some((p) => p.name === 'tmux'), false, 'phased packages are not in the install list');
  });
});

describe('apt plan: routes (sim)', () => {
  it('lists counts, kept back and phased separately', async () => {
    const d = (await t.as('superAdmin').get(`${A}/updates`)).body;
    assert.equal(d.counts.total, d.upgradable.length);
    assert.equal(d.counts.upgrades + d.counts.new_deps, d.counts.total);
    assert.equal(d.counts.kept_back, d.kept_back.length);
    assert.ok(d.kept_back.length > 0 && d.phased.includes('tmux'));
    assert.ok(!d.upgradable.some((p: any) => d.phased.includes(p.name) || d.kept_back.includes(p.name)));
    assert.ok(d.full_upgrade && Array.isArray(d.full_upgrade.removes));
  });

  it('Install all does not touch kept back packages; full upgrade needs the confirmed removal list', async () => {
    const d = (await t.as('superAdmin').get(`${A}/updates`)).body;
    const bad = await t.as('superAdmin').post(`${A}/updates/upgrade`, { full: true });
    assert.equal(bad.status, 400);
    assert.ok(d.full_upgrade.removes.length > 0);
    assert.equal((await t.as('superAdmin').post(`${A}/updates/upgrade`, { full: true, security_only: true, confirm_remove: d.full_upgrade.removes })).status, 400);
    assert.equal((await t.as('customer').post(`${A}/updates/upgrade`, { full: true, confirm_remove: d.full_upgrade.removes })).status, 403);
    // Install all first: afterwards only kept-back packages are left, the case the full upgrade exists for
    const all = await t.as('superAdmin').post(`${A}/updates/upgrade`, {});
    assert.equal(all.status, 202, JSON.stringify(all.body));
    assert.equal((await t.waitForJob(all.body.job.id, 20_000)).status, 'done');
    const mid = (await t.as('superAdmin').get(`${A}/updates`)).body;
    assert.equal(mid.counts.total, 0);
    assert.ok(mid.kept_back.length > 0 && mid.full_upgrade);
    const res = await t.as('superAdmin').post(`${A}/updates/upgrade`, { full: true, confirm_remove: mid.full_upgrade.removes });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    const job = await t.waitForJob(res.body.job.id, 20_000);
    assert.equal(job.status, 'done', job.error ?? '');
    const after = (await t.as('superAdmin').get(`${A}/updates`)).body;
    assert.equal(after.kept_back.length, 0);
    assert.equal(after.full_upgrade, null);
    assert.ok(after.phased.includes('tmux'), 'phased stays deferred');
    assert.equal((await t.as('superAdmin').post(`${A}/updates/upgrade`, { full: true, confirm_remove: [] })).status, 409);
  });
});
