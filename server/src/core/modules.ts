/**
 * Module system. Every folder in src/modules/<name>/ with an index.ts exporting a
 * ModuleDef is discovered automatically at boot — no central registration needed.
 *
 * export default defineModule({
 *   name: 'email',
 *   order: 200,                                   // lower runs first (core modules < 100)
 *   schema: readSchema(import.meta.url),          // contents of ./schema.sql (CREATE TABLE IF NOT EXISTS ...)
 *   features: [{ key: 'email', group: 'email', label: { id: 'Email', en: 'Email' } }],
 *   permissions: [...],                           // reseller privileges
 *   async init() { ... },                          // after schema, before routes
 *   async routes(app) { app.get('/accounts/:accountId/email/accounts', handler) },   // mounted under /api
 *   hooks: { 'account.deleting': async ({ account }) => { ... } },
 *   jobs: { 'email.import': async (ctx) => { ... } },
 *   timers: [{ name: 'quota-scan', everyMs: 15 * 60_000, run: async () => { ... } }],
 * })
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { execScript } from './db.ts';
import { on, type EventMap, type EventName } from './events.ts';
import { registerAdminPermission, registerFeature, type FeatureDef, type PermissionDef } from './features.ts';
import { registerJob, type JobHandler } from './jobs.ts';
import type { AccountRow, PackageRow, UserRow } from './types.ts';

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

export function defineModule(def: ModuleDef): ModuleDef {
  return def;
}

/** Read the schema.sql next to a module's index.ts: readSchema(import.meta.url) */
export function readSchema(moduleUrl: string, file = 'schema.sql'): string {
  const p = join(dirname(fileURLToPath(moduleUrl)), file);
  return existsSync(p) ? readFileSync(p, 'utf8') : '';
}

const loaded: ModuleDef[] = [];
const timers: NodeJS.Timeout[] = [];

export function loadedModules(): readonly ModuleDef[] {
  return loaded;
}

let loading: Promise<ModuleDef[]> | null = null;

/** Discover and initialise all modules (idempotent: later calls return the same list). */
export function loadModules(): Promise<ModuleDef[]> {
  loading ??= doLoadModules();
  return loading;
}

async function doLoadModules(): Promise<ModuleDef[]> {
  const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'modules');
  // KP_ONLY_MODULES=a,b loads only those modules (+ auth, platform) — used by tests to isolate a module.
  const only = process.env.KP_ONLY_MODULES ? new Set(['auth', 'platform', ...process.env.KP_ONLY_MODULES.split(',').map((s) => s.trim())]) : null;
  const names = existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith('_') && existsSync(join(dir, d.name, 'index.ts')))
        .map((d) => d.name)
        .filter((n) => !only || only.has(n))
    : [];
  const defs: ModuleDef[] = [];
  for (const name of names) {
    try {
      const mod = await import(pathToFileURL(join(dir, name, 'index.ts')).href);
      const def: ModuleDef | undefined = mod.default;
      if (!def?.name) {
        console.warn(`[modules] ${name}/index.ts has no default ModuleDef export — skipped`);
        continue;
      }
      defs.push(def);
    } catch (err) {
      console.error(`[modules] failed to load module "${name}":`, err);
      if (process.env.KP_STRICT_MODULES === '1') throw err;
    }
  }
  defs.sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || a.name.localeCompare(b.name));
  const strict = process.env.KP_STRICT_MODULES === '1';
  const ok: ModuleDef[] = [];
  for (const def of defs) {
    try {
      if (def.schema) execScript(def.schema);
    } catch (err) {
      console.error(`[modules] schema of "${def.name}" failed — module skipped:`, err);
      if (strict) throw err;
      continue;
    }
    def.features?.forEach(registerFeature);
    def.permissions?.forEach(registerAdminPermission);
    for (const [type, handler] of Object.entries(def.jobs ?? {})) registerJob(type, handler);
    for (const [event, handler] of Object.entries(def.hooks ?? {})) {
      if (handler) on(event as EventName, handler as any, def.name);
    }
    ok.push(def);
  }
  for (const def of ok) {
    try {
      if (def.init) await def.init();
    } catch (err) {
      console.error(`[modules] init of "${def.name}" failed:`, err);
      if (strict) throw err;
    }
  }
  loaded.push(...ok);
  return ok;
}

/** Run every module's seed() in module order. */
export async function runModuleSeeds(ctx: SeedContext) {
  for (const def of loaded) {
    if (!def.seed) continue;
    try {
      await def.seed(ctx);
      ctx.log(`  ✓ seed ${def.name}`);
    } catch (err) {
      console.error(`[seed ${def.name}] failed:`, err);
      if (process.env.KP_STRICT_MODULES === '1') throw err;
    }
  }
}

export async function registerModuleRoutes(app: FastifyInstance) {
  for (const def of loaded) {
    if (!def.routes) continue;
    try {
      await app.register(
        async (scoped) => {
          await def.routes!(scoped);
        },
        { prefix: '/api' },
      );
    } catch (err) {
      console.error(`[modules] routes of "${def.name}" failed — routes skipped:`, err);
      if (process.env.KP_STRICT_MODULES === '1') throw err;
    }
  }
}

export function startTimers() {
  for (const def of loaded) {
    for (const t of def.timers ?? []) {
      const runSafe = async () => {
        try {
          await t.run();
        } catch (err) {
          console.error(`[timer ${def.name}:${t.name}]`, err);
        }
      };
      if (t.runOnStart) setTimeout(runSafe, 5_000).unref();
      const h = setInterval(runSafe, t.everyMs);
      h.unref();
      timers.push(h);
    }
  }
}

export function stopTimers() {
  timers.forEach(clearInterval);
}
