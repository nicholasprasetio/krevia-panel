import { useMemo, useState } from 'react';
import { Clock } from 'lucide-react';
import { FormField, Input, Select } from '@/components/ui';
import { cn } from '@/lib/utils';
import { t, useLocale } from '@/lib/i18n';
import { dayNames, describeCron, isValidSchedule, normalizeSchedule } from '../cron';
import type { CronPreset } from '../api';

type Freq = 'minutes' | 'hourly' | 'daily' | 'weekly' | 'monthly' | 'custom';

interface Parsed {
  freq: Freq;
  n: number;
  minute: number;
  hour: number;
  days: number[];
  dom: number;
}

const num = (s: string) => (/^\d+$/.test(s) ? Number(s) : NaN);

function detect(value: string): Parsed {
  const base: Parsed = { freq: 'custom', n: 5, minute: 0, hour: 2, days: [1], dom: 1 };
  const f = normalizeSchedule(value).split(' ');
  if (f.length !== 5) return base;
  const [mi, h, dom, mo, dow] = f;
  if (mo !== '*') return base;
  const step = /^\*\/(\d+)$/.exec(mi);
  if (h === '*' && dom === '*' && dow === '*') {
    if (mi === '*') return { ...base, freq: 'minutes', n: 1 };
    if (step) return { ...base, freq: 'minutes', n: Number(step[1]) };
    if (!Number.isNaN(num(mi))) return { ...base, freq: 'hourly', minute: num(mi) };
  }
  if (!Number.isNaN(num(mi)) && !Number.isNaN(num(h))) {
    const time = { minute: num(mi), hour: num(h) };
    if (dom === '*' && dow === '*') return { ...base, ...time, freq: 'daily' };
    if (dom === '*' && /^[0-7](,[0-7])*$/.test(dow)) return { ...base, ...time, freq: 'weekly', days: dow.split(',').map((d) => Number(d) % 7) };
    if (dow === '*' && !Number.isNaN(num(dom))) return { ...base, ...time, freq: 'monthly', dom: num(dom) };
  }
  return base;
}

const pad = (n: number) => String(n).padStart(2, '0');

function build(p: Parsed): string {
  switch (p.freq) {
    case 'minutes':
      return p.n <= 1 ? '* * * * *' : `*/${p.n} * * * *`;
    case 'hourly':
      return `${p.minute} * * * *`;
    case 'daily':
      return `${p.minute} ${p.hour} * * *`;
    case 'weekly':
      return `${p.minute} ${p.hour} * * ${[...p.days].sort().join(',') || '1'}`;
    case 'monthly':
      return `${p.minute} ${p.hour} ${p.dom} * *`;
    default:
      return '';
  }
}

export function CronBuilder({ value, onChange, presets, error }: { value: string; onChange: (v: string) => void; presets?: CronPreset[]; error?: string }) {
  const locale = useLocale();
  const [freq, setFreq] = useState<Freq>(() => detect(value).freq);
  const parsed = useMemo(() => detect(value), [value]);
  const p: Parsed = { ...parsed, freq };
  const days = dayNames();
  const preview = describeCron(value);
  const invalid = value.trim() !== '' && !isValidSchedule(value);

  const update = (patch: Partial<Parsed>) => onChange(build({ ...p, ...patch }));
  const changeFreq = (f: Freq) => {
    setFreq(f);
    if (f === 'custom') return;
    // keep the previous values where it makes sense, otherwise sensible defaults
    onChange(build({ ...parsed, freq: f, minute: parsed.freq === 'custom' ? 0 : parsed.minute }));
  };

  const timeField = (
    <FormField label={t('Pukul', 'Time')}>
      <Input type="time" value={`${pad(p.hour)}:${pad(p.minute)}`} onChange={(e) => {
        const [h, m] = e.target.value.split(':').map(Number);
        if (!Number.isNaN(h) && !Number.isNaN(m)) update({ hour: h, minute: m });
      }} />
    </FormField>
  );

  return (
    <div className="grid gap-4">
      {presets && presets.length > 0 && (
        <div>
          <p className="mb-2 text-sm font-medium text-fg">{t('Pilih cepat', 'Quick pick')}</p>
          <div className="flex flex-wrap gap-2">
            {presets.map((pr) => {
              const active = normalizeSchedule(value) === normalizeSchedule(pr.schedule);
              return (
                <button
                  key={pr.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setFreq(detect(pr.schedule).freq);
                    onChange(pr.schedule);
                  }}
                  className={cn(
                    'rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-primary',
                    active ? 'border-primary bg-primary-soft text-primary-text' : 'border-line bg-surface text-fg-muted hover:bg-surface-2',
                  )}
                >
                  {pr.label[locale]}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label={t('Jalankan', 'Run')}>
          <Select
            value={freq}
            onChange={(e) => changeFreq(e.target.value as Freq)}
            options={[
              { value: 'minutes', label: t('Setiap beberapa menit', 'Every few minutes') },
              { value: 'hourly', label: t('Setiap jam', 'Every hour') },
              { value: 'daily', label: t('Setiap hari', 'Every day') },
              { value: 'weekly', label: t('Setiap minggu', 'Every week') },
              { value: 'monthly', label: t('Setiap bulan', 'Every month') },
              { value: 'custom', label: t('Kustom (5 kolom cron)', 'Custom (5 cron fields)') },
            ]}
          />
        </FormField>
        {freq === 'minutes' && (
          <FormField label={t('Setiap', 'Every')}>
            <Select value={String(p.n)} onChange={(e) => update({ n: Number(e.target.value) })}
              options={[1, 2, 5, 10, 15, 20, 30].map((n) => ({ value: String(n), label: t(`${n} menit`, `${n} minute${n > 1 ? 's' : ''}`) }))} />
          </FormField>
        )}
        {freq === 'hourly' && (
          <FormField label={t('Pada menit ke', 'At minute')} hint={t('0 = tepat di awal jam.', '0 = on the hour.')}>
            <Input type="number" min={0} max={59} value={p.minute} onChange={(e) => update({ minute: Math.min(59, Math.max(0, Number(e.target.value) || 0)) })} />
          </FormField>
        )}
        {freq === 'daily' && timeField}
        {freq === 'monthly' && (
          <FormField label={t('Tanggal', 'Day of month')}>
            <Select value={String(p.dom)} onChange={(e) => update({ dom: Number(e.target.value) })}
              options={Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }))} />
          </FormField>
        )}
      </div>

      {freq === 'weekly' && (
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <p id="cron-days" className="mb-2 text-sm font-medium text-fg">{t('Hari', 'Days')}</p>
            <div role="group" aria-labelledby="cron-days" className="flex flex-wrap gap-1.5">
              {[1, 2, 3, 4, 5, 6, 0].map((d) => {
                const on = p.days.includes(d);
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={on}
                    title={days[d]}
                    onClick={() => {
                      const next = on ? p.days.filter((x) => x !== d) : [...p.days, d];
                      if (next.length) update({ days: next });
                    }}
                    className={cn(
                      'h-9 min-w-11 rounded-md border px-2 text-xs font-medium focus-visible:outline-2 focus-visible:outline-primary',
                      on ? 'border-primary bg-primary text-white' : 'border-line bg-surface text-fg-muted hover:bg-surface-2',
                    )}
                  >
                    {days[d].slice(0, 3)}
                  </button>
                );
              })}
            </div>
          </div>
          {timeField}
        </div>
      )}
      {freq === 'monthly' && <div className="sm:max-w-xs">{timeField}</div>}

      {freq === 'custom' && (
        <FormField
          label={t('Jadwal cron', 'Cron schedule')}
          hint={t('Menit Jam Tanggal Bulan Hari — contoh: 30 2 * * 1-5. Boleh juga @daily, @hourly.', 'Minute Hour Day Month Weekday — e.g. 30 2 * * 1-5. @daily and @hourly also work.')}
          error={error}
        >
          <Input mono value={value} onChange={(e) => onChange(e.target.value)} placeholder="*/15 * * * *" spellCheck={false} />
        </FormField>
      )}
      {error && freq !== 'custom' && <p role="alert" className="text-sm text-danger">{error}</p>}

      <div className={cn('flex items-start gap-2 rounded-lg border px-3 py-2 text-sm', invalid ? 'border-danger/40 bg-danger-soft text-danger' : 'border-line bg-surface-2 text-fg')} aria-live="polite">
        <Clock className="mt-0.5 size-4 shrink-0 text-fg-subtle" aria-hidden />
        <div className="min-w-0">
          <div className="font-medium">
            {invalid ? t('Jadwal belum valid. Periksa kelima kolomnya.', 'This schedule is not valid yet. Check all five fields.') : (preview ?? t('Isi jadwal di atas.', 'Fill in the schedule above.'))}
          </div>
          <code className="break-all font-mono text-xs text-fg-muted">{normalizeSchedule(value) || '—'}</code>
        </div>
      </div>
    </div>
  );
}
