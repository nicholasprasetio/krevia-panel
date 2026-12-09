import { ArrowDown, ArrowUp, ArrowUpRight } from 'lucide-react';
import { useState, type DragEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { ActionMenu, Checkbox, type ActionItem } from '@/components/ui';
import { formatBytes, formatDateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { downloadUrl, iconFor, iconTone, isImage, parentOf, type Entry } from '../api';
import { DRAG_TYPE } from './FolderTree';

export type SortKey = 'name' | 'size' | 'mtime' | 'type';
export type SelectMode = 'single' | 'toggle' | 'range';

export interface BrowserProps {
  accountId: number;
  items: Entry[];
  view: 'list' | 'grid';
  selected: Set<string>;
  sort: SortKey;
  order: 'asc' | 'desc';
  onSort: (k: SortKey) => void;
  onSelect: (e: Entry, mode: SelectMode) => void;
  onSelectAll: (all: boolean) => void;
  onOpen: (e: Entry) => void;
  actionsFor: (e: Entry) => ActionItem[];
  /** Search results show the folder each hit lives in. */
  showLocation?: boolean;
  onGoto?: (folder: string) => void;
  onMovePaths: (paths: string[], destination: string) => void;
  onDropFiles: (dt: DataTransfer, destination: string) => void;
}

const isFileDrag = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files');
const isPathDrag = (e: DragEvent) => e.dataTransfer.types.includes(DRAG_TYPE);

function useRowDnd(props: BrowserProps, entry: Entry) {
  const [over, setOver] = useState(false);
  const { selected, onMovePaths, onDropFiles } = props;
  const isDir = entry.type === 'dir';
  return {
    over,
    handlers: {
      draggable: true,
      onDragStart: (e: DragEvent) => {
        const paths = selected.has(entry.path) ? Array.from(selected) : [entry.path];
        e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(paths));
        e.dataTransfer.effectAllowed = 'move';
      },
      onDragOver: (e: DragEvent) => {
        if (!isDir) return;
        if (isPathDrag(e) || isFileDrag(e)) {
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = isPathDrag(e) ? 'move' : 'copy';
          setOver(true);
        }
      },
      onDragLeave: () => setOver(false),
      onDrop: (e: DragEvent) => {
        setOver(false);
        if (!isDir) return;
        if (isPathDrag(e)) {
          e.preventDefault();
          e.stopPropagation();
          try {
            const paths = (JSON.parse(e.dataTransfer.getData(DRAG_TYPE)) as string[]).filter((p) => p !== entry.path);
            if (paths.length) onMovePaths(paths, entry.path);
          } catch { /* ignore */ }
        } else if (isFileDrag(e)) {
          e.preventDefault();
          e.stopPropagation();
          onDropFiles(e.dataTransfer, entry.path);
        }
      },
    },
  };
}

function modeOf(e: MouseEvent | KeyboardEvent): SelectMode {
  if (e.shiftKey) return 'range';
  if (e.ctrlKey || e.metaKey) return 'toggle';
  return 'single';
}

function EntryIcon({ entry, className, thumb, accountId }: { entry: Entry; className?: string; thumb?: boolean; accountId: number }) {
  const Icon = iconFor(entry);
  if (thumb && isImage(entry) && entry.size > 0 && entry.size < 3_000_000 && !/\.svg$/i.test(entry.name)) {
    return <img src={downloadUrl(accountId, entry.path, true)} alt="" loading="lazy" className="size-full rounded-md object-cover" />;
  }
  return <Icon className={cn(iconTone(entry), className)} aria-hidden />;
}

// ============================================================ list
function ListRow(props: BrowserProps & { entry: Entry }) {
  const { entry, selected, onSelect, onOpen, actionsFor, showLocation, onGoto, accountId } = props;
  const dnd = useRowDnd(props, entry);
  const isSel = selected.has(entry.path);
  return (
    <div
      role="row"
      aria-selected={isSel}
      data-path={entry.path}
      {...dnd.handlers}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('button,a,input,[role=checkbox],[role=menuitem]')) return;
        onSelect(entry, modeOf(e));
      }}
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).closest('button,a,input,[role=checkbox]')) return;
        onOpen(entry);
      }}
      className={cn(
        'group grid cursor-default grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 border-b border-line px-3 py-2 last:border-b-0 sm:grid-cols-[auto_minmax(0,1fr)_88px_150px_auto] lg:grid-cols-[auto_minmax(0,1fr)_88px_150px_120px_auto]',
        isSel ? 'bg-primary-soft' : 'hover:bg-surface-2',
        dnd.over && 'bg-primary-soft ring-2 ring-inset ring-primary',
        entry.hidden && 'opacity-80',
      )}
    >
      <Checkbox checked={isSel} onCheckedChange={() => onSelect(entry, 'toggle')} aria-label={t(`Pilih ${entry.name}`, `Select ${entry.name}`)} />
      <button
        type="button"
        onClick={() => onOpen(entry)}
        className="kp-focus flex min-w-0 items-center gap-3 rounded-md py-0.5 text-left"
        title={entry.target ? `${entry.name} → ${entry.target}` : entry.name}
      >
        <span className="grid size-8 shrink-0 place-items-center rounded-md bg-surface-2 group-hover:bg-surface">
          <EntryIcon entry={entry} accountId={accountId} className="size-[18px]" />
        </span>
        <span className="min-w-0">
          <span className={cn('block truncate text-sm', entry.type === 'dir' ? 'font-semibold text-fg' : 'font-medium text-fg')}>{entry.name}</span>
          {showLocation ? (
            <span className="block truncate font-mono text-xs text-fg-subtle">~/{parentOf(entry.path)}</span>
          ) : (
            <span className="block truncate text-xs text-fg-subtle sm:hidden">
              {entry.type === 'dir' ? t('Folder', 'Folder') : formatBytes(entry.size)} · {formatDateTime(entry.mtime)}
            </span>
          )}
        </span>
      </button>
      <span className="hidden text-right text-sm tabular-nums text-fg-muted sm:block">{entry.type === 'dir' ? '—' : formatBytes(entry.size)}</span>
      <span className="hidden text-sm text-fg-muted sm:block">{formatDateTime(entry.mtime)}</span>
      <span className="hidden font-mono text-xs text-fg-subtle lg:block" title={entry.perms}>{entry.mode}</span>
      <span className="flex items-center justify-end gap-1">
        {showLocation && onGoto && (
          <button
            type="button"
            onClick={() => onGoto(entry.type === 'dir' ? entry.path : parentOf(entry.path))}
            className="kp-focus hidden items-center gap-1 rounded-md px-2 py-1 text-xs text-primary-text hover:bg-surface-3 sm:inline-flex"
          >
            {t('Buka folder', 'Open folder')} <ArrowUpRight className="size-3" aria-hidden />
          </button>
        )}
        <ActionMenu items={actionsFor(entry)} label={t(`Tindakan untuk ${entry.name}`, `Actions for ${entry.name}`)} />
      </span>
    </div>
  );
}

function SortHead({ k, label, props, className }: { k: SortKey; label: string; props: BrowserProps; className?: string }) {
  const active = props.sort === k;
  const Arrow = props.order === 'asc' ? ArrowUp : ArrowDown;
  return (
    <button
      type="button"
      onClick={() => props.onSort(k)}
      className={cn('kp-focus inline-flex items-center gap-1 rounded text-xs font-semibold uppercase tracking-wide text-fg-muted hover:text-fg', className)}
      aria-label={t(`Urutkan menurut ${label}`, `Sort by ${label}`)}
    >
      {label}
      {active && <Arrow className="size-3" aria-hidden />}
    </button>
  );
}

function ListView(props: BrowserProps) {
  const { items, selected, onSelectAll } = props;
  const all = items.length > 0 && items.every((i) => selected.has(i.path));
  const some = items.some((i) => selected.has(i.path));
  return (
    <div role="table" aria-label={t('Daftar file', 'File list')} className="overflow-hidden">
      <div
        role="row"
        className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 border-b border-line bg-surface-2 px-3 py-2 sm:grid-cols-[auto_minmax(0,1fr)_88px_150px_auto] lg:grid-cols-[auto_minmax(0,1fr)_88px_150px_120px_auto]"
      >
        <Checkbox checked={all ? true : some ? 'indeterminate' : false} onCheckedChange={(v) => onSelectAll(!!v)} aria-label={t('Pilih semua', 'Select all')} />
        <SortHead k="name" label={t('Nama', 'Name')} props={props} />
        <SortHead k="size" label={t('Ukuran', 'Size')} props={props} className="hidden justify-end sm:inline-flex" />
        <SortHead k="mtime" label={t('Diubah', 'Modified')} props={props} className="hidden sm:inline-flex" />
        <span className="hidden text-xs font-semibold uppercase tracking-wide text-fg-muted lg:block">{t('Izin', 'Perms')}</span>
        <span className="w-8" />
      </div>
      {items.map((e) => (
        <ListRow key={e.path} {...props} entry={e} />
      ))}
    </div>
  );
}

// ============================================================ grid
function GridCard(props: BrowserProps & { entry: Entry }) {
  const { entry, selected, onSelect, onOpen, actionsFor, accountId } = props;
  const dnd = useRowDnd(props, entry);
  const isSel = selected.has(entry.path);
  return (
    <div
      role="group"
      aria-label={entry.name}
      data-path={entry.path}
      {...dnd.handlers}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('button,a,input,[role=checkbox]')) return;
        onSelect(entry, modeOf(e));
      }}
      onDoubleClick={() => onOpen(entry)}
      className={cn(
        'group relative flex flex-col items-center gap-2 rounded-xl border p-3 text-center transition-colors',
        isSel ? 'border-primary bg-primary-soft' : 'border-line bg-surface hover:border-line-strong hover:bg-surface-2',
        dnd.over && 'ring-2 ring-primary',
      )}
    >
      <div className={cn('absolute left-2 top-2', isSel ? 'opacity-100' : 'opacity-0 focus-within:opacity-100 group-hover:opacity-100 max-sm:opacity-100')}>
        <Checkbox checked={isSel} onCheckedChange={() => onSelect(entry, 'toggle')} aria-label={t(`Pilih ${entry.name}`, `Select ${entry.name}`)} />
      </div>
      <div className="absolute right-1 top-1">
        <ActionMenu items={actionsFor(entry)} label={t(`Tindakan untuk ${entry.name}`, `Actions for ${entry.name}`)} />
      </div>
      <button type="button" onClick={() => onOpen(entry)} className="kp-focus flex w-full flex-col items-center gap-2 rounded-lg pt-3">
        <span className="grid size-16 place-items-center overflow-hidden rounded-lg bg-surface-2">
          <EntryIcon entry={entry} accountId={accountId} thumb className="size-9" />
        </span>
        <span className="line-clamp-2 w-full break-all text-sm font-medium leading-snug">{entry.name}</span>
        <span className="text-xs text-fg-subtle">{entry.type === 'dir' ? t('Folder', 'Folder') : formatBytes(entry.size)}</span>
      </button>
    </div>
  );
}

function GridView(props: BrowserProps) {
  return (
    <div className="grid grid-cols-2 gap-3 p-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
      {props.items.map((e) => (
        <GridCard key={e.path} {...props} entry={e} />
      ))}
    </div>
  );
}

export function FileBrowser(props: BrowserProps) {
  return props.view === 'grid' ? <GridView {...props} /> : <ListView {...props} />;
}
