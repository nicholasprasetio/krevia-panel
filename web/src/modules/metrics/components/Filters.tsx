import { CalendarDays, Globe } from 'lucide-react';
import { Select } from '@/components/ui';
import { t } from '@/lib/i18n';
import { rangeOptions } from '../api';

export function RangeFilter({ value, onChange, options }: { value: string; onChange: (v: string) => void; options?: { value: string; label: string }[] }) {
  return (
    <label className="flex items-center gap-2 text-sm text-fg-muted">
      <CalendarDays className="size-4 shrink-0" aria-hidden />
      <Select aria-label={t('Rentang waktu', 'Time range')} className="w-44" selectSize="sm" value={value} onChange={(e) => onChange(e.target.value)} options={options ?? rangeOptions()} />
    </label>
  );
}

export function DomainFilter({ value, onChange, domains, allowAll = true }: { value: string; onChange: (v: string) => void; domains: string[]; allowAll?: boolean }) {
  return (
    <label className="flex items-center gap-2 text-sm text-fg-muted">
      <Globe className="size-4 shrink-0" aria-hidden />
      <Select
        aria-label={t('Domain', 'Domain')}
        className="w-56 max-w-full"
        selectSize="sm"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        options={[...(allowAll ? [{ value: '', label: t('Semua domain', 'All domains') }] : []), ...domains.map((d) => ({ value: d, label: d }))]}
      />
    </label>
  );
}
