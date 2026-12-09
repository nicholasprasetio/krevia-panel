import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { setupTest, type TestContext } from './helpers.ts';

let t: TestContext;
before(async () => {
  t = await setupTest();
});
after(async () => {
  await t.close();
});

describe('core', () => {
  it('health endpoint', async () => {
    const res = await t.anonymous.get('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
  });

  it('rejects unauthenticated access to /auth/me', async () => {
    const res = await t.anonymous.get('/api/auth/me');
    assert.equal(res.status, 401);
  });

  it('every demo session resolves to the right role', async () => {
    assert.equal((await t.as('superAdmin').get('/api/auth/me')).body.user.role, 'super_admin');
    assert.equal((await t.as('admin').get('/api/auth/me')).body.user.role, 'admin');
    const me = await t.as('customer').get('/api/auth/me');
    assert.equal(me.body.user.role, 'customer');
    assert.equal(me.body.accounts.length, 2);
  });

  it('mutations without the x-kp-client header are rejected (CSRF)', async () => {
    const res = await t.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: t.as('customer').cookie } });
    assert.equal(res.statusCode, 403);
  });

  it('seed created the six original tenants with sandboxed home directories', async () => {
    assert.equal(t.seed.accounts.length, 6);
    const { sys } = await import('../src/core/system.ts');
    const demo = t.seed.accounts.find((a) => a.username === 'kreviademo')!;
    assert.ok(await sys.exists(`${demo.home_dir}/public_html`));
  });
});
