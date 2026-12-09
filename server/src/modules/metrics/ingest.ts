/** Incremental reader of nginx access logs -> aggregate tables. */
import { open, stat } from 'node:fs/promises';
import { all, get, run, tx } from '../../core/db.ts';
import type { JobContext } from '../../core/jobs.ts';
import { getSetting } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import { accessLogPath } from '../../core/webserver.ts';
import { applyHits, parseAccessLine, type Hit } from './logparse.ts';
import { simulateTraffic } from './simlog.ts';
import { MB, nowSql } from './util.ts';

export interface MetricsSettings {
  /** sim mode only: generate synthetic traffic for active accounts */
  sim_traffic: boolean;
  /** retention of the 1-minute server samples */
  sample_days: number;
  /** notify customers at 90% / 100% of disk and bandwidth */
  notify_limits: boolean;
  /** max log bytes processed per domain per run */
  ingest_max_mb: number;
}

export const METRICS_DEFAULTS: MetricsSettings = { sim_traffic: true, sample_days: 30, notify_limits: true, ingest_max_mb: 32 };
export const metricsSettings = (): MetricsSettings => ({ ...METRICS_DEFAULTS, ...getSetting<Partial<MetricsSettings>>('metrics', {}) });

export interface SiteRow {
  id: number;
  account_id: number;
  name: string;
  username: string;
  account_status: string;
}

/** Sites that own an access log (aliases are served — and logged — by their parent site). */
export function listSites(filter: { accountId?: number; domainId?: number } = {}): SiteRow[] {
  const where = ["d.type != 'alias'"];
  const params: number[] = [];
  if (filter.accountId) {
    where.push('d.account_id = ?');
    params.push(filter.accountId);
  }
  if (filter.domainId) {
    where.push('d.id = ?');
    params.push(filter.domainId);
  }
  return all<SiteRow>(
    `SELECT d.id, d.account_id, d.name, a.username, a.status AS account_status FROM domains d JOIN accounts a ON a.id = d.account_id
     WHERE ${where.join(' AND ')} ORDER BY d.id`,
    ...params,
  );
}

const inodeOf = (st: { dev: number | bigint; ino: number | bigint }) => `${st.dev}:${st.ino}`;

async function readRange(file: string, from: number, len: number): Promise<Buffer> {
  const fh = await open(file, 'r');
  try {
    const buf = Buffer.alloc(len);
    const { bytesRead } = await fh.read(buf, 0, len, from);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

export interface IngestResult {
  lines: number;
  hits: number;
  bytes: number;
  skipped: number;
}

/** Consume [offset, end) of a file in <= 4 MB chunks. Returns new offset. */
async function consume(site: SiteRow, file: string, offset: number, end: number, budget: { left: number; max: number }, acc: IngestResult): Promise<number> {
  while (offset < end && budget.left > 0) {
    const want = Math.min(4 * MB, end - offset, budget.left);
    const buf = await readRange(file, offset, want);
    if (!buf.length) break;
    const lastNl = buf.lastIndexOf(0x0a);
    let used: number;
    if (lastNl < 0) {
      // incomplete last line (wait for more data) or the run budget ended mid-line (continue next run)
      if (buf.length < 4 * MB && (offset + buf.length >= end || budget.left < budget.max)) break;
      used = buf.length; // an absurdly long line (>= 4 MB or longer than the whole budget): skip it
      acc.skipped++;
    } else used = lastNl + 1;
    const hits: Hit[] = [];
    if (lastNl >= 0) {
      for (const line of buf.subarray(0, used).toString('utf8').split('\n')) {
        if (!line) continue;
        acc.lines++;
        const h = parseAccessLine(line);
        if (h) hits.push(h);
        else acc.skipped++;
      }
    }
    const next = offset + used;
    // aggregates and the new offset commit together: a crash can never count the same lines twice
    tx(() => {
      const r = applyHits(site, hits);
      acc.hits += r.hits;
      acc.bytes += r.bytes;
      run('UPDATE metrics_log_state SET offset = ?, updated_at = ? WHERE domain_id = ?', next, nowSql(), site.id);
    });
    offset = next;
    budget.left -= used;
  }
  return offset;
}

/** Read what was appended to the site's access log since the last run (handles rotation and truncation). */
export async function ingestSite(site: SiteRow, maxBytes = metricsSettings().ingest_max_mb * MB): Promise<IngestResult> {
  const acc: IngestResult = { lines: 0, hits: 0, bytes: 0, skipped: 0 };
  const logPath = accessLogPath(site.name);
  const file = sys.path(logPath);
  let st;
  try {
    st = await stat(file);
  } catch {
    return acc;
  }
  run(
    `INSERT INTO metrics_log_state (domain_id, path, inode, offset, updated_at) VALUES (?, ?, ?, 0, ?) ON CONFLICT(domain_id) DO NOTHING`,
    site.id, logPath, inodeOf(st), nowSql(),
  );
  const state = get<{ inode: string | null; offset: number }>('SELECT inode, offset FROM metrics_log_state WHERE domain_id = ?', site.id)!;
  const budget = { left: maxBytes, max: maxBytes };
  let offset = state.offset;
  const ino = inodeOf(st);
  if (state.inode && state.inode !== ino) {
    // rotated: finish the old file (now access.log.1) before starting the new one
    try {
      const rotated = `${file}.1`;
      const rst = await stat(rotated);
      if (inodeOf(rst) === state.inode && offset < rst.size) {
        const done = await consume(site, rotated, offset, rst.size, budget, acc);
        if (done < rst.size) return acc; // budget used up: keep reading the rotated file on the next run
      }
    } catch {
      /* rotated file gone (compressed or deleted): accept the gap */
    }
    offset = 0;
  } else if (st.size < offset) offset = 0; // copytruncate
  else if (!state.inode && st.size - offset > 64 * MB) offset = st.size - 64 * MB; // first run on a huge log
  run('UPDATE metrics_log_state SET inode = ?, path = ?, offset = ? WHERE domain_id = ?', ino, logPath, offset, site.id);
  await consume(site, file, offset, st.size, budget, acc);
  return acc;
}

export interface IngestSummary extends IngestResult {
  domains: number;
  errors: { domain: string; message: string }[];
  simulated: number;
}

let queue: Promise<unknown> = Promise.resolve();

/** Ingest (and in sim mode first synthesise) traffic for all sites or one account. Runs are serialised. */
export function ingestAll(opts: { accountId?: number; domainId?: number } = {}): Promise<IngestSummary> {
  const job = queue.then(() => doIngest(opts));
  queue = job.catch(() => undefined);
  return job;
}

async function doIngest(opts: { accountId?: number; domainId?: number }): Promise<IngestSummary> {
  const sum: IngestSummary = { lines: 0, hits: 0, bytes: 0, skipped: 0, domains: 0, errors: [], simulated: 0 };
  const settings = metricsSettings();
  for (const site of listSites(opts)) {
    sum.domains++;
    try {
      if (sys.isSim && settings.sim_traffic && site.account_status === 'active') {
        const s = await simulateTraffic(site);
        sum.simulated += s.lines + s.direct;
      }
      const r = await ingestSite(site);
      sum.lines += r.lines;
      sum.hits += r.hits;
      sum.bytes += r.bytes;
      sum.skipped += r.skipped;
    } catch (e: any) {
      sum.errors.push({ domain: site.name, message: String(e?.message ?? e).slice(0, 200) });
    }
  }
  return sum;
}

/** Job `metrics.ingest` (admin "read all logs now"). */
export async function ingestJob(ctx: JobContext<{ accountId?: number }>): Promise<IngestSummary> {
  ctx.progress(5, 'Membaca log akses…');
  const sum = await ingestAll(ctx.payload.accountId ? { accountId: ctx.payload.accountId } : {});
  ctx.log(`${sum.domains} domain, ${sum.lines} baris, ${sum.hits} hit, ${sum.errors.length} galat`);
  return sum;
}
