/**
 * Operation hooks: root-owned scripts the panel runs before/after account, domain and user events.
 *   GET    /api/admin/settings/hooks              list + event catalogue
 *   POST   /api/admin/settings/hooks              create
 *   PUT    /api/admin/settings/hooks/:id          update
 *   DELETE /api/admin/settings/hooks/:id
 *   POST   /api/admin/settings/hooks/:id/test     run once with a sample event
 *   GET    /api/admin/settings/hooks/runs         run history (?hookId=&status=)
 * Super admin only. Scripts run ONLY in linux mode (sim mode records a simulated run).
 */
import { lstatSync, realpathSync } from 'node:fs';
import { config } from '../../config.ts';
import { posix } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { requireRole } from '../../core/auth.ts';
import { all, get, insert, json, run, scalar, update } from '../../core/db.ts';
import { httpError, parse, type Msg } from '../../core/http.ts';
import { sys, allowCommands } from '../../core/system.ts';
import { bool, idParam, m, pageMeta, tr, truncate, zPage, zText } from './common.ts';

// Hook scripts run under coreutils `timeout` so a script that ignores SIGTERM is still killed (SIGKILL after 5 s).
allowCommands(['timeout']);
const KILL_GRACE_SECONDS = 5;

export interface HookEventDef {
  event: string;
  phase: 'before' | 'after';
  label: Msg;
  /** context variables passed to the script as KP_<NAME> environment variables */
  variables: string[];
}

const ACCOUNT_VARS = ['account_id', 'account_username', 'account_domain', 'account_owner_id', 'account_package_id', 'account_status'];
const DOMAIN_VARS = ['domain_id', 'domain_name', 'domain_type', ...ACCOUNT_VARS];
const USER_VARS = ['user_id', 'user_username', 'user_role'];

export const HOOK_EVENTS: HookEventDef[] = [
  { event: 'account.created', phase: 'after', label: m('Setelah akun hosting dibuat', 'After a hosting account is created'), variables: ACCOUNT_VARS },
  { event: 'account.suspended', phase: 'after', label: m('Setelah akun ditangguhkan', 'After an account is suspended'), variables: [...ACCOUNT_VARS, 'reason'] },
  { event: 'account.unsuspended', phase: 'after', label: m('Setelah penangguhan dicabut', 'After an account is unsuspended'), variables: ACCOUNT_VARS },
  { event: 'account.package_changed', phase: 'after', label: m('Setelah paket akun diganti', 'After an account package changes'), variables: [...ACCOUNT_VARS, 'old_package_id', 'new_package_id'] },
  { event: 'account.deleting', phase: 'before', label: m('Sebelum akun dihapus', 'Before an account is deleted'), variables: ACCOUNT_VARS },
  { event: 'account.deleted', phase: 'after', label: m('Setelah akun dihapus', 'After an account is deleted'), variables: ACCOUNT_VARS },
  { event: 'domain.created', phase: 'after', label: m('Setelah domain ditambahkan', 'After a domain is added'), variables: DOMAIN_VARS },
  { event: 'domain.deleting', phase: 'before', label: m('Sebelum domain dihapus', 'Before a domain is deleted'), variables: DOMAIN_VARS },
  { event: 'domain.deleted', phase: 'after', label: m('Setelah domain dihapus', 'After a domain is deleted'), variables: DOMAIN_VARS },
  { event: 'user.created', phase: 'after', label: m('Setelah pengguna panel dibuat', 'After a panel user is created'), variables: USER_VARS },
  { event: 'user.deleting', phase: 'before', label: m('Sebelum pengguna panel dihapus', 'Before a panel user is deleted'), variables: USER_VARS },
];
const EVENT_KEYS = HOOK_EVENTS.map((e) => e.event);

export interface HookRow {
  id: number;
  name: string;
  event: string;
  script_path: string;
  timeout_seconds: number;
  enabled: number;
  last_run_at: string | null;
  last_status: string | null;
  last_exit_code: number | null;
  created_by: number | null;
  created_at: string;
  updated_at: string;
}
export type HookContext = Record<string, string | number | null | undefined>;

const FORBIDDEN_PREFIXES = ['/home/', '/tmp/', '/var/tmp/', '/dev/', '/proc/', '/sys/', '/run/user/', '/var/www/', '/mnt/', '/media/'];

/** Syntax check of a script path (works in every mode). */
export function pathProblem(p: string): Msg | null {
  if (!p.startsWith('/') || p.length > 255 || p.includes('\0')) return m('Path skrip harus berupa path absolut yang diawali "/".', 'The script path must be an absolute path starting with "/".');
  if (!/^\/[A-Za-z0-9._+@-]+(\/[A-Za-z0-9._+@-]+)*$/.test(p)) return m('Path hanya boleh berisi huruf, angka, titik, garis bawah, plus, @, dan strip.', 'The path may only contain letters, digits, dot, underscore, plus, @ and dash.');
  if (p.split('/').some((s) => s === '.' || s === '..')) return m('Path tidak boleh memuat "." atau "..".', 'The path must not contain "." or "..".');
  const homeBase = `${config.homeBase.replace(/\/+$/, '')}/`;
  if (FORBIDDEN_PREFIXES.some((x) => p.startsWith(x)) || (homeBase.length > 1 && p.startsWith(homeBase))) return m('Skrip tidak boleh berada di folder yang dapat ditulis pengguna (/home, /tmp, /var/www, ...). Letakkan di /usr/local/sbin atau /etc/krevia/hooks.', 'Scripts must not live in user-writable folders (/home, /tmp, /var/www, ...). Put them in /usr/local/sbin or /etc/krevia/hooks.');
  return null;
}

/** Linux only: the script must be a regular, root-owned file that nobody else can modify, in root-owned directories. */
export function checkScript(p: string): { ok: true; real: string } | { ok: false; reason: { id: string; en: string } } {
  const fail = (id: string, en: string) => ({ ok: false as const, reason: m(id, en) });
  try {
    if (realpathSync(p) !== p) return fail('Path skrip tidak boleh melewati symlink.', 'The script path must not go through symlinks.');
    const st = lstatSync(p);
    if (!st.isFile()) return fail('Path skrip bukan berkas biasa.', 'The script path is not a regular file.');
    if (st.uid !== 0) return fail('Skrip harus dimiliki root (chown root:root).', 'The script must be owned by root (chown root:root).');
    if (st.mode & 0o022) return fail('Skrip tidak boleh dapat ditulis oleh grup/pengguna lain (chmod 755 atau 700).', 'The script must not be writable by group/others (chmod 755 or 700).');
    if (!(st.mode & 0o100)) return fail('Skrip belum dapat dieksekusi (chmod +x).', 'The script is not executable (chmod +x).');
    let dir = posix.dirname(p);
    for (let i = 0; i < 32; i++) {
      const d = lstatSync(dir);
      if (d.uid !== 0 || d.mode & 0o022) return fail(`Folder ${dir} harus dimiliki root dan tidak dapat ditulis grup/pengguna lain.`, `The folder ${dir} must be owned by root and not writable by group/others.`);
      if (dir === '/') break;
      dir = posix.dirname(dir);
    }
    return { ok: true, real: p };
  } catch {
    return fail('Skrip tidak ditemukan di server.', 'The script was not found on the server.');
  }
}

const sanitize = (v: unknown) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 255);

function sampleContext(event: string): HookContext {
  const base: HookContext = { account_id: 0, account_username: 'kreviatest', account_domain: 'krevia-test.id', account_owner_id: 0, account_package_id: 0, account_status: 'active' };
  if (event.startsWith('domain.')) return { ...base, domain_id: 0, domain_name: 'blog.krevia-test.id', domain_type: 'subdomain' };
  if (event.startsWith('user.')) return { user_id: 0, user_username: 'pelanggan-uji', user_role: 'customer' };
  if (event === 'account.suspended') return { ...base, reason: 'uji coba hook' };
  if (event === 'account.package_changed') return { ...base, old_package_id: 1, new_package_id: 2 };
  return base;
}

export const phaseOf = (event: string): 'before' | 'after' => (event.endsWith('ing') ? 'before' : 'after');

/** Environment of a hook script. sys.exec merges process.env, so every inherited panel variable
 *  (KP_SECRET, KP_ENV_FILE, KP_DB_PATH, ...) is blanked first; then KP_EVENT/KP_PHASE/KP_TEST and KP_<CONTEXT>. */
export function hookEnv(event: string, test: boolean, context: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of Object.keys(process.env)) if (k.startsWith('KP_')) env[k] = '';
  Object.assign(env, { PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', KP_EVENT: event, KP_PHASE: phaseOf(event), KP_TEST: test ? '1' : '0' });
  for (const [k, v] of Object.entries(context)) env[`KP_${k.toUpperCase()}`] = v;
  return env;
}

/** Execute one hook and record the run. Never throws. */
export async function runHook(hook: HookRow, ctx: HookContext, opts: { test?: boolean } = {}) {
  const started = Date.now();
  const phase = phaseOf(hook.event);
  let status: 'ok' | 'failed' | 'timeout' | 'blocked' | 'simulated' = 'ok';
  let exitCode: number | null = null;
  let output = '';
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(ctx)) clean[k] = sanitize(v);
  const env = hookEnv(hook.event, !!opts.test, clean);
  const input = JSON.stringify({ event: hook.event, phase, test: !!opts.test, at: new Date().toISOString(), context: clean });
  const seconds = Math.min(300, Math.max(1, Math.floor(hook.timeout_seconds)));
  const timeoutMs = seconds * 1000;
  try {
    if (sys.isSim) {
      const r = await sys.exec(hook.script_path, [], {
        input,
        env,
        timeoutMs,
        allowFail: true,
        simulate: () => ({ stdout: `[simulasi] ${hook.script_path} dijalankan untuk ${hook.event}. Skrip hanya dijalankan sungguhan pada server Linux.` }),
      });
      status = 'simulated';
      exitCode = r.code;
      output = r.stdout;
    } else {
      const chk = checkScript(hook.script_path);
      if (!chk.ok) {
        status = 'blocked';
        output = chk.reason.id;
      } else {
        // timeout(1): exit 124 = timed out (SIGTERM), 137 = had to be killed with SIGKILL after the grace period
        const r = await sys.exec('timeout', [`--kill-after=${KILL_GRACE_SECONDS}s`, `${seconds}s`, chk.real], {
          input,
          env,
          timeoutMs: (seconds + KILL_GRACE_SECONDS + 5) * 1000,
          allowFail: true,
          cwd: '/',
        });
        exitCode = r.code;
        output = `${r.stdout}${r.stderr ? `\n${r.stderr}` : ''}`;
        status = r.code === 0 ? 'ok' : r.code === 124 || r.code === 137 ? 'timeout' : 'failed';
      }
    }
  } catch (err) {
    status = 'failed';
    output = (err as Error).message;
  }
  const duration = Date.now() - started;
  const runId = insert('settings_hook_runs', {
    hook_id: hook.id,
    event: hook.event,
    status,
    exit_code: exitCode,
    duration_ms: duration,
    output: truncate(output.trim(), 8000),
    simulated: sys.isSim ? 1 : 0,
    is_test: opts.test ? 1 : 0,
    context: clean,
  });
  run('UPDATE settings_hooks SET last_run_at = datetime(\'now\'), last_status = ?, last_exit_code = ? WHERE id = ?', status, exitCode, hook.id);
  run('DELETE FROM settings_hook_runs WHERE hook_id = ? AND id NOT IN (SELECT id FROM settings_hook_runs WHERE hook_id = ? ORDER BY id DESC LIMIT 100)', hook.id, hook.id);
  return get<Record<string, any>>('SELECT * FROM settings_hook_runs WHERE id = ?', runId)!;
}

/** Run every enabled hook of `event` (sequentially, in creation order). Never throws. */
export async function runHooks(event: string, ctx: HookContext) {
  try {
    const hooks = all<HookRow>('SELECT * FROM settings_hooks WHERE event = ? AND enabled = 1 ORDER BY id', event);
    for (const h of hooks) await runHook(h, ctx);
  } catch (err) {
    console.error(`[settings] hooks for ${event} failed`, err);
  }
}

function view(h: HookRow) {
  const check = sys.isLinux ? checkScript(h.script_path) : null;
  return {
    id: h.id,
    name: h.name,
    event: h.event,
    phase: phaseOf(h.event),
    script_path: h.script_path,
    timeout_seconds: h.timeout_seconds,
    enabled: !!h.enabled,
    last_run_at: h.last_run_at,
    last_status: h.last_status,
    last_exit_code: h.last_exit_code,
    created_at: h.created_at,
    updated_at: h.updated_at,
    /** linux: result of the safety check of the script file right now; sim: always null */
    script_ok: check ? check.ok : null,
    script_problem: check && !check.ok ? check.reason : null,
  };
}

export const hookSchema = z.object({
  name: zText(80, 1),
  event: z.string().refine((v) => EVENT_KEYS.includes(v), { message: 'Kejadian tidak dikenal. / Unknown event.' }),
  script_path: z.string().trim(),
  timeout_seconds: z.coerce.number().int().min(1).max(300).default(30),
  enabled: z.boolean().default(true),
}).strict();

/** PUT body: like hookSchema but without defaults, so omitted fields keep their stored value. */
export const hookUpdateSchema = z
  .object({
    name: zText(80, 1),
    event: hookSchema.shape.event,
    script_path: z.string().trim(),
    timeout_seconds: z.coerce.number().int().min(1).max(300),
    enabled: z.boolean(),
  })
  .partial()
  .strict();

export function assertScript(p: string) {
  const problem = pathProblem(p);
  if (problem) throw httpError.badRequest(problem, { fields: { script_path: 'invalid_path' } });
  if (sys.isLinux) {
    const chk = checkScript(p);
    if (!chk.ok) throw httpError.badRequest(chk.reason, { fields: { script_path: 'unsafe_script' } });
  }
}

export function registerHooks(app: FastifyInstance) {
  const H = '/admin/settings/hooks';

  app.get(H, async (req) => {
    requireRole(req, 'super_admin');
    const items = all<HookRow>('SELECT * FROM settings_hooks ORDER BY event, id').map(view);
    return {
      items,
      events: HOOK_EVENTS.map((e) => ({ event: e.event, phase: e.phase, label: tr(req, e.label), variables: e.variables })),
      executes: sys.isLinux,
      note: sys.isLinux
        ? null
        : tr(req, m('Mode simulasi: skrip tidak dijalankan sungguhan; setiap pemicu hanya dicatat sebagai uji coba.', 'Simulation mode: scripts are not really executed; every trigger is only recorded.')),
    };
  });

  app.get(`${H}/runs`, async (req) => {
    requireRole(req, 'super_admin');
    const q = parse(z.object({ ...zPage, hookId: z.coerce.number().int().positive().optional(), status: z.enum(['ok', 'failed', 'timeout', 'blocked', 'simulated']).optional() }), req.query, req);
    const where: string[] = ['1=1'];
    const params: (string | number)[] = [];
    if (q.hookId) {
      where.push('r.hook_id = ?');
      params.push(q.hookId);
    }
    if (q.status) {
      where.push('r.status = ?');
      params.push(q.status);
    }
    const w = where.join(' AND ');
    const total = Number(scalar(`SELECT COUNT(*) FROM settings_hook_runs r WHERE ${w}`, ...params));
    const rows = all<Record<string, any>>(
      `SELECT r.*, h.name AS hook_name, h.script_path FROM settings_hook_runs r JOIN settings_hooks h ON h.id = r.hook_id WHERE ${w} ORDER BY r.id DESC LIMIT ? OFFSET ?`,
      ...params,
      q.perPage,
      (q.page - 1) * q.perPage,
    );
    return { items: rows.map((r) => ({ ...r, simulated: bool(r.simulated), is_test: bool(r.is_test), context: json(r.context, {}) })), ...pageMeta(total, q.page, q.perPage) };
  });

  app.post(H, async (req, reply) => {
    const user = requireRole(req, 'super_admin');
    const body = parse(hookSchema, req.body, req);
    if (Number(scalar('SELECT COUNT(*) FROM settings_hooks')) >= 100) throw httpError.limit(m('Jumlah hook maksimal 100.', 'You can have at most 100 hooks.'));
    assertScript(body.script_path);
    if (get('SELECT id FROM settings_hooks WHERE event = ? AND script_path = ?', body.event, body.script_path)) {
      throw httpError.conflict(m('Hook dengan kejadian dan skrip yang sama sudah ada.', 'A hook with the same event and script already exists.'));
    }
    const id = insert('settings_hooks', { ...body, created_by: user.id });
    audit(req, 'settings.hook.create', { target: body.script_path, details: { id, event: body.event, enabled: body.enabled } });
    reply.code(201);
    return view(get<HookRow>('SELECT * FROM settings_hooks WHERE id = ?', id)!);
  });

  const load = (req: FastifyRequest): HookRow => {
    const row = get<HookRow>('SELECT * FROM settings_hooks WHERE id = ?', idParam(req));
    if (!row) throw httpError.notFound(m('Hook tidak ditemukan.', 'Hook not found.'));
    return row;
  };

  app.put(`${H}/:id`, async (req) => {
    requireRole(req, 'super_admin');
    const hook = load(req);
    const body = parse(hookUpdateSchema, req.body, req);
    const next = { ...hook, ...body };
    if (body.script_path !== undefined || body.event !== undefined) {
      assertScript(next.script_path);
      const dup = get<{ id: number }>('SELECT id FROM settings_hooks WHERE event = ? AND script_path = ? AND id != ?', next.event, next.script_path, hook.id);
      if (dup) throw httpError.conflict(m('Hook dengan kejadian dan skrip yang sama sudah ada.', 'A hook with the same event and script already exists.'));
    }
    update('settings_hooks', hook.id, { ...body, updated_at: new Date().toISOString().slice(0, 19).replace('T', ' ') });
    audit(req, 'settings.hook.update', { target: next.script_path, details: { id: hook.id, changed: Object.keys(body) } });
    return view(load(req));
  });

  app.delete(`${H}/:id`, async (req) => {
    requireRole(req, 'super_admin');
    const hook = load(req);
    run('DELETE FROM settings_hooks WHERE id = ?', hook.id);
    audit(req, 'settings.hook.delete', { target: hook.script_path, details: { id: hook.id, event: hook.event } });
    return { ok: true };
  });

  app.post(`${H}/:id/test`, { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    requireRole(req, 'super_admin');
    const hook = load(req);
    const result = await runHook(hook, sampleContext(hook.event), { test: true });
    audit(req, 'settings.hook.test', { target: hook.script_path, details: { id: hook.id, status: result.status } });
    return { ok: result.status === 'ok' || result.status === 'simulated', run: { ...result, simulated: bool(result.simulated), is_test: true, context: json(result.context, {}) } };
  });
}
