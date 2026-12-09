import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { setupTest, type TestContext } from './helpers.ts';

let t: TestContext;
before(async () => {
  t = await setupTest({ only: ['devtools'], moduleSeeds: true });
});
after(async () => {
  await t.close();
});

const B = (id: number) => `/api/accounts/${id}`;

describe('devtools demo seed (Indonesian sample data)', () => {
  it('fills applications, with one stopped and secrets masked', async () => {
    const res = await t.as('customer').get(`${B(t.ids.account)}/apps?perPage=50`);
    assert.equal(res.status, 200);
    assert.equal(res.body.total, 3);
    const names = res.body.items.map((a: any) => a.name);
    assert.deepEqual(names.sort(), ['api-toko', 'bot-notifikasi', 'dashboard-laporan']);
    assert.equal(res.body.items.filter((a: any) => a.status === 'running').length, 2);
    assert.ok(!res.raw.includes('rahasia'));
    assert.ok(!res.raw.includes('AAE-contoh-token-demo'));
  });

  it('fills Git: repository, deploy key and deployment history', async () => {
    const c = t.as('customer');
    const repos = await c.get(`${B(t.ids.account)}/git/repos`);
    assert.equal(repos.body.total, 1);
    assert.equal(repos.body.items[0].name, 'toko-online');
    assert.equal(repos.body.items[0].status, 'ready');
    const deps = await c.get(`${B(t.ids.account)}/git/repos/${repos.body.items[0].id}/deployments`);
    assert.equal(deps.body.total, 3);
    assert.equal((await c.get(`${B(t.ids.account)}/git/keys`)).body.items.length, 1);
  });

  it('fills cron jobs (one disabled) with run history and Redis', async () => {
    const c = t.as('customer');
    const cron = await c.get(`${B(t.ids.account)}/cron?perPage=50`);
    assert.equal(cron.body.total, 4);
    assert.equal(cron.body.items.filter((j: any) => !j.enabled).length, 1);
    const withRuns = cron.body.items.find((j: any) => j.name.startsWith('Backup'));
    assert.equal((await c.get(`${B(t.ids.account)}/cron/${withRuns.id}/runs`)).body.items.length, 1);
    assert.equal((await c.get(`${B(t.ids.account)}/redis`)).body.enabled, true);
  });

  it('admin overview counts the demo data', async () => {
    const o = await t.as('superAdmin').get('/api/admin/devtools/overview');
    assert.ok(o.body.apps.total >= 3);
    assert.ok(o.body.cron.total >= 4);
    assert.ok(o.body.repos.total >= 1);
  });
});
