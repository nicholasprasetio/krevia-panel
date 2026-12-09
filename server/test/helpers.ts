/**
 * Shared test harness. Every test file runs in its own process (node --test), so each file
 * gets a fresh temporary data directory, database and sandbox.
 *
 *   import { setupTest } from './helpers.ts';
 *   const t = await setupTest();                 // app + demo users/packages/accounts (no module seeds)
 *   const res = await t.as('customer').get(`/api/accounts/${t.ids.account}/email/accounts`);
 *   assert.equal(res.status, 200);
 *   await t.close();
 *
 * Sessions: 'superAdmin' (superadmin), 'admin' (reseller "reseller" — manages kreviabeta/kreviadelta),
 * 'admin2' (reseller "rina" — manages kreviaepsilon), 'customer' (demo — owns kreviademo + kreviagamma),
 * 'customer2' (sari — owns kreviabeta). Use t.login(username, password) for others.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dataDir = mkdtempSync(join(tmpdir(), 'kp-test-'));
process.env.KP_DATA_DIR = dataDir;
process.env.KP_MODE = 'sim';
process.env.KP_DEMO = '0';
process.env.KP_LOG_LEVEL = 'silent';

export type SessionName = 'superAdmin' | 'admin' | 'admin2' | 'customer' | 'customer2';

export interface ApiResponse<T = any> {
  status: number;
  body: T;
  headers: Record<string, string | string[] | undefined>;
  raw: string;
}

export interface Client {
  cookie: string;
  get<T = any>(url: string, headers?: Record<string, string>): Promise<ApiResponse<T>>;
  post<T = any>(url: string, body?: unknown, headers?: Record<string, string>): Promise<ApiResponse<T>>;
  put<T = any>(url: string, body?: unknown, headers?: Record<string, string>): Promise<ApiResponse<T>>;
  patch<T = any>(url: string, body?: unknown, headers?: Record<string, string>): Promise<ApiResponse<T>>;
  delete<T = any>(url: string, body?: unknown, headers?: Record<string, string>): Promise<ApiResponse<T>>;
}

/**
 * @param opts.only    load only these modules (+ auth, platform). Use it while developing a module so
 *                     unfinished modules of other people cannot break your tests.
 * @param opts.moduleSeeds run every loaded module's seed() too (default false).
 */
export async function setupTest(opts: { moduleSeeds?: boolean; only?: string[] } = {}) {
  if (opts.only?.length) process.env.KP_ONLY_MODULES = opts.only.join(',');
  const { buildApp } = await import('../src/app.ts');
  const app = await buildApp({ logger: false });
  await app.ready();
  const { seedDemo } = await import('../src/core/seed.ts');
  const seed = await seedDemo({ moduleSeeds: opts.moduleSeeds ?? false, quiet: true });
  const { startJobWorker, stopJobWorker, waitForJob } = await import('../src/core/jobs.ts');
  const { DEMO_CREDENTIALS, DEMO_CUSTOMER_PASSWORD } = await import('../src/core/demo.ts');
  startJobWorker();

  async function request<T>(method: string, url: string, cookie: string, body?: unknown, headers: Record<string, string> = {}): Promise<ApiResponse<T>> {
    const res = await app.inject({
      method: method as any,
      url,
      headers: {
        'x-kp-client': 'test',
        ...(cookie ? { cookie } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      payload: body === undefined ? undefined : JSON.stringify(body),
    });
    let parsed: any = res.body;
    try {
      parsed = res.body ? JSON.parse(res.body) : null;
    } catch {
      /* not JSON */
    }
    return { status: res.statusCode, body: parsed, headers: res.headers as any, raw: res.body };
  }

  function client(cookie: string): Client {
    return {
      cookie,
      get: (url, h) => request('GET', url, cookie, undefined, h),
      post: (url, b, h) => request('POST', url, cookie, b ?? {}, h),
      put: (url, b, h) => request('PUT', url, cookie, b ?? {}, h),
      patch: (url, b, h) => request('PATCH', url, cookie, b ?? {}, h),
      delete: (url, b, h) => request('DELETE', url, cookie, b, h),
    };
  }

  async function login(username: string, password: string): Promise<Client> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-kp-client': 'test', 'content-type': 'application/json' },
      payload: JSON.stringify({ username, password }),
    });
    if (res.statusCode !== 200) throw new Error(`login ${username} failed: ${res.statusCode} ${res.body}`);
    const sid = res.cookies.find((c) => c.name === 'kp_sid');
    if (!sid) throw new Error('no session cookie');
    return client(`kp_sid=${sid.value}`);
  }

  const pw = (role: string) => DEMO_CREDENTIALS.find((c) => c.role === role)!.password;
  const sessions: Record<SessionName, Client> = {
    superAdmin: await login('superadmin', pw('super_admin')),
    admin: await login('reseller', pw('admin')),
    admin2: await login('rina', pw('admin')),
    customer: await login('demo', pw('customer')),
    customer2: await login('sari', DEMO_CUSTOMER_PASSWORD),
  };
  const anonymous = client('');

  const byUser = (u: string) => seed.accounts.find((a) => a.username === u)!.id;
  const ids = {
    superAdmin: seed.superAdmin.id,
    admin: seed.admins[0].id,
    admin2: seed.admins[1].id,
    customer: seed.customers[0].id,
    customer2: seed.customers[1].id,
    /** kreviademo — owned by `demo`, no reseller, package Bisnis */
    account: byUser('kreviademo'),
    /** kreviagamma — also owned by `demo`, package Starter */
    accountGamma: byUser('kreviagamma'),
    /** kreviabeta — owned by `sari`, managed by reseller `reseller` */
    accountBeta: byUser('kreviabeta'),
    /** kreviadelta — owned by `dewi`, managed by reseller `reseller` */
    accountDelta: byUser('kreviadelta'),
    /** kreviaepsilon — owned by `agus`, managed by `rina`, SUSPENDED */
    accountEpsilon: byUser('kreviaepsilon'),
    /** kreviazeta — owned by `toko`, no reseller, package Pro */
    accountZeta: byUser('kreviazeta'),
  };

  return {
    app,
    seed,
    ids,
    dataDir,
    login,
    anonymous,
    as: (name: SessionName) => sessions[name],
    waitForJob,
    async close() {
      stopJobWorker();
      await app.close();
      const { db } = await import('../src/core/db.ts');
      try {
        db.close();
      } catch {
        /* already closed */
      }
      try {
        rmSync(dataDir, { recursive: true, force: true });
      } catch {
        /* windows may keep handles briefly */
      }
    },
  };
}

export type TestContext = Awaited<ReturnType<typeof setupTest>>;
