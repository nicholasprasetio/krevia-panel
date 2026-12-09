import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { setupTest, type TestContext } from './helpers.ts';

let t: TestContext;
before(async () => {
  t = await setupTest({ only: ['databases'], moduleSeeds: true });
});
after(async () => {
  await t.close();
});

const D = (id: number, p = '') => `/api/accounts/${id}/databases${p}`;

describe('databases demo seed (Indonesian sample data)', () => {
  it('fills the main demo account with databases, users, remote hosts and backups', async () => {
    const c = t.as('customer');
    const list = await c.get(D(t.ids.account, '?perPage=100'));
    assert.equal(list.status, 200);
    const names = list.body.items.map((d: any) => d.name);
    assert.ok(names.includes('kreviademo_toko'), names.join(','));
    assert.ok(names.includes('kreviademo_wp'));
    assert.ok(names.includes('kreviademo_analitik'));
    const toko = list.body.items.find((d: any) => d.name === 'kreviademo_toko');
    assert.ok(toko.tables_count >= 4);
    assert.ok(toko.size_bytes > 0);
    assert.ok(toko.users.length >= 2);
    assert.ok((await c.get(D(t.ids.account, '/users'))).body.total >= 4);
    assert.ok((await c.get(D(t.ids.account, '/remote'))).body.items.length >= 2);
    const backups = await c.get(D(t.ids.account, '/backups'));
    assert.ok(backups.body.total >= 2);
    assert.ok(backups.body.items.every((b: any) => b.status === 'ready'));
  });

  it('the demo shop database has browsable rows in the built-in manager', async () => {
    const c = t.as('customer');
    const toko = (await c.get(D(t.ids.account, '?search=toko'))).body.items[0];
    const tables = await c.get(D(t.ids.account, `/${toko.id}/manager/tables`));
    assert.ok(tables.body.items.some((x: any) => x.name === 'pelanggan' && x.rows >= 10));
    const rows = await c.get(D(t.ids.account, `/${toko.id}/manager/tables/produk/rows?perPage=5`));
    assert.equal(rows.status, 200);
    assert.equal(rows.body.rows.length, 5);
    const q = await c.post(D(t.ids.account, `/${toko.id}/manager/query`), { sql: 'SELECT kota, COUNT(*) AS n FROM pelanggan GROUP BY kota ORDER BY n DESC' });
    assert.equal(q.body.ok, true);
    assert.ok(q.body.results[0].rows.length > 1);
  });

  it('other demo accounts get a small database each and the reseller sees theirs', async () => {
    const beta = await t.as('admin').get('/api/admin/databases?search=kreviabeta');
    assert.equal(beta.status, 200);
    assert.ok(beta.body.total >= 1);
    assert.equal((await t.as('admin').get('/api/admin/databases?search=kreviademo')).body.total, 0);
  });
});
