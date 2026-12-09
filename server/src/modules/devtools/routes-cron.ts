/** devtools — HTTP routes of cron jobs and the account's Redis instance. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { loadAccount } from '../../core/auth.ts';
import { all, get, insert, paginate, run, scalar, update } from '../../core/db.ts';
import { accountLimits, assertLimit } from '../../core/features.ts';
import { httpError, likeTerm, listQuery, parse } from '../../core/http.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow } from '../../core/types.ts';
import { sqlDate } from '../../core/util.ts';
import { zCron, zEmail } from '../../core/validators.ts';
import {
  countCron, cronLogPath, getCron, getMailto, isEveryMinute, normalizeSchedule, presentCron, PRESETS, readCrontab, runCronNow, stripPanelLines, syncCrontab,
  type CronRow, type CronRunRow,
} from './cron.ts';
import { readUserFile, removeInHome, tailLines } from './common.ts';
import { intQuery, pid } from './routes-util.ts';
import { settings } from './common.ts';
import { controlRedis, enableRedis, flushRedis, getRedis, presentRedis, redisStats, removeRedis, resetRedisPassword, setRedisMemory } from './redis.ts';

const CRON = 'cron';
const REDIS = 'redis';

const command = z
  .string()
  .trim()
  .min(1, { message: 'Perintah wajib diisi. / The command is required.' })
  .max(2000, { message: 'Perintah terlalu panjang (maks. 2000 karakter). / The command is too long (max 2000 characters).' })
  // eslint-disable-next-line no-control-regex
  .refine((v) => !/[\u0000-\u001f\u007f]/.test(v), { message: 'Perintah harus satu baris. Untuk beberapa perintah gunakan "&&" atau skrip. / The command must be a single line. Use "&&" or a script for several commands.' });
const jobName = z.string().trim().max(80).refine((v) => !/[\u0000-\u001f\u007f]/.test(v), { message: 'Nama tidak valid. / Invalid name.' });

const createSchema = z.object({
  name: jobName.default(''),
  schedule: zCron,
  command,
  output: z.enum(['mail', 'discard', 'log']).default('mail'),
  enabled: z.boolean().default(true),
});
const patchSchema = z.object({ name: jobName.optional(), schedule: zCron.optional(), command: command.optional(), output: z.enum(['mail', 'discard', 'log']).optional(), enabled: z.boolean().optional() });

export function registerCronRoutes(app: FastifyInstance) {
  const base = '/accounts/:accountId/cron';

  app.get(base, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: CRON });
    const q = listQuery(req);
    const where = ['account_id = ?'];
    const params: (string | number)[] = [account.id];
    if (q.search) {
      where.push(`(name LIKE ? ESCAPE '\\' OR command LIKE ? ESCAPE '\\')`);
      params.push(likeTerm(q.search), likeTerm(q.search));
    }
    if (q.status === 'enabled' || q.status === 'disabled') {
      where.push('enabled = ?');
      params.push(q.status === 'enabled' ? 1 : 0);
    }
    const page = paginate<CronRow>(`SELECT * FROM devtools_cron WHERE ${where.join(' AND ')}`, params, { page: q.page, perPage: q.perPage, orderBy: 'id ASC' });
    const mail = getMailto(account);
    return { ...page, items: page.items.map((r) => presentCron(r, account)), presets: PRESETS, mailto: mail.mailto, effective_mailto: mail.effective, limit: accountLimits(account).max_cron_jobs, used: countCron(account.id) };
  });

  app.get(`${base}/crontab`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: CRON });
    const content = await readCrontab(account);
    return { content, foreign: stripPanelLines(content).trim() ? stripPanelLines(content).trim().split('\n').length : 0 };
  });

  app.put(`${base}/settings`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: CRON, write: true });
    const body = parse(z.object({ mailto: z.union([z.literal(''), zEmail]) }), req.body, req);
    const previous = get<{ mailto: string }>('SELECT mailto FROM devtools_cron_settings WHERE account_id = ?', account.id)?.mailto ?? null;
    run('INSERT INTO devtools_cron_settings (account_id, mailto, updated_at) VALUES (?, ?, ?) ON CONFLICT(account_id) DO UPDATE SET mailto = excluded.mailto, updated_at = excluded.updated_at', account.id, body.mailto, sqlDate());
    try {
      if (countCron(account.id)) await syncCrontab(account);
    } catch (err) {
      if (previous === null) run('DELETE FROM devtools_cron_settings WHERE account_id = ?', account.id);
      else run('UPDATE devtools_cron_settings SET mailto = ? WHERE account_id = ?', previous, account.id);
      throw err;
    }
    audit(req, 'devtools.cron.settings', { accountId: account.id, details: { mailto: body.mailto } });
    const mail = getMailto(account);
    return { mailto: mail.mailto, effective_mailto: mail.effective };
  });

  app.post(base, async (req, reply) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: CRON, write: true });
    const body = parse(createSchema, req.body, req);
    assertLimit(account, 'max_cron_jobs', countCron(account.id));
    const schedule = normalizeSchedule(body.schedule);
    const id = insert('devtools_cron', { account_id: account.id, name: body.name, schedule, command: body.command, output: body.output, enabled: body.enabled });
    try {
      await syncCrontab(account);
    } catch (err) {
      run('DELETE FROM devtools_cron WHERE id = ?', id);
      throw err;
    }
    audit(req, 'devtools.cron.create', { accountId: account.id, target: body.name || `#${id}`, details: { schedule, output: body.output } });
    reply.code(201);
    return presentCron(getCron(account, id), account);
  });

  app.get(`${base}/:id`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: CRON });
    return presentCron(getCron(account, pid(req)), account);
  });

  app.patch(`${base}/:id`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: CRON, write: true });
    const row = getCron(account, pid(req));
    const body = parse(patchSchema, req.body, req);
    const next: Record<string, unknown> = {};
    if (body.name !== undefined) next.name = body.name;
    if (body.schedule !== undefined) next.schedule = normalizeSchedule(body.schedule);
    if (body.command !== undefined) next.command = body.command;
    if (body.output !== undefined) next.output = body.output;
    if (body.enabled !== undefined) next.enabled = body.enabled;
    if (!Object.keys(next).length) return presentCron(row, account);
    update('devtools_cron', row.id, { ...next, updated_at: sqlDate() });
    try {
      await syncCrontab(account);
    } catch (err) {
      update('devtools_cron', row.id, { name: row.name, schedule: row.schedule, command: row.command, output: row.output, enabled: row.enabled, updated_at: row.updated_at });
      throw err;
    }
    audit(req, 'devtools.cron.update', { accountId: account.id, target: row.name || `#${row.id}`, details: { fields: Object.keys(next) } });
    return presentCron(getCron(account, row.id), account);
  });

  app.delete(`${base}/:id`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: CRON, write: true });
    const row = getCron(account, pid(req));
    run('DELETE FROM devtools_cron WHERE id = ?', row.id);
    try {
      await syncCrontab(account);
    } catch (err) {
      insert('devtools_cron', { ...(row as unknown as Record<string, any>) });
      throw err;
    }
    if (row.output === 'log') await removeInHome(account, cronLogPath(account, row.id));
    audit(req, 'devtools.cron.delete', { accountId: account.id, target: row.name || `#${row.id}` });
    return { ok: true };
  });

  app.post(`${base}/:id/run`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: CRON, write: true });
    const row = getCron(account, pid(req));
    if (account.status === 'suspended') throw httpError.suspended();
    const result = await runCronNow(account, row, 'manual');
    audit(req, 'devtools.cron.run', { accountId: account.id, target: row.name || `#${row.id}`, details: { exit_code: result.exit_code } });
    return { ...result, success: result.exit_code === 0 };
  });

  app.get(`${base}/:id/runs`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: CRON });
    const row = getCron(account, pid(req));
    return { items: all<CronRunRow>('SELECT * FROM devtools_cron_runs WHERE cron_id = ? ORDER BY id DESC LIMIT 20', row.id) };
  });

  app.get(`${base}/:id/log`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: CRON });
    const row = getCron(account, pid(req));
    if (row.output !== 'log') return { available: false, lines: [] };
    const text = (await readUserFile(account, cronLogPath(account, row.id), 512 * 1024)) ?? ''; // symlink-safe, read as the user
    return { available: true, path: `.krevia/cron/job-${row.id}.log`, lines: tailLines(text, intQuery((req.query as any)?.lines, 200, 10, 1000)) };
  });

  // ------------------------------------------------------------ Redis
  const rbase = '/accounts/:accountId/redis';
  const maxMb = () => settings().redis_max_mb;

  async function overview(account: AccountRow) {
    const row = getRedis(account.id);
    if (!row) return { enabled: false, max_mb: maxMb(), default_mb: 64 };
    return { ...presentRedis(account, row), max_mb: maxMb(), stats: await redisStats(account, row) };
  }

  app.get(rbase, async (req) => overview(loadAccount(req, (req.params as any).accountId, { feature: REDIS })));

  app.post(rbase, async (req, reply) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: REDIS, write: true });
    const body = parse(z.object({ maxmemory_mb: z.coerce.number().int().min(1).max(100000).default(64) }), req.body ?? {}, req);
    const password = await enableRedis(account, body.maxmemory_mb);
    audit(req, 'devtools.redis.enable', { accountId: account.id, details: { maxmemory_mb: body.maxmemory_mb } });
    reply.code(201);
    return { ...(await overview(account)), password, password_note: { id: 'Simpan kata sandi ini sekarang — tidak akan ditampilkan lagi.', en: 'Save this password now — it will not be shown again.' } };
  });

  app.patch(rbase, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: REDIS, write: true });
    const row = getRedis(account.id);
    if (!row) throw httpError.notFound({ id: 'Redis belum diaktifkan.', en: 'Redis is not enabled.' });
    const body = parse(z.object({ maxmemory_mb: z.coerce.number().int().min(1).max(100000) }), req.body, req);
    await setRedisMemory(account, row, body.maxmemory_mb);
    audit(req, 'devtools.redis.update', { accountId: account.id, details: { maxmemory_mb: body.maxmemory_mb } });
    return overview(account);
  });

  for (const action of ['start', 'stop', 'restart'] as const) {
    app.post(`${rbase}/${action}`, async (req) => {
      const account = loadAccount(req, (req.params as any).accountId, { feature: REDIS, write: true });
      if (!getRedis(account.id)) throw httpError.notFound({ id: 'Redis belum diaktifkan.', en: 'Redis is not enabled.' });
      if (action !== 'stop' && account.status === 'suspended') throw httpError.suspended();
      await controlRedis(account, action);
      audit(req, `devtools.redis.${action}`, { accountId: account.id });
      return overview(account);
    });
  }

  app.post(`${rbase}/reset-password`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: REDIS, write: true });
    const row = getRedis(account.id);
    if (!row) throw httpError.notFound({ id: 'Redis belum diaktifkan.', en: 'Redis is not enabled.' });
    const password = await resetRedisPassword(account, row);
    audit(req, 'devtools.redis.reset_password', { accountId: account.id });
    return { password, password_note: { id: 'Simpan kata sandi ini sekarang — tidak akan ditampilkan lagi. Aplikasi Anda perlu memakai kata sandi baru.', en: 'Save this password now — it will not be shown again. Your applications must use the new password.' } };
  });

  app.post(`${rbase}/flush`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: REDIS, write: true });
    const row = getRedis(account.id);
    if (!row) throw httpError.notFound({ id: 'Redis belum diaktifkan.', en: 'Redis is not enabled.' });
    await flushRedis(account, row);
    audit(req, 'devtools.redis.flush', { accountId: account.id });
    return { ok: true };
  });

  app.delete(rbase, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: REDIS, write: true });
    if (!getRedis(account.id)) throw httpError.notFound({ id: 'Redis belum diaktifkan.', en: 'Redis is not enabled.' });
    await removeRedis(account);
    audit(req, 'devtools.redis.disable', { accountId: account.id });
    return { ok: true };
  });
}
