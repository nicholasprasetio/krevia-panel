/**
 * Customer sign-in as in cPanel: the hosting username signs in the account's customer, staff can make the hosting
 * password the panel password too, and a real server sends panel mail through the local Postfix by default.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { setupTest, type TestContext } from './helpers.ts';

let t: TestContext;
let dbm: typeof import('../src/core/db.ts');
let authm: typeof import('../src/core/auth.ts');
let settingsm: typeof import('../src/core/settings.ts');
let ipN = 10;
const nextIp = () => `203.0.113.${(ipN++ % 230) + 10}`;
const STRONG = 'Kuat#Sekali2026xy';

before(async () => {
  t = await setupTest();
  dbm = await import('../src/core/db.ts');
  authm = await import('../src/core/auth.ts');
  settingsm = await import('../src/core/settings.ts');
});
after(async () => {
  await t.close();
});

async function login(username: string, password: string) {
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/auth/login',
    remoteAddress: nextIp(),
    headers: { 'x-kp-client': 'test', 'content-type': 'application/json' },
    payload: JSON.stringify({ username, password }),
  });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}
const account = (id: number) => dbm.get<{ username: string; owner_id: number }>('SELECT username, owner_id FROM accounts WHERE id = ?', id)!;
const user = (id: number) => dbm.get<any>('SELECT * FROM users WHERE id = ?', id)!;

describe('login with the hosting username', () => {
  it('signs in the customer that owns the account, with the panel password', async () => {
    const acc = account(t.ids.account);
    const owner = user(acc.owner_id);
    assert.notEqual(acc.username, owner.username, 'fixture: hosting and panel usernames differ');
    dbm.run('UPDATE users SET password_hash = ? WHERE id = ?', await authm.hashPassword(STRONG), owner.id);
    const ok = await login(acc.username.toUpperCase(), STRONG);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.id, owner.id);
    assert.equal((await login(acc.username, 'salah-sekali-123')).status, 401);
    const attempt = dbm.get<any>('SELECT * FROM login_attempts ORDER BY id DESC LIMIT 1')!;
    assert.equal(attempt.user_id, owner.id, 'a wrong password counts against the owner, not as an unknown name');
  });

  it('a panel username or email that matches always wins over a hosting username', async () => {
    const acc = account(t.ids.accountBeta);
    const other = dbm.insert('users', {
      role: 'customer', username: acc.username, email: `${acc.username}-x@example.test`, name: 'Lain', password_hash: await authm.hashPassword('Lain#Sandi2026'),
    });
    try {
      const res = await login(acc.username, 'Lain#Sandi2026');
      assert.equal(res.status, 200);
      assert.equal(res.body.user.id, other);
    } finally {
      dbm.run('DELETE FROM users WHERE id = ?', other);
    }
  });

  it('an unknown name is still unknown', async () => {
    assert.equal((await login('tidak-ada-akun-ini', STRONG)).status, 401);
  });
});

describe('hosting password as the panel password (panel_too)', () => {
  it('staff can set both at once; the customer then signs in with the hosting username and that password', async () => {
    const acc = account(t.ids.accountGamma);
    const pw = 'Sama#Untuk2026Semua';
    const res = await t.as('superAdmin').post(`/api/admin/accounts/${t.ids.accountGamma}/password`, { password: pw, panel_too: true });
    assert.equal(res.status, 200);
    assert.equal(res.body.panel_too, true);
    assert.equal((await login(acc.username, pw)).status, 200);
    const log = dbm.get<any>("SELECT details FROM audit_log WHERE action = 'accounts.password' ORDER BY id DESC LIMIT 1")!;
    assert.equal(JSON.parse(log.details).panel_too, true);
    assert.ok(!log.details.includes(pw));
  });

  it('without the option only the hosting password changes', async () => {
    const acc = account(t.ids.accountGamma);
    const before = user(acc.owner_id).password_hash;
    const res = await t.as('superAdmin').post(`/api/admin/accounts/${t.ids.accountGamma}/password`, { password: 'Hanya#Hosting2026x' });
    assert.equal(res.status, 200);
    assert.equal(res.body.panel_too, false);
    assert.equal(user(acc.owner_id).password_hash, before);
  });

  it("a reseller cannot set the panel password of a customer that is not its own, and nothing changes", async () => {
    const acc = dbm.get<{ id: number; owner_id: number }>('SELECT id, owner_id FROM accounts WHERE reseller_id = ? ORDER BY id LIMIT 1', t.ids.admin)!;
    assert.ok(acc, 'fixture: the reseller manages an account');
    const admin = user(t.ids.admin);
    const ownerParent = user(acc.owner_id).parent_id;
    const perms = new Set<string>(JSON.parse(admin.permissions || '[]'));
    perms.add('accounts.password');
    dbm.run('UPDATE users SET permissions = ? WHERE id = ?', JSON.stringify([...perms]), t.ids.admin);
    dbm.run('UPDATE users SET parent_id = NULL WHERE id = ?', acc.owner_id);
    try {
      const before = user(acc.owner_id).password_hash;
      const chpasswd = () => Number(dbm.scalar("SELECT COUNT(*) FROM system_commands WHERE account_id = ? AND command LIKE '%chpasswd%'", acc.id));
      const cmdsBefore = chpasswd();
      const r = await t.as('admin').post(`/api/admin/accounts/${acc.id}/password`, { password: 'Bukan#Milikku2026', panel_too: true });
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.equal(user(acc.owner_id).password_hash, before);
      assert.equal(chpasswd(), cmdsBefore, 'the hosting password is not changed either');
      dbm.run('UPDATE users SET parent_id = ? WHERE id = ?', t.ids.admin, acc.owner_id);
      const own = await t.as('admin').post(`/api/admin/accounts/${acc.id}/password`, { password: 'Milikku#Sendiri2026', panel_too: true });
      assert.equal(own.status, 200, JSON.stringify(own.body));
      assert.equal(own.body.panel_too, true);
    } finally {
      dbm.run('UPDATE users SET permissions = ?, parent_id = ? WHERE id = ?', admin.permissions, admin.parent_id, t.ids.admin);
      dbm.run('UPDATE users SET parent_id = ? WHERE id = ?', ownerParent, acc.owner_id);
    }
  });
});

describe('panel mail transport defaults', () => {
  it('a real server that never chose a transport sends through sendmail as no-reply@<hostname>; simulation keeps the outbox', () => {
    const saved = process.env.KP_MODE;
    const row = dbm.get<{ value: string }>("SELECT value FROM settings WHERE key = 'mail'");
    dbm.run("DELETE FROM settings WHERE key = 'mail'");
    const server = settingsm.getSetting<any>('server');
    try {
      delete process.env.KP_MODE;
      assert.equal(settingsm.mailSettings().transport, 'outbox');
      process.env.KP_MODE = 'linux';
      settingsm.setSetting('server', { ...server, hostname: 'panel.contoh.test' });
      const m = settingsm.mailSettings();
      assert.equal(m.transport, 'sendmail');
      assert.equal(m.from_address, 'no-reply@panel.contoh.test');
      settingsm.setSetting('mail', { transport: 'outbox', from_address: 'halo@contoh.test' });
      assert.equal(settingsm.mailSettings().transport, 'outbox', 'a saved choice wins');
      assert.equal(settingsm.mailSettings().from_address, 'halo@contoh.test');
    } finally {
      if (saved === undefined) delete process.env.KP_MODE;
      else process.env.KP_MODE = saved;
      settingsm.setSetting('server', server);
      dbm.run("DELETE FROM settings WHERE key = 'mail'");
      if (row) dbm.run("INSERT INTO settings (key, value) VALUES ('mail', ?)", row.value);
    }
  });
});
