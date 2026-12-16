# Krevia Panel — core API digest (signatures only)

Generated from `server/src/core/*.ts` for module authors. **This file plus `docs/MODULE_GUIDE.md` is enough to write a
module — do not read the core sources in full.** If a detail is unclear, `grep -n` the one function you need
(e.g. `grep -n -A25 "export async function createDomain" server/src/core/provision.ts`). Import with `.ts` extensions,
e.g. `import { all, get, insert } from '../../core/db.ts';`. Paths given to `sys.*` are always *server* paths
(`/home/<user>/…`, `/etc/…`); in sim mode they are transparently sandboxed under `data/sandbox`.

Conventions recap: flags in rows are 0/1 integers; JSON text columns are parsed with `json()`/`jsonCols()`; timestamps are
UTC `YYYY-MM-DD HH:MM:SS` (`sqlDate()`); user-facing messages are `Msg = { id: '…Bahasa Indonesia…', en: '…' }`.

### core/audit.ts

```ts
export interface AuditOptions {
  accountId?: number | null;
  target?: string | null;
  details?: Record<string, unknown>;
}
export function audit(req: FastifyRequest | null, action: string, opts: AuditOptions = {})
/** Audit entry written by background code (jobs, timers). */
export function auditSystem(action: string, opts: AuditOptions = {})
```

### core/auth.ts

```ts
export interface SessionRow {
  id: string;
  user_id: number;
  impersonator_id: number | null;
  mfa_pending: number;
  ip: string | null;
  user_agent: string | null;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
}
export interface ApiTokenRow {
  id: number;
  user_id: number;
  name: string;
  token_hash: string;
  token_prefix: string;
  account_id: number | null;
  read_only: number;
  ip_allowlist: string;
  last_used_at: string | null;
  expires_at: string | null;
  created_at: string;
}
export const SESSION_COOKIE = 'kp_sid';
export const ORIGINAL_SESSION_COOKIE = 'kp_sid_orig';
export async function hashPassword(password: string): Promise<string>
export async function verifyPassword(password: string, stored: string): Promise<boolean>
export function base32Encode(buf: Buffer): string
export function base32Decode(input: string): Buffer
export function totpGenerateSecret(): string
export function totpCode(secret: string, at = Date.now()): string
export function totpVerify(secret: string, code: string, window = 1): boolean
export function totpMatchStep(secret: string, code: string, window = 1): number | null  // matched time step
export function totpConsume(userId: number, secret: string, code: string): boolean       // accepts each step once per user (replay-safe)
export function throttleState(key: string, windowMinutes: number): ThrottleState        // atomic failure throttle (auth_throttle table)
export function throttleFail(key: string, max: number, lockMinutes: number, windowMinutes?: number): ThrottleState
export function throttleClear(...keys: string[]): void
export function revokeCredentials(userId: number, opts?: { keepSessionId?: string; tokens?: boolean }): { sessions: number; tokens: number } // call after any password / 2FA change
export function configuredPanelUrl(): string | null  // settings panel.panel_url, else server hostname; never Origin/Host
export function panelBaseUrl(req?: FastifyRequest): string // for emailed links; linux mode without config throws 409 panel_url_not_configured
export function owesTwoFactor(user: { role; totp_enabled }): boolean // require_2fa_staff / require_2fa_customers policy not yet met
export function twoFactorRequiredError(): HttpError // 403 two_factor_required
// loadAccount(req, id, { feature?, write?, perm? }): resellers (role admin) also need the permission mapped to the route group/feature
// (map in docs/api/auth.md); writes on suspended accounts are 423 for everyone except super_admin.
export function totpUri(secret: string, label: string, issuer: string): string
export function toSessionUser(u: UserRow): SessionUser
export function createSession( userId: number, req: FastifyRequest, opts: { impersonatorId?: number | null; mfaPending?: boolean } = {}, ): string
export function destroySessionByToken(token: string | undefined)
export function setSessionCookie(reply: FastifyReply, token: string, name = SESSION_COOKIE)
export function clearSessionCookie(reply: FastifyReply, name = SESSION_COOKIE)
/** onRequest hook: resolves req.user from the session cookie or an API token ("Authorization: Bearer kp_..."). Never throws; guards decide. */
export async function authenticate(req: FastifyRequest)
export function requireUser(req: FastifyRequest): SessionUser
export function requireRole(req: FastifyRequest, ...roles: Role[]): SessionUser
export function isStaff(user: SessionUser | undefined): boolean
export function hasPerm(user: SessionUser, perm: string): boolean
/** Super admin always passes; admins need the reseller privilege; customers never. */
export function requirePerm(req: FastifyRequest, perm: string): SessionUser
/** Can `actor` manage panel user `target`? */
export function canManageUser(actor: SessionUser, target: Pick<UserRow, 'id' | 'role' | 'parent_id'>): boolean
/** SQL filter restricting accounts (alias `a`) to what the user may see. */
export function accountScope(user: SessionUser, alias = 'a'): { where: string; params: Param[] }   // e.g. `SELECT … FROM accounts a WHERE ${s.where}`
export function canAccessAccount(user: SessionUser, account: Pick<AccountRow, 'owner_id' | 'reseller_id'>): boolean
/** Load a hosting account the current user may access. - feature: package feature key that must be enabled (customers only; staff bypass) - write: true for mutations — suspended accounts are read-only for customers */
export function loadAccount(req: FastifyRequest, accountId: number | string, opts: { feature?: string; write?: boolean } = {}): AccountRow
/** Load a panel user that the current user may manage. */
export function loadManagedUser(req: FastifyRequest, userId: number | string): UserRow
/** Public shape of a user (never leaks hashes/secrets). */
export function publicUser(u: UserRow)
```

### core/db.ts

```ts
export const db = new DatabaseSync(config.dbPath);
export type Row = Record<string, any>;
export type Param = SQLInputValue | boolean | undefined | object;
export function all<T = Row>(sql: string, ...params: Param[]): T[]
export function get<T = Row>(sql: string, ...params: Param[]): T | undefined
export function run(sql: string, ...params: Param[]): { changes: number; lastInsertRowid: number }
/** Count helper: value of the first column of the first row. */
export function scalar<T = number>(sql: string, ...params: Param[]): T
export function insert(table: string, data: Record<string, Param>): number
export function update(table: string, id: number | string, data: Record<string, Param>, idColumn = 'id'): number
export function tableColumns(table: string): Set<string>
export function tableHasColumn(table: string, column: string): boolean
/** Add a column if it does not exist yet (for additive schema changes in modules). */
export function ensureColumn(table: string, column: string, definition: string)
/** Run fn inside a transaction. Nested calls use savepoints. */
export function tx<T>(fn: () => T): T
/** Parse a JSON column safely. */
export function json<T>(text: unknown, fallback: T): T
/** Execute a multi-statement SQL script (used for module schemas). */
export function execScript(sql: string)
/** Simple pagination helper. */
export function paginate<T = Row>(baseSql: string, params: Param[], opts: { page?, perPage?, orderBy? }): { items: T[]; total; page; perPage; pages }
```

### core/dns.ts

```ts
export const RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'CAA', 'NS', 'PTR', 'ALIAS'] as const;
export type RecordType = (typeof RECORD_TYPES)[number];
export interface RecordInput {
  name: string;
  type: string;
  content: string;
  ttl?: number;
  priority?: number | null;
  managed_by?: string | null;
}
export const ZONE_DIR = '/etc/bind/krevia';
export const ZONES_CONF = '/etc/bind/named.conf.krevia';
export function zoneFilePath(zone: string)
/** Serial in YYYYMMDDnn form that always increases. */
export function nextSerial(current?: number): number
export type DefaultRecordsProvider = (zone: string, ip: string) => RecordInput[] | null | undefined;
/** The dns module registers the admin-editable DNS template here (falls back to the built-in records). */
export function registerDefaultRecordsProvider(fn: DefaultRecordsProvider)
/** Default records for a new hosting zone. */
export function defaultRecords(zone: string, ip: string): RecordInput[]
/** Built-in default records (used when no template is configured). */
export function builtinDefaultRecords(zone: string, ip: string): RecordInput[]
/** Validate and normalise one record. Throws 400 with a helpful message. */
export function validateRecord(zone: string, rec: RecordInput): RecordInput
export function getZone(id: number): ZoneRow | undefined
export function getZoneByName(name: string): ZoneRow | undefined
export function listRecords(zoneId: number): RecordRow[]
/** Zone whose name is the longest suffix of host (e.g. blog.shop.example.com -> example.com). */
export function zoneForHost(host: string): ZoneRow | undefined
/** Relative record name of host inside zone ('@' for apex). */
export function relativeName(host: string, zone: string): string
export async function createZone(name: string, accountId: number | null, opts: { ip?: string; records?: RecordInput[]; apply?: boolean } = {}): Promise<ZoneRow>
export async function addRecord(zoneId: number, input: RecordInput, opts: { apply?: boolean } = {}): Promise<RecordRow>
export async function updateRecord(recordId: number, input: RecordInput, opts: { apply?: boolean } = {}): Promise<RecordRow>
export async function deleteRecord(recordId: number, opts: { apply?: boolean } = {})
/** Create or replace the record owned by `managedBy` with the same name+type (used by modules such as mail for DKIM, or domains for subdomain A records). */
export async function upsertManagedRecord(zoneName: string, managedBy: string, input: RecordInput, opts: { apply?: boolean; replaceAllOfType?: boolean } = {})
export async function removeManagedRecords(zoneName: string, managedBy: string, filter: { name?: string; type?: string } = {}, opts: { apply?: boolean } = {})
/** Render a zone in BIND format. */
export function renderZone(zoneId: number): string
/** Render named.conf.krevia listing every zone. */
export function renderZonesConf(): string
/** Write the zone file + zone list, validate with named-checkzone and reload BIND. */
export async function applyZone(zoneId: number, opts: { newZone?: boolean } = {})
export async function deleteZone(zoneId: number)
```

### core/events.ts

```ts
export interface EventMap {
  'account.created': { account: AccountRow; password?: string };
  'account.updated': { account: AccountRow; changes: Record<string, unknown> };
  'account.suspended': { account: AccountRow; reason: string };
  'account.unsuspended': { account: AccountRow };
  /** Fired before an account is removed: delete everything the module created for it. */
  'account.deleting': { account: AccountRow };
  'account.deleted': { account: AccountRow };
  'account.package_changed': { account: AccountRow; oldPackageId: number | null; newPackageId: number | null };
  'account.password_changed': { account: AccountRow; password: string };
  'domain.created': { domain: DomainRow; account: AccountRow };
  'domain.updated': { domain: DomainRow; account: AccountRow; changes: Record<string, unknown> };
  /** Fired before a domain is removed. */
  'domain.deleting': { domain: DomainRow; account: AccountRow };
  'domain.deleted': { domain: DomainRow; account: AccountRow };
  'user.created': { user: UserRow };
  'user.deleting': { user: UserRow };
}
export type EventName = keyof EventMap;
export type EventHandler<K extends EventName> = (payload: EventMap[K]) => void | Promise<void>;
export function on<K extends EventName>(event: K, handler: EventHandler<K>, source = 'core')
export interface EmitError {
  source: string;
  event: EventName;
  message: string;
}
export async function emit<K extends EventName>(event: K, payload: EventMap[K]): Promise<EmitError[]>
```

### core/features.ts

```ts
export interface FeatureDef {
  key: string;
  group: string;
  label: Msg;
  description?: Msg;
}
export interface PermissionDef {
  key: string;
  group: string;
  label: Msg;
  description?: Msg;
  /** granted to new admins by default */
  default?: boolean;
}
export function registerFeature(def: FeatureDef)
export function registerAdminPermission(def: PermissionDef)
export function listFeatures(): FeatureDef[]
export function listAdminPermissions(): PermissionDef[]
export function defaultAdminPermissions(): string[]
export const LIMIT_KEYS = [
  'disk_mb', 'bandwidth_mb', 'inodes', 'max_domains', 'max_subdomains', 'max_aliases', 'max_email_accounts',
  'email_quota_mb', 'max_email_forwarders', 'max_mailing_lists', 'max_databases', 'max_ftp_accounts', 'max_cron_jobs',
  'max_apps', 'max_backups', 'max_emails_per_hour', 'cpu_percent', 'memory_mb', 'max_processes', 'io_weight',
] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];
export function packageOf(account: Pick<AccountRow, 'package_id'>): PackageRow | undefined
/** Effective limits: package values overridden by per-account overrides. Missing package = unlimited. */
export function accountLimits(account: AccountRow): AccountLimits
export function accountHasFeature(account: AccountRow, key: string): boolean
/** Throw a friendly 403 if adding one more item would exceed the limit (0 = unlimited). */
export function assertLimit(account: AccountRow, key: LimitKey, currentCount: number)
export type UsageProvider = (account: AccountRow) => number;
export function registerUsageProvider(key: string, fn: UsageProvider)
/** Usage counters for an account: disk/inodes/bandwidth from the account row, domain counts, then module providers. */
export function accountUsage(account: AccountRow): Record<string, number>
```

### core/http.ts

```ts
export type Msg = string | { id: string; en: string };
export type Locale = 'id' | 'en';
export class HttpError extends Error {
export const httpError = {
  badRequest(msg: Msg, details?), unauthorized(msg?), forbidden(msg?), notFound(msg?), conflict(msg: Msg, details?),
  validation(fields: Record<string, Msg>, msg?) /*400 code 'validation' with `fields` keyed by input name; the error handler localizes each Msg*/,
  limit(msg: Msg) /*403 limit reached*/, suspended(msg?) /*423*/, featureDisabled(msg?) /*403*/, tooMany(msg?) /*429*/, server(msg: Msg, details?) /*500*/
}  // each returns an HttpError — use `throw httpError.notFound()`
/** Short aliases */
export const badRequest = httpError.badRequest;
export const forbidden = httpError.forbidden;
export const notFound = httpError.notFound;
export const conflict = httpError.conflict;
export function pickMsg(msg: Msg, locale: Locale): string
export function localeOf(req?: FastifyRequest | null): Locale
/** Validate `data` with a zod schema. Throws a 400 HttpError with per-field messages: { error: { code: 'validation', message, fields: { 'path.to.field': 'message' } } } */
export function parse<S extends z.ZodType>(schema: S, data: unknown, req?: FastifyRequest): z.infer<S>
/** Fastify error handler producing a consistent JSON shape. */
export function errorHandler(error: FastifyError | HttpError | Error, req: FastifyRequest, reply: FastifyReply)
/** Read pagination/sort/search query params in one place. */
export function listQuery(req: FastifyRequest): { page, perPage /*≤200, default 25*/, search, sort, order: 'ASC'|'DESC', status }
/** Escape a user search term for SQL LIKE (use with ESCAPE '\\'). */
export function likeTerm(term: string): string
/** Pick a whitelisted sort column (returns the SQL expression). */
export function sortColumn(sort: string, allowed: Record<string, string>, fallback: string): string
```

### core/jobs.ts

```ts
export interface JobContext<P = any> {
  id: number;
  payload: P;
  accountId: number | null;
  userId: number | null;
  progress(percent: number, message?: string): void;
  log(line: string): void;
}
export type JobHandler<P = any> = (ctx: JobContext<P>) => Promise<unknown>;
export interface JobRow {
  id: number;
  type: string;
  title: string | null;
  payload: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  progress: number;
  message: string | null;
  log: string;
  result: string | null;
  error: string | null;
  account_id: number | null;
  user_id: number | null;
  run_after: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}
export function registerJob<P = any>(type: string, handler: JobHandler<P>)
export function enqueue( type: string, payload: unknown, opts: { title?: string; accountId?: number | null; userId?: number | null; runAfter?: Date } = {}, ): number
export function getJob(id: number)
export function serializeJob(row: JobRow)
/** Wait for a job to finish (used by tests and synchronous API calls). */
export async function waitForJob(id: number, timeoutMs = 120_000)
export function startJobWorker()
export function stopJobWorker()
export function recentJobs(where: string, params: unknown[], limit = 20)
```

### core/modules.ts

```ts
export interface TimerDef {
  name: string;
  everyMs: number;
  /** run once shortly after boot as well */
  runOnStart?: boolean;
  run: () => Promise<void> | void;
}
/** Passed to ModuleDef.seed() by `npm run seed` (and by tests that opt in). */
export interface SeedContext {
  superAdmin: UserRow;
  /** resellers (role admin) */
  admins: UserRow[];
  customers: UserRow[];
  packages: PackageRow[];
  /** hosting accounts, the first one is the main demo account `kreviademo` (owner: customer `demo`) */
  accounts: AccountRow[];
  /** deterministic random number generator in [0, 1) */
  rand: () => number;
  log: (msg: string) => void;
}
export interface ModuleDef {
  name: string;
  order?: number;
  schema?: string;
  features?: FeatureDef[];
  permissions?: PermissionDef[];
  init?: () => Promise<void> | void;
  routes?: (app: FastifyInstance) => Promise<void> | void;
  hooks?: { [K in EventName]?: (payload: EventMap[K]) => Promise<void> | void };
  jobs?: Record<string, JobHandler>;
  timers?: TimerDef[];
  /** Insert realistic demo data for this module (sim/demo installs). Must be idempotent-safe on a fresh DB. */
  seed?: (ctx: SeedContext) => Promise<void> | void;
}
export function defineModule(def: ModuleDef): ModuleDef
/** Read the schema.sql next to a module's index.ts: readSchema(import.meta.url) */
export function readSchema(moduleUrl: string, file = 'schema.sql'): string
export function loadedModules(): readonly ModuleDef[]
/** Discover and initialise all modules (idempotent: later calls return the same list). */
export function loadModules(): Promise<ModuleDef[]>
/** Run every module's seed() in module order. */
export async function runModuleSeeds(ctx: SeedContext)
export async function registerModuleRoutes(app: FastifyInstance)
export function startTimers()
export function stopTimers()
```

### core/notify.ts

```ts
export type Level = 'info' | 'success' | 'warning' | 'danger';
export interface NotificationInput {
  level?: Level;
  title: string;
  body?: string;
  link?: string | null;
}
export function notify(userId: number, n: NotificationInput)
export function notifyStaff(n: NotificationInput, roles: ('super_admin' | 'admin')[] = ['super_admin'])
export interface MailInput {
  to: string;
  subject: string;
  text: string;
  html?: string;
}
export async function sendMail(mail: MailInput): Promise<{ id: number; status: string }>
/** Minimal branded HTML wrapper for system emails. */
export function mailLayout(title: string, bodyHtml: string): string
export function escapeHtml(s: string): string
```

### core/provision.ts

```ts
export interface CreateAccountInput {
  username: string;
  domain: string;
  ownerId: number;
  resellerId: number | null;
  packageId: number | null;
  password: string;
  phpVersion?: string;
  ipAddress?: string;
  shellAccess?: boolean;
  notes?: string | null;
}
export function getAccount(id: number): AccountRow | undefined
export function getDomain(id: number): DomainRow | undefined
/** Disk quota + systemd slice limits for the account's Linux user. */
export async function applyResourceLimits(account: AccountRow)
/** Create a hosting account: Linux user, home, primary domain, DNS zone, web server config. */
export async function createAccount(input: CreateAccountInput): Promise<{ account: AccountRow; warnings: EmitError[] }>
export async function suspendAccount(account: AccountRow, reason: string): Promise<EmitError[]>
export async function unsuspendAccount(account: AccountRow): Promise<EmitError[]>
export async function terminateAccount(account: AccountRow): Promise<EmitError[]>
export async function changePackage(account: AccountRow, packageId: number | null): Promise<EmitError[]>
export async function setSystemPassword(account: AccountRow, password: string): Promise<EmitError[]>
export async function setShellAccess(account: AccountRow, enabled: boolean)
export interface CreateDomainInput {
  type: 'addon' | 'subdomain' | 'alias';
  /** full domain for addon/alias; full FQDN for subdomain */
  name: string;
  /** parent domain id (subdomain: domain it belongs to; alias: site it points to) */
  parentId?: number | null;
  documentRoot?: string | null;
}
export function countDomains(accountId: number, type: DomainRow['type']): number
export function defaultDocroot(type: 'addon' | 'subdomain', name: string): string
export async function createDomain(account: AccountRow, input: CreateDomainInput): Promise<{ domain: DomainRow; warnings: EmitError[] }>
export async function updateDomain( account: AccountRow, domain: DomainRow, changes: { document_root?: string; php_version?: string | null; force_https?: boolean; www_mode?: DomainRow['www_mode']; settings?: Record<string, unknown> }, ): Promise<{ domain: DomainRow; warnings: EmitError[] }>
export async function deleteDomain(account: AccountRow, domain: DomainRow, opts: { deleteFiles?: boolean } = {}): Promise<EmitError[]>
```

### core/search.ts

```ts
export interface SearchItem {
  /** e.g. 'account', 'domain', 'user', 'email', 'database', 'ticket' */
  type: string;
  title: string;
  subtitle?: string;
  /** web UI path, e.g. /admin/accounts/3 or /hosting/3/email */
  url: string;
}
export type SearchProvider = (user: SessionUser, query: string) => SearchItem[] | Promise<SearchItem[]>;
export function registerSearchProvider(name: string, fn: SearchProvider)
export async function search(user: SessionUser, query: string, limit = 30): Promise<SearchItem[]>
```

### core/settings.ts

```ts
export interface BrandingSettings {
  company_name: string;
  panel_name: string;
  short_name: string;
  tagline: string;
  logo_url: string | null;
  favicon_url: string | null;
  primary_color: string;
  support_email: string;
  support_url: string;
  footer_text: string;
  default_locale: 'id' | 'en';
}
export interface ServerSettings {
  hostname: string;
  ip_address: string;
  ipv6_address: string;
  ns1: string;
  ns2: string;
  ns1_ip: string;
  ns2_ip: string;
  admin_email: string;
  timezone: string;
  default_php: string;
  php_versions: string[];
  webserver: 'nginx';
  default_ttl: number;
  webmail_url: string;
  phpmyadmin_url: string;
}
export interface SecuritySettings {
  min_password_length: number;
  login_max_attempts: number;
  lockout_minutes: number;
  require_2fa_staff: boolean;
  session_ttl_hours: number;
  admin_ip_allowlist: string[];
  allow_password_reset: boolean;
}
export interface MailSettings {
  transport: 'outbox' | 'smtp' | 'sendmail';
  smtp_host: string;
  smtp_port: number;
  smtp_secure: boolean;
  smtp_user: string;
  smtp_pass: string;
  from_address: string;
  from_name: string;
}
export function registerSettingDefaults<T>(key: string, value: T)
export function getSetting<T = any>(key: string, fallback?: T): T
export function setSetting(key: string, value: unknown)
/** Shallow-merge a partial object into an object setting. */
export function patchSetting<T extends object>(key: string, patch: Partial<T>): T
```

### core/system.ts

```ts
export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  simulated: boolean;
}
export interface ExecOptions {
  /** data written to stdin */
  input?: string;
  /** working directory (real server path) */
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  /** account this command belongs to (for the command log) */
  accountId?: number | null;
  /** run the command as this uid/gid (linux mode) */
  uid?: number;
  gid?: number;
  /** output returned in sim mode instead of an empty success */
  simulate?: () => Partial<Omit<ExecResult, 'simulated'>>;
  /** do not throw when the exit code is non-zero */
  allowFail?: boolean;
  /** do not store args/input/output in the command log (passwords etc.) */
  sensitive?: boolean;
}
export class SysError extends Error {
export type Owner = string | { uid: number; gid: number };
export function allowCommands(cmds: string[])
export const sys = {
  mode: 'sim' | 'linux'; isSim: boolean; isLinux: boolean; isRoot: boolean;
  /** Machine path for a server path (sandbox-mapped under data/sandbox in sim mode). */
  path(serverPath: string): string;
  /** Server path for a machine path. */
  serverPath(machinePath: string): string;
  /** Home directory (server path) of a system user, e.g. /home/kreviademo */
  homeOf(username: string): string;
  /** Run an allow-listed command (no shell). Sim mode: only recorded in system_commands, returns opts.simulate() output.
   *  Throws SysError on non-zero exit unless allowFail. opts: { input, cwd, env, timeoutMs, accountId, uid, gid, simulate, allowFail, sensitive } */
  exec(cmd: string, args?: string[], opts?: ExecOptions): Promise<ExecResult>;
  /** Really runs even in sim mode (git, ssh-keygen, …); cwd is a server path mapped into the sandbox. */
  runLocal(cmd: string, args?: string[], opts?: ExecOptions): Promise<ExecResult>;
  /** Run rm|mv|cp|chmod|mkdir as the hosting account (`runuser -u <user> --`, uid >= 1000 only); returns false in sim mode (nothing ran). */
  execAs(username: string, cmd: 'rm' | 'mv' | 'cp' | 'chmod' | 'mkdir', args: string[], opts?: ExecOptions): Promise<boolean>;
  which(cmd: string): Promise<boolean>;                // always true in sim
  service(name: string, action: 'start'|'stop'|'restart'|'reload'|'enable'|'disable'|'is-active', opts?: ExecOptions): Promise<ExecResult>;
  exists(p: string): Promise<boolean>;
  stat(p: string): Promise<Stats | null>;
  readFile(p: string): Promise<string | null>;         // null when missing
  readDir(p: string): Promise<string[]>;
  /** Atomic write (temp + rename), then mode/owner. owner = 'username' | { uid, gid } */
  writeFile(p: string, content: string | Buffer, opts?: { mode?: number; owner?: Owner; mkdir?: boolean }): Promise<void>;
  appendFile(p: string, content: string): Promise<void>;
  mkdir(p: string, opts?: { mode?: number; owner?: Owner }): Promise<void>;   // recursive
  remove(p: string, opts?: { recursive?: boolean }): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  copyFile(from: string, to: string): Promise<void>;
  chown(p: string, owner: Owner, opts?: { recursive?: boolean }): Promise<void>;
  chmod(p: string, mode: number): Promise<void>;
  /** uid/gid of a system user (sim: fake ids) */
  ids(username: string): Promise<{ uid: number; gid: number }>;
  forgetOwner(username: string): void;
};
/** Every binary passed to sys.exec must be allow-listed first (call at module load): */
export function allowCommands(cmds: string[])
export type Sys = typeof sys;
```

### core/types.ts

```ts
/** Row types of the core tables (as returned by node:sqlite; flags are 0/1 integers). */
export type Role = 'super_admin' | 'admin' | 'customer';
export interface UserRow {
  id: number;
  role: Role;
  username: string;
  email: string;
  name: string;
  password_hash: string;
  parent_id: number | null;
  status: 'active' | 'suspended';
  locale: 'id' | 'en';
  theme: string;
  phone: string | null;
  company: string | null;
  address: string | null;
  totp_secret: string | null;
  totp_enabled: number;
  recovery_codes: string | null;
  limits: string;
  permissions: string;
  notes: string | null;
  failed_logins: number;
  locked_until: string | null;
  last_login_at: string | null;
  last_login_ip: string | null;
  password_changed_at: string | null;
  created_at: string;
  updated_at: string;
}
/** What request handlers see as req.user */
export interface SessionUser {
  id: number;
  role: Role;
  username: string;
  email: string;
  name: string;
  parent_id: number | null;
  locale: 'id' | 'en';
  theme: string;
  status: 'active' | 'suspended';
  totp_enabled: boolean;
  /** reseller ACL keys (admins only) */
  permissions: string[];
  /** reseller limits (admins only) */
  limits: ResellerLimits;
}
export interface ResellerLimits {
  max_accounts?: number; // 0/undefined = unlimited
  disk_mb?: number;
  bandwidth_mb?: number;
  overselling?: boolean;
  allowed_packages?: number[]; // [] = all public packages
}
export interface PackageRow {
  id: number;
  name: string;
  owner_id: number | null;
  description: string;
  disk_mb: number;
  bandwidth_mb: number;
  inodes: number;
  max_domains: number;
  max_subdomains: number;
  max_aliases: number;
  max_email_accounts: number;
  email_quota_mb: number;
  max_email_forwarders: number;
  max_mailing_lists: number;
  max_databases: number;
  max_ftp_accounts: number;
  max_cron_jobs: number;
  max_apps: number;
  max_backups: number;
  max_emails_per_hour: number;
  cpu_percent: number;
  memory_mb: number;
  max_processes: number;
  io_weight: number;
  shell_access: number;
  disabled_features: string;
  php_versions: string;
  price_monthly: number;
  price_yearly: number;
  is_public: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}
export interface AccountRow {
  id: number;
  username: string;
  owner_id: number;
  reseller_id: number | null;
  package_id: number | null;
  primary_domain: string;
  status: 'active' | 'suspended' | 'provisioning' | 'error';
  suspend_reason: string | null;
  suspended_at: string | null;
  uid: number | null;
  gid: number | null;
  home_dir: string;
  ip_address: string | null;
  php_version: string;
  shell_access: number;
  overrides: string;
  disk_used_mb: number;
  inodes_used: number;
  bandwidth_used_mb: number;
  usage_updated_at: string | null;
  billing_cycle: string;
  next_due_date: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}
export interface DomainRow {
  id: number;
  account_id: number;
  name: string;
  type: 'primary' | 'addon' | 'subdomain' | 'alias';
  parent_id: number | null;
  document_root: string | null;
  php_version: string | null;
  force_https: number;
  www_mode: 'both' | 'www' | 'non-www';
  ssl_enabled: number;
  status: string;
  settings: string;
  created_at: string;
  updated_at: string;
}
export interface ZoneRow {
  id: number;
  account_id: number | null;
  name: string;
  serial: number;
  ttl: number;
  soa_email: string | null;
  refresh: number;
  retry: number;
  expire: number;
  minimum: number;
  dnssec: number;
  settings: string;
  created_at: string;
  updated_at: string;
}
export interface RecordRow {
  id: number;
  zone_id: number;
  name: string;
  type: string;
  content: string;
  ttl: number;
  priority: number | null;
  managed_by: string | null;
  created_at: string;
  updated_at: string;
}
/** Effective limits of an account (package + overrides). 0 = unlimited for numeric limits. */
export interface AccountLimits {
  disk_mb: number;
  bandwidth_mb: number;
  inodes: number;
  max_domains: number;
  max_subdomains: number;
  max_aliases: number;
  max_email_accounts: number;
  email_quota_mb: number;
  max_email_forwarders: number;
  max_mailing_lists: number;
  max_databases: number;
  max_ftp_accounts: number;
  max_cron_jobs: number;
  max_apps: number;
  max_backups: number;
  max_emails_per_hour: number;
  cpu_percent: number;
  memory_mb: number;
  max_processes: number;
  io_weight: number;
  shell_access: boolean;
  disabled_features: string[];
  php_versions: string[];
}
```

### core/util.ts

```ts
export function randomToken(bytes = 32): string
export function sha256(input: string | Buffer): string
export function safeEqual(a: string, b: string): boolean
/** Strong random password that always contains lower, upper, digit and symbol characters. */
export function randomPassword(length = 16): string
/** Random lowercase alphanumeric string (for usernames/suffixes). */
export function randomAlnum(length = 8): string
/** SQLite-compatible UTC timestamp: "YYYY-MM-DD HH:MM:SS". */
export function sqlDate(date: Date = new Date()): string
export function addHours(date: Date, hours: number): Date
export function addDays(date: Date, days: number): Date
/** Parse an SQLite UTC timestamp into a Date. */
export function fromSqlDate(value: string | null | undefined): Date | null
export function sleep(ms: number)
export function slugify(input: string): string
export function pick<T extends object, K extends keyof T>(obj: T, keys: K[]): Pick<T, K>
export function omit<T extends object, K extends keyof T>(obj: T, keys: K[]): Omit<T, K>
export function formatBytes(bytes: number): string
/** Convert SQLite integer flags (0/1) on a row to booleans for the listed keys. */
export function bools<T extends Record<string, any>>(row: T, keys: string[]): T
/** Parse the listed JSON text columns of a row. */
export function jsonCols<T extends Record<string, any>>(row: T, keys: string[]): T
/** Deterministic pseudo random generator (used for demo data). */
export function seededRandom(seed: number)
```

### core/validators.ts

```ts
export const RESERVED_USERNAMES = new Set([
  'root', 'admin', 'administrator', 'superadmin', 'super', 'system', 'sys', 'bin', 'daemon', 'adm', 'lp', 'sync',
  'shutdown', 'halt', 'mail', 'news', 'uucp', 'operator', 'games', 'gopher', 'ftp', 'nobody', 'www', 'www-data',
  'wwwdata', 'nginx', 'apache', 'httpd', 'mysql', 'mariadb', 'postgres', 'postgresql', 'named', 'bind', 'dovecot',
  'dovenull', 'postfix', 'exim', 'vmail', 'clamav', 'redis', 'memcache', 'memcached', 'sshd', 'ssh', 'proxy',
  'backup', 'list', 'irc', 'gnats', 'man', 'messagebus', 'syslog', 'uuidd', 'tcpdump', 'landscape', 'pollinate',
  'tss', 'usbmux', 'lxd', 'krevia', 'kpanel', 'cpanel', 'whm', 'webmail', 'hostmaster', 'postmaster', 'abuse',
  'support', 'billing', 'test', 'tmp', 'temp', 'git', 'docker', 'ubuntu', 'debian', 'sudo', 'wheel', 'users',
  'staff', 'pureftpd', 'ftpuser', 'phpmyadmin', 'roundcube', 'opendkim', 'rspamd', 'fail2ban', 'systemd',
]);
/** Linux system username for a hosting account. */
export const zSystemUsername = z
/** Panel login username (super admin, admin, customer). */
export const zLoginUsername = z
export function passwordIssues(pw: string, minLength = 8): string[]
/** Strong password: >= 8 chars and at least 3 of: lowercase, uppercase, digit, symbol. */
export const zPassword = z
export const zEmail = z.string().trim().toLowerCase().max(254).pipe(z.email());
/** Local part of an email address (before @). */
export const zEmailLocal = z
export function normalizeDomain(input: string): string | null
/** Fully-qualified domain name (normalised to lowercase punycode). */
export const zDomain = z
/** A single DNS label (e.g. subdomain prefix "blog"). */
export const zLabel = z
/** Relative path inside an account home directory (no traversal, no absolute paths). */
export const zRelPath = z
export const zPort = z.coerce.number().int().min(1).max(65535);
export const zIp = z.string().trim().refine((v) => isIP(v) !== 0, { message: 'Alamat IP tidak valid. / Invalid IP address.' });
/** IPv4/IPv6 address or CIDR range. */
export const zIpOrCidr = z
export const zPhpVersion = z.string().regex(/^\d\.\d$/, { message: 'Versi PHP tidak valid. / Invalid PHP version.' });
export function isValidCron(expr: string): boolean
export const zCron = z.string().trim().refine(isValidCron, { message: 'Jadwal cron tidak valid. / Invalid cron schedule.' });
/** Positive integer limit where 0 means unlimited. */
export const zLimit = z.coerce.number().int().min(0).max(1_000_000_000);
export const zBool = z.union([z.boolean(), z.literal(0), z.literal(1), z.literal('0'), z.literal('1'), z.literal('true'), z.literal('false')])
export const zId = z.coerce.number().int().positive();
```

### core/webserver.ts

```ts
export const NGINX_SITES = '/etc/nginx/sites-enabled';
export const LOG_DIR = '/var/log/krevia/domains';
export interface VhostContext {
  account: AccountRow;
  /** the site (primary/addon/subdomain) */
  domain: DomainRow;
  /** alias domains served by this site */
  aliases: DomainRow[];
  serverNames: string[];
  /** absolute server path of the document root */
  docroot: string;
  home: string;
  phpVersion: string;
  phpSocket: string;
  ssl: { cert: string; key: string } | null;
  suspended: boolean;
  settings: Record<string, any>;
}
export interface VhostFragment {
  /** directives inside every server {} block of the site */
  server?: string[];
  /** extra location blocks (placed before the default location /) */
  locations?: string[];
  /** replaces the default `location / { try_files ... }` (e.g. reverse proxy) */
  rootLocation?: string;
  /** disable PHP handling for this site (static or proxied apps) */
  disablePhp?: boolean;
  /** directives only for the plain-HTTP server block */
  httpOnly?: string[];
  /** directives at http{} level, written above the server blocks (map, upstream, limit_req_zone) */
  top?: string[];
}
export type VhostContributor = (ctx: VhostContext) => VhostFragment | null | undefined | void;
export type PoolContributor = (account: AccountRow, phpVersion: string) => string[] | null | undefined | void;
export type SslProvider = (domain: DomainRow) => { cert: string; key: string } | null | undefined;
export function registerVhostContributor(name: string, fn: VhostContributor, order = 100)
export function registerPoolContributor(name: string, fn: PoolContributor)
export function registerSslProvider(fn: SslProvider)
export function siteConfPath(domain: string)
export function poolConfPath(username: string, version: string)
export function phpSocketPath(username: string, version: string)
export function accessLogPath(domain: string)
export function errorLogPath(domain: string)
export function phpVersionFor(account: AccountRow, domain: DomainRow): string
export function docrootOf(account: AccountRow, domain: DomainRow): string
/** The site a domain is served by (aliases are served by their parent). */
export function siteOf(domain: DomainRow): DomainRow
/** Render the complete nginx config file for a site. */
export function renderSite(ctx: VhostContext): string
/** Render the PHP-FPM pool for an account and PHP version. */
export function renderPool(account: AccountRow, version: string): string
/** (Re)write PHP-FPM pools for an account; removes pools of versions no longer used. */
export async function rebuildPools(account: AccountRow)
/** Re-render and apply the nginx config of one site (or the parent site of an alias). */
export async function rebuildSite(domainId: number)
/** Re-render every site and PHP pool of an account. */
export async function rebuildAccount(accountId: number)
/** Remove the nginx config of a site (when a domain is deleted). */
export async function removeSite(domainName: string, accountId: number | null)
/** Remove all web server config of an account (termination). */
export async function removeAccountWeb(account: AccountRow)
/** Preview the generated config of a site without applying it (for the UI). */
export function previewSite(domainId: number): string | null
```

### core/security-headers.ts

HTTPS headers inside `renderSite` (not a vhost contributor). Maps keep an upstream value when the application already sent the header. `inheritSecurityHeaders` repeats server-level `add_header` into locations that set their own. Per-site state is `domains.settings.security_headers`. Snippet: `/etc/nginx/snippets/krevia-site/<domain>.conf`.

```ts
export const SITE_SNIPPET_DIR = '/etc/nginx/snippets/krevia-site';
export const HSTS_VALUE = 'max-age=31536000';
export const DEFAULT_PERMISSIONS_POLICY = 'accelerometer=(), camera=(), geolocation=(), gyroscope=(), interest-cohort=(), magnetometer=(), microphone=(), midi=(), payment=(), usb=()';
export const HEADER_VALUE: RegExp
export const SECURITY_HEADER_DEFAULTS: Record<'x_content_type_options' | 'x_frame_options' | 'referrer_policy' | 'permissions_policy', string>
export const securityHeaderPatchSchema: z.ZodType
export function siteSnippetPath(domain: string): string | null
export function siteSnippetFile(domain: string): string | null
export function securityHeadersFor(input: { domainId: number; domainName: string; forceHttps: boolean; settings: Record<string, any> }): { top: string[]; server: string[] }
export function saveSecurityHeaderSettings(domain: DomainRow, patch: SecurityHeaderPatch)
export function presentSecurityHeaders(domain: DomainRow)
export function inheritSecurityHeaders(block: string): string
```

### core/schema.sql (condensed: table(columns))

```
users(id INTEGER PK, role TEXT! CHECK (role IN ('super_admin', 'admin', 'customer')), username TEXT! UNIQUE COLLATE NOCASE, email TEXT!, name TEXT!='', password_hash TEXT!, parent_id INTEGER→users, status TEXT!='active' CHECK (status IN ('active', 'suspended')), locale TEXT!='id', theme TEXT!='system', phone TEXT, company TEXT, address TEXT, totp_secret TEXT, totp_enabled INTEGER!=0, recovery_codes TEXT, limits TEXT!='{}', permissions TEXT!='[]', notes TEXT, failed_logins INTEGER!=0, locked_until TEXT, last_login_at TEXT, last_login_ip TEXT, password_changed_at TEXT, created_at TEXT!=(datetime('now')), updated_at TEXT!=(datetime('now')))
packages(id INTEGER PK, name TEXT!, owner_id INTEGER→users, -- NULL = global (super admin), description TEXT!='', disk_mb INTEGER!=1024, -- 0 = unlimited (applies to every numeric limit), bandwidth_mb INTEGER!=10240, inodes INTEGER!=0, max_domains INTEGER!=1, -- addon domains, max_subdomains INTEGER!=10, max_aliases INTEGER!=5, max_email_accounts INTEGER!=10, email_quota_mb INTEGER!=1024, -- default per-mailbox quota, max_email_forwarders INTEGER!=50, max_mailing_lists INTEGER!=2, max_databases INTEGER!=5, max_ftp_accounts INTEGER!=5, max_cron_jobs INTEGER!=10, max_apps INTEGER!=2, -- Node.js / Python apps, max_backups INTEGER!=5, max_emails_per_hour INTEGER!=300, cpu_percent INTEGER!=100, -- 100 = one full core, memory_mb INTEGER!=1024, max_processes INTEGER!=100, io_weight INTEGER!=100, shell_access INTEGER!=0, disabled_features TEXT!='[]', -- feature keys disabled for this package, php_versions TEXT!='[]', -- allowed PHP versions, [] = all installed, price_monthly INTEGER!=0, -- IDR, price_yearly INTEGER!=0, -- IDR, is_public INTEGER!=1, sort_order INTEGER!=0, created_at TEXT!=(datetime('now')), updated_at TEXT!=(datetime('now')))
accounts(id INTEGER PK, username TEXT! UNIQUE, -- Linux system user, owner_id INTEGER!→users, -- customer, reseller_id INTEGER→users, -- admin managing it, package_id INTEGER→packages, primary_domain TEXT!, status TEXT!='active' CHECK (status IN ('active', 'suspended', 'provisioning', 'error')), suspend_reason TEXT, suspended_at TEXT, uid INTEGER, gid INTEGER, home_dir TEXT!, ip_address TEXT, php_version TEXT!='8.4', shell_access INTEGER!=0, overrides TEXT!='{}', -- per-account limit overrides, disk_used_mb REAL!=0, inodes_used INTEGER!=0, bandwidth_used_mb REAL!=0, usage_updated_at TEXT, billing_cycle TEXT!='monthly', next_due_date TEXT, notes TEXT, created_at TEXT!=(datetime('now')), updated_at TEXT!=(datetime('now')))
domains(id INTEGER PK, account_id INTEGER!→accounts, name TEXT! UNIQUE COLLATE NOCASE, type TEXT! CHECK (type IN ('primary', 'addon', 'subdomain', 'alias')), parent_id INTEGER→domains, -- subdomain/alias -> owning domain, document_root TEXT, -- relative to the account home, e.g. "public_html", php_version TEXT, -- NULL = inherit account, force_https INTEGER!=0, www_mode TEXT!='both' CHECK (www_mode IN ('both', 'www', 'non-www')), ssl_enabled INTEGER!=0, status TEXT!='active', settings TEXT!='{}', created_at TEXT!=(datetime('now')), updated_at TEXT!=(datetime('now')))
dns_zones(id INTEGER PK, account_id INTEGER→accounts, -- NULL = server-level zone, name TEXT! UNIQUE COLLATE NOCASE, serial INTEGER!, ttl INTEGER!=14400, soa_email TEXT, refresh INTEGER!=3600, retry INTEGER!=1800, expire INTEGER!=1209600, minimum INTEGER!=86400, dnssec INTEGER!=0, settings TEXT!='{}', created_at TEXT!=(datetime('now')), updated_at TEXT!=(datetime('now')))
dns_records(id INTEGER PK, zone_id INTEGER!→dns_zones, name TEXT!, -- relative label, '@' for apex, type TEXT!, content TEXT!, ttl INTEGER!=14400, priority INTEGER, -- MX / SRV, managed_by TEXT, -- e.g. 'system', 'mail', 'domains' ; NULL = user record, created_at TEXT!=(datetime('now')), updated_at TEXT!=(datetime('now')))
sessions(id TEXT PK, -- sha256(token), user_id INTEGER!→users, impersonator_id INTEGER→users, mfa_pending INTEGER!=0, ip TEXT, user_agent TEXT, created_at TEXT!=(datetime('now')), last_seen_at TEXT!=(datetime('now')), expires_at TEXT!)
api_tokens(id INTEGER PK, user_id INTEGER!→users, name TEXT!, token_hash TEXT! UNIQUE, token_prefix TEXT!, account_id INTEGER→accounts, -- restrict to one hosting account, read_only INTEGER!=0, ip_allowlist TEXT!='[]', last_used_at TEXT, expires_at TEXT, created_at TEXT!=(datetime('now')))
audit_log(id INTEGER PK, user_id INTEGER, username TEXT, impersonator_id INTEGER, account_id INTEGER, action TEXT!, target TEXT, details TEXT!='{}', ip TEXT, created_at TEXT!=(datetime('now')))
login_attempts(id INTEGER PK, username TEXT, user_id INTEGER, ip TEXT, success INTEGER!, reason TEXT, user_agent TEXT, created_at TEXT!=(datetime('now')))
jobs(id INTEGER PK, type TEXT!, title TEXT, payload TEXT!='{}', status TEXT!='queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled')), progress INTEGER!=0, message TEXT, log TEXT!='', result TEXT, error TEXT, account_id INTEGER, user_id INTEGER, run_after TEXT!=(datetime('now')), created_at TEXT!=(datetime('now')), started_at TEXT, finished_at TEXT)
notifications(id INTEGER PK, user_id INTEGER!→users, level TEXT!='info' CHECK (level IN ('info', 'success', 'warning', 'danger')), title TEXT!, body TEXT!='', link TEXT, read_at TEXT, created_at TEXT!=(datetime('now')))
settings(key TEXT PK, value TEXT!, updated_at TEXT!=(datetime('now')))
mail_outbox(id INTEGER PK, to_address TEXT!, subject TEXT!, body_text TEXT!='', body_html TEXT, status TEXT!='queued' CHECK (status IN ('queued', 'sent', 'failed', 'simulated')), error TEXT, created_at TEXT!=(datetime('now')), sent_at TEXT)
system_commands(id INTEGER PK, account_id INTEGER, command TEXT!, args TEXT!='[]', exit_code INTEGER, output TEXT, simulated INTEGER!=1, duration_ms INTEGER, created_at TEXT!=(datetime('now')))
ip_addresses(id INTEGER PK, address TEXT! UNIQUE, version INTEGER!=4, is_shared INTEGER!=1, account_id INTEGER→accounts, note TEXT, created_at TEXT!=(datetime('now')))
```
