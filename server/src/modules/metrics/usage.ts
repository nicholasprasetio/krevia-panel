/** accounts.disk_used_mb / inodes_used / bandwidth_used_mb refresh (quota, du, sandbox walk) + limit notifications. */
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { all, get, json, run, update } from '../../core/db.ts';
import { accountLimits } from '../../core/features.ts';
import { notify } from '../../core/notify.ts';
import { sys } from '../../core/system.ts';
import type { JobContext } from '../../core/jobs.ts';
import type { AccountRow } from '../../core/types.ts';
import { hash32, MB, monthBounds, monthOf, nowSql, today } from './util.ts';
import { metricsSettings } from './ingest.ts';

export interface DiskEntry {
  name: string;
  size_mb: number;
  inodes: number;
}
export interface HomeScan {
  disk_mb: number;
  inodes: number;
  breakdown: DiskEntry[];
  method: 'quota' | 'du' | 'walk';
}

// ------------------------------------------------------------------ sim: walk the sandbox home
interface WalkResult {
  total: number;
  inodes: number;
  top: Map<string, { bytes: number; inodes: number }>;
}

async function walk(dir: string, top: WalkResult['top'], res: WalkResult, topName: string | null, budget: { n: number }): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (budget.n-- <= 0) return;
    const full = path.join(dir, e.name);
    const name = topName ?? (e.isDirectory() ? e.name : '(file di home)');
    const bucket = top.get(name) ?? { bytes: 0, inodes: 0 };
    top.set(name, bucket);
    bucket.inodes++;
    res.inodes++;
    if (e.isDirectory() && !e.isSymbolicLink()) await walk(full, top, res, name, budget);
    else {
      try {
        const st = await lstat(full);
        bucket.bytes += st.size;
        res.total += st.size;
      } catch {
        /* vanished */
      }
    }
  }
}

/** Deterministic baseline so demo accounts look used even though their sandbox home is nearly empty. */
export function simBaselineMb(account: Pick<AccountRow, 'username'>, diskLimitMb: number): number {
  const r = (hash32(account.username) % 1000) / 1000;
  return Math.round(60 + r * 0.3 * (diskLimitMb > 0 ? diskLimitMb : 3000));
}

async function walkHome(account: AccountRow, diskLimitMb: number): Promise<WalkResult> {
  const res: WalkResult = { total: 0, inodes: 1, top: new Map() };
  await walk(sys.path(account.home_dir), res.top, res, null, { n: 300_000 });
  const base = simBaselineMb(account, diskLimitMb) * MB;
  const shares: [string, number][] = [['public_html', 0.62], ['mail', 0.28], ['.cache', 0.06], ['tmp', 0.04]];
  for (const [name, share] of shares) {
    const b = res.top.get(name) ?? { bytes: 0, inodes: 0 };
    b.bytes += Math.round(base * share);
    b.inodes += Math.round((base / MB) * 40 * share);
    res.top.set(name, b);
    res.total += Math.round(base * share);
    res.inodes += Math.round((base / MB) * 40 * share);
  }
  return res;
}

export function parseDu(stdout: string): { kb: number; path: string }[] {
  const out: { kb: number; path: string }[] = [];
  for (const line of stdout.split('\n')) {
    const m = /^(\d+)\s+(.+)$/.exec(line.trim());
    if (m) out.push({ kb: Number(m[1]), path: m[2] });
  }
  return out;
}

/** Quota table by uid (repquota). Empty when quotas are not enabled. */
export async function readQuotas(): Promise<Map<number, { kb: number; inodes: number }>> {
  const res = await sys.exec('repquota', ['-a', '-u', '-n'], { allowFail: true, simulate: () => ({ stdout: '' }) });
  return res.code === 0 ? parseRepquota(res.stdout) : new Map();
}

/** `repquota -a -u -n` output -> used KiB and inodes per uid (summed over all quota filesystems). */
export function parseRepquota(stdout: string): Map<number, { kb: number; inodes: number }> {
  const map = new Map<number, { kb: number; inodes: number }>();
  for (const line of stdout.split('\n')) {
    const t = line.trim().split(/\s+/);
    const m = /^#(\d+)$/.exec(t[0] ?? '');
    if (!m || t.length < 8) continue;
    const kb = Number(t[2]);
    let idx = 5;
    if (/^[+-]/.test(t[1]) && t[1][0] === '+') idx++;
    const files = Number(t[idx]);
    if (!Number.isFinite(kb) || !Number.isFinite(files)) continue;
    // repquota -a lists every quota filesystem: add them up per uid
    const cur = map.get(Number(m[1])) ?? { kb: 0, inodes: 0 };
    map.set(Number(m[1]), { kb: cur.kb + kb, inodes: cur.inodes + files });
  }
  return map;
}

/** Measure an account home. `deep` also returns the per-directory breakdown. */
export async function scanHome(account: AccountRow, opts: { deep?: boolean; quotas?: Map<number, { kb: number; inodes: number }> } = {}): Promise<HomeScan> {
  const home = account.home_dir;
  const limits = accountLimits(account);
  const q = account.uid !== null ? opts.quotas?.get(account.uid) : undefined;
  if (q && !opts.deep) return { disk_mb: Math.ceil(q.kb / 1024), inodes: q.inodes, breakdown: [], method: 'quota' };
  const walked = sys.isSim ? await walkHome(account, limits.disk_mb) : null;
  const duSim = () => {
    if (!walked) return {};
    const lines = [...walked.top].map(([n, b]) => `${Math.ceil(b.bytes / 1024)}\t${home}/${n}`);
    lines.push(`${Math.ceil(walked.total / 1024)}\t${home}`);
    return { stdout: lines.join('\n') + '\n' };
  };
  // GNU du refuses -s together with --max-depth
  const args = opts.deep ? ['-k', '-x', '--max-depth=1', '--', home] : ['-sk', '-x', '--', home];
  const du = await sys.exec('du', args, { accountId: account.id, allowFail: true, timeoutMs: 300_000, simulate: duSim });
  const rows = parseDu(du.stdout);
  const total = rows.find((r) => r.path === home) ?? rows[rows.length - 1];
  const inode = await sys.exec('du', ['-sx', '--inodes', '--', home], {
    accountId: account.id,
    allowFail: true,
    timeoutMs: 300_000,
    simulate: () => ({ stdout: `${walked?.inodes ?? 0}\t${home}\n` }),
  });
  const inodes = Number(/^(\d+)/.exec(inode.stdout.trim())?.[1] ?? 0);
  const breakdown: DiskEntry[] = [];
  if (opts.deep) {
    let rest = total?.kb ?? 0;
    for (const r of rows) {
      if (r === total || !r.path.startsWith(`${home}/`)) continue;
      rest -= r.kb;
      breakdown.push({ name: r.path.slice(home.length + 1), size_mb: Math.round((r.kb / 1024) * 10) / 10, inodes: walked?.top.get(r.path.slice(home.length + 1))?.inodes ?? 0 });
    }
    if (rest > 0) breakdown.push({ name: '(file di home)', size_mb: Math.round((rest / 1024) * 10) / 10, inodes: 0 });
    breakdown.sort((a, b) => b.size_mb - a.size_mb);
  }
  const kb = q ? q.kb : (total?.kb ?? 0);
  return { disk_mb: Math.ceil(kb / 1024), inodes: q ? q.inodes : inodes, breakdown: breakdown.slice(0, 30), method: q ? 'quota' : sys.isSim ? 'walk' : 'du' };
}

export function bandwidthBytes(accountId: number, month = monthOf(today())): number {
  const b = monthBounds(month);
  return Number(get<{ s: number | null }>('SELECT SUM(bytes) s FROM metrics_daily WHERE account_id = ? AND day BETWEEN ? AND ?', accountId, b.from, b.to)?.s ?? 0);
}

export interface UsageResult {
  disk_mb: number;
  inodes: number;
  bandwidth_mb: number;
  method: string;
  breakdown: DiskEntry[];
}

/** Update the usage columns of one account (and, when `deep`, store the directory breakdown). */
export async function refreshAccountUsage(account: AccountRow, opts: { deep?: boolean; quotas?: Map<number, { kb: number; inodes: number }> } = {}): Promise<UsageResult> {
  const scan = await scanHome(account, opts);
  const bandwidth_mb = Math.round(bandwidthBytes(account.id) / MB);
  update('accounts', account.id, { disk_used_mb: scan.disk_mb, inodes_used: scan.inodes, bandwidth_used_mb: bandwidth_mb, usage_updated_at: nowSql() });
  if (opts.deep) {
    run(
      `INSERT INTO metrics_disk (account_id, breakdown, scanned_at) VALUES (?,?,?) ON CONFLICT(account_id) DO UPDATE SET breakdown = excluded.breakdown, scanned_at = excluded.scanned_at`,
      account.id, JSON.stringify(scan.breakdown), nowSql(),
    );
  }
  checkLimits({ ...account, disk_used_mb: scan.disk_mb, bandwidth_used_mb: bandwidth_mb, inodes_used: scan.inodes });
  return { disk_mb: scan.disk_mb, inodes: scan.inodes, bandwidth_mb, method: scan.method, breakdown: scan.breakdown };
}

/** Cheap refresh of `bandwidth_used_mb` only (no disk scan). */
export function refreshBandwidth(account: AccountRow): number {
  const bandwidth_mb = Math.round(bandwidthBytes(account.id) / MB);
  update('accounts', account.id, { bandwidth_used_mb: bandwidth_mb });
  checkLimits({ ...account, bandwidth_used_mb: bandwidth_mb });
  return bandwidth_mb;
}

export function storedBreakdown(accountId: number): { breakdown: DiskEntry[]; scanned_at: string | null } {
  const row = get<{ breakdown: string; scanned_at: string | null }>('SELECT breakdown, scanned_at FROM metrics_disk WHERE account_id = ?', accountId);
  return { breakdown: json<DiskEntry[]>(row?.breakdown, []), scanned_at: row?.scanned_at ?? null };
}

/** Refresh all accounts (timer / admin button). */
export async function refreshAllUsage(progress?: (done: number, total: number) => void): Promise<number> {
  const quotas = await readQuotas();
  const accounts = all<AccountRow>("SELECT * FROM accounts WHERE status IN ('active', 'suspended') ORDER BY id");
  let n = 0;
  for (const [i, a] of accounts.entries()) {
    try {
      await refreshAccountUsage(a, { quotas });
      n++;
    } catch {
      /* one broken home must not stop the run */
    }
    progress?.(i + 1, accounts.length);
  }
  return n;
}

/** Job `metrics.disk_scan`: deep scan of one account home (du can take minutes on large homes). */
export async function diskScanJob(ctx: JobContext<{ accountId: number }>) {
  const account = get<AccountRow>('SELECT * FROM accounts WHERE id = ?', ctx.payload.accountId);
  if (!account) throw new Error('Akun tidak ditemukan. / Account not found.');
  ctx.progress(10, 'Menghitung penggunaan disk…');
  const r = await refreshAccountUsage(account, { deep: true });
  const fresh = get<{ usage_updated_at: string | null }>('SELECT usage_updated_at FROM accounts WHERE id = ?', account.id);
  ctx.log(`${r.disk_mb} MB, ${r.inodes} inode (${r.method})`);
  return { used_mb: r.disk_mb, inodes_used: r.inodes, bandwidth_used_mb: r.bandwidth_mb, method: r.method, updated_at: fresh?.usage_updated_at ?? null, breakdown: r.breakdown };
}

/** Job `metrics.usage_refresh`: usage columns of every active/suspended account. */
export async function usageRefreshJob(ctx: JobContext) {
  const accounts = await refreshAllUsage((done, total) => {
    if (done % 10 === 0 || done === total) ctx.progress(Math.round((done / Math.max(1, total)) * 100), `${done}/${total} akun`);
  });
  return { accounts };
}

const ALERTS: { kind: string; title: string; level: 'warning' | 'danger'; pct: number; resource: 'disk' | 'bw' }[] = [
  { kind: 'disk90', pct: 90, level: 'warning', resource: 'disk', title: 'Penyimpanan hampir penuh' },
  { kind: 'disk100', pct: 100, level: 'danger', resource: 'disk', title: 'Penyimpanan penuh' },
  { kind: 'bw90', pct: 90, level: 'warning', resource: 'bw', title: 'Bandwidth bulan ini hampir habis' },
  { kind: 'bw100', pct: 100, level: 'danger', resource: 'bw', title: 'Bandwidth bulan ini melebihi kuota' },
];

/** One notification per account, threshold and month. */
export function checkLimits(account: AccountRow) {
  if (!metricsSettings().notify_limits) return;
  const limits = accountLimits(account);
  const period = monthOf(today());
  for (const a of ALERTS) {
    const limit = a.resource === 'disk' ? limits.disk_mb : limits.bandwidth_mb;
    const used = a.resource === 'disk' ? account.disk_used_mb : account.bandwidth_used_mb;
    if (limit <= 0 || (used / limit) * 100 < a.pct) continue;
    const r = run('INSERT OR IGNORE INTO metrics_alerts (account_id, kind, period) VALUES (?,?,?)', account.id, a.kind, period);
    if (!r.changes) continue;
    const body = `Akun ${account.username} memakai ${used} MB dari ${limit} MB (${Math.round((used / limit) * 100)}%).`;
    const link = `/hosting/${account.id}/metrics`;
    notify(account.owner_id, { level: a.level, title: a.title, body, link });
    if (account.reseller_id && a.pct === 100) notify(account.reseller_id, { level: a.level, title: `${a.title}: ${account.username}`, body, link });
  }
}
