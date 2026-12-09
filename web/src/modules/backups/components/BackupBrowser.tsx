import { ChevronRight, File, Folder, Home, Link2 } from 'lucide-react';
import { useState } from 'react';
import { Checkbox, EmptyState, ErrorState, SearchInput, Skeleton } from '@/components/ui';
import { formatBytes, formatDateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi } from '@/lib/query';
import { hostBase } from '../api';

interface Entry { name: string; path: string; type: 'file' | 'dir' | 'symlink'; size: number; modified: string | null }
interface Browse { path: string; parent: string | null; items: Entry[]; truncated: boolean }

interface Props {
  accountId: number | string;
  backupId: number;
  selected: string[];
  onChange: (paths: string[]) => void;
  height?: string;
}

/** Browse the home tree inside a backup archive and tick the files/folders to restore. */
export function BackupBrowser({ accountId, backupId, selected, onChange, height = 'max-h-80' }: Props) {
  const [path, setPath] = useState('');
  const [search, setSearch] = useState('');
  const q = useApi<Browse>(`${hostBase(accountId)}/${backupId}/browse`, { params: { path, search: search || undefined }, keepPrevious: true, staleTime: 60_000 });
  const crumbs = path ? path.split('/') : [];
  const toggle = (p: string, on: boolean) => onChange(on ? [...selected, p] : selected.filter((x) => x !== p));
  const items = q.data?.items ?? [];

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <nav aria-label={t('Lokasi di dalam cadangan', 'Location inside the backup')} className="flex min-w-0 flex-1 flex-wrap items-center gap-1 text-sm">
          <button type="button" className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-primary-text hover:bg-primary-soft" onClick={() => { setPath(''); setSearch(''); }}>
            <Home className="size-3.5" aria-hidden /> home
          </button>
          {crumbs.map((c, i) => (
            <span key={i} className="inline-flex items-center gap-1">
              <ChevronRight className="size-3.5 text-fg-subtle" aria-hidden />
              <button type="button" className="rounded px-1.5 py-1 hover:bg-surface-2" onClick={() => { setPath(crumbs.slice(0, i + 1).join('/')); setSearch(''); }}>{c}</button>
            </span>
          ))}
        </nav>
        <SearchInput className="w-full sm:w-56" value={search} onValueChange={setSearch} debounce={300} placeholder={t('Cari nama file…', 'Search file names…')} />
      </div>
      <div className={`overflow-auto rounded-lg border border-line ${height}`}>
        {q.isLoading && !q.data ? (
          <div className="grid gap-2 p-3">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-6 w-full" />)}</div>
        ) : q.error && !q.data ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : items.length === 0 ? (
          <EmptyState compact icon={Folder} title={search ? t('Tidak ada yang cocok', 'Nothing matches') : t('Folder ini kosong', 'This folder is empty')} />
        ) : (
          <ul className="divide-y divide-line">
            {items.map((e) => (
              <li key={e.path} className="flex items-center gap-3 px-3 py-2 text-sm">
                <Checkbox aria-label={t(`Pilih ${e.name}`, `Select ${e.name}`)} checked={selected.includes(e.path)} onCheckedChange={(c) => toggle(e.path, c === true)} />
                {e.type === 'dir' ? (
                  <button type="button" className="flex min-w-0 flex-1 items-center gap-2 rounded text-left font-medium hover:text-primary-text" onClick={() => { setPath(e.path); setSearch(''); }}>
                    <Folder className="size-4 shrink-0 text-warning" aria-hidden /> <span className="truncate">{e.name}</span>
                  </button>
                ) : (
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    {e.type === 'symlink' ? <Link2 className="size-4 shrink-0 text-fg-subtle" aria-hidden /> : <File className="size-4 shrink-0 text-fg-subtle" aria-hidden />}
                    <span className="truncate">{e.name}</span>
                  </span>
                )}
                <span className="hidden shrink-0 text-xs text-fg-muted sm:inline">{e.type === 'dir' ? '' : formatBytes(e.size)}</span>
                <span className="hidden shrink-0 text-xs text-fg-subtle md:inline">{e.modified ? formatDateTime(e.modified) : ''}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {q.data?.truncated && <p className="text-xs text-fg-muted">{t('Daftar dipotong karena terlalu panjang. Pakai kotak cari untuk mempersempit.', 'The list was truncated. Use search to narrow it down.')}</p>}
      <p className="text-xs text-fg-muted" aria-live="polite">{selected.length ? t(`${selected.length} item dipilih`, `${selected.length} item(s) selected`) : t('Centang file atau folder yang ingin dipulihkan.', 'Tick the files or folders you want to restore.')}</p>
    </div>
  );
}
