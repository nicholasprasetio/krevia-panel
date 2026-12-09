import { ChevronRight, Folder, FolderOpen, FolderUp } from 'lucide-react';
import { useState } from 'react';
import { Button, Input, Popover, PopoverClose, PopoverContent, PopoverTrigger, Skeleton } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useApi } from '@/lib/query';
import { cn } from '@/lib/utils';

const RESERVED = ['mail', 'etc', 'logs', 'tmp', 'ssl', 'cgi-bin-private'];

interface Entry { name: string; path: string; type: 'dir' | 'file' | 'link'; hidden?: boolean }
interface FileList { path: string; parent: string | null; items: Entry[] }

/** Text input for a document root + a folder browser (uses the files module when it is available). */
export function DocRootPicker({
  accountId, value, onChange, invalid, id, placeholder,
}: { accountId: number; value: string; onChange: (v: string) => void; invalid?: boolean; id?: string; placeholder?: string }) {
  const [open, setOpen] = useState(false);
  const [path, setPath] = useState('');
  const list = useApi<FileList>(open ? `/api/accounts/${accountId}/files/list` : null, { params: { path, perPage: 500 }, retry: false });
  const folders = (list.data?.items ?? []).filter((e) => e.type === 'dir' && !e.hidden && !(path === '' && RESERVED.includes(e.name)));
  const crumbs = path ? path.split('/') : [];

  return (
    <div className="flex gap-2">
      <Input
        id={id}
        mono
        prefix="~/"
        value={value}
        placeholder={placeholder ?? 'public_html'}
        aria-invalid={invalid || undefined}
        onChange={(e) => onChange(e.target.value.replace(/^\/+/, ''))}
        spellCheck={false}
        autoCapitalize="off"
      />
      <Popover open={open} onOpenChange={(v) => { setOpen(v); if (v) setPath(value.includes('/') ? value.split('/').slice(0, -1).join('/') : ''); }}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" icon={FolderOpen} className="shrink-0">
            <span className="hidden sm:inline">{t('Pilih folder', 'Browse')}</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-[min(22rem,calc(100vw-2rem))] p-0">
          <div className="border-b border-line px-3 py-2 text-xs text-fg-muted">
            <button type="button" className="font-medium text-primary-text hover:underline" onClick={() => setPath('')}>~</button>
            {crumbs.map((c, i) => (
              <span key={i}>
                {' / '}
                <button type="button" className="hover:underline" onClick={() => setPath(crumbs.slice(0, i + 1).join('/'))}>{c}</button>
              </span>
            ))}
          </div>
          <div className="max-h-64 overflow-y-auto p-1">
            {list.isLoading ? (
              <div className="grid gap-2 p-2"><Skeleton className="h-6" /><Skeleton className="h-6" /><Skeleton className="h-6" /></div>
            ) : list.error ? (
              <p className="p-3 text-sm text-fg-muted">{t('Daftar folder tidak bisa dimuat. Ketik nama folder secara manual.', 'Folders could not be loaded. Type the folder name instead.')}</p>
            ) : (
              <>
                {path && (
                  <button type="button" className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-surface-2" onClick={() => setPath(crumbs.slice(0, -1).join('/'))}>
                    <FolderUp className="size-4 text-fg-muted" aria-hidden /> ..
                  </button>
                )}
                {folders.map((f) => (
                  <div key={f.path} className="flex items-center gap-1">
                    <PopoverClose asChild>
                      <button type="button" className={cn('flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-surface-2', f.path === value && 'bg-primary-soft')} onClick={() => onChange(f.path)}>
                        <Folder className="size-4 shrink-0 text-fg-muted" aria-hidden /> <span className="truncate font-mono text-xs">{f.name}</span>
                      </button>
                    </PopoverClose>
                    <button type="button" aria-label={t(`Buka ${f.name}`, `Open ${f.name}`)} className="rounded-md p-1.5 text-fg-muted hover:bg-surface-2" onClick={() => setPath(f.path)}>
                      <ChevronRight className="size-4" aria-hidden />
                    </button>
                  </div>
                ))}
                {folders.length === 0 && <p className="p-3 text-sm text-fg-muted">{t('Tidak ada subfolder di sini.', 'No subfolders here.')}</p>}
              </>
            )}
          </div>
          {path && (
            <div className="border-t border-line p-2">
              <PopoverClose asChild>
                <Button type="button" size="sm" block variant="secondary" onClick={() => onChange(path)}>{t(`Pakai folder ~/${path}`, `Use folder ~/${path}`)}</Button>
              </PopoverClose>
            </div>
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}
