import { useRef, useState } from 'react';
import { Badge, Checkbox, SearchInput, Skeleton } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useApi } from '@/lib/query';
import { itemsOf } from '../api';

interface Acc { id: number; username: string; primary_domain: string }

/** Pick several hosting accounts (server search, up to 50 results at a time). */
export function AccountMultiPicker({ value, onChange, label }: { value: number[]; onChange: (ids: number[]) => void; label: string }) {
  const [search, setSearch] = useState('');
  const seen = useRef(new Map<number, Acc>());
  const q = useApi<any>('/api/admin/accounts', { params: { search: search || undefined, perPage: 50 }, keepPrevious: true });
  const items = itemsOf<Acc>(q.data);
  items.forEach((a) => seen.current.set(a.id, a));
  const toggle = (id: number, on: boolean) => onChange(on ? [...value, id] : value.filter((x) => x !== id));
  return (
    <div className="grid gap-2">
      <SearchInput value={search} onValueChange={setSearch} placeholder={t('Cari akun…', 'Search accounts…')} className="w-full" />
      <div className="max-h-44 overflow-auto rounded-lg border border-line p-2" role="group" aria-label={label}>
        {q.isLoading && !q.data ? <Skeleton className="h-8 w-full" /> : items.length === 0 ? <p className="p-2 text-sm text-fg-muted">{t('Tidak ada akun yang cocok.', 'No matching accounts.')}</p> : (
          <div className="grid gap-1">
            {items.map((a) => <Checkbox key={a.id} checked={value.includes(a.id)} onCheckedChange={(c) => toggle(a.id, c === true)} label={<span>{a.username} <span className="text-fg-muted">· {a.primary_domain}</span></span>} />)}
          </div>
        )}
      </div>
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1" aria-live="polite">
          {value.map((id) => <Badge key={id} tone="primary">{seen.current.get(id)?.username ?? `#${id}`}</Badge>)}
        </div>
      )}
    </div>
  );
}
