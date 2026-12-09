/**
 * createAccount() is called directly by restore-account and the cPanel import (no accounts-service wrapper): an
 * unspecified PHP version / shell flag must follow the package, not the server default (found on a real Linux box:
 * restored accounts got php 8.4 that was not installed -> no FPM pool -> 502, and /usr/sbin/nologin despite the package).
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { setupTest, type TestContext } from './helpers.ts';

let t: TestContext;
let prov: typeof import('../src/core/provision.ts');

before(async () => {
  t = await setupTest({ only: ['domains', 'accounts'] });
  prov = await import('../src/core/provision.ts');
});
after(async () => {
  await t.close();
});

describe('createAccount defaults follow the package', () => {
  it('picks an allowed PHP version and the package shell flag when none is given', async () => {
    const pkg = await t.as('superAdmin').post('/api/admin/packages', { name: 'Only 8.5 + shell', php_versions: ['8.5'], shell_access: true });
    assert.equal(pkg.status, 201, JSON.stringify(pkg.body));
    const { account } = await prov.createAccount({ username: 'pkgdef1', domain: 'pkgdef1.id', ownerId: t.ids.customer, resellerId: null, packageId: pkg.body.id, password: 'Sandi#Kuat2026' });
    assert.equal(account.php_version, '8.5');
    assert.equal(account.shell_access, 1);
  });

  it('keeps shell off for a package without shell access and honours an explicit flag', async () => {
    const pkg = await t.as('superAdmin').post('/api/admin/packages', { name: 'No shell', php_versions: ['8.4', '8.5'], shell_access: false });
    assert.equal(pkg.status, 201, JSON.stringify(pkg.body));
    const a = await prov.createAccount({ username: 'pkgdef2', domain: 'pkgdef2.id', ownerId: t.ids.customer, resellerId: null, packageId: pkg.body.id, password: 'Sandi#Kuat2026' });
    assert.equal(a.account.shell_access, 0);
    assert.ok(['8.4', '8.5'].includes(a.account.php_version));
    const b = await prov.createAccount({ username: 'pkgdef3', domain: 'pkgdef3.id', ownerId: t.ids.customer, resellerId: null, packageId: pkg.body.id, password: 'Sandi#Kuat2026', shellAccess: true, phpVersion: '8.5' });
    assert.equal(b.account.shell_access, 1);
    assert.equal(b.account.php_version, '8.5');
  });
});
