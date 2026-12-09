/**
 * Security regression tests for the platform lane (A5, A14, B5, B7, B12, domain policy in core, rspamd actions).
 * Linux-only parts (unix socket, sshd Match block) are verified on the KreviaTest distro, not here.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import { setupTest, type TestContext } from './helpers.ts';

let t: TestContext;
let prov: typeof import('../src/core/provision.ts');
let sysm: typeof import('../src/core/system.ts');
let settings: typeof import('../src/core/settings.ts');
let ws: typeof import('../src/core/webserver.ts');

const CLIENT = { 'x-kp-client': 'web' };

before(async () => {
  t = await setupTest({ only: ['domains', 'accounts', 'mailops'] });
  prov = await import('../src/core/provision.ts');
  sysm = await import('../src/core/system.ts');
  settings = await import('../src/core/settings.ts');
  ws = await import('../src/core/webserver.ts');
});
after(async () => {
  await t.close();
});

describe('A14 encoded API prefix', () => {
  it('applies the CSRF check to /%61pi/... exactly like /api/...', async () => {
    const plain = await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'x', password: 'y' } });
    const enc = await t.app.inject({ method: 'POST', url: '/%61pi/auth/login', payload: { username: 'x', password: 'y' } });
    assert.equal(plain.statusCode, 403);
    assert.equal(enc.statusCode, 403, 'encoded prefix must not skip the x-kp-client check');
    assert.equal(JSON.parse(enc.body).error?.code ?? JSON.parse(enc.body).code, JSON.parse(plain.body).error?.code ?? JSON.parse(plain.body).code);
  });

  it('sends cache-control: no-store and authenticates encoded API paths', async () => {
    const enc = await t.app.inject({ method: 'GET', url: '/%61%70i/auth/meta' });
    assert.equal(enc.headers['cache-control'], 'no-store');
    const protectedEnc = await t.app.inject({ method: 'GET', url: '/%61pi/accounts' });
    assert.equal(protectedEnc.statusCode, 401);
    const hdr = await t.app.inject({ method: 'GET', url: '/%61pi/health' });
    assert.equal(hdr.statusCode, 200);
  });

  it('bypass variants (mixed encoding, double encoding, case, slashes, ;) never log in without the CSRF header', async () => {
    for (const url of ['/api/%61uth/login', '/%61%70%69/auth/login', '/%2561pi/auth/login', '/API/auth/login', '//api/auth/login', '/api/auth/login;x', '/api/auth/%6Cogin', '/api/./auth/login', '/api/auth/login/']) {
      const r = await t.app.inject({ method: 'POST', url, payload: { username: 'x', password: 'y' } });
      assert.ok(r.statusCode !== 200 && r.statusCode !== 401, `${url} -> ${r.statusCode} (reached the login handler)`);
      assert.ok(!String(r.headers['set-cookie'] ?? '').includes('kp_'), `${url} set a session cookie`);
    }
  });

  it('normalizeRequestUrl only decodes unreserved characters', async () => {
    const { normalizeRequestUrl } = await import('../src/app.ts');
    assert.equal(normalizeRequestUrl('/%61pi/auth/login?a=%61'), '/api/auth/login?a=%61');
    assert.equal(normalizeRequestUrl('/api/files%2Fx%2e%2e'), '/api/files%2Fx..');
    assert.equal(normalizeRequestUrl('/api/a%2fb'), '/api/a%2Fb');
    assert.equal(normalizeRequestUrl('/api/ok'), '/api/ok');
  });
});

describe('A5 proxy trust', () => {
  const cfg = (env: Record<string, string>) => {
    const out = execFileSync(process.execPath, ['-e', 'import("./src/config.ts").then(m=>console.log(JSON.stringify({s:m.config.socket,p:m.config.trustProxyPeers,t:m.config.trustProxy})))'], {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: { ...process.env, KP_DATA_DIR: process.env.KP_DATA_DIR!, KP_SOCKET: '', KP_TRUST_PROXY: '', ...env },
      encoding: 'utf8',
    });
    return JSON.parse(out.trim().split('\n').pop()!);
  };

  it('trusts X-Forwarded-For on the unix socket only; TCP trusts loopback peers at most', () => {
    assert.deepEqual(cfg({ KP_SOCKET: '/run/krevia/panel.sock' }), { s: '/run/krevia/panel.sock', p: true, t: true });
    assert.deepEqual(cfg({ KP_TRUST_PROXY: '1' }).p, ['127.0.0.1', '::1']);
    assert.equal(cfg({}).p, false);
  });

  it('a non-loopback TCP peer cannot spoof X-Forwarded-For under the legacy TCP setting', async () => {
    const f = Fastify({ trustProxy: ['127.0.0.1', '::1'] });
    f.get('/ip', async (req) => req.ip);
    const spoof = await f.inject({ method: 'GET', url: '/ip', remoteAddress: '10.9.8.7', headers: { 'x-forwarded-for': '203.0.113.5' } });
    assert.equal(spoof.body, '10.9.8.7');
    const viaProxy = await f.inject({ method: 'GET', url: '/ip', remoteAddress: '127.0.0.1', headers: { 'x-forwarded-for': '203.0.113.5' } });
    assert.equal(viaProxy.body, '203.0.113.5');
  });
});

describe('B5 account-creation rollback', () => {
  const base = (username: string, domain: string) => ({ username, domain, ownerId: t.ids.customer, resellerId: null, packageId: null, password: 'Sandi#Kuat2026' });

  async function withExecSpy<T>(fail: (cmd: string) => boolean, fn: () => Promise<T>) {
    const calls: string[] = [];
    const orig = sysm.sys.exec;
    (sysm.sys as any).exec = async (cmd: string, args: string[] = [], opts: any = {}) => {
      calls.push([cmd, ...args].join(' '));
      if (fail(cmd)) throw new Error(`boom ${cmd}`);
      return orig.call(sysm.sys, cmd, args, opts);
    };
    try {
      return { calls, result: await fn().then((v) => ({ v }), (e) => ({ e })) };
    } finally {
      (sysm.sys as any).exec = orig;
    }
  }

  it('never runs userdel when useradd itself failed (pre-existing / foreign user)', async () => {
    const { calls, result } = await withExecSpy((c) => c === 'useradd', () => prov.createAccount(base('preexist1', 'preexist1.id')));
    assert.ok('e' in result);
    assert.ok(calls.some((c) => c.startsWith('useradd')));
    assert.ok(!calls.some((c) => c.startsWith('userdel')), 'userdel must not run for a user this call did not create');
  });

  it('removes only the user it created when a later step fails', async () => {
    const { calls, result } = await withExecSpy((c) => c === 'chpasswd', () => prov.createAccount(base('createdby1', 'createdby1.id')));
    assert.ok('e' in result);
    assert.ok(calls.some((c) => c.startsWith('userdel -r createdby1')));
  });

  it('refuses reserved system names before touching the OS', async () => {
    const { calls, result } = await withExecSpy(() => false, () => prov.createAccount(base('postgres', 'postgres-x.id')));
    assert.ok('e' in result && (result as any).e?.status === 409);
    assert.ok(!calls.some((c) => c.startsWith('useradd') || c.startsWith('userdel')));
  });

  it('refuses a name that already exists as an OS user (getent)', async () => {
    const orig = sysm.sys.exec;
    const isLinux = Object.getOwnPropertyDescriptor(sysm.sys, 'isLinux')!;
    Object.defineProperty(sysm.sys, 'isLinux', { get: () => true, configurable: true });
    const calls: string[] = [];
    (sysm.sys as any).exec = async (cmd: string, args: string[] = []) => {
      calls.push([cmd, ...args].join(' '));
      if (cmd === 'getent' && args[0] === 'passwd' && args[1] === 'svcuser9') return { code: 0, stdout: 'svcuser9:x:998:998::/var/lib/svc:/usr/sbin/nologin\n', stderr: '', simulated: false };
      return { code: 2, stdout: '', stderr: '', simulated: false };
    };
    try {
      await assert.rejects(() => prov.createAccount(base('svcuser9', 'svcuser9.id')), (e: any) => e.status === 409);
      assert.ok(!calls.some((c) => c.startsWith('useradd') || c.startsWith('userdel')));
    } finally {
      (sysm.sys as any).exec = orig;
      Object.defineProperty(sysm.sys, 'isLinux', isLinux);
    }
  });
});

describe('B7 no-shell group for sshd', () => {
  it('puts accounts without shell access into kp-noshell and toggles the group with the shell', async () => {
    const calls: string[] = [];
    const orig = sysm.sys.exec;
    (sysm.sys as any).exec = async (cmd: string, args: string[] = [], opts: any = {}) => {
      calls.push([cmd, ...args].join(' '));
      return orig.call(sysm.sys, cmd, args, opts);
    };
    try {
      const { account } = await prov.createAccount({ username: 'noshelly', domain: 'noshelly.id', ownerId: t.ids.customer, resellerId: null, packageId: null, password: 'Sandi#Kuat2026', shellAccess: false });
      assert.ok(calls.includes('usermod --append --groups kp-noshell noshelly'));
      calls.length = 0;
      await prov.setShellAccess(account, true);
      assert.ok(calls.includes('gpasswd --delete noshelly kp-noshell'));
      calls.length = 0;
      await prov.setShellAccess(prov.getAccount(account.id)!, false);
      assert.ok(calls.includes('usermod --append --groups kp-noshell noshelly'));
      calls.length = 0;
      await prov.createAccount({ username: 'withshell', domain: 'withshell.id', ownerId: t.ids.customer, resellerId: null, packageId: null, password: 'Sandi#Kuat2026', shellAccess: true });
      assert.ok(!calls.some((c) => c.includes('--append --groups kp-noshell withshell')));
    } finally {
      (sysm.sys as any).exec = orig;
    }
  });
});

describe('B12 suspended page', () => {
  it('cannot inject nginx directives, variables or HTML through the company name or domain', () => {
    const evil = `Evil'; } $host \\ "x" <script>alert(1)</script>\n}\nserver { listen 1; ${'$'}{request_uri}`;
    const out = ws.nginxHtmlText(evil);
    assert.ok(!/[$\\\n\r']/.test(out), out);
    assert.ok(!out.includes('<script'));
    assert.ok(out.includes('&lt;script&gt;'));

    settings.patchSetting('branding', { company_name: evil });
    const lines = ws.suspendedBody({ domain: { name: 'a.id' } } as any);
    const text = lines.join('\n');
    const m = /return 503 '([\s\S]*)';\n\}$/.exec(text);
    assert.ok(m, 'single quoted return body');
    assert.ok(!/['$\\]/.test(m![1]), 'no quote, dollar or backslash inside the body');
    assert.equal(text.split('\n').length, 4, 'the body stays on one line');
  });
});

describe('tenant vhost hardening', () => {
  it('nginx never follows a tenant symlink to a file owned by someone else', async () => {
    const db = await import('../src/core/db.ts');
    const d = db.get<any>("SELECT id FROM domains WHERE type = 'primary' ORDER BY id LIMIT 1")!;
    await ws.rebuildSite(d.id);
    const sysm2 = (await import('../src/core/system.ts')).sys;
    const files = await sysm2.readDir('/etc/nginx/sites-enabled').catch(() => [] as string[]);
    const site = files.find((f: string) => f.startsWith('kp-'));
    assert.ok(site, 'a site config was written');
    const text = (await sysm2.readFile(`/etc/nginx/sites-enabled/${site}`)) ?? '';
    assert.match(text, /disable_symlinks if_not_owner from=\$document_root;/);
  });
});

describe('domain policy enforced in core', () => {
  const base = (username: string, domain: string, extra: object = {}) => ({ username, domain, ownerId: t.ids.customer, resellerId: null, packageId: null, password: 'Sandi#Kuat2026', ...extra });

  it('createAccount rejects blocked domains unless skipPolicy is passed', async () => {
    await assert.rejects(() => prov.createAccount(base('polblock1', 'bca.co.id')), (e: any) => e.status === 403 && e.code === 'domain_blocked');
    const { account } = await prov.createAccount(base('polblock2', 'bca.co.id', { skipPolicy: true }));
    assert.equal(account.primary_domain, 'bca.co.id');
  });

  it('createDomain rejects blocked names and names under another tenant domain', async () => {
    const acc = prov.getAccount(t.ids.account)!;
    await assert.rejects(() => prov.createDomain(acc, { type: 'addon', name: 'paypal.com' }), (e: any) => e.code === 'domain_blocked');
    const betaDomain = prov.getAccount(t.ids.accountBeta)!.primary_domain;
    await assert.rejects(() => prov.createDomain(acc, { type: 'addon', name: `www2.${betaDomain}` }), (e: any) => e.code === 'domain_foreign_parent');
    const ok = await prov.createDomain(acc, { type: 'addon', name: 'policy-ok.id' });
    assert.equal(ok.domain.name, 'policy-ok.id');
  });
});

describe('rspamd actions', () => {
  it('does not write a rewrite_subject score above reject (rspamadm configtest order check)', async () => {
    const { renderActions } = await import('../src/modules/mailops/rspamd.ts');
    const text = renderActions();
    assert.ok(!/rewrite_subject = 1000/.test(text));
    assert.ok(/^rewrite_subject = null;$/m.test(text));
  });
});

describe('B11 run-as-account helper', () => {
  it('rejects bad names and commands, and does nothing in sim mode', async () => {
    const { sys } = sysm;
    await assert.rejects(() => sys.execAs('root; rm', 'rm', ['-rf', '/x']), /Invalid account name/);
    await assert.rejects(() => sys.execAs('../x', 'rm', []), /Invalid account name/);
    await assert.rejects(() => sys.execAs('alice', 'bash' as any, ['-c', 'id']), /does not allow/);
    assert.equal(await sys.execAs('alice', 'rm', ['-rf', '--', '/home/alice/x']), false);
  });
});
