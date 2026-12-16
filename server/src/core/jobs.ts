/**
 * Persistent background jobs (backups, app installs, SSL issuance, scans...).
 *
 *   registerJob('backup.create', async (ctx) => { ctx.progress(10, 'Mengarsipkan file'); ...; return { file } })
 *   const jobId = enqueue('backup.create', { accountId }, { accountId, userId: req.user.id, title: 'Backup penuh' })
 *
 * The web UI polls GET /api/jobs/:id to show progress.
 */
import { all, get, insert, json, run } from './db.ts';
import { sqlDate } from './util.ts';
import { HttpError } from './http.ts';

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

const handlers = new Map<string, JobHandler>();
let running = 0;
let timer: NodeJS.Timeout | null = null;
const CONCURRENCY = 2;

export function registerJob<P = any>(type: string, handler: JobHandler<P>) {
  handlers.set(type, handler as JobHandler);
}

export function enqueue(
  type: string,
  payload: unknown,
  opts: { title?: string; accountId?: number | null; userId?: number | null; runAfter?: Date } = {},
): number {
  const id = insert('jobs', {
    type,
    title: opts.title ?? type,
    payload: payload ?? {},
    account_id: opts.accountId ?? null,
    user_id: opts.userId ?? null,
    run_after: sqlDate(opts.runAfter ?? new Date()),
  });
  setImmediate(tick);
  return id;
}

export function getJob(id: number) {
  const row = get<JobRow>('SELECT * FROM jobs WHERE id = ?', id);
  return row ? serializeJob(row) : null;
}

export function serializeJob(row: JobRow) {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    status: row.status,
    progress: row.progress,
    message: row.message,
    log: row.log,
    result: json(row.result, null),
    error: row.error,
    account_id: row.account_id,
    user_id: row.user_id,
    created_at: row.created_at,
    started_at: row.started_at,
    finished_at: row.finished_at,
  };
}

/** Wait for a job to finish (used by tests and synchronous API calls). */
export async function waitForJob(id: number, timeoutMs = 120_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const job = getJob(id);
    if (job && (job.status === 'done' || job.status === 'failed' || job.status === 'cancelled')) return job;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Job ${id} timed out`);
}

async function runJob(row: JobRow) {
  const handler = handlers.get(row.type);
  running++;
  run(`UPDATE jobs SET status = 'running', started_at = ?, progress = 0 WHERE id = ?`, sqlDate(), row.id);
  let logBuffer = row.log ?? '';
  const ctx: JobContext = {
    id: row.id,
    payload: json(row.payload, {}),
    accountId: row.account_id,
    userId: row.user_id,
    progress(percent, message) {
      run('UPDATE jobs SET progress = ?, message = COALESCE(?, message) WHERE id = ?', Math.max(0, Math.min(100, Math.round(percent))), message ?? null, row.id);
      if (message) ctx.log(message);
    },
    log(line) {
      logBuffer += `[${new Date().toISOString().slice(11, 19)}] ${line}\n`;
      if (logBuffer.length > 200_000) logBuffer = logBuffer.slice(-150_000);
      run('UPDATE jobs SET log = ? WHERE id = ?', logBuffer, row.id);
    },
  };
  try {
    if (!handler) throw new Error(`No handler registered for job type "${row.type}"`);
    const result = await handler(ctx);
    run(
      `UPDATE jobs SET status = 'done', progress = 100, result = ?, finished_at = ? WHERE id = ?`,
      JSON.stringify(result ?? null),
      sqlDate(),
      row.id,
    );
  } catch (err) {
    // Customer-facing errors are bilingual (HttpError.msg): keep both halves so the Background jobs page is readable in Indonesian too.
    const message =
      err instanceof HttpError && typeof err.msg !== 'string' && err.msg.id !== err.msg.en
        ? `${err.msg.id} / ${err.msg.en}`
        : err instanceof Error
          ? err.message
          : String(err);
    ctx.log(`ERROR: ${message}`);
    run(`UPDATE jobs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?`, message, sqlDate(), row.id);
  } finally {
    running--;
    setImmediate(tick);
  }
}

function tick() {
  while (running < CONCURRENCY) {
    const row = get<JobRow>(
      `SELECT * FROM jobs WHERE status = 'queued' AND run_after <= ? ORDER BY id LIMIT 1`,
      sqlDate(),
    );
    if (!row) return;
    // claim atomically
    const claimed = run(`UPDATE jobs SET status = 'running' WHERE id = ? AND status = 'queued'`, row.id).changes;
    if (claimed) void runJob(row);
  }
}

export function startJobWorker() {
  // Jobs that were running when the process stopped cannot be resumed.
  run(`UPDATE jobs SET status = 'failed', error = 'Interrupted by panel restart', finished_at = ? WHERE status = 'running'`, sqlDate());
  timer = setInterval(tick, 1000);
  timer.unref();
  tick();
}

export function stopJobWorker() {
  if (timer) clearInterval(timer);
}

export function recentJobs(where: string, params: unknown[], limit = 20) {
  return all<JobRow>(`SELECT * FROM jobs WHERE ${where} ORDER BY id DESC LIMIT ${Number(limit)}`, ...(params as any[])).map(serializeJob);
}
