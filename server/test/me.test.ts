import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { setupTest, type TestContext } from './helpers.ts';
import { DEMO_CUSTOMER_PASSWORD } from '../src/core/demo.ts';

let t: TestContext;
let core: typeof import('../src/core/db.ts');
let auth: typeof import('../src/core/auth.ts');
let util: typeof import('../src/core/util.ts');

before(async () => {
  t = await setupTest({ only: ['me'] });
  core = await import('../src/core/db.ts');
  auth = await import('../src/core/auth.ts');
  util = await import('../src/core/util.ts');
});
after(async () => {
  await t.close();
});

const NEW_PW = 'Baru#Aman2026x';
const DEWI_PW = 'Kembali#Lagi2026x';
const bearer = (secret: string) => ({ authorization: `Bearer ${secret}` });
const userId = (username: string) => core.scalar<number>('SELECT id FROM users WHERE username = ?', username)!;
const anon = () => t.anonymous;
// the login endpoint is rate limited (20/min): reuse sessions unless a test needs a fresh one
const sessionCache = new Map<string, Awaited<ReturnType<typeof t.login>>>();
const fresh = (u: string, pw = DEMO_CUSTOMER_PASSWORD) => t.login(u, pw);
const loginAs = async (u: string, pw = DEMO_CUSTOMER_PASSWORD) => {
  const key = `${u}:${pw}`;
  if (!sessionCache.has(key)) sessionCache.set(key, await t.login(u, pw));
  return sessionCache.get(key)!;
};

async function enable2fa(c: Awaited<ReturnType<typeof loginAs>>, password: string) {
  const setup = await c.post('/api/me/2fa/setup');
  assert.equal(setup.status, 200);
  const enable = await c.post('/api/me/2fa/enable', { password, code: auth.totpCode(setup.body.secret) });
  assert.equal(enable.status, 200, enable.raw);
  return { secret: setup.body.secret as string, codes: enable.body.recovery_codes as string[] };
}

describe('me: authentication & authorization', () => {
  test('every endpoint requires a login', async () => {
    for (const [m, url] of [
      ['get', '/api/me'],
      ['patch', '/api/me/profile'],
      ['patch', '/api/me/preferences'],
      ['post', '/api/me/password'],
      ['get', '/api/me/2fa'],
      ['post', '/api/me/2fa/setup'],
      ['get', '/api/me/sessions'],
      ['get', '/api/me/tokens'],
      ['post', '/api/me/tokens'],
      ['get', '/api/me/notifications'],
      ['get', '/api/me/notification-preferences'],
      ['get', '/api/me/login-history'],
      ['get', '/api/me/activity'],
      ['get', '/api/me/security'],
    ] as const) {
      const res = await (anon() as any)[m](url, m === 'get' ? undefined : {});
      assert.equal(res.status, 401, `${m} ${url}`);
    }
  });

  test('works for every role', async () => {
    for (const s of ['superAdmin', 'admin', 'admin2', 'customer', 'customer2'] as const) {
      const res = await t.as(s).get('/api/me');
      assert.equal(res.status, 200, s);
      assert.ok(res.body.user.username);
      assert.equal(typeof res.body.unread_notifications, 'number');
    }
  });
});

describe('me: profile & preferences', () => {
  test('GET /me never leaks secrets', async () => {
    const res = await t.as('customer').get('/api/me');
    assert.equal(res.body.user.username, 'demo');
    assert.ok(!('password_hash' in res.body.user));
    assert.ok(!('totp_secret' in res.body.user));
    assert.ok(!('recovery_codes' in res.body.user));
  });

  test('update name/phone/company/address and clear optional fields', async () => {
    const c = await loginAs('dewi');
    const res = await c.patch('/api/me/profile', { name: 'Dewi Puspitasari', phone: '+62 812-3456-7890', company: 'CV Puspita Jaya', address: 'Jl. Merdeka No. 10, Bandung' });
    assert.equal(res.status, 200, res.raw);
    assert.equal(res.body.user.name, 'Dewi Puspitasari');
    assert.equal(res.body.user.phone, '+62 812-3456-7890');
    assert.equal(res.body.user.company, 'CV Puspita Jaya');
    const cleared = await c.patch('/api/me/profile', { company: '', address: null });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.user.company, null);
    assert.equal(cleared.body.user.address, null);
    assert.ok(core.get(`SELECT 1 FROM audit_log WHERE action = 'me.profile.update' AND user_id = ?`, userId('dewi')));
  });

  test('validation errors are field-keyed', async () => {
    const c = t.as('customer2');
    const bad = await c.patch('/api/me/profile', { name: 'x', phone: 'abc', email: 'bukan-email' });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.code, 'validation');
    assert.ok(bad.body.error.fields.name && bad.body.error.fields.phone && bad.body.error.fields.email);
    assert.equal((await c.patch('/api/me/profile', {})).status, 400);
  });

  test('changing e-mail needs the current password and alerts the OLD address', async () => {
    const c = await loginAs('toko');
    const old = core.scalar<string>('SELECT email FROM users WHERE username = ?', 'toko')!;
    const noPw = await c.patch('/api/me/profile', { email: 'toko.baru@example.co.id' });
    assert.equal(noPw.status, 400);
    assert.ok(noPw.body.error.fields.current_password);
    const wrong = await c.patch('/api/me/profile', { email: 'toko.baru@example.co.id', current_password: 'salah-banget' });
    assert.equal(wrong.status, 400);
    assert.ok(wrong.body.error.fields.current_password);
    core.run('DELETE FROM me_reauth_failures');
    const count = () => Number(core.scalar('SELECT COUNT(*) FROM mail_outbox WHERE to_address = ?', old));
    const before = count();
    const ok = await c.patch('/api/me/profile', { email: 'toko.baru@example.co.id', current_password: DEMO_CUSTOMER_PASSWORD });
    assert.equal(ok.status, 200, ok.raw);
    assert.equal(ok.body.user.email, 'toko.baru@example.co.id');
    assert.equal(count(), before + 1);
  });

  test('e-mail must stay unique (case-insensitive), checked only after re-authentication', async () => {
    const c = t.as('customer2');
    const taken = core.scalar<string>('SELECT email FROM users WHERE username = ?', 'demo')!;
    // without the right password the answer does not reveal whether the address exists
    const noPw = await c.patch('/api/me/profile', { email: taken.toUpperCase(), current_password: 'salah-banget' });
    assert.equal(noPw.status, 400);
    assert.ok(noPw.body.error.fields.current_password);
    core.run('DELETE FROM me_reauth_failures');
    const dup = await c.patch('/api/me/profile', { email: taken.toUpperCase(), current_password: DEMO_CUSTOMER_PASSWORD });
    assert.equal(dup.status, 409);
    assert.ok(dup.body.error.fields.email);
    assert.notEqual(core.scalar('SELECT email FROM users WHERE username = ?', 'sari'), taken);
  });

  test('e-mail change is refused through an API token', async () => {
    const c = await loginAs('agus');
    const tok = await c.post('/api/me/tokens', { name: 'ci' });
    const res = await anon().patch('/api/me/profile', { email: 'x@example.com', current_password: DEMO_CUSTOMER_PASSWORD }, bearer(tok.body.secret));
    assert.equal(res.status, 403);
  });

  test('PATCH /me/preferences {locale, theme}', async () => {
    const c = t.as('customer2');
    const res = await c.patch('/api/me/preferences', { locale: 'en', theme: 'dark' });
    assert.equal(res.status, 200);
    assert.deepEqual({ locale: res.body.locale, theme: res.body.theme }, { locale: 'en', theme: 'dark' });
    const only = await c.patch('/api/me/preferences', { theme: 'light' });
    assert.equal(only.body.locale, 'en');
    assert.equal(only.body.theme, 'light');
    assert.equal((await c.get('/api/me')).body.user.theme, 'light');
    assert.equal((await c.patch('/api/me/preferences', { locale: 'fr' })).status, 400);
    assert.equal((await c.patch('/api/me/preferences', {})).status, 400);
    await c.patch('/api/me/preferences', { locale: 'id', theme: 'system' });
  });
});

describe('me: password', () => {
  test('change password, sign out other sessions, old password stops working', async () => {
    const a = await loginAs('dewi');
    const b = await fresh('dewi');
    const res = await a.post('/api/me/password', { current_password: DEMO_CUSTOMER_PASSWORD, new_password: NEW_PW });
    assert.equal(res.status, 200, res.raw);
    assert.ok(res.body.signed_out_sessions >= 1);
    assert.equal((await b.get('/api/me')).status, 401);
    assert.equal((await a.get('/api/me')).status, 200);
    await assert.rejects(() => fresh('dewi'));
    const again = await fresh('dewi', NEW_PW);
    assert.equal((await again.get('/api/me')).status, 200);
    assert.ok(core.get(`SELECT 1 FROM mail_outbox WHERE to_address = (SELECT email FROM users WHERE username = 'dewi') AND subject LIKE '%Kata sandi%'`));
    assert.ok(core.get(`SELECT 1 FROM audit_log WHERE action = 'me.password.change'`));
    const back = await again.post('/api/me/password', { current_password: NEW_PW, new_password: DEWI_PW });
    assert.equal(back.status, 200);
    sessionCache.set(`dewi:${DEWI_PW}`, again);
  });

  test('sign_out_others=false keeps other sessions', async () => {
    const a = await loginAs('agus');
    const b = await fresh('agus');
    const res = await a.post('/api/me/password', { current_password: DEMO_CUSTOMER_PASSWORD, new_password: NEW_PW, sign_out_others: false });
    sessionCache.set(`agus:${NEW_PW}`, a);
    assert.equal(res.status, 200);
    assert.equal(res.body.signed_out_sessions, 0);
    assert.equal((await b.get('/api/me')).status, 200);
  });

  test('validation: wrong current, weak, same, contains username', async () => {
    const c = t.as('customer2');
    const wrong = await c.post('/api/me/password', { current_password: 'nope-nope', new_password: NEW_PW });
    assert.equal(wrong.status, 400);
    assert.ok(wrong.body.error.fields.current_password);
    const weak = await c.post('/api/me/password', { current_password: DEMO_CUSTOMER_PASSWORD, new_password: 'abc' });
    assert.equal(weak.status, 400);
    assert.ok(weak.body.error.fields.new_password);
    const same = await c.post('/api/me/password', { current_password: DEMO_CUSTOMER_PASSWORD, new_password: DEMO_CUSTOMER_PASSWORD });
    assert.equal(same.status, 400);
    assert.ok(same.body.error.fields.new_password);
    const withName = await c.post('/api/me/password', { current_password: DEMO_CUSTOMER_PASSWORD, new_password: 'Sari#Sari2026!!' });
    assert.equal(withName.status, 400);
    core.run('DELETE FROM me_reauth_failures');
  });

  test('repeated wrong current passwords are throttled (429)', async () => {
    const c = await loginAs('toko');
    let last = 0;
    for (let i = 0; i < 7; i++) {
      last = (await c.patch('/api/me/profile', { email: `x${i}@example.com`, current_password: 'salah-terus' })).status;
    }
    assert.equal(last, 429);
    core.run('DELETE FROM me_reauth_failures');
  });

  test('refused through an API token', async () => {
    const c = await loginAs('dewi', DEWI_PW);
    const tok = await c.post('/api/me/tokens', { name: 'pw-test' });
    const res = await anon().post('/api/me/password', { current_password: DEWI_PW, new_password: NEW_PW }, bearer(tok.body.secret));
    assert.equal(res.status, 403);
  });
});

describe('me: two-factor (TOTP)', () => {
  test('setup returns secret, otpauth URI and QR data URL; stays off until confirmed', async () => {
    const c = await loginAs('sari');
    const setup = await c.post('/api/me/2fa/setup');
    assert.equal(setup.status, 200, setup.raw);
    assert.match(setup.body.secret, /^[A-Z2-7]{16,}$/);
    assert.match(setup.body.otpauth_uri, /^otpauth:\/\/totp\//);
    assert.match(setup.body.qr_data_url, /^data:image\/png;base64,/);
    const st = await c.get('/api/me/2fa');
    assert.equal(st.body.enabled, false);
    assert.equal(st.body.pending_setup, true);
    const bad = await c.post('/api/me/2fa/enable', { password: DEMO_CUSTOMER_PASSWORD, code: '000000' });
    assert.equal(bad.status, 400);
    assert.ok(bad.body.error.fields.code);
    assert.equal((await c.post('/api/me/2fa/enable', { password: DEMO_CUSTOMER_PASSWORD, code: 'abc' })).status, 400);
    // the password is required: a stolen session cookie alone cannot switch 2FA on
    const noPw = await c.post('/api/me/2fa/enable', { code: auth.totpCode(setup.body.secret) });
    assert.equal(noPw.status, 400);
    assert.ok(noPw.body.error.fields.password);
    const wrongPw = await c.post('/api/me/2fa/enable', { password: 'salah-sekali', code: auth.totpCode(setup.body.secret) });
    assert.equal(wrongPw.status, 400);
    assert.ok(wrongPw.body.error.fields.password);
    assert.equal((await c.get('/api/me/2fa')).body.enabled, false);
    core.run('DELETE FROM me_reauth_failures');
    core.run('UPDATE users SET totp_secret = NULL WHERE username = ?', 'sari');
  });

  test('enable gives 10 hashed recovery codes; login then needs the second step', async () => {
    const c = await loginAs('dewi', DEWI_PW);
    const { secret, codes } = await enable2fa(c, DEWI_PW);
    assert.equal(codes.length, 10);
    assert.equal(new Set(codes).size, 10);
    const row = core.get<any>('SELECT totp_enabled, recovery_codes FROM users WHERE id = ?', userId('dewi'));
    assert.equal(row.totp_enabled, 1);
    const stored: string[] = JSON.parse(row.recovery_codes);
    assert.equal(stored.length, 10);
    assert.ok(stored.includes(util.sha256(codes[0].replace(/\s|-/g, '').toLowerCase())));
    assert.ok(!row.recovery_codes.includes(codes[0]));
    assert.equal((await c.get('/api/me/2fa')).body.recovery_codes_remaining, 10);
    assert.equal((await c.post('/api/me/2fa/setup')).status, 409, 'already on');
    assert.equal((await c.post('/api/me/2fa/enable', { password: DEWI_PW, code: auth.totpCode(secret) })).status, 409);

    const l1 = await t.app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-kp-client': 'test', 'content-type': 'application/json' }, payload: JSON.stringify({ username: 'dewi', password: DEWI_PW }) });
    assert.equal(JSON.parse(l1.body).mfaRequired, true);
    const ck = `kp_sid=${l1.cookies.find((x) => x.name === 'kp_sid')!.value}`;
    assert.equal((await t.app.inject({ method: 'GET', url: '/api/me', headers: { cookie: ck } })).statusCode, 401, 'pending session unusable');
    const l2 = await t.app.inject({ method: 'POST', url: '/api/auth/2fa', headers: { 'x-kp-client': 'test', 'content-type': 'application/json', cookie: ck }, payload: JSON.stringify({ code: codes[0].toUpperCase() }) });
    assert.equal(l2.statusCode, 200, l2.body);
    assert.equal((await c.get('/api/me/2fa')).body.recovery_codes_remaining, 9);
  });

  test('regenerate and disable need password + code; a recovery code is accepted; old codes die', async () => {
    const c = await loginAs('agus', NEW_PW);
    const { secret, codes } = await enable2fa(c, NEW_PW);
    const wrongPw = await c.post('/api/me/2fa/recovery-codes', { password: 'salah', code: auth.totpCode(secret) });
    assert.equal(wrongPw.status, 400);
    assert.ok(wrongPw.body.error.fields.password);
    const wrongCode = await c.post('/api/me/2fa/recovery-codes', { password: NEW_PW, code: '123456' });
    assert.equal(wrongCode.status, 400);
    core.run('DELETE FROM me_reauth_failures');
    const regen = await c.post('/api/me/2fa/recovery-codes', { password: NEW_PW, code: auth.totpCode(secret) });
    assert.equal(regen.status, 200, regen.raw);
    assert.equal(regen.body.recovery_codes.length, 10);
    assert.ok(!regen.body.recovery_codes.includes(codes[0]));
    const row = core.get<any>('SELECT recovery_codes FROM users WHERE id = ?', userId('agus'));
    assert.ok(!JSON.parse(row.recovery_codes).includes(util.sha256(codes[0].replace(/-/g, ''))), 'old code hash gone');
    const dis = await c.post('/api/me/2fa/disable', { password: NEW_PW, code: regen.body.recovery_codes[3] });
    assert.equal(dis.status, 200, dis.raw);
    const st = await c.get('/api/me/2fa');
    assert.equal(st.body.enabled, false);
    assert.equal(st.body.recovery_codes_remaining, 0);
    const u = core.get<any>('SELECT totp_secret, recovery_codes FROM users WHERE id = ?', userId('agus'));
    assert.equal(u.totp_secret, null);
    assert.equal(u.recovery_codes, null);
    assert.equal((await c.post('/api/me/2fa/disable', { password: NEW_PW, code: '123456' })).status, 400, 'not enabled');
    assert.ok(core.get(`SELECT 1 FROM audit_log WHERE action = 'me.2fa.disable'`));
  });

  test('2FA endpoints refuse API tokens', async () => {
    const c = await loginAs('toko');
    const tok = await c.post('/api/me/tokens', { name: 'x2fa' });
    assert.equal((await anon().post('/api/me/2fa/setup', {}, bearer(tok.body.secret))).status, 403);
  });
});

describe('me: sessions', () => {
  test('list marks the current session; revoke one; revoke all others', async () => {
    const a = await loginAs('agus', NEW_PW);
    const b = await fresh('agus', NEW_PW);
    const c3 = await fresh('agus', NEW_PW);
    const list = await a.get('/api/me/sessions');
    assert.equal(list.status, 200);
    assert.ok(list.body.total >= 3);
    assert.equal(list.body.items.filter((s: any) => s.current).length, 1);
    assert.equal(list.body.items[0].current, true, 'current first');
    assert.ok(list.body.items.every((s: any) => /^[0-9a-f]{20}$/.test(s.id)), 'ids are truncated hashes');
    const other = list.body.items.find((s: any) => !s.current);
    const self = list.body.items.find((s: any) => s.current);
    assert.equal((await a.delete(`/api/me/sessions/${self.id}`)).status, 400);
    assert.equal((await a.delete('/api/me/sessions/zzzz')).status, 404);
    assert.equal((await a.delete(`/api/me/sessions/${other.id}`)).status, 200);
    const rev = await a.post('/api/me/sessions/revoke-others');
    assert.equal(rev.status, 200);
    assert.ok(rev.body.revoked >= 1);
    assert.equal((await a.get('/api/me/sessions')).body.total, 1);
    assert.equal((await b.get('/api/me')).status, 401);
    assert.equal((await c3.get('/api/me')).status, 401);
  });

  test('cannot revoke another user session', async () => {
    const victim = await loginAs('sari');
    const attacker = await loginAs('toko');
    const vid = (await victim.get('/api/me/sessions')).body.items.find((s: any) => s.current).id;
    assert.equal((await attacker.delete(`/api/me/sessions/${vid}`)).status, 404);
    assert.equal((await victim.get('/api/me')).status, 200);
  });
});

describe('me: API tokens', () => {
  test('create, shown once, works as Bearer, listed without secret, revoke', async () => {
    const c = t.as('customer');
    const created = await c.post('/api/me/tokens', { name: 'Deploy CI', expires_in_days: 30 });
    assert.equal(created.status, 201, created.raw);
    const secret: string = created.body.secret;
    assert.match(secret, /^kp_[A-Za-z0-9_-]{43}$/);
    assert.equal(created.body.token.name, 'Deploy CI');
    assert.equal(created.body.token.read_only, false);
    assert.ok(created.body.token.expires_at);
    const row = core.get<any>('SELECT * FROM api_tokens WHERE id = ?', created.body.token.id);
    assert.equal(row.token_hash, util.sha256(secret));
    assert.ok(!JSON.stringify(row).includes(secret));
    assert.equal(row.token_prefix, secret.slice(0, 11));
    const me = await anon().get('/api/auth/me', bearer(secret));
    assert.equal(me.status, 200);
    assert.equal(me.body.user.username, 'demo');
    assert.ok(core.scalar('SELECT last_used_at FROM api_tokens WHERE id = ?', row.id));
    const list = await c.get('/api/me/tokens');
    assert.equal(list.status, 200);
    assert.ok(!list.raw.includes(secret));
    assert.ok(list.body.items.find((x: any) => x.id === row.id));
    assert.equal((await anon().get('/api/me/tokens', bearer(secret))).status, 403, 'tokens cannot manage tokens');
    assert.equal((await anon().post('/api/me/tokens', { name: 'nested' }, bearer(secret))).status, 403);
    assert.equal((await c.delete(`/api/me/tokens/${row.id}`)).status, 200);
    assert.equal((await anon().get('/api/auth/me', bearer(secret))).status, 401);
    assert.equal((await c.delete(`/api/me/tokens/${row.id}`)).status, 404);
  });

  test('read-only token blocks writes but allows reads', async () => {
    const c = t.as('customer');
    const created = await c.post('/api/me/tokens', { name: 'Monitoring', read_only: true });
    assert.equal(created.status, 201);
    const s = created.body.secret;
    assert.equal((await anon().get('/api/me/notifications', bearer(s))).status, 200);
    assert.equal((await anon().post('/api/me/notifications/read-all', {}, bearer(s))).status, 403);
    assert.equal((await anon().patch('/api/me/preferences', { theme: 'dark' }, bearer(s))).status, 403);
  });

  test('IP allowlist (CIDR) is enforced by core and de-duplicated', async () => {
    const c = t.as('customer');
    const deny = await c.post('/api/me/tokens', { name: 'Kantor', ip_allowlist: ['203.0.113.0/24', '203.0.113.0/24'] });
    assert.equal(deny.status, 201);
    assert.deepEqual(deny.body.token.ip_allowlist, ['203.0.113.0/24']);
    assert.equal((await anon().get('/api/auth/me', bearer(deny.body.secret))).status, 401);
    const allow = await c.post('/api/me/tokens', { name: 'Lokal', ip_allowlist: ['127.0.0.1'] });
    assert.equal((await anon().get('/api/auth/me', bearer(allow.body.secret))).status, 200);
    assert.equal((await c.post('/api/me/tokens', { name: 'Salah', ip_allowlist: ['999.1.1.1'] })).status, 400);
  });

  test('restrict to one hosting account', async () => {
    const c = t.as('customer');
    const created = await c.post('/api/me/tokens', { name: 'Hanya kreviademo', account_id: t.ids.account });
    assert.equal(created.status, 201, created.raw);
    assert.equal(created.body.token.account.username, 'kreviademo');
    const s = created.body.secret;
    const other = await anon().get(`/api/accounts/${t.ids.accountGamma}`, bearer(s));
    assert.notEqual(other.status, 200);
    assert.equal((await c.post('/api/me/tokens', { name: 'Milik orang', account_id: t.ids.accountBeta })).status, 404);
    const cleared = await c.patch(`/api/me/tokens/${created.body.token.id}`, { account_id: null });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.token.account, null);
  });

  test('reseller scope: managed account OK, foreign account 404; suspended account owner gets 423', async () => {
    const r = t.as('admin');
    assert.equal((await r.post('/api/me/tokens', { name: 'Klien beta', account_id: t.ids.accountBeta })).status, 201);
    assert.equal((await r.post('/api/me/tokens', { name: 'Klien epsilon', account_id: t.ids.accountEpsilon })).status, 404);
    // only a super admin keeps working on a suspended account; resellers and the customer owner (agus) are read-only
    assert.equal((await t.as('admin2').post('/api/me/tokens', { name: 'Staf epsilon', account_id: t.ids.accountEpsilon })).status, 423);
    assert.equal((await t.as('superAdmin').post('/api/me/tokens', { name: 'Staf epsilon', account_id: t.ids.accountEpsilon })).status, 201);
    const owner = await loginAs('agus', NEW_PW);
    assert.equal((await owner.post('/api/me/tokens', { name: 'Ditangguhkan', account_id: t.ids.accountEpsilon })).status, 423);
  });

  test('customer on a foreign account -> 404', async () => {
    assert.equal((await t.as('customer').post('/api/me/tokens', { name: 'Foreign', account_id: t.ids.accountZeta })).status, 404);
  });

  test('validation: name, duplicate, expiry, per-user ceiling', async () => {
    const c = t.as('customer2');
    assert.equal((await c.post('/api/me/tokens', { name: 'a' })).status, 400);
    assert.equal((await c.post('/api/me/tokens', {})).status, 400);
    assert.equal((await c.post('/api/me/tokens', { name: 'Satu' })).status, 201);
    assert.equal((await c.post('/api/me/tokens', { name: 'satu' })).status, 409);
    assert.equal((await c.post('/api/me/tokens', { name: 'Lampau', expires_at: '2020-01-01' })).status, 400);
    assert.equal((await c.post('/api/me/tokens', { name: 'Jauh', expires_at: '2099-01-01' })).status, 400);
    assert.equal((await c.post('/api/me/tokens', { name: 'Ngawur', expires_at: 'besok pagi' })).status, 400);
    const future = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    const ok = await c.post('/api/me/tokens', { name: 'Tanggal', expires_at: future });
    assert.equal(ok.status, 201);
    assert.match(ok.body.token.expires_at, new RegExp(`^${future} 23:59:59`));
    const have = Number(core.scalar('SELECT COUNT(*) FROM api_tokens WHERE user_id = ?', userId('sari')));
    for (let i = have; i < 25; i++) {
      core.insert('api_tokens', { user_id: userId('sari'), name: `bulk-${i}`, token_hash: util.sha256(`bulk${i}`), token_prefix: 'kp_bulkxxxx', read_only: 0, ip_allowlist: '[]' });
    }
    const limited = await c.post('/api/me/tokens', { name: 'Terlalu banyak' });
    assert.equal(limited.status, 403, limited.raw);
    assert.equal(limited.body.error.code, 'limit_reached');
  });

  test('expired token stops working and is flagged in the list', async () => {
    const c = t.as('customer');
    const created = await c.post('/api/me/tokens', { name: 'Kedaluwarsa', expires_in_days: 1 });
    core.run('UPDATE api_tokens SET expires_at = ? WHERE id = ?', util.sqlDate(util.addDays(new Date(), -1)), created.body.token.id);
    assert.equal((await anon().get('/api/auth/me', bearer(created.body.secret))).status, 401);
    const list = await c.get('/api/me/tokens');
    assert.equal(list.body.items.find((x: any) => x.id === created.body.token.id).status, 'expired');
  });

  test('PATCH renames/updates; another user gets 404', async () => {
    const c = t.as('customer');
    const created = await c.post('/api/me/tokens', { name: 'Edit saya' });
    const id = created.body.token.id;
    const res = await c.patch(`/api/me/tokens/${id}`, { name: 'Sudah diedit', read_only: true, ip_allowlist: ['10.0.0.0/8'], expires_in_days: 7 });
    assert.equal(res.status, 200, res.raw);
    assert.equal(res.body.token.name, 'Sudah diedit');
    assert.equal(res.body.token.read_only, true);
    assert.deepEqual(res.body.token.ip_allowlist, ['10.0.0.0/8']);
    assert.ok(res.body.token.expires_at);
    assert.equal((await c.patch(`/api/me/tokens/${id}`, { expires_at: null })).body.token.expires_at, null);
    assert.equal((await c.patch(`/api/me/tokens/${id}`, {})).status, 400);
    assert.equal((await t.as('customer2').patch(`/api/me/tokens/${id}`, { name: 'curi' })).status, 404);
    assert.equal((await t.as('customer2').delete(`/api/me/tokens/${id}`)).status, 404);
    assert.ok(core.get(`SELECT 1 FROM audit_log WHERE action = 'me.token.update'`));
    assert.ok(core.get(`SELECT 1 FROM audit_log WHERE action = 'me.token.create'`));
  });

  test('token creation raises a security notification and mail', async () => {
    const before = Number(core.scalar('SELECT COUNT(*) FROM mail_outbox'));
    await t.as('customer').post('/api/me/tokens', { name: 'Notif test' });
    assert.ok(Number(core.scalar('SELECT COUNT(*) FROM mail_outbox')) > before);
    assert.ok(core.get(`SELECT 1 FROM notifications WHERE user_id = ? AND title LIKE 'Token API baru%'`, userId('demo')));
  });

  test('suspended owner cannot authenticate with a token', async () => {
    const c = await loginAs('toko');
    const created = await c.post('/api/me/tokens', { name: 'Susp' });
    core.run(`UPDATE users SET status = 'suspended' WHERE username = 'toko'`);
    assert.equal((await anon().get('/api/auth/me', bearer(created.body.secret))).status, 401);
    core.run(`UPDATE users SET status = 'active' WHERE username = 'toko'`);
  });
});

describe('me: notifications', () => {
  test('list, filters, unread count, mark read, read-all, delete, clear read', async () => {
    const u = userId('sari');
    const c = await loginAs('sari');
    core.run('DELETE FROM notifications WHERE user_id = ?', u);
    const ids: number[] = [];
    for (let i = 1; i <= 25; i++) {
      ids.push(core.insert('notifications', { user_id: u, level: i % 5 === 0 ? 'warning' : 'info', title: `Tagihan ${i}`, body: i === 7 ? 'perpanjangan domain' : 'isi', link: '/billing' }));
    }
    const list = await c.get('/api/me/notifications?perPage=10');
    assert.equal(list.status, 200);
    assert.equal(list.body.items.length, 10);
    assert.equal(list.body.total, 25);
    assert.equal(list.body.unread, 25);
    assert.equal(list.body.items[0].title, 'Tagihan 25');
    assert.equal(list.body.items[0].read, false);
    assert.equal((await c.get('/api/me/notifications?perPage=10&page=3')).body.items.length, 5);
    assert.equal((await c.get('/api/me/notifications?search=perpanjangan')).body.total, 1);
    assert.equal((await c.get('/api/me/notifications?level=warning')).body.total, 5);
    assert.equal((await c.get('/api/me/notifications/unread-count')).body.unread, 25);
    assert.equal((await c.post(`/api/me/notifications/${ids[0]}/read`)).body.unread, 24);
    assert.equal((await c.post(`/api/me/notifications/${ids[0]}/read`)).body.unread, 24, 'idempotent');
    assert.equal((await c.get('/api/me/notifications?unread=1')).body.total, 24);
    assert.equal((await c.delete(`/api/me/notifications/${ids[1]}`)).body.unread, 23);
    assert.equal((await c.post('/api/me/notifications/read-all')).body.marked, 23);
    assert.equal((await c.get('/api/me/notifications/unread-count')).body.unread, 0);
    assert.equal((await c.delete('/api/me/notifications')).body.deleted, 24);
    assert.equal((await c.get('/api/me/notifications')).body.total, 0);
  });

  test("another user's notifications are invisible (404)", async () => {
    const id = core.insert('notifications', { user_id: userId('demo'), level: 'info', title: 'Rahasia', body: '', link: null });
    const other = t.as('customer2');
    assert.equal((await other.post(`/api/me/notifications/${id}/read`)).status, 404);
    assert.equal((await other.delete(`/api/me/notifications/${id}`)).status, 404);
    assert.ok(!(await other.get('/api/me/notifications')).raw.includes('Rahasia'));
  });

  test('notification preferences: defaults, update, security locked on', async () => {
    const c = await loginAs('toko');
    const def = await c.get('/api/me/notification-preferences');
    assert.deepEqual(def.body.categories.map((x: any) => x.key), ['security', 'billing', 'tickets', 'account', 'system']);
    assert.ok(def.body.categories.every((x: any) => x.email === true));
    assert.equal(def.body.categories.find((x: any) => x.key === 'security').locked, true);
    const upd = await c.put('/api/me/notification-preferences', { email: { billing: false, tickets: false } });
    assert.equal(upd.status, 200, upd.raw);
    assert.equal(upd.body.categories.find((x: any) => x.key === 'billing').email, false);
    assert.equal(upd.body.categories.find((x: any) => x.key === 'account').email, true);
    assert.equal((await c.put('/api/me/notification-preferences', { email: { security: false } })).status, 400);
    assert.equal((await c.put('/api/me/notification-preferences', { email: { bogus: true } })).status, 400);
    const svc = await import('../src/modules/me/service.ts');
    assert.equal(svc.shouldEmail(userId('toko'), 'billing'), false);
    assert.equal(svc.shouldEmail(userId('toko'), 'security'), true);
    assert.equal(svc.shouldEmail(userId('toko'), 'system'), true);
  });
});

describe('me: login history, activity & security overview', () => {
  test('login history lists own attempts only, filterable', async () => {
    await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-kp-client': 'test', 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/139.0 Safari/537.36' },
      payload: JSON.stringify({ username: 'sari', password: 'salah-total' }),
    });
    const c = t.as('customer2');
    const all = await c.get('/api/me/login-history');
    assert.equal(all.status, 200);
    assert.ok(all.body.total >= 2);
    assert.ok(all.body.items.every((i: any) => typeof i.reason_label === 'string' && 'browser' in i));
    const failed = await c.get('/api/me/login-history?success=0');
    assert.ok(failed.body.items.length >= 1 && failed.body.items.every((i: any) => i.success === false));
    assert.ok((await c.get('/api/me/login-history?success=1')).body.items.every((i: any) => i.success === true));
    const demo = await t.as('customer').get('/api/me/login-history');
    const mine = core.scalar<number>('SELECT COUNT(*) FROM login_attempts WHERE user_id = ? OR (user_id IS NULL AND username = ?)', userId('demo'), 'demo');
    assert.equal(demo.body.total, mine);
  });

  test('activity log shows own audit entries only', async () => {
    const c = t.as('customer2');
    await c.patch('/api/me/preferences', { theme: 'dark' });
    const res = await c.get('/api/me/activity');
    assert.equal(res.status, 200);
    assert.ok(res.body.items.some((i: any) => i.action === 'me.preferences'));
    assert.ok(res.body.items.every((i: any) => typeof i.details === 'object'));
    const filtered = await c.get('/api/me/activity?search=me.preferences');
    assert.ok(filtered.body.items.length >= 1 && filtered.body.items.every((i: any) => i.action.includes('me.preferences')));
    const sariId = userId('sari');
    const total = core.scalar<number>('SELECT COUNT(*) FROM audit_log WHERE user_id = ?', sariId);
    assert.equal(res.body.total, total);
  });

  test('security overview', async () => {
    const res = await t.as('customer').get('/api/me/security');
    assert.equal(res.status, 200);
    assert.equal(typeof res.body.two_factor.enabled, 'boolean');
    assert.equal(typeof res.body.active_sessions, 'number');
    assert.equal(typeof res.body.api_tokens, 'number');
    assert.ok(Array.isArray(res.body.warnings));
    if (!res.body.two_factor.enabled) assert.ok(res.body.warnings.some((w: any) => w.code === 'no_2fa'));
    const staff = await t.as('superAdmin').get('/api/me/security');
    if (!staff.body.two_factor.enabled) assert.equal(staff.body.warnings.find((w: any) => w.code === 'no_2fa').level, 'danger');
  });
});

describe('me: review hardening', () => {
  test('token expiry accepts date, datetime and offsets; rejects rolled-over dates and junk', async () => {
    // PATCH shares the expiry parser with POST and is not rate limited like token creation
    const c = t.as('customer2');
    const id = core.insert('api_tokens', { user_id: userId('sari'), name: 'Uji kedaluwarsa', token_hash: util.sha256(util.randomToken(16)), token_prefix: 'kp_ujiujiuj', read_only: 0, ip_allowlist: '[]' });
    const y = new Date().getUTCFullYear() + 1;
    const set = (expires_at: string) => c.patch(`/api/me/tokens/${id}`, { expires_at });
    const off = await set(`${y}-03-10T10:00:00+07:00`);
    assert.equal(off.status, 200, off.raw);
    assert.equal(off.body.token.expires_at, `${y}-03-10 03:00:00`);
    assert.equal((await set(`${y}-03-10 10:30`)).body.token.expires_at, `${y}-03-10 10:30:00`, 'no offset = UTC');
    assert.equal((await set(`${y}-03-10T10:00+0700`)).body.token.expires_at, `${y}-03-10 03:00:00`);
    assert.equal((await set(`${y}-03-10`)).body.token.expires_at, `${y}-03-10 23:59:59`);
    for (const bad of [`${y}-02-31`, `${y}-13-01`, `${y}`, `${y}-03-10Tjam`, '10/03/2027']) {
      const res = await set(bad);
      assert.equal(res.status, 400, bad);
      assert.ok(res.body.error.fields.expires_at, bad);
    }
    assert.equal((await c.delete(`/api/me/tokens/${id}`)).status, 200);
  });

  test('notification deletes and read-all are audited; activity flags impersonated entries', async () => {
    const c = t.as('customer2');
    const uid = userId('sari');
    const n1 = core.insert('notifications', { user_id: uid, level: 'info', title: 'Audit 1', body: 'x' });
    core.insert('notifications', { user_id: uid, level: 'info', title: 'Audit 2', body: 'y' });
    const count = (a: string) => Number(core.scalar('SELECT COUNT(*) FROM audit_log WHERE user_id = ? AND action = ?', uid, a));
    const [d0, r0, c0] = [count('me.notifications.delete'), count('me.notifications.read_all'), count('me.notifications.clear')];
    assert.equal((await c.delete(`/api/me/notifications/${n1}`)).status, 200);
    assert.equal((await c.post('/api/me/notifications/read-all')).status, 200);
    assert.equal((await c.delete('/api/me/notifications')).status, 200);
    assert.deepEqual([count('me.notifications.delete'), count('me.notifications.read_all'), count('me.notifications.clear')], [d0 + 1, r0 + 1, c0 + 1]);
    core.insert('audit_log', { user_id: uid, username: 'sari', impersonator_id: userId('superadmin'), action: 'domains.create', target: 'contoh.id', details: '{}' });
    const act = await c.get('/api/me/activity?search=contoh.id');
    assert.equal(act.body.items[0].impersonated, true);
    assert.equal(act.body.items[0].impersonator_id, undefined);
    const own = await c.get('/api/me/activity?search=me.notifications');
    assert.ok(own.body.items.length >= 3 && own.body.items.every((i: any) => i.impersonated === false));
  });
});

describe('me: impersonation guard & lifecycle', () => {
  test('sensitive actions are blocked while impersonating', async () => {
    core.run('UPDATE sessions SET impersonator_id = ? WHERE user_id = ?', userId('superadmin'), userId('demo'));
    try {
      assert.equal((await t.as('customer').post('/api/me/sessions/revoke-others')).status, 403);
      assert.equal((await t.as('customer').post('/api/me/2fa/setup')).status, 403);
    } finally {
      core.run('UPDATE sessions SET impersonator_id = NULL WHERE user_id = ?', userId('demo'));
    }
  });

  test('user.deleting hook removes tokens and sessions', async () => {
    const mod = (await import('../src/modules/me/index.ts')).default as any;
    const id = core.insert('users', { username: 'tmpuser', email: 'tmp@example.com', password_hash: 'x', role: 'customer', name: 'Tmp' });
    core.insert('api_tokens', { user_id: id, name: 't', token_hash: 'h'.repeat(64), token_prefix: 'kp_abcdefgh', read_only: 0, ip_allowlist: '[]' });
    await mod.hooks['user.deleting']({ user: { id } });
    assert.equal(core.scalar('SELECT COUNT(*) FROM api_tokens WHERE user_id = ?', id), 0);
    core.run('DELETE FROM users WHERE id = ?', id);
  });

  test('seed fills the demo customer with notifications, tokens and sessions', async () => {
    const mod = (await import('../src/modules/me/index.ts')).default as any;
    const demo = t.seed.customers[0];
    const beforeN = Number(core.scalar('SELECT COUNT(*) FROM notifications WHERE user_id = ?', demo.id));
    await mod.seed({ ...t.seed, accounts: t.seed.accounts, customers: t.seed.customers });
    const afterN = Number(core.scalar('SELECT COUNT(*) FROM notifications WHERE user_id = ?', demo.id));
    assert.ok(afterN >= beforeN);
    assert.ok(Number(core.scalar('SELECT COUNT(*) FROM api_tokens WHERE user_id = ?', demo.id)) >= 1);
    // idempotent
    await mod.seed({ ...t.seed });
    assert.equal(Number(core.scalar('SELECT COUNT(*) FROM notifications WHERE user_id = ?', demo.id)), afterN);
  });
});
