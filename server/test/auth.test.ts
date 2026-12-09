/**
 * Auth security regressions (find-A / find-B): A4 reseller permissions on hosting routes, A8 suspended accounts,
 * A1 2FA policy vs API tokens, A2/A10/A15 login lock/enumeration, A3 TOTP replay + attempt limits,
 * A9 credential revocation, A11 panel URL (host-header injection), A12 impersonation, A16 absolute lifetime.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { setupTest, type TestContext } from './helpers.ts';

let t: TestContext;
let dbm: typeof import('../src/core/db.ts');
let authm: typeof import('../src/core/auth.ts');
let settingsm: typeof import('../src/core/settings.ts');
let cfgm: typeof import('../src/config.ts');
const PW = 'Rahasia#2026x';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
let ipN = 20;
const nextIp = () => `198.51.100.${(ipN++ % 230) + 10}`;

before(async () => {
  t = await setupTest();
  dbm = await import('../src/core/db.ts');
  authm = await import('../src/core/auth.ts');
  settingsm = await import('../src/core/settings.ts');
  cfgm = await import('../src/config.ts');
});
after(async () => {
  await t.close();
});

type Auth = { cookie?: string; token?: string };
async function call(a: Auth, method: string, url: string, body?: unknown, headers: Record<string, string> = {}, ip = '127.0.0.1') {
  const res = await t.app.inject({
    method: method as any,
    url,
    remoteAddress: ip,
    headers: {
      'x-kp-client': 'test',
      ...(a.cookie ? { cookie: `kp_sid=${a.cookie}` } : {}),
      ...(a.token ? { authorization: `Bearer ${a.token}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    payload: body === undefined ? undefined : JSON.stringify(body),
  });
  let parsed: any = res.body;
  try {
    parsed = res.body ? JSON.parse(res.body) : null;
  } catch {
    /* text */
  }
  return { status: res.statusCode, body: parsed, cookie: res.cookies.find((c) => c.name === 'kp_sid')?.value };
}
const login = (username: string, password = PW, ip = nextIp()) => call({}, 'POST', '/api/auth/login', { username, password }, {}, ip);
async function mkUser(username: string, role: 'admin' | 'customer' | 'super_admin', permissions: string[] = [], parent: number | null = null) {
  const id = dbm.insert('users', {
    role, username, email: `${username}@example.test`, name: username, password_hash: await authm.hashPassword(PW),
    permissions: JSON.stringify(permissions), parent_id: parent,
  });
  return id;
}
const row = (u: string) => dbm.get<any>('SELECT * FROM users WHERE username = ?', u)!;
const outbox = () => dbm.all<any>('SELECT * FROM mail_outbox ORDER BY id DESC');
const settle = () => new Promise((r) => setTimeout(r, 60));

describe('A4: zero-permission reseller on /api/accounts/:id/**', () => {
  let a: number;
  let c: Auth;
  before(async () => {
    const id = await mkUser('zeroperm', 'admin', []);
    a = t.ids.accountBeta;
    dbm.run('UPDATE accounts SET reseller_id = ? WHERE id = ?', id, a);
    c = { cookie: (await login('zeroperm')).cookie };
    assert.ok(c.cookie);
  });
  const groups = (a: number): [string, string, unknown?][] => [
    ['POST', `/api/accounts/${a}/password`, { generate_password: true }],
    ['GET', `/api/accounts/${a}/privacy`], ['GET', `/api/accounts/${a}/php`], ['GET', `/api/accounts/${a}/dns/zones`],
    ['GET', `/api/accounts/${a}/dns/meta`], ['GET', `/api/accounts/${a}/domains`], ['GET', `/api/accounts/${a}/deliverability`],
    ['GET', `/api/accounts/${a}/devtools`], ['GET', `/api/accounts/${a}/databases`], ['GET', `/api/accounts/${a}/redirects`],
    ['GET', `/api/accounts/${a}/redis`], ['GET', `/api/accounts/${a}/files/list?path=/`], ['GET', `/api/accounts/${a}/ftp/accounts`],
    ['GET', `/api/accounts/${a}/indexes`], ['GET', `/api/accounts/${a}/ip`], ['GET', `/api/accounts/${a}/hotlink`],
    ['GET', `/api/accounts/${a}/error-pages`], ['GET', `/api/accounts/${a}/email/mailboxes`], ['GET', `/api/accounts/${a}/spam`],
    ['GET', `/api/accounts/${a}/ssl/keys`], ['GET', `/api/accounts/${a}/security/ssh`], ['GET', `/api/accounts/${a}/security/overview`],
    ['GET', `/api/accounts/${a}/support/tickets`], ['GET', `/api/accounts/${a}/track-delivery`], ['GET', `/api/accounts/${a}/terminal`],
    ['GET', `/api/accounts/${a}/apps`], ['GET', `/api/accounts/${a}/git/repos`], ['GET', `/api/accounts/${a}/cron`],
    ['POST', `/api/accounts/${a}/cron`, { schedule: '*/5 * * * *', command: 'id > /tmp/x' }],
    ['GET', `/api/accounts/${a}/backups`], ['POST', `/api/accounts/${a}/backups`, { type: 'full' }],
    ['GET', `/api/accounts/${a}/billing`], ['GET', `/api/accounts/${a}/metrics/overview`],
  ];
  it('gets 403 on every route group', async () => {
    for (const [m, u, b] of groups(a)) {
      const r = await call(c, m, u, b);
      assert.equal(r.status, 403, `${m} ${u} -> ${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
    }
    // the account itself stays visible to its reseller
    assert.equal((await call(c, 'GET', `/api/accounts/${a}`)).status, 200);
  });
  it('is not bypassed by an encoded path', async () => {
    assert.equal((await call(c, 'GET', `/api/accounts/${a}/%63ron`)).status, 403);
  });
  it('with the matching permissions the same routes pass the permission gate', async () => {
    const all = (await import('../src/core/features.ts')).listAdminPermissions().map((p) => p.key);
    dbm.run('UPDATE users SET permissions = ? WHERE username = ?', JSON.stringify(all), 'zeroperm');
    for (const [m, u, b] of groups(a)) {
      if (u.endsWith('/terminal')) continue; // 403 here is the package's shell_access limit, not the permission
      const r = await call(c, m, u, b);
      assert.notEqual(r.status, 403, `${m} ${u} -> ${JSON.stringify(r.body).slice(0, 160)}`);
    }
  });
  it('cron / git / node apps run code: they need devtools.terminal, not just devtools.manage', async () => {
    dbm.run('UPDATE users SET permissions = ? WHERE username = ?', JSON.stringify(['devtools.manage']), 'zeroperm');
    assert.equal((await call(c, 'GET', `/api/accounts/${a}/cron`)).status, 200);
    assert.equal((await call(c, 'POST', `/api/accounts/${a}/cron`, { schedule: '*/5 * * * *', command: 'id > /tmp/x' })).status, 403);
    assert.equal((await call(c, 'POST', `/api/accounts/${a}/git/keys`, { name: 'k' })).status, 403);
    dbm.run('UPDATE users SET permissions = ? WHERE username = ?', JSON.stringify(['devtools.manage', 'devtools.terminal']), 'zeroperm');
    assert.equal((await call(c, 'POST', `/api/accounts/${a}/cron`, { schedule: '*/5 * * * *', command: 'echo ok' })).status, 201);
  });
  it('A8: a reseller is read-only on a suspended account, a super admin keeps working', async () => {
    dbm.run('UPDATE users SET permissions = ? WHERE username = ?', JSON.stringify(['devtools.manage', 'devtools.terminal', 'domains.manage']), 'zeroperm');
    dbm.run("UPDATE accounts SET status = 'suspended' WHERE id = ?", a);
    try {
      const r = await call(c, 'POST', `/api/accounts/${a}/cron`, { schedule: '*/5 * * * *', command: 'echo late' });
      assert.equal(r.status, 423);
      assert.equal((await call(c, 'GET', `/api/accounts/${a}/cron`)).status, 200, 'reading stays possible');
      const sa = { cookie: (await login('superadmin', (await import('../src/core/demo.ts')).DEMO_CREDENTIALS.find((x) => x.role === 'super_admin')!.password)).cookie };
      const s = await call(sa, 'POST', `/api/accounts/${a}/cron`, { schedule: '*/5 * * * *', command: 'echo sa' });
      assert.equal(s.status, 201, JSON.stringify(s.body));
    } finally {
      dbm.run("UPDATE accounts SET status = 'active' WHERE id = ?", a);
    }
  });
});

describe('A11/B4: reset links use the configured panel URL only', () => {
  it('Origin and Host headers are ignored when a panel URL is configured', async () => {
    settingsm.patchSetting('panel' as any, { panel_url: 'https://panel.example.test' });
    const before = outbox().length;
    const r = await call({}, 'POST', '/api/auth/forgot', { email: 'sari@example.test' }, { origin: 'https://evil.example', host: 'evil.example' });
    assert.equal(r.status, 200);
    dbm.run('UPDATE users SET email = ? WHERE username = ?', 'sari-a11@example.test', 'sari');
    const r2 = await call({}, 'POST', '/api/auth/forgot', { email: 'sari-a11@example.test' }, { origin: 'https://evil.example', host: 'evil.example' });
    assert.equal(r2.status, 200);
    await settle();
    const mails = outbox().slice(0, outbox().length - before);
    const mail = mails.find((m) => m.to_addr === 'sari-a11@example.test' || String(m.body_text).includes('reset-password'));
    assert.ok(mail, 'a reset mail was queued');
    assert.match(mail.body_text, /https:\/\/panel\.example\.test\/reset-password\?token=/);
    assert.ok(!/evil\.example/.test(mail.body_text + (mail.body_html ?? '')));
  });
  it('admin-sent reset links and credentials mails use it too', async () => {
    const r = await call({ cookie: (await login('superadmin', (await import('../src/core/demo.ts')).DEMO_CREDENTIALS.find((x) => x.role === 'super_admin')!.password)).cookie }, 'POST', `/api/admin/customers/${t.ids.customer2}/password`, { send_reset_link: true }, { origin: 'https://evil.example' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const m = outbox().find((x) => String(x.body_text).includes('reset-password'));
    assert.ok(m && !/evil\.example/.test(m.body_text));
    assert.match(m.body_text, /panel\.example\.test/);
  });
  it('linux mode without a panel URL refuses (and never falls back to Host)', async () => {
    settingsm.patchSetting('panel' as any, { panel_url: '' });
    const mode = cfgm.config.mode;
    (cfgm.config as any).mode = 'linux';
    try {
      assert.throws(() => authm.panelBaseUrl({ headers: { origin: 'https://evil.example', host: 'evil.example' }, protocol: 'https' } as any), (e: any) => e.status === 409 && e.code === 'panel_url_not_configured');
      assert.equal(authm.configuredPanelUrl(), null);
    } finally {
      (cfgm.config as any).mode = mode;
    }
    // sim mode keeps the request origin as a fallback
    assert.equal(authm.panelBaseUrl({ headers: { origin: 'http://localhost:5173' }, protocol: 'http' } as any), 'http://localhost:5173');
    settingsm.patchSetting('panel' as any, { panel_url: 'https://panel.example.test' });
  });
});

describe('A2 / A10 / A15: login lock', () => {
  it('a parallel burst cannot skip the lockout (atomic counter + per-name queue)', async () => {
    await mkUser('burst1', 'customer');
    const ip = nextIp();
    const res = await Promise.all(Array.from({ length: 9 }, () => login('burst1', 'wrong-password-1', ip)));
    assert.ok(res.every((r) => r.status === 401 || r.status === 429));
    assert.ok(row('burst1').locked_until, 'locked after the burst');
  });
  it('unknown names cost a scrypt verify and lock exactly like real ones', async () => {
    const ip = nextIp();
    const times: number[] = [];
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const t0 = performance.now();
      statuses.push((await login('nobody-here', 'wrong-password-1', ip)).status);
      times.push(performance.now() - t0);
    }
    assert.deepEqual(statuses, [401, 401, 401, 401, 401, 429]);
    assert.ok(times.slice(0, 5).every((x) => x > 15), `unknown user answered too fast: ${times.map((x) => x.toFixed(0))}`);
  });
  it('a stranger cannot lock the owner out of the owner\'s own address', async () => {
    await mkUser('lockme', 'super_admin');
    const home = nextIp();
    assert.equal((await login('lockme', PW, home)).status, 200); // trusted address
    const stranger = nextIp();
    for (let i = 0; i < 5; i++) assert.equal((await login('lockme', 'wrong-password-1', stranger)).status, 401);
    assert.ok(row('lockme').locked_until, 'account level lock is set');
    assert.equal((await login('lockme', PW, stranger)).status, 429, 'the stranger stays locked, even with the right password');
    assert.equal((await login('lockme', PW, nextIp())).status, 429, 'other unknown addresses are locked too');
    assert.equal((await login('lockme', PW, home)).status, 200, 'the owner at the trusted address gets in');
    assert.equal(row('lockme').locked_until, null, 'and that clears the lock');
  });
});

describe('A3: TOTP replay, attempt limits, status re-check', () => {
  const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
  async function mfaUser(name: string) {
    await mkUser(name, 'customer');
    dbm.run('UPDATE users SET totp_secret = ?, totp_enabled = 1, recovery_codes = ? WHERE username = ?', secret, JSON.stringify([sha('abcde12345')]), name);
  }
  const twofa = (cookie: string, code: string, ip = nextIp()) => call({ cookie }, 'POST', '/api/auth/2fa', { code }, {}, ip);
  it('a code is accepted once, a replay is rejected', async () => {
    await mfaUser('mfa1');
    const l1 = await login('mfa1');
    assert.equal(l1.body.mfaRequired, true);
    const code = authm.totpCode(secret);
    assert.equal((await twofa(l1.cookie!, code)).status, 200);
    const l2 = await login('mfa1');
    assert.equal((await twofa(l2.cookie!, code)).status, 401, 'same code again = replay');
  });
  it('recovery codes work once', async () => {
    await mfaUser('mfa2');
    const l1 = await login('mfa2');
    assert.equal((await twofa(l1.cookie!, 'abcde-12345')).status, 200);
    const l2 = await login('mfa2');
    assert.equal((await twofa(l2.cookie!, 'abcde-12345')).status, 401);
  });
  it('5 wrong codes end the pending session; ~10 lock the user', async () => {
    await mfaUser('mfa3');
    const l1 = await login('mfa3');
    for (let i = 0; i < 5; i++) assert.equal((await twofa(l1.cookie!, '000000')).status, 401);
    assert.equal((await twofa(l1.cookie!, authm.totpCode(secret))).status, 401, 'the pending session is gone');
    const l2 = await login('mfa3');
    let last = 0;
    for (let i = 0; i < 5; i++) last = (await twofa(l2.cookie!, '000001')).status;
    assert.equal(last, 429, 'per-user counter reached its limit');
    const l3 = await login('mfa3');
    assert.equal((await twofa(l3.cookie!, authm.totpCode(secret))).status, 429, 'locked for everyone, right code included');
  });
  it('a user suspended after the password step cannot finish login', async () => {
    await mfaUser('mfa4');
    const l1 = await login('mfa4');
    dbm.run("UPDATE users SET status = 'suspended' WHERE username = 'mfa4'");
    assert.equal((await twofa(l1.cookie!, authm.totpCode(secret))).status, 401);
  });
});

describe('A1: the 2FA policy applies to API tokens', () => {
  it('no token can be minted while 2FA is owed, and old tokens stop working', async () => {
    await mkUser('tok1', 'customer');
    const s = { cookie: (await login('tok1')).cookie };
    const mint = await call(s, 'POST', '/api/me/tokens', { name: 'before' });
    assert.equal(mint.status, 201, JSON.stringify(mint.body));
    const token = mint.body.secret as string;
    assert.equal((await call({ token }, 'GET', '/api/accounts')).status, 200);
    settingsm.patchSetting('security', { require_2fa_customers: true } as any);
    try {
      const again = await call(s, 'POST', '/api/me/tokens', { name: 'after' });
      assert.equal(again.status, 403);
      assert.equal(again.body.error?.code, 'two_factor_required');
      const viaToken = await call({ token }, 'GET', '/api/accounts');
      assert.equal(viaToken.status, 403, 'the token carries the owner\'s missing 2FA');
      assert.equal((await call(s, 'GET', '/api/me/2fa')).status, 200, 'enrolment stays reachable');
    } finally {
      settingsm.patchSetting('security', { require_2fa_customers: false } as any);
    }
  });
});

describe('A9: credentials are revoked together', () => {
  it('an admin password change ends sessions and API tokens', async () => {
    const id = await mkUser('rev1', 'customer');
    const s = { cookie: (await login('rev1')).cookie };
    const token = (await call(s, 'POST', '/api/me/tokens', { name: 'token-x' })).body.secret as string;
    assert.equal((await call({ token }, 'GET', '/api/auth/me')).status, 200);
    const sa = { cookie: (await login('superadmin', (await import('../src/core/demo.ts')).DEMO_CREDENTIALS.find((x) => x.role === 'super_admin')!.password)).cookie };
    const r = await call(sa, 'POST', `/api/admin/customers/${id}/password`, { generate_password: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await call(s, 'GET', '/api/auth/me')).status, 401);
    assert.equal((await call({ token }, 'GET', '/api/auth/me')).status, 401);
  });
  it('forgot-password reset ends them and the link is single use', async () => {
    const id = await mkUser('rev2', 'customer');
    const s = { cookie: (await login('rev2')).cookie };
    const token = (await call(s, 'POST', '/api/me/tokens', { name: 'token-x' })).body.secret as string;
    assert.equal((await call({ token }, 'GET', '/api/auth/me')).status, 200);
    dbm.insert('password_resets', { user_id: id, token_hash: sha('reset-token-123456'), expires_at: '2999-01-01 00:00:00' });
    assert.equal((await call({}, 'POST', '/api/auth/reset', { token: 'reset-token-123456', password: 'Baru#Sandi2026' })).status, 200);
    assert.equal((await call({}, 'POST', '/api/auth/reset', { token: 'reset-token-123456', password: 'Lain#Sandi2026' })).status, 400);
    assert.equal((await call(s, 'GET', '/api/auth/me')).status, 401);
    assert.equal((await call({ token }, 'GET', '/api/auth/me')).status, 401);
  });
  it('/me/password (sign out others) and 2FA enrolment revoke tokens and other sessions', async () => {
    await mkUser('rev3', 'customer');
    const keep = { cookie: (await login('rev3')).cookie };
    const other = { cookie: (await login('rev3')).cookie };
    const token = (await call(keep, 'POST', '/api/me/tokens', { name: 'token-x' })).body.secret as string;
    assert.ok(token);
    assert.equal((await call({ token }, 'GET', '/api/auth/me')).status, 200);
    const ch = await call(keep, 'POST', '/api/me/password', { current_password: PW, new_password: 'Baru#Sandi2027x', sign_out_others: true });
    assert.equal(ch.status, 200, JSON.stringify(ch.body));
    assert.equal((await call(other, 'GET', '/api/auth/me')).status, 401);
    assert.equal((await call({ token }, 'GET', '/api/auth/me')).status, 401);
    assert.equal((await call(keep, 'GET', '/api/auth/me')).status, 200);
    // 2FA enrolment
    const token2 = (await call(keep, 'POST', '/api/me/tokens', { name: 'token-y' })).body.secret as string;
    assert.equal((await call({ token: token2 }, 'GET', '/api/auth/me')).status, 200);
    const other2 = { cookie: (await login('rev3', 'Baru#Sandi2027x')).cookie };
    const setup = await call(keep, 'POST', '/api/me/2fa/setup');
    const en = await call(keep, 'POST', '/api/me/2fa/enable', { password: 'Baru#Sandi2027x', code: authm.totpCode(setup.body.secret) });
    assert.equal(en.status, 200, JSON.stringify(en.body));
    assert.equal((await call({ token: token2 }, 'GET', '/api/auth/me')).status, 401);
    assert.equal((await call(other2, 'GET', '/api/auth/me')).status, 401);
    assert.equal((await call(keep, 'GET', '/api/auth/me')).status, 200);
  });
});

describe('A12 / A16: impersonation and session lifetime', () => {
  it('an impersonation ends when the impersonator is suspended or loses the permission', async () => {
    const rid = await mkUser('imp1', 'admin', ['customers.manage', 'accounts.impersonate']);
    const cid = await mkUser('impc1', 'customer', [], rid);
    const staff = { cookie: (await login('imp1')).cookie };
    const start = await call(staff, 'POST', `/api/auth/impersonate/${cid}`);
    assert.equal(start.status, 200, JSON.stringify(start.body));
    const imp = { cookie: start.cookie };
    assert.equal((await call(imp, 'GET', '/api/auth/me')).body.user.username, 'impc1');
    dbm.run('UPDATE users SET permissions = ? WHERE id = ?', JSON.stringify(['customers.manage']), rid);
    assert.equal((await call(imp, 'GET', '/api/auth/me')).status, 401, 'permission removed');
    dbm.run('UPDATE users SET permissions = ? WHERE id = ?', JSON.stringify(['customers.manage', 'accounts.impersonate']), rid);
    const start2 = await call(staff, 'POST', `/api/auth/impersonate/${cid}`);
    dbm.run("UPDATE users SET status = 'suspended' WHERE id = ?", rid);
    assert.equal((await call({ cookie: start2.cookie }, 'GET', '/api/auth/me')).status, 401, 'impersonator suspended');
    dbm.run("UPDATE users SET status = 'active' WHERE id = ?", rid);
  });
  it('impersonation sessions have a short absolute lifetime, others an absolute cap', async () => {
    const rid = await mkUser('imp2', 'admin', ['customers.manage', 'accounts.impersonate']);
    const cid = await mkUser('impc2', 'customer', [], rid);
    const staff = { cookie: (await login('imp2')).cookie };
    const start = await call(staff, 'POST', `/api/auth/impersonate/${cid}`);
    const old = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString().replace('T', ' ').slice(0, 19);
    dbm.run('UPDATE sessions SET created_at = ? WHERE id = ?', old(3), sha(start.cookie!));
    assert.equal((await call({ cookie: start.cookie }, 'GET', '/api/auth/me')).status, 401);
    // staff 7 days, customers 30 days
    dbm.run('UPDATE sessions SET created_at = ? WHERE id = ?', old(24 * 8), sha(staff.cookie!));
    assert.equal((await call(staff, 'GET', '/api/auth/me')).status, 401);
    const cust = { cookie: (await login('impc2')).cookie };
    dbm.run('UPDATE sessions SET created_at = ? WHERE id = ?', old(24 * 8), sha(cust.cookie!));
    assert.equal((await call(cust, 'GET', '/api/auth/me')).status, 200, 'customers may keep 8 day old sessions');
    dbm.run('UPDATE sessions SET created_at = ? WHERE id = ?', old(24 * 31), sha(cust.cookie!));
    assert.equal((await call(cust, 'GET', '/api/auth/me')).status, 401);
  });
});

describe('verify-auth: bypass variants of the fixes', () => {
  it('a staff member who owes 2FA cannot impersonate, and a running impersonation ends when 2FA becomes owed', async () => {
    const rid = await mkUser('imp2fa', 'admin', ['customers.manage', 'accounts.impersonate']);
    const cid = await mkUser('impc2fa', 'customer', [], rid);
    const staff = { cookie: (await login('imp2fa')).cookie };
    const running = await call(staff, 'POST', `/api/auth/impersonate/${cid}`);
    assert.equal(running.status, 200);
    settingsm.patchSetting('security', { require_2fa_staff: true } as any);
    try {
      const r = await call(staff, 'POST', `/api/auth/impersonate/${cid}`);
      assert.equal(r.status, 403);
      assert.equal(r.body.error?.code, 'two_factor_required');
      assert.equal((await call({ cookie: running.cookie }, 'GET', '/api/auth/me')).status, 401, 'the impersonator now owes 2FA');
    } finally {
      settingsm.patchSetting('security', { require_2fa_staff: false } as any);
    }
  });
  it('an API token (account-scoped or not) cannot start an impersonation, even with a cookie attached', async () => {
    const rid = await mkUser('imptok', 'admin', ['customers.manage', 'accounts.impersonate']);
    const cid = await mkUser('impctok', 'customer', [], rid);
    const staff = { cookie: (await login('imptok')).cookie };
    const mint = await call(staff, 'POST', '/api/me/tokens', { name: 'imp-token' });
    assert.equal(mint.status, 201, JSON.stringify(mint.body));
    const r = await call({ token: mint.body.secret, cookie: 'garbage' }, 'POST', `/api/auth/impersonate/${cid}`);
    assert.equal(r.status, 403);
    assert.equal(r.cookie, undefined, 'no impersonation session was created');
    assert.equal(dbm.get<any>('SELECT COUNT(*) n FROM sessions WHERE user_id = ?', cid).n, 0);
  });
  it('the username and the email of one user share a single login queue (no extra guesses past the lock)', async () => {
    const id = await mkUser('alt1', 'customer');
    const res = await Promise.all(
      Array.from({ length: 12 }, (_, i) => login(i % 2 ? 'alt1' : 'ALT1@example.test', `wrong-password-${i}`, nextIp())),
    );
    assert.ok(res.every((r) => r.status === 401 || r.status === 429));
    const verified = dbm.get<any>("SELECT COUNT(*) n FROM login_attempts WHERE user_id = ? AND reason = 'bad_password'", id).n;
    assert.equal(verified, 5, 'exactly login_max_attempts passwords were checked');
  });
  it('the 2FA exemption follows the route, not the raw (percent-encoded) URL', async () => {
    await mkUser('enc2fa', 'customer');
    const s = { cookie: (await login('enc2fa')).cookie };
    settingsm.patchSetting('security', { require_2fa_customers: true } as any);
    try {
      const r = await call(s, 'POST', '/api/me/%74okens', { name: 'enc' });
      assert.equal(r.status, 403);
      assert.equal(r.body.error?.code, 'two_factor_required');
    } finally {
      settingsm.patchSetting('security', { require_2fa_customers: false } as any);
    }
  });
  it('links built from the server hostname use the public panel port, never the internal webhook port', async () => {
    const cfg = cfgm.config as any;
    const prev = { socket: cfg.socket, port: cfg.port, panel: settingsm.getSetting<any>('panel' as any).panel_url, host: settingsm.getSetting<any>('server').hostname };
    try {
      settingsm.patchSetting('panel' as any, { panel_url: '' });
      settingsm.patchSetting('server', { hostname: 'panel.host.test' } as any);
      cfg.socket = '/run/krevia/panel.sock';
      cfg.port = 12087;
      assert.equal(authm.configuredPanelUrl(), 'https://panel.host.test:2087');
      cfg.socket = undefined;
      cfg.port = 2087;
      assert.equal(authm.configuredPanelUrl(), 'https://panel.host.test:2087');
    } finally {
      cfg.socket = prev.socket;
      cfg.port = prev.port;
      settingsm.patchSetting('panel' as any, { panel_url: prev.panel });
      settingsm.patchSetting('server', { hostname: prev.host } as any);
    }
  });
});
