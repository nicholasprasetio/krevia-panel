import { formatBytes, formatDate, formatNumber, formatTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi } from '@/lib/query';

export type RangeKey = 'today' | 'yesterday' | '7d' | '30d' | '90d' | 'month' | 'last_month' | 'year';

export function rangeOptions() {
  return [
    { value: 'today', label: t('Hari ini', 'Today') },
    { value: 'yesterday', label: t('Kemarin', 'Yesterday') },
    { value: '7d', label: t('7 hari terakhir', 'Last 7 days') },
    { value: '30d', label: t('30 hari terakhir', 'Last 30 days') },
    { value: '90d', label: t('90 hari terakhir', 'Last 90 days') },
    { value: 'month', label: t('Bulan ini', 'This month') },
    { value: 'last_month', label: t('Bulan lalu', 'Last month') },
    { value: 'year', label: t('Tahun ini', 'This year') },
  ];
}

export interface RangeInfo { key: string; from: string; to: string; days: number }

export interface Totals {
  hits: number;
  pages: number;
  uniques: number;
  bandwidth_bytes: number;
  bots: number;
  status: { s2xx: number; s3xx: number; s4xx: number; s5xx: number };
}

export interface VisitPoint {
  t: string;
  hits: number;
  pages: number;
  bandwidth_bytes: number;
  bots: number;
  uniques?: number;
  errors_4xx: number;
  errors_5xx: number;
}

export interface VisitorsResponse {
  range: RangeInfo;
  domain: string | null;
  interval: 'hour' | 'day';
  totals: Totals;
  previous: Totals;
  series: VisitPoint[];
}

export interface TopItem {
  key: string;
  hits: number;
  bytes: number;
  percent: number;
  last_seen?: string;
  bot?: boolean;
}

export interface DomainItem { id: number; name: string; type: string }

/** Domains of the account for the domain filter (falls back to an empty list when the domains module is absent). */
export function useAccountDomains(accountId: number) {
  const q = useApi<{ items: DomainItem[] }>(`/api/accounts/${accountId}/domains`, { params: { perPage: 200 } });
  return (q.data?.items ?? []).filter((d) => d.type !== 'alias').map((d) => d.name);
}

/** % change of a value against the previous period; undefined when there is nothing to compare. */
export function pctChange(cur: number, prev: number | undefined): number | undefined {
  if (prev === undefined || prev <= 0) return undefined;
  return Math.round(((cur - prev) / prev) * 1000) / 10;
}

const SHORT = { year: undefined, day: 'numeric', month: 'short' } as const;

/** Bucket label of /visitors series: 'YYYY-MM-DD' or 'YYYY-MM-DD HH'. */
export function bucketLabel(v: string): string {
  const s = String(v);
  if (s.length > 10) return `${formatDate(s.slice(0, 10), SHORT)} ${s.slice(11, 13)}.00`;
  return formatDate(s, SHORT);
}

export function shortDay(v: string): string {
  return formatDate(String(v), SHORT);
}

export function monthLabel(m: string): string {
  return formatDate(`${m}-01`, { day: undefined, month: 'long', year: 'numeric' });
}

/** Epoch-seconds label; long ranges include the date. */
export function tsLabel(long: boolean) {
  return (ts: number) => (long ? `${formatDate(ts, SHORT)} ${formatTime(ts)}` : formatTime(ts));
}

/** Last `n` months as YYYY-MM, newest first (panel timezone). */
export function lastMonths(n: number): string[] {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit' }).formatToParts(new Date());
  let y = Number(parts.find((p) => p.type === 'year')?.value);
  let m = Number(parts.find((p) => p.type === 'month')?.value);
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m -= 1;
    if (m === 0) { m = 12; y -= 1; }
  }
  return out;
}

export function formatRate(bps: number | null | undefined): string {
  const v = Number(bps ?? 0);
  const units = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
  let i = 0;
  let x = v;
  while (x >= 1024 && i < units.length - 1) { x /= 1024; i++; }
  return `${x >= 10 || i === 0 ? Math.round(x) : formatNumber(x, { maximumFractionDigits: 1 })} ${units[i]}`;
}

/** Bytes for chart axes: no decimals from 10 units up, so long ticks ("572.2 MB") do not wrap and get clipped. */
export function chartBytes(bytes: number): string {
  let x = Math.abs(Number(bytes) || 0);
  while (x >= 1024) x /= 1024;
  return formatBytes(bytes, x >= 10 ? 0 : 1);
}
