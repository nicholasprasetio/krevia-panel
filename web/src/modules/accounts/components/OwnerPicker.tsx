import { useState } from 'react';
import { SearchInput, Skeleton } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useApi } from '@/lib/query';
import { cn } from '@/lib/utils';
import { personName } from '../api';

export interface OwnerRow { id: number; username: string; name: string | null; email: string; company: string | null; account_count: number }

/** Searchable customer list (GET /admin/accounts/owners). */
export function OwnerPicker({ resellerId, selectedId, onSelect, invalid }: { resellerId: string; selectedId: number; onSelect: (o: OwnerRow) => void; invalid: boolean }) {
  const [search, setSearch] = useState('');
  const q = useApi<{ items: OwnerRow[] }>('/api/admin/accounts/owners', { params: { search, reseller_id: resellerId || undefined } });
  return (
    <div className={cn('grid gap-2 rounded-lg border bg-surface p-2', invalid ? 'border-danger' : 'border-line')}>
      <SearchInput value={search} onValueChange={setSearch} placeholder={t('Cari nama, pengguna atau email…', 'Search name, username or email…')} />
      <div className="grid max-h-56 gap-1 overflow-auto" role="listbox" aria-label={t('Daftar pelanggan', 'Customers')}>
        {q.isLoading && [0, 1, 2].map((i) => <Skeleton key={i} className="h-11 w-full" />)}
        {!q.isLoading && q.data?.items.length === 0 && <p className="p-3 text-sm text-fg-muted">{t('Tidak ada pelanggan yang cocok. Pilih "Pelanggan baru" untuk membuatnya.', 'No matching customers. Choose "New customer" to create one.')}</p>}
        {q.data?.items.map((o) => (
          <button
            key={o.id}
            type="button"
            role="option"
            aria-selected={o.id === selectedId}
            onClick={() => onSelect(o)}
            className={cn('flex items-center justify-between gap-3 rounded-md px-3 py-2 text-left text-sm hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary', o.id === selectedId && 'bg-primary-soft')}
          >
            <span className="min-w-0">
              <span className="block truncate font-medium">{personName(o)}{o.company ? ` · ${o.company}` : ''}</span>
              <span className="block truncate text-xs text-fg-muted">{o.username} · {o.email}</span>
            </span>
            <span className="shrink-0 text-xs text-fg-muted">{o.account_count} {t('akun', 'accounts')}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
