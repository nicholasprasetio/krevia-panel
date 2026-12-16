# Krevia Panel — Module Guide (the contract every module follows)

Krevia Panel is a monorepo: `server/` (Fastify 5 + `node:sqlite`, TypeScript run natively by Node 26)
and `web/` (React 19 + Vite 8 + Tailwind 4). Features live in **modules** that are discovered
automatically on both sides — nobody edits a central registry.

```
server/src/core/        shared libraries (READ-ONLY for module authors, see "Ownership")
server/src/modules/<key>/index.ts   server module (+ schema.sql, other files)
server/test/<key>.test.ts           module tests (node:test, see server/test/helpers.ts)
web/src/modules/<key>/index.tsx     web module manifest (+ pages/, components/)
docs/api/<key>.md                   module API + Linux requirements (written by the module author)
```

## 1. Golden rules

1. **Ownership.** A module owns only `server/src/modules/<key>/`, `server/test/<key>.test.ts`,
   `web/src/modules/<key>/` and `docs/api/<key>.md`. Never edit another module's files.
   Core files (`server/src/core/*`, `server/src/app.ts`, `server/src/main.ts`, `web/src/{app,components,lib,layouts}`)
   are owned by core. Only if a core bug blocks you: make the smallest possible fix and report it.
2. **No new npm dependencies.** Everything needed is installed. If you truly need one, report it instead.
3. **TypeScript style:** erasable syntax only (no `enum`, `namespace`, constructor parameter properties),
   relative imports with the `.ts`/`.tsx` extension on the server, `import type` for type-only imports
   (`verbatimModuleSyntax`). `npx tsc --noEmit -p .` must pass in `server/` and `web/`.
4. **Bilingual, friendly copy.** Every user-facing message is a `Msg` = `{ id: 'Bahasa Indonesia', en: 'English' }`.
   Indonesian is the default; write natural, non-technical Indonesian ("Akun email berhasil dibuat."),
   explain consequences ("Semua email di kotak surat ini akan ikut terhapus."), never raw stack traces.
5. **Works in both modes.** Write the code once against the `sys` gateway (`server/src/core/system.ts`):
   - `sim` (default, Windows/dev/demo): server paths are mapped into `data/sandbox/…`, commands are only
     recorded in `system_commands` (pass `simulate: () => ({ stdout })` when you parse output).
     **Every feature must be fully usable in sim mode** — state lives in the panel DB, files in the sandbox.
     Where a live daemon is required to answer (e.g. SQL queries, mail queue) return realistic simulated data.
   - `linux` (`KP_MODE=linux`, Ubuntu 26.04, panel runs as root): really configure the service.
     Validate generated configs before reloading (e.g. `nginx -t`, `named-checkzone`, `postfix check`,
     `doveconf -n`) and roll back the file on failure. Reload, don't restart, when possible.
6. **Security is not optional.**
   - Authorize every route (section 3). Customers must never reach another customer's data: a foreign
     `accountId` must answer **404**.
   - Validate every input with zod via `parse(schema, req.body, req)`; use `core/validators.ts`
     (`zDomain`, `zEmailLocal`, `zSystemUsername`, `zPassword`, `zRelPath`, `zCron`, `zIpOrCidr`, …).
   - Never build shell strings. `sys.exec(cmd, argsArray)` uses `execFile`. Never pass user input as an
     option (prefix `--` where supported, reject values starting with `-`).
   - Paths from users are **relative to the account home**; resolve with `path.posix`, reject `..`, NUL,
     absolute paths, and refuse to follow symlinks that leave the home (`lstat`). In linux mode write files
     with `owner: account.username` (or run as the account uid/gid) — never create root-owned files in a home.
   - Commands that carry secrets: `sensitive: true`. Never store plain passwords (hash, or keep only in the
     service's own format, e.g. Dovecot `{BLF-CRYPT}`/`{SHA512-CRYPT}`). Mask secrets in API responses.
   - Audit every mutation: `audit(req, '<module>.<action>', { accountId, target, details })`.
7. **Package limits & features.** Enforce limits with `assertLimit(account, 'max_databases', currentCount)`.
   Register your feature keys so packages can disable them; gate routes with
   `loadAccount(req, id, { feature: 'databases' })`.

## 2. Server module skeleton

```ts
// server/src/modules/databases/index.ts
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { loadAccount, requirePerm, requireRole, requireUser, accountScope } from '../../core/auth.ts';
import { all, get, insert, run, update, paginate } from '../../core/db.ts';
import { assertLimit, registerUsageProvider } from '../../core/features.ts';
import { httpError, listQuery, parse } from '../../core/http.ts';
import { defineModule, readSchema } from '../../core/modules.ts';
import { registerSearchProvider } from '../../core/search.ts';
import { registerSettingDefaults, getSetting } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';

registerUsageProvider('databases', (a) => Number(get('SELECT COUNT(*) c FROM db_databases WHERE account_id = ?', a.id)?.c ?? 0));

export default defineModule({
  name: 'databases',
  order: 300,                                  // core < 100, features 100-900
  schema: readSchema(import.meta.url),         // ./schema.sql — CREATE TABLE IF NOT EXISTS … (idempotent!)
  features: [{ key: 'databases', group: 'databases', label: { id: 'Database MySQL', en: 'MySQL databases' } }],
  permissions: [{ key: 'databases.manage', group: 'databases', label: { id: 'Kelola database pelanggan', en: 'Manage customer databases' }, default: true }],
  async init() { /* after schemas, before routes */ },
  async routes(app) {
    app.get('/accounts/:accountId/databases', async (req) => {
      const account = loadAccount(req, (req.params as any).accountId, { feature: 'databases' });
      return { items: all('SELECT * FROM db_databases WHERE account_id = ? ORDER BY name', account.id) };
    });
    app.post('/accounts/:accountId/databases', async (req, reply) => {
      const account = loadAccount(req, (req.params as any).accountId, { feature: 'databases', write: true });
      const body = parse(z.object({ name: z.string().regex(/^[a-z0-9_]{1,32}$/) }), req.body, req);
      assertLimit(account, 'max_databases', count);
      // … sys.exec('mysql', [...], { accountId: account.id, sensitive: true }) …
      audit(req, 'databases.create', { accountId: account.id, target: fullName });
      reply.code(201);
      return row;
    });
  },
  hooks: {
    'account.deleting': async ({ account }) => { /* drop everything this module created */ },
    'account.suspended': async ({ account }) => { /* optional */ },
  },
  jobs: { 'databases.import': async (ctx) => { ctx.progress(50, 'Mengimpor…'); ctx.log('…'); return { ok: true }; } },
  timers: [{ name: 'size-scan', everyMs: 30 * 60_000, run: async () => {} }],
  async seed(ctx) { /* realistic demo rows for ctx.accounts (kreviademo = ctx.accounts[0]) */ },
});
```

### Core API cheat-sheet (read the source for details)

| File | Use |
|---|---|
| `core/auth.ts` | `requireUser(req)`, `requireRole(req, 'super_admin')`, `requirePerm(req, 'perm')`, `isStaff`, `hasPerm`, `loadAccount(req, id, { feature, write })` (404 if not visible, 423 if suspended+write, read-only token check), `accountScope(user, 'a')` → `{ where, params }`, `canAccessAccount`, `loadManagedUser`, `hashPassword/verifyPassword`, `publicUser` |
| `core/db.ts` | `all/get/run/scalar`, `insert(table, obj)` → id, `update(table, id, obj)`, `paginate(sql, params, { page, perPage, orderBy })`, `tx(fn)`, `json(text, fallback)`; objects/arrays are JSON-encoded, booleans → 0/1 automatically |
| `core/http.ts` | `httpError.{badRequest,unauthorized,forbidden,notFound,conflict,limit,suspended,featureDisabled,tooMany,server}(msg?)`, `parse(zod, data, req)` (400 with per-field messages), `listQuery(req)` → `{ page, perPage, search, sort, order, status }`, `likeTerm`, `sortColumn` |
| `core/system.ts` | `sys.exec`, `sys.runLocal` (git/ssh-keygen for real even in sim), `sys.readFile/writeFile({ mode, owner })/appendFile/mkdir/remove/rename/copyFile/exists/stat/readDir/chown/chmod`, `sys.path(serverPath)` → machine path, `sys.homeOf(user)`, `sys.service(name, action)`, `sys.which`, `allowCommands([...])` |
| `core/provision.ts` | `getAccount`, `getDomain`, `createAccount`, `suspendAccount`, `unsuspendAccount`, `terminateAccount`, `changePackage`, `setSystemPassword`, `setShellAccess`, `applyResourceLimits`, `createDomain/updateDomain/deleteDomain`, `countDomains` |
| `core/webserver.ts` | `registerVhostContributor(name, ctx => ({ server, locations, rootLocation, disablePhp, httpOnly, top }), order)`, `registerPoolContributor(name, (account, php) => ['php_admin_value[x] = y'])`, `registerSslProvider(domain => ({ cert, key }))`, `rebuildSite(domainId)`, `rebuildAccount(accountId)`, `rebuildPools(account)`, `accessLogPath/errorLogPath(domain)`, `docrootOf(account, domain)`, `phpSocketPath`. HTTPS security headers are part of `renderSite` (`core/security-headers.ts`), not a contributor. |
| `core/dns.ts` | zones/records CRUD, `upsertManagedRecord(zone, managedBy, record)`, `removeManagedRecords`, `zoneForHost`, `applyZone` |
| `core/features.ts` | `assertLimit`, `accountLimits(account)`, `accountHasFeature`, `registerUsageProvider(key, fn)`, `accountUsage(account)`, `packageOf` |
| `core/search.ts` | `registerSearchProvider(name, (user, q) => SearchItem[])` (respect `accountScope`!) |
| `core/settings.ts` | `registerSettingDefaults(key, obj)`, `getSetting(key)`, `patchSetting(key, patch)`; core keys: `branding`, `server` (hostname, ip_address, ns1, ns2, php_versions, default_php, timezone…), `security`, `mail` |
| `core/jobs.ts` | `enqueue(type, payload, { title, accountId, userId })` → job id; UI polls `GET /api/jobs/:id`; `waitForJob(id)` |
| `core/notify.ts` | `notify(userId, { title, body, level, link })`, `notifyStaff(...)`, `sendMail({ to, subject, text, html })`, `mailLayout`, `escapeHtml` |
| `core/audit.ts` | `audit(req, action, { accountId, target, details })`, `auditSystem(...)` |
| `core/events.ts` | events: `account.created/updated/suspended/unsuspended/deleting/deleted/package_changed/password_changed`, `domain.created/updated/deleting/deleted`, `user.created/deleting` — subscribe through `hooks` |
| `core/util.ts` | `randomToken`, `randomPassword`, `sha256`, `safeEqual`, `sqlDate`, `addDays`, `slugify`, `formatBytes`, `seededRandom` |

## 3. API conventions

- All routes are mounted under `/api`. JSON in, JSON out. Errors: `{ error: { code, message, fields? } }`
  (handled by `errorHandler`; `message` is already localised from the `Accept-Language`/user locale).
- **Hosting area (cPanel-like, customer + staff in scope):** `/api/accounts/:accountId/<feature>/…`.
  Always start with `loadAccount(req, accountId, { feature, write })` — `write: true` on every mutation.
- **Admin area (WHM-like):** `/api/admin/<feature>/…`.
  Server-wide configuration → `requireRole(req, 'super_admin')`.
  Reseller-capable actions → `requirePerm(req, '<perm>')` **and** scope rows with `accountScope(user, 'a')`
  (super admin sees all, admin sees `reseller_id = admin.id`).
- **Personal area:** `/api/me/…` (any logged-in user).
- Lists: `{ items, total, page, perPage, pages }` (use `paginate` + `listQuery`) or `{ items }` for short lists.
  Create → `201` + the object. Update → the object. Delete → `{ ok: true }`.
- Long-running work (installs, backups, scans, apt) → `enqueue()` and return `{ job: { id, … } }` (HTTP 202).
- Booleans in responses are real booleans (convert 0/1). Dates are `YYYY-MM-DD HH:MM:SS` UTC strings.
- Secrets (passwords, private keys, tokens) are never returned after creation, except a one-time reveal.

### Shared endpoints that already exist
- `/api/auth/*` (meta, setup, login, 2fa, logout, me, impersonate, impersonate/stop, forgot, reset)
- `GET /api/jobs/:id`, `GET /api/jobs?accountId=`, `GET /api/search?q=`, `GET /api/meta/features`

### Contract for `GET /api/accounts/:accountId` (owned by the `accounts` module; the hosting home uses it)
```jsonc
{
  "id": 1, "username": "kreviademo", "primary_domain": "krevia-demo.id", "status": "active", "suspend_reason": null,
  "owner": { "id": 4, "username": "demo", "name": "Andi Pratama", "email": "…" },
  "reseller": null, "package": { "id": 2, "name": "Bisnis" },
  "php_version": "8.4", "ip_address": "203.0.113.20", "home_dir": "/home/kreviademo", "shell_access": true,
  "created_at": "…", "next_due_date": "2026-12-20",
  "limits": { "disk_mb": 10240, "bandwidth_mb": 102400, "max_email_accounts": 50, "…": 0 },   // 0 = unlimited
  "usage": { "disk_mb": 1234, "inodes": 5678, "bandwidth_mb": 4567, "domains": 1, "subdomains": 2, "aliases": 0,
             "email_accounts": 3, "databases": 2, "ftp_accounts": 1, "cron_jobs": 0, "apps": 0, "…": 0 },  // accountUsage()
  "features": ["email", "databases", "…"],          // enabled feature keys
  "server": { "hostname": "server1.krevia.id", "ns1": "ns1.krevia.id", "ns2": "ns2.krevia.id" }
}
```

## 4. Tests (`server/test/<key>.test.ts`)

```ts
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { setupTest, type TestContext } from './helpers.ts';
let t: TestContext;
before(async () => { t = await setupTest(); });
after(async () => { await t.close(); });
describe('databases', () => {
  it('customer creates a database', async () => {
    const res = await t.as('customer').post(`/api/accounts/${t.ids.account}/databases`, { name: 'shop' });
    assert.equal(res.status, 201);
  });
  it('customer cannot touch a foreign account', async () => {
    assert.equal((await t.as('customer').get(`/api/accounts/${t.ids.accountBeta}/databases`)).status, 404);
  });
});
```
Sessions: `superAdmin`, `admin` (reseller of kreviabeta + kreviadelta), `admin2` (reseller of the suspended
kreviaepsilon), `customer` (owns kreviademo + kreviagamma), `customer2` (owns kreviabeta). Run one file with
`node --test test/<key>.test.ts` from `server/`. Cover: happy path, validation errors, limits,
authorization (foreign account → 404, reseller scope, customer on admin route → 403), suspended account
write → 423, and (sim) that the expected commands/config files were produced (`system_commands` table,
`sys.readFile`).

## 5. `docs/api/<key>.md` (write it — the web UI and the Linux installer are built from it)
1. Summary of the module and its feature keys / permissions / settings.
2. Endpoint table: method, path, who may call it, request body, response (short JSON examples).
3. **Linux requirements**: apt packages, services, config files/directories written (exact paths),
   commands run, one-time setup the installer must do (e.g. `postconf -e …`, include lines), firewall ports.
4. Sim-mode behaviour (what is simulated).

## 6. Web modules (`web/src/modules/<key>/index.tsx`)

The web foundation (`web/src/lib/modules.ts`) discovers manifests with `import.meta.glob`.
See `docs/WEB_GUIDE.md` (written with the web foundation) for components, hooks and the manifest format.
