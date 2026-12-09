/** Shared helpers: panel-timezone buckets, date ranges, log tailing. */
import { open } from 'node:fs/promises';
import { get as dbGet } from '../../core/db.ts';
import { httpError, type Msg } from '../../core/http.ts';
import { enqueue, getJob, serializeJob, type JobRow } from '../../core/jobs.ts';
import { getSetting, type ServerSettings } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';

export const msg = (id: string, en: string): Msg => ({ id, en });
export const MB = 1024 * 1024;

/** FNV-1a 32 bit hash (stable seeds for the simulator). */
export function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export const round1 = (n: number) => Math.round(n * 10) / 10;
export const round2 = (n: number) => Math.round(n * 100) / 100;

// ---------------------------------------------------------------- timezone buckets
const formatters = new Map<string, Intl.DateTimeFormat>();
const hourCache = new Map<string, string>();

export function panelTz(): string {
  const tz = getSetting<ServerSettings>('server')?.timezone || 'Asia/Jakarta';
  if (formatters.has(tz)) return tz;
  try {
    formatters.set(
      tz,
      new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }),
    );
    return tz;
  } catch {
    return 'UTC';
  }
}

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
    formatters.set(tz, f);
  }
  return f;
}

/** 'YYYY-MM-DD HH' of an epoch (ms) in the panel timezone. */
export function hourKey(ms: number): string {
  const tz = panelTz();
  const eh = Math.floor(ms / 3_600_000);
  const ck = `${tz}|${eh}`;
  let v = hourCache.get(ck);
  if (v) return v;
  const parts: Record<string, string> = {};
  for (const p of formatter(tz).formatToParts(new Date(eh * 3_600_000))) parts[p.type] = p.value;
  v = `${parts.year}-${parts.month}-${parts.day} ${parts.hour === '24' ? '00' : parts.hour}`;
  if (hourCache.size > 20_000) hourCache.clear();
  hourCache.set(ck, v);
  return v;
}

export const dayOf = (hour: string) => hour.slice(0, 10);
export const today = (ms = Date.now()) => dayOf(hourKey(ms));

function parseDay(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}
export function addDays(day: string, n: number): string {
  const d = parseDay(day);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function dayDiff(from: string, to: string): number {
  return Math.round((parseDay(to).getTime() - parseDay(from).getTime()) / 86_400_000);
}
export function listDays(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 800; d = addDays(d, 1)) out.push(d);
  return out;
}
export function listHours(fromDay: string, toDay: string): string[] {
  const out: string[] = [];
  for (const d of listDays(fromDay, toDay)) for (let h = 0; h < 24; h++) out.push(`${d} ${String(h).padStart(2, '0')}`);
  return out;
}
export const monthOf = (day: string) => day.slice(0, 7);
export function monthBounds(month: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}
export const isDay = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(parseDay(s).getTime()) && parseDay(s).toISOString().slice(0, 10) === s;
export const isMonth = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

export interface Range {
  key: string;
  from: string;
  to: string;
  days: number;
  prevFrom: string;
  prevTo: string;
}

export const RANGE_KEYS = ['today', 'yesterday', '7d', '30d', '90d', 'month', 'last_month', 'year', 'custom'] as const;

/** Resolve ?range=today|yesterday|7d|30d|90d|month|last_month|year or ?from=&to= into inclusive day bounds. */
export function resolveRange(q: Record<string, unknown>, def = '7d'): Range {
  const t = today();
  let key = String(q.range ?? (q.from || q.to ? 'custom' : def));
  let from = t;
  let to = t;
  if (q.from || q.to || key === 'custom') {
    if (!isDay(q.from) || !isDay(q.to)) {
      throw httpError.badRequest(msg('Tanggal tidak valid. Gunakan format TTTT-BB-HH, misalnya 2026-03-01.', 'Invalid date. Use the format YYYY-MM-DD, for example 2026-03-01.'));
    }
    if (q.from > q.to) throw httpError.badRequest(msg('Tanggal mulai tidak boleh setelah tanggal akhir.', 'The start date cannot be after the end date.'));
    if (dayDiff(q.from, q.to) > 399) throw httpError.badRequest(msg('Rentang tanggal maksimal 400 hari.', 'The date range can be at most 400 days.'));
    from = q.from;
    to = q.to;
    key = 'custom';
  } else {
    switch (key) {
      case 'today':
        break;
      case 'yesterday':
        from = to = addDays(t, -1);
        break;
      case '7d':
        from = addDays(t, -6);
        break;
      case '30d':
        from = addDays(t, -29);
        break;
      case '90d':
        from = addDays(t, -89);
        break;
      case 'year':
        from = addDays(t, -364);
        break;
      case 'month':
        from = `${monthOf(t)}-01`;
        break;
      case 'last_month': {
        const b = monthBounds(addMonths(monthOf(t), -1));
        from = b.from;
        to = b.to;
        break;
      }
      default:
        throw httpError.badRequest(msg('Rentang waktu tidak dikenal.', 'Unknown time range.'));
    }
  }
  const days = dayDiff(from, to) + 1;
  return { key, from, to, days, prevFrom: addDays(from, -days), prevTo: addDays(from, -1) };
}

// ---------------------------------------------------------------- log tailing
export interface TailResult {
  lines: string[];
  size: number;
  /** more matching lines exist before the returned ones */
  truncated: boolean;
  exists: boolean;
}

/** Last `limit` lines of a (server path) file that satisfy `match`, scanning at most `maxBytes` from the end. */
export async function tailLines(serverPath: string, opts: { limit: number; match?: (line: string) => boolean; maxBytes?: number }): Promise<TailResult> {
  const file = sys.path(serverPath);
  let fh;
  try {
    fh = await open(file, 'r');
  } catch (e: any) {
    if (e?.code === 'ENOENT') return { lines: [], size: 0, truncated: false, exists: false };
    throw e;
  }
  try {
    const st = await fh.stat();
    const maxBytes = opts.maxBytes ?? 4 * MB;
    const start = Math.max(0, st.size - maxBytes);
    const len = st.size - start;
    const buf = Buffer.alloc(len);
    if (len > 0) await fh.read(buf, 0, len, start);
    let text = buf.toString('utf8');
    if (start > 0) {
      const nl = text.indexOf('\n');
      text = nl >= 0 ? text.slice(nl + 1) : '';
    }
    const all = text.split('\n');
    if (all.length && all[all.length - 1] === '') all.pop();
    const out: string[] = [];
    let truncated = start > 0;
    for (let i = all.length - 1; i >= 0; i--) {
      const line = all[i].replace(/\r$/, '');
      if (!line) continue;
      if (opts.match && !opts.match(line)) continue;
      if (out.length >= opts.limit) {
        truncated = true;
        break;
      }
      out.push(line);
    }
    out.reverse();
    return { lines: out, size: st.size, truncated, exists: true };
  } finally {
    await fh.close();
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const nowSql = () => new Date().toISOString().slice(0, 19).replace('T', ' ');

// ---------------------------------------------------------------- jobs
export type JobView = ReturnType<typeof serializeJob>;

/** The queued/running job of this type for this account (accountId null = server wide), if any. */
export function activeJob(type: string, accountId: number | null): JobView | null {
  const row = dbGet<JobRow>("SELECT * FROM jobs WHERE type = ? AND account_id IS ? AND status IN ('queued', 'running') ORDER BY id DESC LIMIT 1", type, accountId);
  return row ? serializeJob(row) : null;
}

export function newJob(type: string, payload: unknown, opts: { title: string; accountId: number | null; userId: number }): JobView {
  const id = enqueue(type, payload, opts);
  return getJob(id)!;
}
