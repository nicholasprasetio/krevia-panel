/** Cron helpers: validation and a human-readable description (Indonesian / English). */
import { t } from '@/lib/i18n';

export const MACROS: Record<string, string> = {
  '@hourly': '0 * * * *',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@weekly': '0 0 * * 0',
  '@monthly': '0 0 1 * *',
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
};

const DOW_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const MON_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export function dayNames(): string[] {
  return [t('Minggu', 'Sunday'), t('Senin', 'Monday'), t('Selasa', 'Tuesday'), t('Rabu', 'Wednesday'), t('Kamis', 'Thursday'), t('Jumat', 'Friday'), t('Sabtu', 'Saturday')];
}
function monthNames(): string[] {
  return [t('Januari', 'January'), t('Februari', 'February'), t('Maret', 'March'), t('April', 'April'), t('Mei', 'May'), t('Juni', 'June'), t('Juli', 'July'), t('Agustus', 'August'), t('September', 'September'), t('Oktober', 'October'), t('November', 'November'), t('Desember', 'December')];
}

export function normalizeSchedule(raw: string): string {
  const s = raw.trim().replace(/\s+/g, ' ');
  return MACROS[s.toLowerCase()] ?? s;
}

function expand(field: string, min: number, max: number, names?: string[]): number[] | null {
  let f = field.toLowerCase();
  if (names) names.forEach((n, i) => { f = f.replace(new RegExp(n, 'g'), String(i + (names === MON_NAMES ? 1 : 0))); });
  const out = new Set<number>();
  for (const part of f.split(',')) {
    const m = /^(\*|\d+|\d+-\d+)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    let lo = min;
    let hi = max;
    if (m[1] !== '*') {
      if (m[1].includes('-')) [lo, hi] = m[1].split('-').map(Number);
      else {
        lo = Number(m[1]);
        hi = m[2] ? max : lo;
      }
    }
    const step = m[2] ? Number(m[2]) : 1;
    if (step < 1 || lo < min || hi > max || lo > hi) return null;
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return [...out].sort((a, b) => a - b);
}

function parse(raw: string) {
  const f = normalizeSchedule(raw).split(' ');
  if (f.length !== 5) return null;
  const mi = expand(f[0], 0, 59);
  const h = expand(f[1], 0, 23);
  const dom = expand(f[2], 1, 31);
  const mo = expand(f[3], 1, 12, MON_NAMES);
  const dowRaw = expand(f[4], 0, 7, DOW_NAMES);
  if (!mi || !h || !dom || !mo || !dowRaw) return null;
  const dow = [...new Set(dowRaw.map((d) => d % 7))].sort((a, b) => a - b);
  return { f, mi, h, dom, mo, dow };
}

/** Quick client-side check (the server is the authority). */
const isReboot = (raw: string) => raw.trim().toLowerCase() === '@reboot';

export function isValidSchedule(raw: string): boolean {
  return isReboot(raw) || parse(raw) !== null;
}

const pad = (n: number) => String(n).padStart(2, '0');
const list = (items: string[]) => (items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} ${t('dan', 'and')} ${items[items.length - 1]}`);

/** Human-readable text for a cron schedule, or null when it cannot be parsed. */
export function describeCron(raw: string): string | null {
  if (isReboot(raw)) return t('Setiap kali server menyala', 'Every time the server starts');
  const p = parse(raw);
  if (!p) return null;
  const [fm, fh, fdom, fmo, fdow] = p.f;
  const wildcardMi = fm === '*';
  const wildcardH = fh === '*';

  // when
  let when: string;
  let exact = false;
  const step = /^\*\/(\d+)$/.exec(fm);
  if (wildcardMi && wildcardH) when = t('Setiap menit', 'Every minute');
  else if (step && wildcardH) when = t(`Setiap ${step[1]} menit`, `Every ${step[1]} minutes`);
  else if (p.mi.length === 1 && wildcardH) when = p.mi[0] === 0 ? t('Setiap jam, tepat di awal jam', 'Every hour, on the hour') : t(`Setiap jam pada menit ke-${p.mi[0]}`, `Every hour at minute ${p.mi[0]}`);
  else if (p.mi.length === 1 && p.h.length <= 6 && !/[*/-]/.test(fh) && (exact = true)) when = t(`Pukul ${list(p.h.map((h) => `${pad(h)}:${pad(p.mi[0])}`))}`, `At ${list(p.h.map((h) => `${pad(h)}:${pad(p.mi[0])}`))}`);
  else {
    const minutePart = wildcardMi ? t('Setiap menit', 'Every minute') : step ? t(`Setiap ${step[1]} menit`, `Every ${step[1]} minutes`) : t(`Pada menit ${p.mi.join(', ')}`, `At minute ${p.mi.join(', ')}`);
    const hourStep = /^\*\/(\d+)$/.exec(fh);
    const consecutive = p.h.length > 2 && p.h.every((v, i) => i === 0 || v === p.h[i - 1] + 1);
    const hourList = consecutive ? `${pad(p.h[0])}:00–${pad(p.h[p.h.length - 1])}:59` : p.h.map(pad).join(', ');
    const hourPart = wildcardH ? '' : hourStep ? t(`, setiap ${hourStep[1]} jam`, `, every ${hourStep[1]} hours`) : t(`, pukul ${hourList}`, `, at ${hourList}`);
    when = minutePart + hourPart;
  }

  // day
  const days = dayNames();
  const dayText = (): string => {
    const domAll = fdom === '*';
    const dowAll = fdow === '*';
    if (domAll && dowAll) return t('setiap hari', 'every day');
    const dowPart = () => {
      if (p.dow.join() === '1,2,3,4,5') return t('hari kerja (Senin–Jumat)', 'weekdays (Monday–Friday)');
      if (p.dow.join() === '0,6') return t('akhir pekan (Sabtu & Minggu)', 'weekends (Saturday & Sunday)');
      return list(p.dow.map((d) => days[d]));
    };
    const domPart = () => t(`tanggal ${list(p.dom.map(String))}`, `on day ${list(p.dom.map(String))} of the month`);
    if (domAll) return t(`setiap ${dowPart()}`, `on ${dowPart()}`);
    if (dowAll) return p.dom.length === 1 ? t(`setiap tanggal ${p.dom[0]}`, `on day ${p.dom[0]} of every month`) : domPart();
    return t(`${domPart()} atau ${dowPart()}`, `${domPart()} or ${dowPart()}`);
  };
  const months = monthNames();
  const monthText = fmo === '*' ? '' : t(`, bulan ${list(p.mo.map((m) => months[m - 1]))}`, `, in ${list(p.mo.map((m) => months[m - 1]))}`);
  const everyDay = fdom === '*' && fdow === '*';
  const tail = everyDay && !exact ? '' : `, ${dayText()}`;
  return `${when}${tail}${monthText}`.replace(/^,\s*/, '');
}
