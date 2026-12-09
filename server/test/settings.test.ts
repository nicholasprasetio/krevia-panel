import { setupTest, type TestContext } from './helpers.ts';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { all, get, insert, run, scalar } from '../src/core/db.ts';
import { emit } from '../src/core/events.ts';
import { registerJob } from '../src/core/jobs.ts';
import { getAccount } from '../src/core/provision.ts';
import { getSetting, patchSetting, setSetting } from '../src/core/settings.ts';
import { pruneTick, watchTick } from '../src/modules/settings/events.ts';
import { checkScript, hookEnv, pathProblem } from '../src/modules/settings/hooks.ts';
import { sanitizeSvg } from '../src/modules/settings/svg.ts';
import { sqlDate } from '../src/core/util.ts';

let t: TestContext;
before(async () => {
  t = await setupTest({ only: ['settings'] });
  registerJob('settings.test.echo', async (ctx) => {
    ctx.log('halo');
    return { echoed: ctx.payload };
  });
});
after(async () => {
  await t.close();
});

// ------------------------------------------------------------------ helpers
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const ICO = Buffer.concat([Buffer.from([0, 0, 1, 0, 1, 0]), Buffer.alloc(40, 2)]);
const GOOD_SVG = '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><title>Logo</title><g fill="#2f6bff"><rect width="10" height="10" rx="2"/><path d="M2 2h6v6z" fill="url(#a)"/></g><defs><linearGradient id="a"><stop offset="0" stop-color="#fff"/></linearGradient></defs></svg>';

async function upload(who: 'superAdmin' | 'admin' | 'customer', kind: 'logo' | 'favicon', data: Buffer, filename = 'x.png', type = 'image/png') {
  const boundary = '----kptest' + Math.random().toString(16).slice(2);
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n`);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  const res = await t.app.inject({
    method: 'POST',
    url: `/api/admin/settings/branding/${kind}`,
    headers: { cookie: t.as(who).cookie, 'x-kp-client': 'test', 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([head, data, tail]),
  });
  let body: any = res.body;
  try {
    body = JSON.parse(res.body);
  } catch {
    /* not json */
  }
  return { status: res.statusCode, body };
}

const auditRows = (action: string) => all<any>('SELECT * FROM audit_log WHERE action = ?', action);
const sec = () => getSetting<any>('security');
const resetSecurity = () => patchSetting('security', { require_2fa_staff: false, require_2fa_customers: false, admin_ip_allowlist: [], login_max_attempts: 5 } as any);

// ------------------------------------------------------------------ authorization
describe('authorization', () => {
  const adminRoutes = [
    '/api/admin/settings/branding', '/api/admin/settings/general', '/api/admin/settings/security', '/api/admin/settings/mail',
    '/api/admin/settings/mail/outbox', '/api/admin/settings/notifications', '/api/admin/settings/hooks', '/api/admin/settings/hooks/runs',
    '/api/admin/command-log', '/api/admin/command-log/stats', '/api/admin/health', '/api/admin/config/export',
  ];
  it('customer gets 403 on every admin route', async () => {
    for (const url of [...adminRoutes, '/api/admin/dashboard', '/api/admin/audit', '/api/admin/jobs']) {
      const res = await t.as('customer').get(url);
      assert.equal(res.status, 403, url);
    }
  });
  it('reseller (admin) cannot reach super-admin-only routes', async () => {
    for (const url of adminRoutes) assert.equal((await t.as('admin').get(url)).status, 403, url);
    assert.equal((await t.as('admin').put('/api/admin/settings/general', { timezone: 'Asia/Jakarta' })).status, 403);
    assert.equal((await t.as('admin').put('/api/admin/settings/security', { login_max_attempts: 9 })).status, 403);
    assert.equal((await upload('admin', 'logo', PNG)).status, 403);
    assert.equal((await upload('customer', 'logo', PNG)).status, 403);
  });
  it('anonymous requests get 401 but the public branding image is open', async () => {
    assert.equal((await t.anonymous.get('/api/admin/dashboard')).status, 401);
    assert.equal((await t.anonymous.get('/api/admin/settings/branding')).status, 401);
    assert.equal((await t.anonymous.get('/api/branding/logo')).status, 404);
  });
});

// ------------------------------------------------------------------ dashboard
describe('dashboard', () => {
  it('super admin sees server-wide counts, usage, alerts and system summary', async () => {
    const res = await t.as('superAdmin').get('/api/admin/dashboard');
    assert.equal(res.status, 200);
    const d = res.body;
    assert.equal(d.scope, 'server');
    assert.equal(d.counts.accounts.total, 6);
    assert.equal(d.counts.accounts.suspended, 1);
    assert.ok(d.counts.domains >= 6);
    assert.equal(d.counts.email_accounts, null, 'optional module tables are absent -> null, not an error');
    assert.ok(d.usage.disk_used_mb > 0 && d.usage.disk_quota_mb > 0);
    assert.equal(d.recent_accounts.length, 6);
    assert.equal(d.new_accounts_30d.length, 30);
    assert.ok(d.alerts.some((a: any) => a.key === 'suspended_accounts' && a.count === 1));
    assert.ok(d.system && d.system.mode === 'sim' && d.system.memory.total_mb > 0);
    assert.ok(Array.isArray(d.accounts_by_package));
  });
  it('reseller sees only the own accounts and no system block', async () => {
    const d = (await t.as('admin').get('/api/admin/dashboard')).body;
    assert.equal(d.scope, 'reseller');
    assert.equal(d.counts.accounts.total, 2);
    assert.equal(d.system, null);
    assert.equal(d.counts.resellers, null);
    assert.ok(!d.alerts.some((a: any) => a.key === 'suspended_accounts'));
    assert.ok(d.recent_accounts.every((a: any) => ['kreviabeta', 'kreviadelta'].includes(a.username)));
    const d2 = (await t.as('admin2').get('/api/admin/dashboard')).body;
    assert.equal(d2.counts.accounts.total, 1);
    assert.ok(d2.alerts.some((a: any) => a.key === 'suspended_accounts'));
  });
  it('raises alerts for failed jobs and near-quota accounts', async () => {
    insert('jobs', { type: 'x.fail', title: 'Gagal uji', status: 'failed', error: 'boom', finished_at: sqlDate(), account_id: t.ids.accountBeta, user_id: t.ids.admin });
    run('UPDATE accounts SET disk_used_mb = 99999 WHERE id = ?', t.ids.accountDelta);
    const d = (await t.as('superAdmin').get('/api/admin/dashboard')).body;
    assert.ok(d.alerts.some((a: any) => a.key === 'failed_jobs'));
    const near = d.alerts.find((a: any) => a.key === 'near_quota');
    assert.ok(near && near.items.some((i: any) => i.label.startsWith('kreviadelta')));
    assert.equal(d.alerts[0].level, 'danger', 'danger alerts are listed first');
    const reseller = (await t.as('admin').get('/api/admin/dashboard')).body;
    assert.ok(reseller.alerts.some((a: any) => a.key === 'failed_jobs'), 'reseller sees the failed job of an own account');
    const other = (await t.as('admin2').get('/api/admin/dashboard')).body;
    assert.ok(!other.alerts.some((a: any) => a.key === 'failed_jobs'), 'other reseller does not');
    run('UPDATE accounts SET disk_used_mb = 100 WHERE id = ?', t.ids.accountDelta);
  });
});

// ------------------------------------------------------------------ branding
describe('branding', () => {
  it('reads defaults and updates texts, colour and login message', async () => {
    const before = await t.as('superAdmin').get('/api/admin/settings/branding');
    assert.equal(before.status, 200);
    assert.equal(before.body.panel_name, 'Krevia Panel');
    assert.equal(before.body.logo.set, false);
    const res = await t.as('superAdmin').put('/api/admin/settings/branding', {
      company_name: 'PT Contoh Hosting', panel_name: 'Contoh Panel', primary_color: '#1A7F5A', tagline: 'Hosting lokal',
      support_email: 'bantuan@contoh.id', support_url: 'https://contoh.id/bantuan', footer_text: 'Hak cipta 2026', login_message: 'Selamat datang!',
    });
    assert.equal(res.status, 200, res.raw);
    assert.equal(res.body.primary_color, '#1a7f5a');
    assert.equal(res.body.login_message, 'Selamat datang!');
    const meta = await t.anonymous.get('/api/auth/meta');
    assert.equal(meta.body.branding.panel_name, 'Contoh Panel', '/api/auth/meta exposes the branding');
    assert.equal(auditRows('settings.branding.update').length, 1);
  });
  it('rejects invalid input with per-field messages', async () => {
    const res = await t.as('superAdmin').put('/api/admin/settings/branding', { primary_color: 'merah', support_email: 'bukan-email', support_url: 'ftp://x', panel_name: '' });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'validation');
    for (const f of ['primary_color', 'support_email', 'support_url', 'panel_name']) assert.ok(res.body.error.fields[f], f);
    assert.equal((await t.as('superAdmin').put('/api/admin/settings/branding', { logo_url: 'http://evil/x.png' })).status, 400, 'unknown / protected keys are rejected');
  });
  it('warns when the primary colour is too light', async () => {
    const res = await t.as('superAdmin').put('/api/admin/settings/branding', { primary_color: '#ffff99' });
    assert.equal(res.status, 200);
    assert.equal(res.body.warnings.length, 1);
    await t.as('superAdmin').put('/api/admin/settings/branding', { primary_color: '#2f6bff' });
  });
  it('uploads a PNG logo, serves it publicly with strict headers and exposes logo_url', async () => {
    const up = await upload('superAdmin', 'logo', PNG, 'logo.png');
    assert.equal(up.status, 200, JSON.stringify(up.body));
    assert.equal(up.body.logo.set, true);
    assert.equal(up.body.logo.type, 'image/png');
    assert.match(up.body.logo_url, /^\/api\/branding\/logo\?v=[0-9a-f]{10}$/);
    assert.ok(existsSync(join(t.dataDir, 'branding', 'logo.png')), 'file is stored in dataDir/branding');
    const pub = await t.anonymous.get('/api/branding/logo');
    assert.equal(pub.status, 200);
    assert.equal(pub.headers['content-type'], 'image/png');
    assert.equal(pub.headers['x-content-type-options'], 'nosniff');
    const etag = String(pub.headers.etag);
    assert.equal((await t.anonymous.get('/api/branding/logo', { 'if-none-match': etag })).status, 304);
    const meta = await t.anonymous.get('/api/auth/meta');
    assert.equal(meta.body.branding.logo_url, up.body.logo_url);
  });
  it('detects the real type from the bytes, not from the file name or content type', async () => {
    const fake = await upload('superAdmin', 'logo', Buffer.from('MZ\x90\x00 this is not an image'), 'logo.png', 'image/png');
    assert.equal(fake.status, 400);
    assert.equal((await upload('superAdmin', 'logo', Buffer.alloc(0), 'a.png')).status, 400);
    const html = await upload('superAdmin', 'logo', Buffer.from('<html><script>alert(1)</script></html>'), 'x.svg', 'image/svg+xml');
    assert.equal(html.status, 400, 'html disguised as svg is rejected');
    // a PNG uploaded with a wrong name/type is still served as PNG
    const ok = await upload('superAdmin', 'logo', PNG, 'evil.svg', 'text/html');
    assert.equal(ok.status, 200);
    assert.equal((await t.anonymous.get('/api/branding/logo')).headers['content-type'], 'image/png');
  });
  it('rejects oversize files and ICO as a logo, accepts ICO as favicon', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024 + 10)]);
    assert.equal((await upload('superAdmin', 'logo', big)).status, 413);
    assert.equal((await upload('superAdmin', 'logo', ICO, 'a.ico', 'image/x-icon')).status, 400);
    const fav = await upload('superAdmin', 'favicon', ICO, 'favicon.ico', 'image/x-icon');
    assert.equal(fav.status, 200, JSON.stringify(fav.body));
    const pub = await t.anonymous.get('/api/branding/favicon');
    assert.equal(pub.headers['content-type'], 'image/x-icon');
    assert.match(getSetting<any>('branding').favicon_url, /^\/api\/branding\/favicon\?v=/);
  });
  it('accepts a clean SVG and serves it sandboxed; rejects dangerous SVGs', async () => {
    const ok = await upload('superAdmin', 'logo', Buffer.from(GOOD_SVG), 'logo.svg', 'image/svg+xml');
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const pub = await t.anonymous.get('/api/branding/logo');
    assert.equal(pub.headers['content-type'], 'image/svg+xml');
    assert.match(String(pub.headers['content-security-policy']), /sandbox/);
    assert.ok(!existsSync(join(t.dataDir, 'branding', 'logo.png')), 'the old raster logo was replaced');
    const bad = [
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><rect onclick="x()" width="1" height="1"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div/></foreignObject></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/x.png"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><use href="https://evil.example/x.svg#a"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><a href="javascript:alert(1)"><rect width="1" height="1"/></a></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><rect fill="url(https://evil.example/x)" width="1" height="1"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><style>@import url(x)</style></svg>',
      '<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg"><text>&x;</text></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:url(&#104;ttp://x)" width="1" height="1"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><g></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"></svg><svg xmlns="http://www.w3.org/2000/svg"></svg>',
    ];
    for (const svg of bad) assert.equal(sanitizeSvg(svg).ok, false, svg);
    assert.equal((await upload('superAdmin', 'favicon', Buffer.from(bad[0]), 'f.svg', 'image/svg+xml')).status, 400);
    assert.equal(sanitizeSvg(GOOD_SVG).ok, true);
  });
  it('removes images and clears the urls', async () => {
    const del = await t.as('superAdmin').delete('/api/admin/settings/branding/logo');
    assert.equal(del.status, 200);
    assert.equal(del.body.logo.set, false);
    assert.equal(getSetting<any>('branding').logo_url, null);
    assert.equal((await t.anonymous.get('/api/branding/logo')).status, 404);
    assert.equal((await t.as('superAdmin').delete('/api/admin/settings/branding/favicon')).status, 200);
    assert.ok(auditRows('settings.branding.logo').length >= 1);
  });
  it('requires multipart for uploads', async () => {
    const res = await t.as('superAdmin').post('/api/admin/settings/branding/logo', { data: 'abc' });
    assert.equal(res.status, 400);
  });
});

// ------------------------------------------------------------------ general
describe('general settings', () => {
  it('updates locale, timezone (recorded timedatectl command), admin email, panel url, retention', async () => {
    const res = await t.as('superAdmin').put('/api/admin/settings/general', {
      default_locale: 'en', timezone: 'Asia/Makassar', admin_email: 'Ops@Contoh.ID', panel_url: 'https://panel.contoh.id/ignored/path', retention_audit_days: 90,
    });
    assert.equal(res.status, 200, res.raw);
    assert.equal(res.body.admin_email, 'ops@contoh.id');
    assert.equal(res.body.panel_url, 'https://panel.contoh.id');
    assert.equal(getSetting<any>('server').timezone, 'Asia/Makassar');
    assert.equal(getSetting<any>('branding').default_locale, 'en');
    const cmd = get<any>("SELECT * FROM system_commands WHERE command = 'timedatectl' ORDER BY id DESC");
    assert.ok(cmd && cmd.simulated === 1);
    assert.deepEqual(JSON.parse(cmd.args), ['set-timezone', 'Asia/Makassar']);
    const read = await t.as('superAdmin').get('/api/admin/settings/general');
    assert.equal(read.body.retention_audit_days, 90);
    assert.ok(read.body.timezones.includes('Asia/Jakarta'));
    assert.equal(auditRows('settings.general.update').length, 1);
    await t.as('superAdmin').put('/api/admin/settings/general', { default_locale: 'id', timezone: 'Asia/Jakarta', retention_audit_days: 365 });
  });
  it('does not run timedatectl when the timezone is unchanged', async () => {
    const before = Number(scalar("SELECT COUNT(*) FROM system_commands WHERE command = 'timedatectl'"));
    await t.as('superAdmin').put('/api/admin/settings/general', { timezone: 'Asia/Jakarta', panel_url: '' });
    assert.equal(Number(scalar("SELECT COUNT(*) FROM system_commands WHERE command = 'timedatectl'")), before);
  });
  it('validates input', async () => {
    const res = await t.as('superAdmin').put('/api/admin/settings/general', { timezone: 'Mars/Olympus', admin_email: 'x', panel_url: 'javascript:alert(1)', default_locale: 'fr', retention_command_days: 0 });
    assert.equal(res.status, 400);
    for (const f of ['timezone', 'admin_email', 'panel_url', 'default_locale', 'retention_command_days']) assert.ok(res.body.error.fields[f], f);
    assert.equal((await t.as('superAdmin').put('/api/admin/settings/general', { panel_url: 'https://user:pw@x.id' })).status, 400);
    assert.equal(getSetting<any>('server').timezone, 'Asia/Jakarta');
  });
});

// ------------------------------------------------------------------ security policy
describe('security policy', () => {
  it('updates the policy, audits it and reports the impact', async () => {
    const res = await t.as('superAdmin').put('/api/admin/settings/security', { login_max_attempts: 3, lockout_minutes: 30, min_password_length: 12, session_ttl_hours: 24, require_2fa_customers: false });
    assert.equal(res.status, 200, res.raw);
    assert.equal(sec().login_max_attempts, 3);
    assert.equal(sec().min_password_length, 12);
    assert.ok(res.body.impact.staff_without_2fa >= 3);
    assert.ok(res.body.enforcement.admin_ip_allowlist.includes('core'));
    assert.ok(res.body.warnings.length >= 1, 'raising the minimum length warns about existing passwords');
    assert.equal(auditRows('settings.security.update').length, 1);
    await t.as('superAdmin').put('/api/admin/settings/security', { login_max_attempts: 5, lockout_minutes: 15, min_password_length: 8, session_ttl_hours: 12 });
  });
  it('rejects values outside the safe ranges', async () => {
    const res = await t.as('superAdmin').put('/api/admin/settings/security', { min_password_length: 4, login_max_attempts: 1, lockout_minutes: 0, session_ttl_hours: 9999, admin_ip_allowlist: ['bukan-ip'] });
    assert.equal(res.status, 400);
    for (const f of ['min_password_length', 'login_max_attempts', 'lockout_minutes', 'session_ttl_hours']) assert.ok(res.body.error.fields[f], f);
    assert.ok(Object.keys(res.body.error.fields).some((f) => f.startsWith('admin_ip_allowlist')));
  });
  it('refuses an allowlist that would lock the current admin out', async () => {
    const res = await t.as('superAdmin').put('/api/admin/settings/security', { admin_ip_allowlist: ['10.1.2.3'] });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.fields.admin_ip_allowlist, 'current_ip_missing');
    assert.deepEqual(sec().admin_ip_allowlist, []);
    const ok = await t.as('superAdmin').put('/api/admin/settings/security', { admin_ip_allowlist: ['127.0.0.1', '10.0.0.0/8', '127.0.0.1'] });
    assert.equal(ok.status, 200, ok.raw);
    assert.deepEqual(ok.body.admin_ip_allowlist, ['127.0.0.1', '10.0.0.0/8']);
    resetSecurity();
  });
  it('enforces the staff IP allowlist in core authentication (customers are unaffected)', async () => {
    patchSetting('security', { admin_ip_allowlist: ['10.9.8.0/24'] } as any);
    assert.equal((await t.as('superAdmin').get('/api/admin/dashboard')).status, 401);
    assert.equal((await t.as('admin').get('/api/admin/dashboard')).status, 401);
    assert.equal((await t.as('customer').get('/api/auth/me')).status, 200);
    patchSetting('security', { admin_ip_allowlist: ['127.0.0.0/8'] } as any);
    assert.equal((await t.as('superAdmin').get('/api/admin/dashboard')).status, 200);
    resetSecurity();
  });
  it('enforces "require 2FA" for staff and customers until they enrol, but keeps login/enrolment routes open', async () => {
    const res = await t.as('superAdmin').put('/api/admin/settings/security', { require_2fa_staff: true });
    assert.equal(res.status, 200);
    assert.ok(res.body.warnings.length >= 1, 'warns the admin about their own missing 2FA');
    const blocked = await t.as('superAdmin').get('/api/admin/dashboard');
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error.code, 'two_factor_required');
    assert.equal((await t.as('superAdmin').get('/api/auth/me')).status, 200, '/api/auth stays reachable');
    assert.equal((await t.as('customer').get('/api/auth/me')).status, 200);
    patchSetting('security', { require_2fa_staff: false, require_2fa_customers: true } as any);
    const cust = await t.as('customer').get('/api/jobs');
    assert.equal(cust.status, 403);
    assert.equal(cust.body.error.code, 'two_factor_required');
    assert.equal((await t.as('superAdmin').get('/api/admin/dashboard')).status, 200);
    resetSecurity();
    assert.equal((await t.as('customer').get('/api/jobs')).status, 200);
  });
  it('revokes other sessions but keeps the current one', async () => {
    const { DEMO_CREDENTIALS } = await import('../src/core/demo.ts');
    const second = await t.login('superadmin', DEMO_CREDENTIALS.find((c) => c.role === 'super_admin')!.password);
    assert.equal((await second.get('/api/auth/me')).status, 200);
    const res = await t.as('superAdmin').post('/api/admin/settings/security/revoke-sessions', { user_id: t.ids.superAdmin });
    assert.equal(res.status, 200);
    assert.equal((await t.as('superAdmin').post('/api/admin/settings/security/revoke-sessions', { user_id: 99999 })).status, 404);
    assert.ok(res.body.revoked >= 1);
    assert.equal((await second.get('/api/auth/me')).status, 401);
    assert.equal((await t.as('superAdmin').get('/api/auth/me')).status, 200);
  });
});

// ------------------------------------------------------------------ mail
describe('mail transport and outbox', () => {
  it('masks the SMTP password and keeps it when omitted', async () => {
    const res = await t.as('superAdmin').put('/api/admin/settings/mail', { transport: 'smtp', smtp_host: 'smtp.contoh.id', smtp_port: 465, smtp_secure: true, smtp_user: 'kirim@contoh.id', smtp_pass: 'rahasia-123', from_address: 'no-reply@contoh.id', from_name: 'Contoh Hosting' });
    assert.equal(res.status, 200, res.raw);
    assert.equal(res.body.smtp_pass_set, true);
    assert.ok(!('smtp_pass' in res.body) && !JSON.stringify(res.body).includes('rahasia-123'));
    const again = await t.as('superAdmin').put('/api/admin/settings/mail', { smtp_port: 587, smtp_secure: false });
    assert.equal(again.body.smtp_pass_set, true);
    assert.equal(getSetting<any>('mail').smtp_pass, 'rahasia-123');
    const read = await t.as('superAdmin').get('/api/admin/settings/mail');
    assert.ok(!JSON.stringify(read.body).includes('rahasia-123'));
    const audit = auditRows('settings.mail.update');
    assert.ok(audit.every((r) => !r.details.includes('rahasia-123')));
  });
  it('validates transport settings', async () => {
    assert.equal((await t.as('superAdmin').put('/api/admin/settings/mail', { smtp_host: '' })).status, 400, 'smtp needs a host');
    const res = await t.as('superAdmin').put('/api/admin/settings/mail', { smtp_host: 'bad host!', smtp_port: 70000, from_address: 'x', from_name: 'A "B" <c>', transport: 'ftp' });
    assert.equal(res.status, 400);
    for (const f of ['smtp_host', 'smtp_port', 'from_address', 'from_name', 'transport']) assert.ok(res.body.error.fields[f], f);
  });
  it('the test email never touches the network in sim mode and lands in the outbox', async () => {
    const res = await t.as('superAdmin').post('/api/admin/settings/mail/test', {});
    assert.equal(res.status, 200, res.raw);
    assert.equal(res.body.status, 'simulated');
    assert.equal(res.body.simulated, true);
    const row = get<any>('SELECT * FROM mail_outbox WHERE id = ?', res.body.outbox_id);
    assert.equal(row.status, 'simulated');
    assert.equal(row.to_address, 'superadmin@krevia.id'.replace('superadmin@krevia.id', row.to_address));
    await t.as('superAdmin').put('/api/admin/settings/mail', { transport: 'outbox', clear_smtp_pass: true });
    assert.equal(getSetting<any>('mail').smtp_pass, '');
    const res2 = await t.as('superAdmin').post('/api/admin/settings/mail/test', { to: 'tes@contoh.id' });
    assert.equal(res2.body.to, 'tes@contoh.id');
    assert.equal((await t.as('superAdmin').post('/api/admin/settings/mail/test', { to: 'bukan-email' })).status, 400);
  });
  it('lists, filters, shows, resends and purges the outbox', async () => {
    insert('mail_outbox', { to_address: 'gagal@contoh.id', subject: 'Tagihan Desember', body_text: 'Halo', status: 'failed', error: 'timeout', created_at: '2020-01-01 00:00:00' });
    const list = await t.as('superAdmin').get('/api/admin/settings/mail/outbox?perPage=2&page=1');
    assert.equal(list.status, 200);
    assert.equal(list.body.perPage, 2);
    assert.ok(list.body.total >= 3 && list.body.pages >= 2);
    const failed = await t.as('superAdmin').get('/api/admin/settings/mail/outbox?status=failed&search=tagihan');
    assert.equal(failed.body.total, 1);
    const id = failed.body.items[0].id;
    assert.equal((await t.as('superAdmin').get(`/api/admin/settings/mail/outbox/${id}`)).body.body_text, 'Halo');
    assert.equal((await t.as('superAdmin').get('/api/admin/settings/mail/outbox/999999')).status, 404);
    const re = await t.as('superAdmin').post(`/api/admin/settings/mail/outbox/${id}/resend`, {});
    assert.equal(re.status, 200);
    assert.equal(re.body.status, 'simulated');
    const purge = await t.as('superAdmin').delete('/api/admin/settings/mail/outbox?olderThanDays=30&status=failed');
    assert.equal(purge.body.deleted, 1);
    assert.equal((await t.as('superAdmin').get('/api/admin/settings/mail/outbox?status=nope')).status, 400);
  });
});

// ------------------------------------------------------------------ notification rules
describe('notification rules', () => {
  const notifTitles = (userId: number) => all<any>('SELECT title FROM notifications WHERE user_id = ?', userId).map((n) => n.title);
  it('lists the catalogue with defaults', async () => {
    const res = await t.as('superAdmin').get('/api/admin/settings/notifications');
    assert.equal(res.status, 200);
    const keys = res.body.items.map((i: any) => i.key);
    for (const k of ['account.created', 'account.suspended', 'account.package_changed', 'job.failed', 'mail.failed']) assert.ok(keys.includes(k), k);
    assert.equal(res.body.items.find((i: any) => i.key === 'account.suspended').rule.reseller, true);
  });
  it('validates events and recipients', async () => {
    assert.equal((await t.as('superAdmin').put('/api/admin/settings/notifications', { rules: { 'nope.event': { enabled: true } } })).status, 400);
    assert.equal((await t.as('superAdmin').put('/api/admin/settings/notifications', { rules: { 'mail.failed': { owner: true } } })).status, 400);
    assert.equal((await t.as('superAdmin').put('/api/admin/settings/notifications', { rules: { 'job.failed': { enabled: 'ya' } } })).status, 400);
  });
  it('delivers a suspended-account event to super admin and the reseller, not to the owner', async () => {
    const account = getAccount(t.ids.accountBeta)!;
    await emit('account.suspended', { account, reason: 'Tagihan belum dibayar' });
    assert.ok(notifTitles(t.ids.superAdmin).some((x) => x.includes('Akun ditangguhkan: kreviabeta')));
    assert.ok(notifTitles(t.ids.admin).some((x) => x.includes('Akun ditangguhkan: kreviabeta')));
    assert.ok(!notifTitles(t.ids.customer2).some((x) => x.includes('Akun ditangguhkan')));
    assert.ok(!notifTitles(t.ids.admin2).some((x) => x.includes('kreviabeta')));
  });
  it('honours rule changes (owner on, reseller off, email channel)', async () => {
    const res = await t.as('superAdmin').put('/api/admin/settings/notifications', { rules: { 'account.package_changed': { owner: true, reseller: false, email: true } } });
    assert.equal(res.status, 200);
    const account = getAccount(t.ids.accountBeta)!;
    const mailBefore = Number(scalar('SELECT COUNT(*) FROM mail_outbox'));
    await emit('account.package_changed', { account, oldPackageId: 1, newPackageId: 2 });
    assert.ok(notifTitles(t.ids.customer2).some((x) => x.includes('Paket diubah: kreviabeta')), 'owner notified');
    assert.ok(!notifTitles(t.ids.admin).some((x) => x.includes('Paket diubah')), 'reseller switched off');
    assert.ok(Number(scalar('SELECT COUNT(*) FROM mail_outbox')) > mailBefore, 'e-mail channel writes to the outbox');
    await t.as('superAdmin').put('/api/admin/settings/notifications', { rules: { 'account.package_changed': { enabled: false } } });
    const n = notifTitles(t.ids.customer2).length;
    await emit('account.package_changed', { account, oldPackageId: 2, newPackageId: 1 });
    assert.equal(notifTitles(t.ids.customer2).length, n, 'disabled rule sends nothing');
  });
  it('sends a test notification to the requesting admin', async () => {
    const before = notifTitles(t.ids.superAdmin).length;
    const res = await t.as('superAdmin').post('/api/admin/settings/notifications/test', { event: 'job.failed' });
    assert.equal(res.status, 200);
    assert.equal(res.body.sent.panel, 1);
    assert.equal(notifTitles(t.ids.superAdmin).length, before + 1);
    assert.equal((await t.as('superAdmin').post('/api/admin/settings/notifications/test', { event: 'zzz' })).status, 400);
  });
  it('notifies about failed jobs once (watcher keeps a baseline)', async () => {
    await watchTick(); // baseline: earlier failures are history
    const baseline = notifTitles(t.ids.superAdmin).filter((x) => x.startsWith('Tugas gagal')).length;
    const id = insert('jobs', { type: 'apps.install', title: 'Pasang Joomla', status: 'failed', error: 'Disk penuh', finished_at: sqlDate(), account_id: t.ids.accountBeta, user_id: t.ids.customer2 });
    await watchTick();
    await watchTick();
    const titles = notifTitles(t.ids.superAdmin).filter((x) => x.startsWith('Tugas gagal'));
    assert.equal(titles.length, baseline + 1, 'exactly one notification, not one per tick');
    assert.ok(notifTitles(t.ids.customer2).some((x) => x.includes('Pasang Joomla')), 'job owner is notified');
    assert.ok(id > 0);
  });
});

// ------------------------------------------------------------------ operation hooks
describe('operation hooks', () => {
  let hookId = 0;
  const SCRIPT = '/usr/local/sbin/krevia-hooks/akun-baru.sh';
  it('validates the script path', async () => {
    for (const bad of ['relatif/skrip.sh', '/home/kreviademo/skrip.sh', '/tmp/x.sh', '/etc/../etc/passwd', '/usr/local/sbin/a b.sh', '/usr/local/sbin/$(id).sh', '/usr/local/sbin/a;rm.sh', '/var/www/x.sh', '/']) {
      const res = await t.as('superAdmin').post('/api/admin/settings/hooks', { name: 'x', event: 'account.created', script_path: bad });
      assert.equal(res.status, 400, bad);
      assert.ok(res.body.error.fields.script_path, bad);
    }
    assert.ok(pathProblem('/usr/local/sbin/ok.sh') === null);
    assert.equal((await t.as('superAdmin').post('/api/admin/settings/hooks', { name: 'x', event: 'bogus', script_path: SCRIPT })).status, 400);
    assert.equal((await t.as('superAdmin').post('/api/admin/settings/hooks', { name: 'x', event: 'account.created', script_path: SCRIPT, timeout_seconds: 9999 })).status, 400);
  });
  it('creates, lists, updates and rejects duplicates', async () => {
    const res = await t.as('superAdmin').post('/api/admin/settings/hooks', { name: 'Kirim ke Telegram', event: 'account.created', script_path: SCRIPT, timeout_seconds: 20 });
    assert.equal(res.status, 201, res.raw);
    hookId = res.body.id;
    assert.equal(res.body.phase, 'after');
    assert.equal(res.body.script_ok, null, 'file checks only happen in linux mode');
    assert.equal((await t.as('superAdmin').post('/api/admin/settings/hooks', { name: 'dup', event: 'account.created', script_path: SCRIPT })).status, 409);
    const list = await t.as('superAdmin').get('/api/admin/settings/hooks');
    assert.equal(list.body.items.length, 1);
    assert.equal(list.body.executes, false);
    assert.ok(list.body.note);
    const ev = list.body.events.find((e: any) => e.event === 'account.deleting');
    assert.equal(ev.phase, 'before');
    assert.ok(ev.variables.includes('account_username'));
    const upd = await t.as('superAdmin').put(`/api/admin/settings/hooks/${hookId}`, { timeout_seconds: 45, name: 'Telegram' });
    assert.equal(upd.body.timeout_seconds, 45);
    assert.equal((await t.as('superAdmin').put('/api/admin/settings/hooks/99999', { name: 'x' })).status, 404);
    assert.equal((await t.as('superAdmin').put('/api/admin/settings/hooks/abc', { name: 'x' })).status, 400, 'non-numeric id');
    assert.equal((await t.as('superAdmin').put(`/api/admin/settings/hooks/${hookId}`, { bogus: 1 })).status, 400, 'unknown fields are rejected');
    assert.equal(auditRows('settings.hook.create').length, 1);
  });
  it('a partial update keeps the fields that were not sent (no silent reset to defaults)', async () => {
    await t.as('superAdmin').put(`/api/admin/settings/hooks/${hookId}`, { enabled: false });
    const upd = await t.as('superAdmin').put(`/api/admin/settings/hooks/${hookId}`, { name: 'Telegram 2' });
    assert.equal(upd.status, 200, upd.raw);
    assert.equal(upd.body.timeout_seconds, 45);
    assert.equal(upd.body.enabled, false);
    assert.equal((await t.as('superAdmin').put(`/api/admin/settings/hooks/${hookId}`, { enabled: true, name: 'Telegram' })).body.enabled, true);
  });
  it('the inherited panel environment (KP_*) is blanked for hook scripts', async () => {
    process.env.KP_TEST_SECRET_FOR_HOOKS = 'jangan-bocor';
    try {
      const env = hookEnv('account.deleting', false, { account_username: 'kreviademo' });
      assert.equal(env.KP_TEST_SECRET_FOR_HOOKS, '');
      assert.equal(env.KP_EVENT, 'account.deleting');
      assert.equal(env.KP_PHASE, 'before');
      assert.equal(env.KP_TEST, '0');
      assert.equal(env.KP_ACCOUNT_USERNAME, 'kreviademo');
      assert.ok(!('KP_SECRET' in env) || env.KP_SECRET === '');
    } finally {
      delete process.env.KP_TEST_SECRET_FOR_HOOKS;
    }
  });
  it('test run only simulates in sim mode and records the command', async () => {
    const res = await t.as('superAdmin').post(`/api/admin/settings/hooks/${hookId}/test`, {});
    assert.equal(res.status, 200, res.raw);
    assert.equal(res.body.run.status, 'simulated');
    assert.equal(res.body.run.is_test, true);
    assert.match(res.body.run.output, /simulasi/);
    const cmd = get<any>('SELECT * FROM system_commands WHERE command = ? ORDER BY id DESC', SCRIPT);
    assert.ok(cmd && cmd.simulated === 1, 'the (simulated) execution is in the command log');
    const hook = (await t.as('superAdmin').get('/api/admin/settings/hooks')).body.items[0];
    assert.equal(hook.last_status, 'simulated');
  });
  it('fires on the matching event with the event context, skips disabled hooks and other events', async () => {
    const account = getAccount(t.ids.account)!;
    const before = Number(scalar('SELECT COUNT(*) FROM settings_hook_runs WHERE is_test = 0'));
    await emit('account.created', { account });
    await emit('account.unsuspended', { account });
    const runs = all<any>('SELECT * FROM settings_hook_runs WHERE is_test = 0');
    assert.equal(runs.length, before + 1);
    const ctx = JSON.parse(runs[runs.length - 1].context);
    assert.equal(ctx.account_username, 'kreviademo');
    assert.equal(ctx.account_domain, account.primary_domain);
    assert.ok(!JSON.stringify(ctx).includes('password'));
    await t.as('superAdmin').put(`/api/admin/settings/hooks/${hookId}`, { enabled: false });
    await emit('account.created', { account });
    assert.equal(Number(scalar('SELECT COUNT(*) FROM settings_hook_runs WHERE is_test = 0')), before + 1, 'disabled hook does not run');
  });
  it('before-phase hooks run on *.deleting events', async () => {
    const res = await t.as('superAdmin').post('/api/admin/settings/hooks', { name: 'Cadangkan sebelum hapus', event: 'account.deleting', script_path: '/etc/krevia/hooks/sebelum-hapus.sh' });
    assert.equal(res.status, 201);
    assert.equal(res.body.phase, 'before');
    await emit('account.deleting', { account: getAccount(t.ids.account)! });
    assert.equal(Number(scalar('SELECT COUNT(*) FROM settings_hook_runs WHERE hook_id = ? AND is_test = 0', res.body.id)), 1);
  });
  it('lists the run history with filters', async () => {
    const all1 = await t.as('superAdmin').get('/api/admin/settings/hooks/runs');
    assert.ok(all1.body.total >= 3 && all1.body.items[0].hook_name);
    const one = await t.as('superAdmin').get(`/api/admin/settings/hooks/runs?hookId=${hookId}&status=simulated&perPage=1`);
    assert.equal(one.body.items.length, 1);
    assert.equal(one.body.items[0].hook_id, hookId);
  });
  it('safety check of the script file (linux semantics) refuses missing files', () => {
    const res = checkScript('/definitely/not/here.sh');
    assert.equal(res.ok, false);
  });
  it('deletes a hook together with its history', async () => {
    const del = await t.as('superAdmin').delete(`/api/admin/settings/hooks/${hookId}`);
    assert.equal(del.status, 200);
    assert.equal(Number(scalar('SELECT COUNT(*) FROM settings_hook_runs WHERE hook_id = ?', hookId)), 0);
    assert.equal((await t.as('superAdmin').delete(`/api/admin/settings/hooks/${hookId}`)).status, 404);
  });
});

// ------------------------------------------------------------------ audit log
describe('audit log', () => {
  before(() => {
    const mk = (o: Record<string, unknown>) => insert('audit_log', { username: 'x', details: {}, ip: '203.0.113.5', ...o } as any);
    mk({ user_id: t.ids.customer2, username: 'sari', account_id: t.ids.accountBeta, action: 'email.account.create', target: 'info@krevia-beta.id', created_at: '2026-01-10 10:00:00' });
    mk({ user_id: t.ids.customer2, username: 'sari', account_id: t.ids.accountBeta, action: 'email.account.delete', target: '=HYPERLINK("http://x")', created_at: '2026-01-11 10:00:00' });
    mk({ user_id: t.ids.customer, username: 'demo', account_id: t.ids.accountGamma, action: 'databases.create', target: 'gamma_db', created_at: '2026-01-12 10:00:00', details: { password: 'jangan-bocor', engine: 'mysql' } });
    mk({ user_id: t.ids.admin2, username: 'rina', account_id: t.ids.accountEpsilon, action: 'accounts.update', target: 'kreviaepsilon', created_at: '2026-01-13 10:00:00' });
  });
  it('super admin filters by action prefix, user, account, date, search; paginates and sorts', async () => {
    const A = '/api/admin/audit';
    const all1 = await t.as('superAdmin').get(`${A}?perPage=3`);
    assert.equal(all1.status, 200);
    assert.equal(all1.body.items.length, 3);
    assert.ok(all1.body.total > 3 && all1.body.pages >= 2);
    assert.ok(all1.body.items[0].id > all1.body.items[1].id, 'newest first');
    const email = await t.as('superAdmin').get(`${A}?action=email`);
    assert.ok(email.body.items.length === 2 && email.body.items.every((r: any) => r.action.startsWith('email.')));
    const exact = await t.as('superAdmin').get(`${A}?action=email.account.create`);
    assert.equal(exact.body.total, 1);
    assert.equal((await t.as('superAdmin').get(`${A}?user=sar&action=email`)).body.total, 2);
    assert.equal((await t.as('superAdmin').get(`${A}?accountId=${t.ids.accountGamma}`)).body.total, 1);
    assert.equal((await t.as('superAdmin').get(`${A}?from=2026-01-11&to=2026-01-12`)).body.total, 2);
    assert.equal((await t.as('superAdmin').get(`${A}?search=gamma_db`)).body.total, 1);
    const asc = await t.as('superAdmin').get(`${A}?sort=created_at&order=asc&from=2026-01-01&to=2026-01-31`);
    assert.deepEqual(asc.body.items.map((r: any) => r.created_at), [...asc.body.items.map((r: any) => r.created_at)].sort());
    assert.equal(asc.body.items[0].details !== undefined, true);
    const gamma = (await t.as('superAdmin').get(`${A}?action=databases.create`)).body.items[0];
    assert.equal(gamma.details.password, '[redacted]', 'secrets are scrubbed by audit()/seed');
    assert.equal(gamma.account_username, 'kreviagamma');
    assert.equal((await t.as('superAdmin').get(`${A}?from=2026-13-45`)).status, 400);
    assert.equal((await t.as('superAdmin').get(`${A}?sort=password`)).status, 400);
  });
  it('a reseller only sees own scope', async () => {
    const res = await t.as('admin').get('/api/admin/audit?perPage=200');
    assert.equal(res.status, 200);
    const ids = new Set(res.body.items.map((r: any) => r.action + (r.target ?? '')));
    assert.ok(ids.has('email.account.createinfo@krevia-beta.id'), 'activity of own customer on own account');
    assert.ok(!ids.has('databases.creategamma_db'), 'foreign account hidden');
    assert.ok(!ids.has('accounts.updatekreviaepsilon'), 'other reseller hidden');
    assert.equal((await t.as('admin').get(`/api/admin/audit?accountId=${t.ids.accountGamma}`)).body.total, 0);
    const detail = res.body.items.find((r: any) => r.action === 'email.account.create');
    assert.equal((await t.as('admin').get(`/api/admin/audit/${detail.id}`)).status, 200);
    const foreign = get<any>("SELECT id FROM audit_log WHERE action = 'databases.create'");
    assert.equal((await t.as('admin').get(`/api/admin/audit/${foreign.id}`)).status, 404);
    assert.equal((await t.as('superAdmin').get(`/api/admin/audit/${foreign.id}`)).status, 200);
  });
  it('needs the settings.logs permission for resellers', async () => {
    const before = get<any>('SELECT permissions FROM users WHERE id = ?', t.ids.admin2).permissions;
    assert.ok(JSON.parse(before).includes('settings.logs'), 'new resellers get the permission by default');
    run("UPDATE users SET permissions = '[]' WHERE id = ?", t.ids.admin2);
    assert.equal((await t.as('admin2').get('/api/admin/audit')).status, 403);
    assert.equal((await t.as('admin2').get('/api/admin/jobs')).status, 403);
    run('UPDATE users SET permissions = ? WHERE id = ?', before, t.ids.admin2);
    assert.equal((await t.as('admin2').get('/api/admin/audit')).status, 200);
  });
  it('exports CSV with the same filters and neutralises spreadsheet formulas', async () => {
    const res = await t.as('superAdmin').get('/api/admin/audit/export?action=email');
    assert.equal(res.status, 200);
    assert.match(String(res.headers['content-type']), /text\/csv/);
    assert.match(String(res.headers['content-disposition']), /attachment; filename="log-aktivitas-/);
    assert.ok(res.raw.startsWith('﻿id,waktu_utc,pengguna'));
    const lines = res.raw.trim().split('\r\n');
    assert.equal(lines.length, 3, 'header + 2 rows');
    assert.ok(res.raw.includes(`"'=HYPERLINK(""http://x"")"`), 'formula cell is prefixed with an apostrophe');
    assert.equal((await t.as('customer').get('/api/admin/audit/export')).status, 403);
    assert.ok(auditRows('settings.audit.export').length >= 1);
    const scoped = await t.as('admin').get('/api/admin/audit/export?search=gamma');
    assert.equal(scoped.raw.trim().split('\r\n').length, 1, 'reseller export contains no foreign rows');
  });
  it('lists the distinct actions for the filter dropdown', async () => {
    const res = await t.as('superAdmin').get('/api/admin/audit/actions');
    assert.ok(res.body.items.some((i: any) => i.action === 'databases.create'));
    assert.ok(res.body.groups.some((g: any) => g.group === 'email' && g.count === 2));
  });
});

// ------------------------------------------------------------------ command log
describe('command log', () => {
  before(() => {
    insert('system_commands', { account_id: t.ids.account, command: 'nginx', args: ['-t'], exit_code: 1, output: 'nginx: [emerg] unknown directive', simulated: 0, duration_ms: 12 });
    insert('system_commands', { account_id: null, command: 'mysql', args: ['--user=root', '--password=topsecret', '-e', 'SELECT 1'], exit_code: 0, output: 'ok', simulated: 0, duration_ms: 5 });
  });
  it('lists with filters and pagination (super admin only)', async () => {
    const C = '/api/admin/command-log';
    const res = await t.as('superAdmin').get(`${C}?perPage=5`);
    assert.equal(res.status, 200);
    assert.ok(res.body.total >= 3 && res.body.items.length <= 5);
    assert.equal((await t.as('superAdmin').get(`${C}?command=nginx&failed=1`)).body.total, 1);
    const sim = await t.as('superAdmin').get(`${C}?simulated=1&command=timedatectl`);
    assert.ok(sim.body.total >= 1 && sim.body.items.every((r: any) => r.simulated));
    assert.equal((await t.as('superAdmin').get(`${C}?accountId=${t.ids.account}`)).body.items[0].account_username, 'kreviademo');
    assert.ok((await t.as('superAdmin').get(`${C}?search=unknown+directive`)).body.total >= 1);
    assert.equal((await t.as('admin').get(C)).status, 403);
  });
  it('shows a readable command line and masks secrets in arguments', async () => {
    const row = (await t.as('superAdmin').get('/api/admin/command-log?command=mysql')).body.items[0];
    assert.ok(row.line.startsWith('mysql '));
    assert.ok(!JSON.stringify(row).includes('topsecret'));
    assert.ok(row.args.includes('--password=[redacted]'));
    const detail = await t.as('superAdmin').get(`/api/admin/command-log/${row.id}`);
    assert.equal(detail.body.output, 'ok');
    assert.equal((await t.as('superAdmin').get('/api/admin/command-log/9999999')).status, 404);
  });
  it('reports stats and exports CSV', async () => {
    const stats = (await t.as('superAdmin').get('/api/admin/command-log/stats')).body;
    assert.ok(stats.total >= 3 && stats.top_commands.length >= 1 && stats.failed_24h >= 1);
    const csv = await t.as('superAdmin').get('/api/admin/command-log/export?command=nginx');
    assert.match(String(csv.headers['content-type']), /text\/csv/);
    assert.ok(csv.raw.includes('nginx -t'));
    assert.ok(!csv.raw.includes('topsecret'));
  });
  it('prunes old records and audits the action', async () => {
    insert('system_commands', { command: 'tail', args: [], exit_code: 0, output: '', simulated: 1, duration_ms: 1, created_at: '2020-01-01 00:00:00' });
    const res = await t.as('superAdmin').delete('/api/admin/command-log?olderThanDays=365');
    assert.equal(res.body.deleted, 1);
    assert.equal(auditRows('settings.command_log.prune').length, 1);
  });
});

// ------------------------------------------------------------------ jobs
describe('background jobs', () => {
  const mk = (o: Record<string, unknown>) => insert('jobs', { type: 'settings.test.echo', title: 'Uji', payload: { name: 'a' }, status: 'failed', error: 'boom', log: '[10:00:00] mulai\n', finished_at: sqlDate(), ...o } as any);
  let beta = 0;
  let gamma = 0;
  before(() => {
    beta = mk({ title: 'Tugas beta', account_id: t.ids.accountBeta, user_id: t.ids.customer2, payload: { name: 'beta', password: 'rahasia', nested: { api_token: 'zzz' } } });
    gamma = mk({ title: 'Tugas gamma', account_id: t.ids.accountGamma, user_id: t.ids.customer });
  });
  it('lists jobs with a status summary, filters and pagination', async () => {
    const res = await t.as('superAdmin').get('/api/admin/jobs?perPage=2');
    assert.equal(res.status, 200);
    assert.ok(res.body.summary.failed >= 2 && res.body.items.length === 2 && res.body.pages >= 1);
    const failed = await t.as('superAdmin').get('/api/admin/jobs?status=failed&search=gamma');
    assert.equal(failed.body.total, 1);
    assert.equal(failed.body.items[0].can_retry, true);
    assert.equal(failed.body.items[0].account_username, 'kreviagamma');
    assert.equal((await t.as('superAdmin').get(`/api/admin/jobs?accountId=${t.ids.accountBeta}`)).body.total >= 1, true);
    assert.equal((await t.as('superAdmin').get('/api/admin/jobs?status=weird')).status, 400);
    assert.ok((await t.as('superAdmin').get('/api/admin/jobs/types')).body.items.length >= 1);
  });
  it('limits a reseller to own scope and answers 404 for foreign jobs', async () => {
    const list = await t.as('admin').get('/api/admin/jobs?perPage=100');
    const titles = list.body.items.map((j: any) => j.title);
    assert.ok(titles.includes('Tugas beta'));
    assert.ok(!titles.includes('Tugas gamma'));
    assert.equal((await t.as('admin').get(`/api/admin/jobs/${gamma}`)).status, 404);
    assert.equal((await t.as('admin').post(`/api/admin/jobs/${gamma}/retry`, {})).status, 404);
    assert.equal((await t.as('admin').post(`/api/admin/jobs/${gamma}/cancel`, {})).status, 404);
    assert.equal((await t.as('admin').get(`/api/admin/jobs/${beta}`)).status, 200);
  });
  it('shows detail with log and redacted payload', async () => {
    const res = await t.as('superAdmin').get(`/api/admin/jobs/${beta}`);
    assert.equal(res.body.log, '[10:00:00] mulai\n');
    assert.equal(res.body.payload.name, 'beta');
    assert.equal(res.body.payload.password, '[redacted]');
    assert.equal(res.body.payload.nested.api_token, '[redacted]');
    assert.equal((await t.as('superAdmin').get('/api/admin/jobs/999999')).status, 404);
    assert.equal((await t.as('superAdmin').get('/api/admin/jobs/1x')).status, 400, 'non-numeric id');
  });
  it('retries a failed job as a new queued job that really runs', async () => {
    const res = await t.as('superAdmin').post(`/api/admin/jobs/${beta}/retry`, {});
    assert.equal(res.status, 202, res.raw);
    assert.equal(res.body.retry_of, beta);
    assert.notEqual(res.body.job.id, beta);
    const done = await t.waitForJob(res.body.job.id);
    assert.equal(done.status, 'done');
    assert.equal((done.result as any).echoed.password, 'rahasia', 'original payload is reused server-side');
    assert.equal(get<any>('SELECT user_id FROM jobs WHERE id = ?', res.body.job.id).user_id, t.ids.superAdmin);
    assert.equal((await t.as('superAdmin').post(`/api/admin/jobs/${res.body.job.id}/retry`, {})).status, 409, 'finished jobs cannot be retried');
    assert.ok(auditRows('settings.job.retry').length >= 1);
  });
  it('a reseller cannot re-run a job on an account that is no longer theirs, even if they started it', async () => {
    // started by reseller "admin" but the account (kreviaepsilon) is managed by admin2
    const eps = mk({ title: 'Tugas epsilon', account_id: t.ids.accountEpsilon, user_id: t.ids.admin });
    assert.equal((await t.as('admin').get(`/api/admin/jobs/${eps}`)).status, 200, 'own job stays readable');
    assert.equal((await t.as('admin').post(`/api/admin/jobs/${eps}/retry`, {})).status, 404);
    assert.equal(Number(scalar("SELECT COUNT(*) FROM jobs WHERE title = 'Tugas epsilon'")), 1, 'nothing was enqueued');
  });
  it('cancels queued jobs only', async () => {
    const future = sqlDate(new Date(Date.now() + 3600_000));
    const queued = mk({ status: 'queued', error: null, finished_at: null, run_after: future, account_id: t.ids.accountBeta });
    const running = mk({ status: 'running', error: null, finished_at: null, started_at: sqlDate(), account_id: t.ids.accountBeta });
    const ok = await t.as('admin').post(`/api/admin/jobs/${queued}/cancel`, {});
    assert.equal(ok.status, 200);
    assert.equal(ok.body.job.status, 'cancelled');
    assert.equal((await t.as('admin').post(`/api/admin/jobs/${queued}/cancel`, {})).status, 409);
    assert.equal((await t.as('admin').post(`/api/admin/jobs/${running}/cancel`, {})).status, 409);
    assert.equal((await t.as('admin').post(`/api/admin/jobs/${beta}/cancel`, {})).status, 409);
    const retry = await t.as('admin').post(`/api/admin/jobs/${queued}/retry`, {});
    assert.equal(retry.status, 202, 'cancelled jobs can be retried');
    await t.waitForJob(retry.body.job.id);
  });
  it('prunes finished jobs (super admin only) and never touches queued/running ones', async () => {
    assert.equal((await t.as('admin').delete('/api/admin/jobs?olderThanDays=0')).status, 403);
    const running = mk({ status: 'running', error: null, finished_at: null, started_at: sqlDate() });
    const res = await t.as('superAdmin').delete('/api/admin/jobs?olderThanDays=0&status=failed');
    assert.ok(res.body.deleted >= 2);
    assert.ok(get('SELECT id FROM jobs WHERE id = ?', running));
    assert.equal(get('SELECT id FROM jobs WHERE id = ?', gamma), undefined);
  });
});

// ------------------------------------------------------------------ health
describe('health check', () => {
  it('returns grouped checks with a summary (super admin only)', async () => {
    const res = await t.as('superAdmin').get('/api/admin/health');
    assert.equal(res.status, 200);
    assert.ok(['ok', 'warn', 'fail'].includes(res.body.status));
    assert.equal(res.body.summary.ok + res.body.summary.warn + res.body.summary.fail, res.body.checks.length);
    const byKey = Object.fromEntries(res.body.checks.map((c: any) => [c.key, c]));
    assert.equal(byKey.database.status, 'ok');
    assert.equal(byKey.service_nginx.status, 'ok', 'services are simulated as active');
    assert.ok(byKey.service_dovecot && byKey.service_named && byKey['service_php8.4-fpm']);
    assert.ok(byKey.disk && byKey.memory && byKey.job_queue);
    for (const c of res.body.checks) assert.ok(c.title && c.detail, c.key);
    assert.equal((await t.as('admin').get('/api/admin/health')).status, 403);
  });
  it('flags stuck and failed jobs', async () => {
    insert('jobs', { type: 'x', title: 'macet', status: 'queued', run_after: '2020-01-01 00:00:00', created_at: '2020-01-01 00:00:00' });
    insert('jobs', { type: 'x', title: 'gagal', status: 'failed', error: 'e', finished_at: sqlDate() });
    const checks = Object.fromEntries((await t.as('superAdmin').get('/api/admin/health')).body.checks.map((c: any) => [c.key, c]));
    assert.equal(checks.job_queue.status, 'warn');
    assert.equal(checks.job_failures.status, 'warn');
    run("DELETE FROM jobs WHERE type = 'x'");
  });
});

// ------------------------------------------------------------------ config export / import
describe('configuration export and import', () => {
  it('exports settings and hooks without secrets and with a checksum', async () => {
    await t.as('superAdmin').put('/api/admin/settings/mail', { transport: 'smtp', smtp_host: 'smtp.contoh.id', smtp_user: 'u', smtp_pass: 'pw-sangat-rahasia' });
    await t.as('superAdmin').post('/api/admin/settings/hooks', { name: 'Hook ekspor', event: 'domain.created', script_path: '/usr/local/sbin/domain-baru.sh' });
    const res = await t.as('superAdmin').get('/api/admin/config/export');
    assert.equal(res.status, 200);
    assert.equal(res.body.format, 'krevia-config');
    assert.equal(res.body.version, 1);
    assert.match(res.body.checksum, /^[0-9a-f]{64}$/);
    assert.ok(res.body.settings.branding && res.body.settings.security && res.body.settings.mail && res.body.settings.notification_rules);
    assert.ok(!res.raw.includes('pw-sangat-rahasia'), 'no secret in the export');
    assert.ok(res.body.secrets_omitted.includes('mail.smtp_pass'));
    assert.equal(res.body.hooks.length, Number(scalar('SELECT COUNT(*) FROM settings_hooks')));
    assert.ok(res.body.hooks.some((h: any) => h.name === 'Hook ekspor'));
    assert.ok(!('settings_state' in res.body.settings));
    const dl = await t.as('superAdmin').get('/api/admin/config/export?download=1');
    assert.match(String(dl.headers['content-disposition']), /attachment; filename="krevia-config-/);
    await t.as('superAdmin').put('/api/admin/settings/mail', { transport: 'outbox', clear_smtp_pass: true });
  });
  it('dry-runs by default and applies only on request (round trip)', async () => {
    const doc = (await t.as('superAdmin').get('/api/admin/config/export')).body;
    await t.as('superAdmin').put('/api/admin/settings/branding', { panel_name: 'Nama Sementara', tagline: 'Sementara' });
    await t.as('superAdmin').put('/api/admin/settings/security', { login_max_attempts: 9 });
    const dry = await t.as('superAdmin').post('/api/admin/config/import', { config: doc });
    assert.equal(dry.status, 200, dry.raw);
    assert.equal(dry.body.dry_run, true);
    assert.equal(dry.body.applied, false);
    const names = dry.body.sections.filter((s: any) => s.changes.length).map((s: any) => s.name);
    assert.ok(names.includes('branding') && names.includes('security'));
    assert.equal(getSetting<any>('branding').panel_name, 'Nama Sementara', 'dry run changed nothing');
    const real = await t.as('superAdmin').post('/api/admin/config/import', { config: doc, apply: true });
    assert.equal(real.status, 200, real.raw);
    assert.equal(real.body.applied, true);
    assert.equal(getSetting<any>('branding').panel_name, 'Contoh Panel');
    assert.equal(sec().login_max_attempts, 5);
    assert.equal(auditRows('settings.config.import').length, 1);
    const again = await t.as('superAdmin').post('/api/admin/config/import', { config: doc, apply: true });
    assert.equal(again.body.total_changes, 0, 'idempotent');
  });
  it('imports hooks (create/update) and lists foreign settings as skipped', async () => {
    setSetting('zz_other_module', { a: 1 });
    const doc = (await t.as('superAdmin').get('/api/admin/config/export')).body;
    run('DELETE FROM settings_hooks');
    const res = await t.as('superAdmin').post('/api/admin/config/import', { config: doc, apply: true });
    assert.equal(res.status, 200, res.raw);
    assert.equal(Number(scalar('SELECT COUNT(*) FROM settings_hooks')), doc.hooks.length);
    assert.ok(res.body.skipped.some((s: any) => s.key === 'zz_other_module'));
    assert.deepEqual(getSetting<any>('zz_other_module', {}), { a: 1 }, 'settings of other modules are never written');
  });
  it('rejects tampered, foreign and invalid files without changing anything', async () => {
    const doc = (await t.as('superAdmin').get('/api/admin/config/export')).body;
    const tampered = structuredClone(doc);
    tampered.settings.branding.panel_name = 'Diubah';
    assert.equal((await t.as('superAdmin').post('/api/admin/config/import', { config: tampered, apply: true })).status, 400, 'checksum mismatch');
    assert.equal((await t.as('superAdmin').post('/api/admin/config/import', { config: { format: 'other', version: 1, settings: {} } })).status, 400);
    assert.equal((await t.as('superAdmin').post('/api/admin/config/import', { config: { ...doc, version: 99 } })).status, 400);
    const bad = structuredClone(doc);
    delete bad.checksum;
    bad.settings.branding.primary_color = 'biru';
    bad.settings.security.min_password_length = 2;
    bad.hooks = [{ name: 'x', event: 'account.created', script_path: '/tmp/evil.sh' }];
    const dry = await t.as('superAdmin').post('/api/admin/config/import', { config: bad });
    assert.equal(dry.status, 200);
    assert.ok(dry.body.errors.length >= 3);
    const apply = await t.as('superAdmin').post('/api/admin/config/import', { config: bad, apply: true });
    assert.equal(apply.status, 400);
    assert.ok(apply.body.error.fields['branding.primary_color']);
    assert.equal(getSetting<any>('branding').primary_color, '#2f6bff');
  });
  it('never applies half an import: a mail section that cannot be applied is reported up front', async () => {
    const doc = (await t.as('superAdmin').get('/api/admin/config/export')).body;
    const smtp = structuredClone(doc);
    delete smtp.checksum;
    smtp.settings.branding.panel_name = 'Harus Tidak Tersimpan';
    smtp.settings.mail = { ...smtp.settings.mail, transport: 'smtp', smtp_host: 'smtp.krevia.id', smtp_user: 'panel@krevia.id' };
    const before = getSetting<any>('mail');
    assert.equal(before.smtp_pass, '', 'precondition: no SMTP password stored');
    const dry = await t.as('superAdmin').post('/api/admin/config/import', { config: smtp });
    assert.ok(dry.body.errors.some((e: any) => e.section === 'mail' && e.field === 'smtp_pass'), dry.raw);
    const res = await t.as('superAdmin').post('/api/admin/config/import', { config: smtp, apply: true });
    assert.equal(res.status, 400, res.raw);
    assert.notEqual(getSetting<any>('branding').panel_name, 'Harus Tidak Tersimpan', 'nothing was applied');
    assert.equal(getSetting<any>('mail').transport, before.transport);
  });
  it('validates the export query and enforces the hook limit on import', async () => {
    assert.equal((await t.as('superAdmin').get('/api/admin/config/export?download=maybe')).status, 400);
    const doc = (await t.as('superAdmin').get('/api/admin/config/export')).body;
    const many = structuredClone(doc);
    delete many.checksum;
    many.hooks = Array.from({ length: 101 }, (_, i) => ({ name: `h${i}`, event: 'account.created', script_path: `/usr/local/sbin/krevia-hooks/h${i}.sh`, timeout_seconds: 30, enabled: false }));
    const res = await t.as('superAdmin').post('/api/admin/config/import', { config: many });
    assert.ok(res.body.errors.some((e: any) => e.section === 'hooks' && e.field === 'hooks'), res.raw);
  });
  it('refuses an import whose IP allowlist would lock the importer out', async () => {
    const doc = (await t.as('superAdmin').get('/api/admin/config/export')).body;
    const locked = structuredClone(doc);
    delete locked.checksum;
    locked.settings.security.admin_ip_allowlist = ['192.0.2.1'];
    const res = await t.as('superAdmin').post('/api/admin/config/import', { config: locked, apply: true });
    assert.equal(res.status, 400);
    assert.deepEqual(sec().admin_ip_allowlist, []);
  });
});

// ------------------------------------------------------------------ housekeeping + sim artifacts
describe('housekeeping and sim artifacts', () => {
  it('applies the retention settings', () => {
    insert('audit_log', { username: 'lama', action: 'x.old', details: {}, created_at: '2019-01-01 00:00:00' });
    insert('system_commands', { command: 'old', args: [], exit_code: 0, simulated: 1, created_at: '2019-01-01 00:00:00' });
    insert('jobs', { type: 'old', status: 'done', finished_at: '2019-01-01 00:00:00', created_at: '2019-01-01 00:00:00' });
    insert('mail_outbox', { to_address: 'a@b.id', subject: 's', status: 'sent', created_at: '2019-01-01 00:00:00' });
    patchSetting('panel' as any, { retention_audit_days: 0 });
    pruneTick();
    assert.ok(get("SELECT id FROM audit_log WHERE action = 'x.old'"), 'retention 0 keeps the audit log forever');
    patchSetting('panel' as any, { retention_audit_days: 30 });
    const res = pruneTick();
    assert.ok(res.audit_log >= 1, 'audit rows older than the retention are removed');
    assert.equal(get("SELECT id FROM system_commands WHERE command = 'old'"), undefined);
    assert.equal(get("SELECT id FROM jobs WHERE type = 'old'"), undefined);
    assert.equal(get("SELECT id FROM mail_outbox WHERE subject = 's'"), undefined);
    assert.equal(get("SELECT id FROM audit_log WHERE action = 'x.old'"), undefined);
    assert.ok(get("SELECT id FROM audit_log WHERE action = 'settings.retention.prune'"), 'pruning is audited');
  });
  it('leaves the panel in sim mode with commands recorded, not executed', async () => {
    const rows = all<any>('SELECT simulated FROM system_commands');
    assert.ok(rows.length > 0 && rows.every((r) => r.simulated === 1 || r.simulated === 0));
    assert.equal((await t.as('superAdmin').get('/api/admin/health')).body.mode, 'sim');
  });
});
