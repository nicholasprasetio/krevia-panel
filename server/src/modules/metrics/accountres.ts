/** Per-account resource sampling (CPU / memory / processes / IO), the daily process log and the series API. */
import { all, get, run, tx } from '../../core/db.ts';
import { accountLimits } from '../../core/features.ts';
import { sys } from '../../core/system.ts';
import { seededRandom } from '../../core/util.ts';
import type { AccountRow } from '../../core/types.ts';
import { listProcesses, type ProcRow } from './host.ts';
import { DIURNAL } from './simlog.ts';
import { hash32, hourKey, round1 } from './util.ts';

export interface AccountSample {
  cpu_percent: number;
  mem_mb: number;
  procs: number;
  io_read_bps: number;
  io_write_bps: number;
}

export const SAMPLE_STEP = 300; // seconds

/** Deterministic synthetic sample (sim mode and demo backfill). */
export function simAccountSample(account: Pick<AccountRow, 'id' | 'username'>, limits: { cpu_percent: number; memory_mb: number; max_processes: number }, tsSec: number): AccountSample {
  const bucket = Math.floor(tsSec / SAMPLE_STEP);
  const rnd = seededRandom((hash32(account.username) ^ Math.imul(bucket, 2246822519)) >>> 0);
  let base = 3 + ((hash32(account.username) % 1000) / 1000) * 24;
  if (limits.cpu_percent > 0) base = Math.min(base, limits.cpu_percent * 0.55);
  const h = Number(hourKey(tsSec * 1000).slice(11, 13));
  let cpu = base * DIURNAL[h] * (0.6 + rnd() * 0.8);
  if (rnd() < 0.015) cpu *= 3 + rnd() * 2;
  if (limits.cpu_percent > 0) cpu = Math.min(cpu, limits.cpu_percent);
  let mem = 90 + base * 9 * (0.8 + rnd() * 0.4);
  if (limits.memory_mb > 0) mem = Math.min(mem, limits.memory_mb * (0.7 + rnd() * 0.2));
  let procs = 2 + Math.round(cpu / 9) + Math.floor(rnd() * 3);
  if (limits.max_processes > 0) procs = Math.min(procs, limits.max_processes);
  return {
    cpu_percent: round1(cpu),
    mem_mb: round1(mem),
    procs,
    io_read_bps: Math.round(8000 * (0.3 + rnd()) * DIURNAL[h] * (base / 10 + 0.5)),
    io_write_bps: Math.round(24000 * (0.3 + rnd()) * DIURNAL[h] * (base / 10 + 0.5)),
  };
}

const prevAcc = new Map<number, { at: number; cpuSec: number; rd: number; wr: number }>();

async function readCgroup(uid: number): Promise<{ cpuSec: number; memMb: number; pids: number; rd: number; wr: number } | null> {
  const base = `/sys/fs/cgroup/user.slice/user-${uid}.slice`;
  const cpuStat = await sys.readFile(`${base}/cpu.stat`);
  if (cpuStat === null) return null;
  const usec = Number(/usage_usec (\d+)/.exec(cpuStat)?.[1] ?? 0);
  const mem = Number((await sys.readFile(`${base}/memory.current`))?.trim() ?? 0);
  const pids = Number((await sys.readFile(`${base}/pids.current`))?.trim() ?? 0);
  let rd = 0, wr = 0;
  for (const line of ((await sys.readFile(`${base}/io.stat`)) ?? '').split('\n')) {
    rd += Number(/rbytes=(\d+)/.exec(line)?.[1] ?? 0);
    wr += Number(/wbytes=(\d+)/.exec(line)?.[1] ?? 0);
  }
  return { cpuSec: usec / 1e6, memMb: mem / 1048576, pids, rd, wr };
}

async function liveSample(account: AccountRow, procs: ProcRow[]): Promise<AccountSample> {
  const uid = account.uid;
  const mine = procs.filter((p) => uid !== null && p.uid === uid);
  const now = Date.now();
  const cg = uid !== null && sys.isLinux ? await readCgroup(uid) : null;
  const cpuSec = cg ? cg.cpuSec : mine.reduce((a, p) => a + p.cputimes, 0);
  const prev = prevAcc.get(account.id);
  prevAcc.set(account.id, { at: now, cpuSec, rd: cg?.rd ?? 0, wr: cg?.wr ?? 0 });
  const dt = prev ? (now - prev.at) / 1000 : 0;
  const cpu = prev && dt >= 5 && cpuSec >= prev.cpuSec ? ((cpuSec - prev.cpuSec) / dt) * 100 : mine.reduce((a, p) => a + p.cpu, 0);
  return {
    cpu_percent: round1(cpu),
    mem_mb: round1(cg ? cg.memMb : mine.reduce((a, p) => a + p.rss_mb, 0)),
    procs: cg ? cg.pids : mine.length,
    io_read_bps: cg && prev && dt >= 5 ? Math.round(Math.max(0, cg.rd - prev.rd) / dt) : 0,
    io_write_bps: cg && prev && dt >= 5 ? Math.round(Math.max(0, cg.wr - prev.wr) / dt) : 0,
  };
}

export function insertSample(accountId: number, ts: number, s: AccountSample) {
  run(
    'INSERT OR REPLACE INTO metrics_account_samples (account_id, ts, cpu_percent, mem_mb, procs, io_read_bps, io_write_bps) VALUES (?,?,?,?,?,?,?)',
    accountId, ts, s.cpu_percent, s.mem_mb, s.procs, s.io_read_bps, s.io_write_bps,
  );
}

/** Sample every active account and write the process log. Returns the number of accounts sampled. */
export async function sampleAccounts(): Promise<number> {
  const accounts = all<AccountRow>("SELECT * FROM accounts WHERE status = 'active'");
  const procs = await listProcesses();
  const ts = Math.floor(Date.now() / 1000 / SAMPLE_STEP) * SAMPLE_STEP;
  for (const a of accounts) {
    const sample = sys.isSim ? simAccountSample(a, accountLimits(a), ts) : await liveSample(a, procs);
    insertSample(a.id, ts, sample);
  }
  logProcesses(procs, accounts, ts);
  const cutoff = ts - 14 * 86400;
  run('DELETE FROM metrics_account_samples WHERE ts < ?', cutoff);
  run('DELETE FROM metrics_proc_log WHERE ts < ?', cutoff);
  return accounts.length;
}

function logProcesses(procs: ProcRow[], accounts: AccountRow[], ts: number) {
  const byUid = new Map(accounts.filter((a) => a.uid !== null).map((a) => [a.uid!, a]));
  const rows = procs
    .filter((p) => byUid.has(p.uid))
    .sort((a, b) => b.cpu - a.cpu || b.rss_mb - a.rss_mb)
    .slice(0, 25);
  const day = hourKey(ts * 1000).slice(0, 10);
  tx(() => {
    for (const p of rows) {
      const a = byUid.get(p.uid)!;
      run('INSERT INTO metrics_proc_log (ts, day, account_id, username, command, cpu, mem_mb) VALUES (?,?,?,?,?,?,?)', ts, day, a.id, a.username, p.args.slice(0, 160), p.cpu, p.rss_mb);
    }
  });
}

export const RESOURCE_RANGES: Record<string, number> = { '1h': 3600, '6h': 6 * 3600, '24h': 86400, '3d': 3 * 86400, '7d': 7 * 86400, '14d': 14 * 86400 };

export function accountSeries(accountId: number, range: string) {
  const span = RESOURCE_RANGES[range];
  const end = Math.floor(Date.now() / 1000);
  const start = end - span;
  const bucket = Math.max(SAMPLE_STEP, Math.ceil(span / 288 / SAMPLE_STEP) * SAMPLE_STEP);
  const points = all(
    `SELECT (ts / ?) * ? AS ts, ROUND(AVG(cpu_percent), 1) cpu_percent, ROUND(MAX(cpu_percent), 1) cpu_peak, ROUND(AVG(mem_mb), 1) mem_mb,
            ROUND(AVG(procs)) procs, ROUND(AVG(io_read_bps)) io_read_bps, ROUND(AVG(io_write_bps)) io_write_bps
     FROM metrics_account_samples WHERE account_id = ? AND ts >= ? GROUP BY ts / ? ORDER BY ts`,
    bucket, bucket, accountId, start, bucket,
  );
  const sum = get<{ cpu_avg: number | null; cpu_max: number | null; mem_avg: number | null; mem_max: number | null; procs_max: number | null; n: number }>(
    `SELECT AVG(cpu_percent) cpu_avg, MAX(cpu_percent) cpu_max, AVG(mem_mb) mem_avg, MAX(mem_mb) mem_max, MAX(procs) procs_max, COUNT(*) n
     FROM metrics_account_samples WHERE account_id = ? AND ts >= ?`,
    accountId, start,
  )!;
  return { range, from: start, to: end, bucket_seconds: bucket, points, summary: sum };
}

/** Number of samples in the range that touched a package limit (>= 95%). */
export function limitHits(accountId: number, range: string, limits: { cpu_percent: number; memory_mb: number; max_processes: number }) {
  const start = Math.floor(Date.now() / 1000) - RESOURCE_RANGES[range];
  const q = (col: string, limit: number) =>
    limit > 0 ? Number(get<{ c: number }>(`SELECT COUNT(*) c FROM metrics_account_samples WHERE account_id = ? AND ts >= ? AND ${col} >= ?`, accountId, start, limit * 0.95)?.c ?? 0) : 0;
  return { cpu: q('cpu_percent', limits.cpu_percent), memory: q('mem_mb', limits.memory_mb), processes: q('procs', limits.max_processes) };
}
