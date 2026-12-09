/** devtools — cron jobs: rendering/installing the account user's crontab (panel lines are marked, other lines preserved). */
import { all, get, insert, run, scalar, update } from '../../core/db.ts';
import { httpError } from '../../core/http.ts';
import { sys, SysError } from '../../core/system.ts';
import type { AccountRow } from '../../core/types.ts';
import { sqlDate } from '../../core/util.ts';
import { asUser, mkdirUser, truncate } from './common.ts';
import { SimShell } from './simshell.ts';

export interface CronRow {
  id: number;
  account_id: number;
  name: string;
  schedule: string;
  command: string;
  output: 'mail' | 'discard' | 'log';
  enabled: number;
  last_run_at: string | null;
  last_exit_code: number | null;
  created_at: string;
  updated_at: string;
}

export interface CronRunRow {
  id: number;
  cron_id: number;
  account_id: number;
  trigger: string;
  exit_code: number | null;
  output: string;
  duration_ms: number;
  started_at: string;
}

/** Marker that precedes every line the panel owns. */
export const MARK = '#KP:';
export const crontabPath = (username: string) => `/var/spool/cron/crontabs/${username}`;
export const cronLogPath = (account: AccountRow, id: number) => `${account.home_dir}/.krevia/cron/job-${id}.log`;

export const PRESETS = [
  { key: 'every_minute', schedule: '* * * * *', label: { id: 'Setiap menit', en: 'Every minute' } },
  { key: 'every_5_minutes', schedule: '*/5 * * * *', label: { id: 'Setiap 5 menit', en: 'Every 5 minutes' } },
  { key: 'every_15_minutes', schedule: '*/15 * * * *', label: { id: 'Setiap 15 menit', en: 'Every 15 minutes' } },
  { key: 'every_30_minutes', schedule: '*/30 * * * *', label: { id: 'Setiap 30 menit', en: 'Every 30 minutes' } },
  { key: 'hourly', schedule: '0 * * * *', label: { id: 'Setiap jam', en: 'Hourly' } },
  { key: 'every_6_hours', schedule: '0 */6 * * *', label: { id: 'Setiap 6 jam', en: 'Every 6 hours' } },
  { key: 'daily', schedule: '0 2 * * *', label: { id: 'Setiap hari pukul 02.00', en: 'Daily at 02:00' } },
  { key: 'weekly', schedule: '0 3 * * 0', label: { id: 'Setiap Minggu pukul 03.00', en: 'Weekly on Sunday at 03:00' } },
  { key: 'monthly', schedule: '0 4 1 * *', label: { id: 'Setiap tanggal 1 pukul 04.00', en: 'Monthly on the 1st at 04:00' } },
  { key: 'yearly', schedule: '0 5 1 1 *', label: { id: 'Setiap 1 Januari pukul 05.00', en: 'Yearly on 1 January at 05:00' } },
];

export function normalizeSchedule(s: string): string {
  return s.trim().replace(/\s+/g, ' ');
}

/** `* * * * *` style schedules that fire at least every minute. */
export function isEveryMinute(schedule: string): boolean {
  return /^(\*|\*\/1) \* \* \* \*$/.test(schedule);
}

/** Remove every panel-owned line (marker + the line after it) and keep everything else untouched. */
export function stripPanelLines(text: string): string {
  const src = text.split('\n');
  const out: string[] = [];
  for (let i = 0; i < src.length; i++) {
    if (src[i].startsWith(MARK)) {
      i += 1; // the owned line follows its marker
      continue;
    }
    out.push(src[i]);
  }
  while (out.length && out[out.length - 1].trim() === '') out.pop();
  return out.join('\n');
}

/**
 * The crontab command part. Output redirection is done with a leading `exec` so it covers every command of an
 * `a && b; c` chain and still works when the user's command ends with a `# comment` or `&`.
 */
export function commandLine(account: AccountRow, job: Pick<CronRow, 'id' | 'command' | 'output'>): string {
  const cmd = job.command.replace(/%/g, '\\%');
  if (job.output === 'mail') return cmd;
  const target = job.output === 'discard' ? '/dev/null' : cronLogPath(account, job.id);
  return `exec >>${target} 2>&1; ${cmd}`;
}

export function renderCrontab(account: AccountRow, foreign: string, jobs: CronRow[], mailto: string, suspended: boolean): string {
  const parts: string[] = [];
  const keep = foreign.replace(/\s+$/, '');
  if (keep) parts.push(keep, '');
  if (jobs.length) {
    parts.push(`${MARK}mailto`, `MAILTO="${mailto.replace(/["\\\n]/g, '')}"`);
    for (const job of jobs) {
      const label = (job.name || `job ${job.id}`).replace(/[\r\n]/g, ' ').slice(0, 80);
      const line = `${job.schedule} ${commandLine(account, job)}`;
      if (job.enabled && !suspended) parts.push(`${MARK}${job.id} ${label}`, line);
      else parts.push(`${MARK}${job.id} off ${label}`, `#${line}`);
    }
  }
  return `${parts.join('\n')}\n`.replace(/^\n+/, '');
}

export async function readCrontab(account: AccountRow): Promise<string> {
  if (sys.isSim) return (await sys.readFile(crontabPath(account.username))) ?? '';
  const r = await sys.exec('crontab', ['-u', account.username, '-l'], { accountId: account.id, allowFail: true });
  return r.code === 0 ? r.stdout : '';
}

export function getMailto(account: AccountRow): { mailto: string; effective: string } {
  const row = get<{ mailto: string }>('SELECT mailto FROM devtools_cron_settings WHERE account_id = ?', account.id);
  const owner = get<{ email: string }>('SELECT email FROM users WHERE id = ?', account.owner_id);
  const mailto = row?.mailto ?? '';
  return { mailto, effective: mailto || owner?.email || '' };
}

/** Render the account's crontab from the DB and install it (previous crontab stays active when the system rejects it). */
export async function syncCrontab(account: AccountRow) {
  const jobs = all<CronRow>('SELECT * FROM devtools_cron WHERE account_id = ? ORDER BY id', account.id);
  const current = await readCrontab(account);
  const foreign = stripPanelLines(current);
  if (!jobs.length) return removeAllCron(account); // nothing of ours left: keep only foreign lines (or remove the crontab)
  const content = renderCrontab(account, foreign, jobs, getMailto(account).effective, account.status === 'suspended');
  if (jobs.some((j) => j.output === 'log')) await mkdirUser(account, `${account.home_dir}/.krevia/cron`);
  try {
    await sys.exec('crontab', ['-u', account.username, '-'], { accountId: account.id, input: content, simulate: () => ({ stdout: '' }) });
  } catch (err) {
    if (err instanceof SysError) {
      throw httpError.conflict({
        id: `Crontab ditolak oleh sistem, perubahan dibatalkan: ${truncate((err.stderr || err.message).trim(), 300)}`,
        en: `The system rejected the crontab, the change was cancelled: ${truncate((err.stderr || err.message).trim(), 300)}`,
      });
    }
    throw err;
  }
  if (sys.isSim) await sys.writeFile(crontabPath(account.username), content, { mode: 0o600, mkdir: true });
}

export function getCron(account: AccountRow, id: number | string): CronRow {
  const row = get<CronRow>('SELECT * FROM devtools_cron WHERE id = ? AND account_id = ?', Number(id), account.id);
  if (!row) throw httpError.notFound({ id: 'Cron job tidak ditemukan.', en: 'Cron job not found.' });
  return row;
}

export const countCron = (accountId: number) => Number(scalar('SELECT COUNT(*) FROM devtools_cron WHERE account_id = ?', accountId));

export function presentCron(row: CronRow, account?: AccountRow) {
  const warnings: { id: string; en: string }[] = [];
  if (isEveryMinute(row.schedule)) warnings.push({ id: 'Jadwal setiap menit dapat membebani server. Pertimbangkan interval yang lebih jarang.', en: 'A job that runs every minute can load the server. Consider a longer interval.' });
  return {
    id: row.id,
    name: row.name,
    schedule: row.schedule,
    command: row.command,
    output: row.output,
    enabled: !!row.enabled,
    last_run_at: row.last_run_at,
    last_exit_code: row.last_exit_code,
    log_path: row.output === 'log' && account ? `.krevia/cron/job-${row.id}.log` : null,
    warnings,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/** Run a job now (manual run) as the account user; the result is stored in the run log. */
export async function runCronNow(account: AccountRow, job: CronRow, trigger = 'manual'): Promise<CronRunRow> {
  const started = Date.now();
  let code = 0;
  let output = '';
  if (sys.isSim) {
    const shell = new SimShell({ account });
    const res = await shell.run(job.command);
    code = res.code;
    output = res.out;
  } else {
    const r = await asUser(account, '/bin/sh', ['-c', job.command], { timeoutMs: 120_000, allowFail: true, accountId: account.id });
    code = r.code;
    output = `${r.stdout}${r.stderr ? `${r.stdout && !r.stdout.endsWith('\n') ? '\n' : ''}${r.stderr}` : ''}`;
  }
  const id = insert('devtools_cron_runs', {
    cron_id: job.id,
    account_id: account.id,
    trigger,
    exit_code: code,
    output: truncate(output, 20_000),
    duration_ms: Date.now() - started,
  });
  update('devtools_cron', job.id, { last_run_at: sqlDate(), last_exit_code: code });
  run('DELETE FROM devtools_cron_runs WHERE cron_id = ? AND id NOT IN (SELECT id FROM devtools_cron_runs WHERE cron_id = ? ORDER BY id DESC LIMIT 20)', job.id, job.id);
  return get<CronRunRow>('SELECT * FROM devtools_cron_runs WHERE id = ?', id)!;
}

export async function removeAllCron(account: AccountRow) {
  const current = await readCrontab(account);
  if (!current.includes(MARK)) return;
  const foreign = stripPanelLines(current);
  if (foreign.trim()) {
    await sys.exec('crontab', ['-u', account.username, '-'], { accountId: account.id, input: `${foreign}\n`, simulate: () => ({ stdout: '' }), allowFail: true });
    if (sys.isSim) await sys.writeFile(crontabPath(account.username), `${foreign}\n`, { mode: 0o600, mkdir: true });
  } else {
    await sys.exec('crontab', ['-u', account.username, '-r'], { accountId: account.id, allowFail: true });
    if (sys.isSim) await sys.remove(crontabPath(account.username)).catch(() => {});
  }
}
