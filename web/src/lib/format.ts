/**
 * Formatting helpers. Dates from the API are UTC strings `YYYY-MM-DD HH:MM:SS` and are shown in Asia/Jakarta.
 * All functions follow the current UI language (id-ID / en-US).
 */
import { formatDistanceToNowStrict } from 'date-fns';
import { enUS, id as idLocale } from 'date-fns/locale';
import { getLocale, intlLocale, t } from './i18n';

export const TIME_ZONE = 'Asia/Jakarta';
type DateInput = string | number | Date | null | undefined;

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Parse API dates ('YYYY-MM-DD HH:MM:SS' = UTC, ISO strings, epoch ms). Returns null when invalid. */
export function parseDate(input: DateInput): Date | null {
  if (input === null || input === undefined || input === '') return null;
  if (input instanceof Date) return isNaN(input.getTime()) ? null : input;
  if (typeof input === 'number') return new Date(input < 1e12 ? input * 1000 : input);
  let s = input.trim();
  if (DATE_ONLY.test(s)) s += 'T00:00:00Z';
  else if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(s)) s = s.replace(' ', 'T') + 'Z';
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

/** Text for "no value": an em dash. */
export const EMPTY = '—';

/** Localised "unlimited". */
export function unlimited(): string {
  return t('Tanpa batas', 'Unlimited');
}

export function formatDate(input: DateInput, opts: Intl.DateTimeFormatOptions = {}): string {
  const d = parseDate(input);
  if (!d) return EMPTY;
  const dateOnly = typeof input === 'string' && DATE_ONLY.test(input.trim());
  return new Intl.DateTimeFormat(intlLocale(), {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: dateOnly ? 'UTC' : TIME_ZONE,
    ...opts,
  }).format(d);
}

export function formatDateTime(input: DateInput, opts: Intl.DateTimeFormatOptions = {}): string {
  const d = parseDate(input);
  if (!d) return EMPTY;
  return new Intl.DateTimeFormat(intlLocale(), {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: TIME_ZONE,
    ...opts,
  }).format(d);
}

export function formatTime(input: DateInput): string {
  const d = parseDate(input);
  if (!d) return EMPTY;
  return new Intl.DateTimeFormat(intlLocale(), { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: TIME_ZONE }).format(d);
}

/** "3 menit yang lalu" / "3 minutes ago" (or "dalam 2 hari" for future dates). */
export function formatRelative(input: DateInput): string {
  const d = parseDate(input);
  if (!d) return EMPTY;
  if (Math.abs(Date.now() - d.getTime()) < 45_000) return t('baru saja', 'just now');
  return formatDistanceToNowStrict(d, { addSuffix: true, locale: getLocale() === 'en' ? enUS : idLocale });
}

export function formatNumber(n: number | null | undefined, opts: Intl.NumberFormatOptions = {}): string {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return EMPTY;
  return new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: 2, ...opts }).format(Number(n));
}

export function formatPercent(value: number | null | undefined, digits = 0): string {
  if (value === null || value === undefined) return EMPTY;
  return formatNumber(value, { maximumFractionDigits: digits }) + '%';
}

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

/** Bytes → "1,5 GB" (binary units). */
export function formatBytes(bytes: number | null | undefined, digits = 1): string {
  if (bytes === null || bytes === undefined || Number.isNaN(Number(bytes))) return EMPTY;
  let v = Math.abs(Number(bytes));
  let i = 0;
  while (v >= 1024 && i < UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  return (bytes < 0 ? '-' : '') + formatNumber(v, { maximumFractionDigits: i === 0 ? 0 : digits }) + ' ' + UNITS[i];
}

/**
 * Megabytes (the unit of package limits/usage) → "512 MB", "10 GB", "1,2 TB".
 * With `{ zeroIsUnlimited: true }` a 0 becomes "Tanpa batas".
 */
export function formatMB(mb: number | null | undefined, opts: { zeroIsUnlimited?: boolean; digits?: number } = {}): string {
  if (mb === null || mb === undefined || Number.isNaN(Number(mb))) return EMPTY;
  if (opts.zeroIsUnlimited && Number(mb) === 0) return unlimited();
  return formatBytes(Number(mb) * 1024 * 1024, opts.digits ?? 1);
}

/** A package limit (0 = unlimited): `formatLimit(50)` → "50", `formatLimit(0)` → "Tanpa batas". */
export function formatLimit(value: number | null | undefined, unit: 'count' | 'mb' = 'count'): string {
  if (value === null || value === undefined) return EMPTY;
  if (Number(value) === 0) return unlimited();
  return unit === 'mb' ? formatMB(value) : formatNumber(value);
}

/** Rupiah: "Rp 15.000" (Indonesian grouping in both languages). */
export function formatIDR(amount: number | null | undefined, opts: { decimals?: number } = {}): string {
  if (amount === null || amount === undefined || Number.isNaN(Number(amount))) return EMPTY;
  const n = new Intl.NumberFormat('id-ID', { minimumFractionDigits: opts.decimals ?? 0, maximumFractionDigits: opts.decimals ?? 0 }).format(Math.abs(Number(amount)));
  return (Number(amount) < 0 ? '-' : '') + 'Rp ' + n;
}

/** Seconds → "3 hari 4 jam" / "3d 4h" style (two largest units). */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return EMPTY;
  let s = Math.max(0, Math.floor(seconds));
  const parts: [number, string, string][] = [
    [86400, 'hari', 'd'],
    [3600, 'jam', 'h'],
    [60, 'menit', 'm'],
    [1, 'detik', 's'],
  ];
  const out: string[] = [];
  for (const [size, idl, enl] of parts) {
    if (s >= size || (size === 1 && out.length === 0)) {
      const v = Math.floor(s / size);
      s -= v * size;
      out.push(getLocale() === 'en' ? `${v}${enl}` : `${v} ${idl}`);
    }
    if (out.length === 2) break;
  }
  return out.join(' ');
}

/** Usage percentage of a limit (0 limit = unlimited → 0%). */
export function usagePercent(value: number, limit: number): number {
  if (!limit || limit <= 0) return 0;
  return Math.min(100, Math.max(0, (value / limit) * 100));
}
