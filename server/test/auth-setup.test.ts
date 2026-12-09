/** A13: first-run setup is atomic. Own file: needs a database without users. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

const dataDir = mkdtempSync(join(tmpdir(), 'kp-test-setup-'));
process.env.KP_DATA_DIR = dataDir;
process.env.KP_MODE = 'sim';
process.env.KP_DEMO = '0';
process.env.KP_LOG_LEVEL = 'silent';
process.env.KP_ONLY_MODULES = 'users';

let app: any;
before(async () => {
  const { buildApp } = await import('../src/app.ts');
  app = await buildApp({ logger: false });
  await app.ready();
});
after(async () => {
  await app.close();
  try {
    (await import('../src/core/db.ts')).db.close();
  } catch {
    /* closed */
  }
  try {
    rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* windows */
  }
});

describe('A13: setup race', () => {
  it('concurrent setup requests create exactly one super admin', async () => {
    const post = (n: string) =>
      app.inject({
        method: 'POST',
        url: '/api/auth/setup',
        headers: { 'x-kp-client': 'test', 'content-type': 'application/json' },
        payload: JSON.stringify({ name: `Admin ${n}`, username: `admin${n}`, email: `admin${n}@example.test`, password: 'Rahasia#2026x' }),
      });
    const res = await Promise.all(['one', 'two', 'three', 'four'].map(post));
    const ok = res.filter((r: any) => r.statusCode === 200).length;
    const { scalar } = await import('../src/core/db.ts');
    assert.equal(ok, 1, res.map((r: any) => r.statusCode).join(','));
    assert.equal(Number(scalar("SELECT COUNT(*) FROM users WHERE role = 'super_admin'")), 1);
    assert.equal(res.filter((r: any) => r.statusCode === 403).length, 3);
  });
});
