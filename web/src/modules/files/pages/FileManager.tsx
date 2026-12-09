import {
  Archive, ArchiveRestore, ArrowUp, ChevronRight, CloudUpload, Copy, Download, Eye, FilePlus2, FolderInput, FolderOpen, FolderPlus,
  FolderTree as FolderTreeIcon, Grid2x2, HardDrive, House, Info, LayoutList, MoreHorizontal, Pencil, RefreshCw, ShieldCheck, SquarePen, Trash2, Undo2,
  Upload, X,
} from 'lucide-react';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';
import {
  Alert, Button, Card, confirm, DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator,
  DropdownMenuTrigger, EmptyState, ErrorState, IconButton, JobProgressDialog, PageHeader, Pagination, SearchInput, Select, Sheet, Skeleton, UsageMeter,
  type ActionItem,
} from '@/components/ui';
import { api, ApiError, errorMessage } from '@/lib/api';
import { formatBytes, formatNumber } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useAccount, useAccountId } from '@/lib/modules';
import { invalidate, useApi, useDebouncedValue } from '@/lib/query';
import { cn } from '@/lib/utils';
import { accountBase as accBase, baseName, downloadUrl, filesBase, isArchive, isPreviewable, parentOf, startDownload, type Entry, type ListResult } from '../api';
import { CompressDialog, ExtractDialog, NameDialog, PermissionsDialog, TransferDialog, type NameMode } from '../components/Dialogs';
import { EditorDialog } from '../components/EditorDialog';
import { FileBrowser, type SelectMode, type SortKey } from '../components/FileBrowser';
import { FolderTree } from '../components/FolderTree';
import { PreviewDialog } from '../components/PreviewDialog';
import { PropertiesDialog } from '../components/PropertiesDialog';
import { TrashDialog } from '../components/TrashDialog';
import { filesFromDataTransfer, UploadPanel, useUploads, type PickedFile } from '../components/useUploads';

interface SearchResult { path: string; query: string; items: Entry[]; truncated: boolean }

const LS = { view: 'kp.files.view', hidden: 'kp.files.hidden' };
const readLS = (k: string, d: string) => {
  try { return localStorage.getItem(k) ?? d; } catch { return d; }
};
const writeLS = (k: string, v: string) => {
  try { localStorage.setItem(k, v); } catch { /* ignore */ }
};

export default function FileManager() {
  const accountId = useAccountId();
  const { account } = useAccount();
  const base = filesBase(accountId);
  const [sp, setSp] = useSearchParams();
  const path = (sp.get('path') ?? '').replace(/^\/+|\/+$/g, '');

  const [view, setView] = useState<'list' | 'grid'>(() => (readLS(LS.view, 'list') === 'grid' ? 'grid' : 'list'));
  const [hidden, setHidden] = useState(() => readLS(LS.hidden, '0') === '1');
  const [sort, setSort] = useState<SortKey>('name');
  const [order, setOrder] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const dq = useDebouncedValue(q.trim(), 300);
  const searching = dq.length > 0;
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const anchor = useRef<string | null>(null);

  // dialogs
  const [nameDlg, setNameDlg] = useState<{ mode: NameMode; entry?: Entry } | null>(null);
  const [permEntries, setPermEntries] = useState<Entry[] | null>(null);
  const [transfer, setTransfer] = useState<{ mode: 'copy' | 'move'; entries: Entry[] } | null>(null);
  const [compressEntries, setCompressEntries] = useState<Entry[] | null>(null);
  const [extractEntry, setExtractEntry] = useState<Entry | null>(null);
  const [editPath, setEditPath] = useState<string | null>(null);
  const [preview, setPreview] = useState<Entry | null>(null);
  const [propsPath, setPropsPath] = useState<string | null>(null);
  const [trashOpen, setTrashOpen] = useState(false);
  const [treeOpen, setTreeOpen] = useState(false);
  const [job, setJob] = useState<{ id: number; title: string; ok: string } | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);

  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement | null>(null);

  const suspended = account?.status === 'suspended';

  const refresh = useCallback(() => {
    void invalidate(base);
    void invalidate(accBase(accountId));
  }, [base, accountId]);

  const uploads = useUploads(base, refresh);

  // ---------------------------------------------------------------- data
  const listQ = useApi<ListResult>(searching ? null : `${base}/list`, {
    params: { path, hidden: hidden ? 1 : 0, sort, order, page, perPage: 200 },
    keepPrevious: true,
    staleTime: 0,
  });
  const searchQ = useApi<SearchResult>(searching ? `${base}/search` : null, {
    params: { path, q: dq, hidden: hidden ? 1 : 0, limit: 200 },
    keepPrevious: true,
    staleTime: 0,
  });
  const active = searching ? searchQ : listQ;
  const items: Entry[] = (searching ? searchQ.data?.items : listQ.data?.items) ?? [];
  const byPath = useMemo(() => new Map(items.map((i) => [i.path, i])), [items]);
  const selectedEntries = useMemo(() => Array.from(selected).map((p) => byPath.get(p)).filter(Boolean) as Entry[], [selected, byPath]);
  const single = selectedEntries.length === 1 ? selectedEntries[0]! : null;

  // Drop selections that are no longer in the listing.
  useEffect(() => {
    setSelected((prev) => {
      const next = new Set(Array.from(prev).filter((p) => byPath.has(p)));
      return next.size === prev.size ? prev : next;
    });
  }, [byPath]);

  const goto = useCallback((p: string) => {
    setSp(p ? { path: p } : {});
    setSelected(new Set());
    setQ('');
    setPage(1);
    anchor.current = null;
  }, [setSp]);

  const setViewMode = (v: 'list' | 'grid') => { setView(v); writeLS(LS.view, v); };
  const setHiddenFlag = (v: boolean) => { setHidden(v); writeLS(LS.hidden, v ? '1' : '0'); setPage(1); };

  const onSort = (k: SortKey) => {
    if (k === sort) setOrder((o) => (o === 'asc' ? 'desc' : 'asc'));
    else { setSort(k); setOrder('asc'); }
    setPage(1);
  };

  // ---------------------------------------------------------------- selection
  const onSelect = (e: Entry, mode: SelectMode) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (mode === 'single') {
        next.clear();
        next.add(e.path);
      } else if (mode === 'toggle') {
        if (next.has(e.path)) next.delete(e.path);
        else next.add(e.path);
      } else {
        const a = items.findIndex((i) => i.path === anchor.current);
        const b = items.findIndex((i) => i.path === e.path);
        if (a < 0 || b < 0) next.add(e.path);
        else for (let i = Math.min(a, b); i <= Math.max(a, b); i++) next.add(items[i]!.path);
      }
      return next;
    });
    if (mode !== 'range') anchor.current = e.path;
  };
  const onSelectAll = (all: boolean) => setSelected(all ? new Set(items.map((i) => i.path)) : new Set());

  // ---------------------------------------------------------------- actions
  const open = (e: Entry) => {
    if (e.type === 'dir') return goto(e.path);
    if (e.type === 'link' && e.broken) return void toast.error(t('Tautan ini rusak: tujuannya sudah tidak ada.', 'This link is broken: its target no longer exists.'));
    if (e.editable) return setEditPath(e.path);
    if (isPreviewable(e)) return setPreview(e);
    if (isArchive(e)) return setExtractEntry(e);
    window.open(downloadUrl(accountId, e.path), '_blank', 'noopener');
  };

  const download = (e: Entry) => startDownload(downloadUrl(accountId, e.path), e.name);

  const moveTo = useCallback(async (paths: string[], destination: string, overwrite = false): Promise<void> => {
    if (!paths.length) return;
    try {
      const res = await api<{ moved: unknown[] }>(`${base}/move`, { method: 'POST', body: { paths, destination, ...(overwrite ? { overwrite: true } : {}) } });
      const n = res.moved?.length ?? paths.length;
      toast.success(t(`Berhasil memindahkan ${n} item ke ~/${destination}`, `Moved ${n} item(s) to ~/${destination} successfully`));
      setSelected(new Set());
      refresh();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && !overwrite) {
        const ok = await confirm({
          title: t('Ada item dengan nama yang sama', 'Items with the same name exist'),
          description: t('Di folder tujuan sudah ada item bernama sama. Timpa dengan yang dipindahkan?', 'The destination already has items with the same name. Overwrite them with the moved ones?'),
          danger: true,
          confirmLabel: t('Timpa', 'Overwrite'),
        });
        if (ok) await moveTo(paths, destination, true);
      } else toast.error(errorMessage(e));
    }
  }, [base, refresh]);

  const trashEntries = (entries: Entry[], permanent = false) => {
    if (!entries.length) return;
    const n = entries.length;
    const label = n === 1 ? `"${entries[0]!.name}"` : t(`${n} item`, `${n} items`);
    void confirm({
      title: permanent ? t(`Hapus permanen ${label}?`, `Permanently delete ${label}?`) : t(`Hapus ${label}?`, `Delete ${label}?`),
      description: permanent
        ? t('Dihapus selamanya, tidak melewati tempat sampah dan tidak bisa dipulihkan. Isi folder ikut terhapus.', 'Deleted for good, skipping the trash — this cannot be undone. Folder contents are deleted too.')
        : t('Item dipindah ke tempat sampah dan bisa dipulihkan selama 30 hari. Ruangnya tetap terhitung di kuota sampai dikosongkan.', 'Items move to the trash and can be restored for 30 days. They still count toward your quota until the trash is emptied.'),
      danger: true,
      confirmLabel: permanent ? t('Hapus permanen', 'Delete permanently') : t('Pindahkan ke sampah', 'Move to trash'),
      typeToConfirm: permanent ? t('HAPUS', 'DELETE') : undefined,
      onConfirm: async () => {
        const res = await api<{ deleted: unknown[]; failed: { path: string; error: string }[] }>(`${base}/delete`, {
          method: 'POST',
          body: { paths: entries.map((e) => e.path), ...(permanent ? { permanent: true } : {}) },
        });
        if (res.deleted?.length) {
          toast.success(permanent
            ? t(`Berhasil menghapus permanen ${res.deleted.length} item`, `Permanently deleted ${res.deleted.length} item(s) successfully`)
            : t(`Berhasil memindahkan ${res.deleted.length} item ke sampah`, `Moved ${res.deleted.length} item(s) to the trash successfully`));
        }
        for (const f of res.failed ?? []) toast.error(`${baseName(f.path)}: ${f.error}`);
        setSelected(new Set());
        refresh();
      },
    });
  };

  const addUploads = (picked: PickedFile[], dest = path) => {
    if (!picked.length) return;
    if (suspended) return void toast.error(t('Akun ini ditangguhkan, unggahan tidak bisa dilakukan.', 'This account is suspended; uploads are disabled.'));
    uploads.add(picked, dest);
  };
  const onFilesChosen = (list: FileList | null, folder = false) => {
    if (!list?.length) return;
    const picked = Array.from(list).map((file) => ({ file, rel: folder ? (file as File & { webkitRelativePath?: string }).webkitRelativePath || undefined : undefined }));
    addUploads(picked);
  };
  const onDropFiles = async (dt: DataTransfer, dest: string) => {
    const picked = await filesFromDataTransfer(dt);
    addUploads(picked, dest);
  };

  // ---------------------------------------------------------------- row actions
  const actionsFor = (e: Entry): ActionItem[] => {
    const isDir = e.type === 'dir';
    return [
      { label: isDir ? t('Buka folder', 'Open folder') : t('Buka', 'Open'), icon: FolderOpen, onSelect: () => open(e) },
      { label: t('Edit', 'Edit'), icon: SquarePen, onSelect: () => setEditPath(e.path), hidden: !e.editable || suspended },
      { label: t('Pratinjau', 'Preview'), icon: Eye, onSelect: () => setPreview(e), hidden: isDir || !isPreviewable(e) },
      { label: t('Unduh', 'Download'), icon: Download, onSelect: () => download(e), hidden: isDir },
      { label: t('Ganti nama', 'Rename'), icon: Pencil, onSelect: () => setNameDlg({ mode: 'rename', entry: e }), separator: true, disabled: suspended },
      { label: t('Salin ke…', 'Copy to…'), icon: Copy, onSelect: () => setTransfer({ mode: 'copy', entries: [e] }), disabled: suspended },
      { label: t('Pindahkan ke…', 'Move to…'), icon: FolderInput, onSelect: () => setTransfer({ mode: 'move', entries: [e] }), disabled: suspended },
      { label: t('Kompres', 'Compress'), icon: Archive, onSelect: () => setCompressEntries([e]), disabled: suspended },
      { label: t('Ekstrak…', 'Extract…'), icon: ArchiveRestore, onSelect: () => setExtractEntry(e), hidden: !isArchive(e), disabled: suspended },
      { label: t('Izin akses', 'Permissions'), icon: ShieldCheck, onSelect: () => setPermEntries([e]), disabled: suspended },
      { label: t('Properti', 'Properties'), icon: Info, onSelect: () => setPropsPath(e.path) },
      { label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true, onSelect: () => trashEntries([e]), disabled: suspended },
      { label: t('Hapus permanen…', 'Delete permanently…'), icon: Trash2, danger: true, onSelect: () => trashEntries([e], true), disabled: suspended },
    ];
  };

  // ---------------------------------------------------------------- keyboard
  const onKeyDown = (e: KeyboardEvent) => {
    const el = e.target as HTMLElement;
    if (el.closest('input,textarea,select,[contenteditable=true],[role=menu],[role=dialog]')) return;
    if (e.key === 'Escape') setSelected(new Set());
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); onSelectAll(true); }
    else if (e.key === 'Delete' && selectedEntries.length && !suspended) { e.preventDefault(); trashEntries(selectedEntries); }
    else if (e.key === 'F2' && single && !suspended) { e.preventDefault(); setNameDlg({ mode: 'rename', entry: single }); }
    else if (e.key === 'Backspace' && !searching && path) { e.preventDefault(); goto(parentOf(path)); }
  };

  // ---------------------------------------------------------------- drag & drop (external files)
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files');
  const dragProps = {
    onDragEnter: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current++;
      setDragging(true);
    },
    onDragOver: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    },
    onDragLeave: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDragging(false);
    },
    onDrop: (e: DragEvent) => {
      dragDepth.current = 0;
      setDragging(false);
      if (!hasFiles(e)) return;
      e.preventDefault();
      void onDropFiles(e.dataTransfer, path);
    },
  };

  // ---------------------------------------------------------------- render bits
  const crumbs = path ? path.split('/') : [];
  const list = listQ.data;
  const total = searching ? items.length : list?.total ?? 0;
  const empty = !active.isLoading && !active.error && items.length === 0;
  const nSel = selected.size;
  const noWrite = suspended;

  const breadcrumb = (
    <nav aria-label={t('Lokasi folder', 'Folder location')} className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto text-sm">
      <button type="button" onClick={() => goto('')} className="kp-focus inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 font-medium text-fg-muted hover:bg-surface-3 hover:text-fg">
        <House className="size-4" aria-hidden /> {t('Beranda', 'Home')}
      </button>
      {crumbs.map((c, i) => {
        const p = crumbs.slice(0, i + 1).join('/');
        const last = i === crumbs.length - 1;
        return (
          <Fragment key={p}>
            <ChevronRight className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
            <button
              type="button"
              onClick={() => goto(p)}
              aria-current={last ? 'page' : undefined}
              className={cn('kp-focus shrink-0 rounded-md px-2 py-1 hover:bg-surface-3', last ? 'font-semibold text-fg' : 'text-fg-muted hover:text-fg')}
            >
              {c}
            </button>
          </Fragment>
        );
      })}
    </nav>
  );

  const tree = (
    <FolderTree
      base={base}
      current={path}
      hidden={hidden}
      onSelect={(p) => { goto(p); setTreeOpen(false); }}
      onDropPaths={(paths, dest) => void moveTo(paths.filter((p) => p !== dest), dest)}
    />
  );

  return (
    <>
      <div className="grid gap-4" onKeyDown={onKeyDown}>
        <PageHeader
          icon={FolderOpen}
          title={t('File Manager', 'File Manager')}
          description={t('Kelola file website Anda: unggah, edit, kompres, dan atur izin akses.', 'Manage your website files: upload, edit, compress and set permissions.')}
          actions={
            <Button icon={Upload} disabled={noWrite} onClick={() => fileInput.current?.click()}>
              {t('Unggah', 'Upload')}
            </Button>
          }
        />
        {suspended && (
          <Alert tone="warning" title={t('Akun ditangguhkan', 'Account suspended')}>
            {t('Anda masih bisa melihat dan mengunduh file, tetapi tidak bisa mengubahnya.', 'You can still browse and download files, but you cannot change them.')}
          </Alert>
        )}

        <input ref={fileInput} type="file" multiple hidden onChange={(e) => { onFilesChosen(e.target.files); e.target.value = ''; }} />
        <input
          ref={(el) => { folderInput.current = el; if (el) { el.setAttribute('webkitdirectory', ''); el.setAttribute('directory', ''); } }}
          type="file"
          multiple
          hidden
          onChange={(e) => { onFilesChosen(e.target.files, true); e.target.value = ''; }}
        />

        <div className="grid items-start gap-4 lg:grid-cols-[250px_minmax(0,1fr)]">
          {/* folder tree (desktop) */}
          <Card className="sticky top-20 hidden max-h-[calc(100vh-7rem)] overflow-y-auto p-2 lg:block">
            <div className="px-2 pb-1 pt-1 text-xs font-semibold uppercase tracking-wide text-fg-subtle">{t('Folder', 'Folders')}</div>
            {tree}
          </Card>

          <Card className="relative min-w-0 overflow-hidden p-0" {...dragProps}>
            {/* toolbar */}
            <div className="grid gap-3 border-b border-line p-3">
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" size="sm" icon={FolderTreeIcon} className="lg:hidden" onClick={() => setTreeOpen(true)}>{t('Folder', 'Folders')}</Button>
                <Button variant="outline" size="sm" icon={FilePlus2} disabled={noWrite || searching} onClick={() => setNameDlg({ mode: 'file' })}>{t('File baru', 'New file')}</Button>
                <Button variant="outline" size="sm" icon={FolderPlus} disabled={noWrite || searching} onClick={() => setNameDlg({ mode: 'folder' })}>{t('Folder baru', 'New folder')}</Button>
                <Button variant="outline" size="sm" icon={Trash2} onClick={() => setTrashOpen(true)}>{t('Tempat sampah', 'Trash')}</Button>
                <span className="flex-1" />
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <IconButton icon={MoreHorizontal} label={t('Opsi lainnya', 'More options')} variant="outline" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem icon={CloudUpload} disabled={noWrite} onSelect={() => folderInput.current?.click()}>{t('Unggah folder', 'Upload a folder')}</DropdownMenuItem>
                    <DropdownMenuItem icon={RefreshCw} onSelect={refresh}>{t('Muat ulang', 'Refresh')}</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuCheckboxItem checked={hidden} onCheckedChange={(v) => setHiddenFlag(!!v)}>{t('Tampilkan file tersembunyi', 'Show hidden files')}</DropdownMenuCheckboxItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <div className="inline-flex rounded-md border border-line p-0.5" role="group" aria-label={t('Tampilan', 'View')}>
                  <IconButton icon={LayoutList} label={t('Tampilan daftar', 'List view')} variant={view === 'list' ? 'secondary' : 'ghost'} onClick={() => setViewMode('list')} aria-pressed={view === 'list'} />
                  <IconButton icon={Grid2x2} label={t('Tampilan kotak', 'Grid view')} variant={view === 'grid' ? 'secondary' : 'ghost'} onClick={() => setViewMode('grid')} aria-pressed={view === 'grid'} />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <IconButton icon={ArrowUp} label={t('Naik satu folder', 'Up one folder')} variant="outline" disabled={!path || searching} onClick={() => goto(parentOf(path))} />
                {breadcrumb}
                {view === 'grid' && (
                  <Select
                    selectSize="sm"
                    aria-label={t('Urutkan', 'Sort')}
                    className="w-36"
                    value={`${sort}:${order}`}
                    onChange={(e) => { const [s, o] = e.target.value.split(':'); setSort(s as SortKey); setOrder(o as 'asc' | 'desc'); }}
                    options={[
                      { value: 'name:asc', label: t('Nama A–Z', 'Name A–Z') },
                      { value: 'name:desc', label: t('Nama Z–A', 'Name Z–A') },
                      { value: 'mtime:desc', label: t('Terbaru', 'Newest') },
                      { value: 'size:desc', label: t('Terbesar', 'Largest') },
                    ]}
                  />
                )}
                <SearchInput
                  value={q}
                  onValueChange={setQ}
                  debounce={0}
                  placeholder={t('Cari nama file di folder ini…', 'Search file names in this folder…')}
                  className="w-full sm:w-64"
                />
              </div>

              {nSel > 0 && (
                <div className="flex flex-wrap items-center gap-2 rounded-lg bg-primary-soft px-3 py-2" role="toolbar" aria-label={t('Tindakan untuk item terpilih', 'Actions for selected items')}>
                  <span className="mr-1 text-sm font-semibold text-primary-text">{t(`${nSel} dipilih`, `${nSel} selected`)}</span>
                  {single && single.type !== 'dir' && <Button size="xs" variant="outline" icon={Download} onClick={() => download(single)}>{t('Unduh', 'Download')}</Button>}
                  {single?.editable && <Button size="xs" variant="outline" icon={SquarePen} disabled={noWrite} onClick={() => setEditPath(single.path)}>{t('Edit', 'Edit')}</Button>}
                  {single && <Button size="xs" variant="outline" icon={Pencil} disabled={noWrite} onClick={() => setNameDlg({ mode: 'rename', entry: single })}>{t('Ganti nama', 'Rename')}</Button>}
                  <Button size="xs" variant="outline" icon={Copy} disabled={noWrite} onClick={() => setTransfer({ mode: 'copy', entries: selectedEntries })}>{t('Salin', 'Copy')}</Button>
                  <Button size="xs" variant="outline" icon={FolderInput} disabled={noWrite} onClick={() => setTransfer({ mode: 'move', entries: selectedEntries })}>{t('Pindahkan', 'Move')}</Button>
                  <Button size="xs" variant="outline" icon={Archive} disabled={noWrite} onClick={() => setCompressEntries(selectedEntries)}>{t('Kompres', 'Compress')}</Button>
                  {single && isArchive(single) && <Button size="xs" variant="outline" icon={ArchiveRestore} disabled={noWrite} onClick={() => setExtractEntry(single)}>{t('Ekstrak', 'Extract')}</Button>}
                  <Button size="xs" variant="outline" icon={ShieldCheck} disabled={noWrite} onClick={() => setPermEntries(selectedEntries)}>{t('Izin', 'Permissions')}</Button>
                  <Button size="xs" variant="danger-outline" icon={Trash2} disabled={noWrite} onClick={() => trashEntries(selectedEntries)}>{t('Hapus', 'Delete')}</Button>
                  <span className="flex-1" />
                  <Button size="xs" variant="ghost" icon={X} onClick={() => setSelected(new Set())}>{t('Batal pilih', 'Clear')}</Button>
                </div>
              )}
              {searching && (
                <div className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
                  <span>
                    {t(`Hasil pencarian untuk “${dq}” di ~/${path}`, `Search results for “${dq}” in ~/${path}`)}
                    {searchQ.data?.truncated && ` · ${t('hanya sebagian ditampilkan, persempit pencarian', 'only some shown, narrow your search')}`}
                  </span>
                  <Button size="xs" variant="ghost" icon={Undo2} onClick={() => setQ('')}>{t('Kembali ke folder', 'Back to folder')}</Button>
                </div>
              )}
            </div>

            {/* content */}
            <div className={cn('relative min-h-64', dragging && 'bg-primary-soft')} aria-busy={active.isFetching}>
              {active.isLoading ? (
                <div className="grid gap-2 p-3">
                  {Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-11 w-full" />)}
                </div>
              ) : active.error ? (
                <ErrorState error={active.error} onRetry={() => void active.refetch()} />
              ) : empty ? (
                searching ? (
                  <EmptyState icon={FolderOpen} title={t('Tidak ada yang cocok', 'No matches')} description={t(`Tidak ada file atau folder bernama “${dq}”. Coba kata lain atau cari di folder induk.`, `No file or folder named “${dq}”. Try another word or search a parent folder.`)} />
                ) : (
                  <EmptyState
                    icon={CloudUpload}
                    title={t('Folder ini masih kosong', 'This folder is empty')}
                    description={t('Seret file ke sini untuk mengunggah, atau buat file dan folder baru.', 'Drag files here to upload, or create a new file or folder.')}
                    action={<Button icon={Upload} disabled={noWrite} onClick={() => fileInput.current?.click()}>{t('Unggah file', 'Upload files')}</Button>}
                    secondary={<Button variant="ghost" icon={FolderPlus} disabled={noWrite} onClick={() => setNameDlg({ mode: 'folder' })}>{t('Buat folder', 'Create folder')}</Button>}
                  />
                )
              ) : (
                <FileBrowser
                  accountId={accountId}
                  items={items}
                  view={view}
                  selected={selected}
                  sort={sort}
                  order={order}
                  onSort={onSort}
                  onSelect={onSelect}
                  onSelectAll={onSelectAll}
                  onOpen={open}
                  actionsFor={actionsFor}
                  showLocation={searching}
                  onGoto={goto}
                  onMovePaths={(paths, dest) => void moveTo(paths, dest)}
                  onDropFiles={(dt, dest) => void onDropFiles(dt, dest)}
                />
              )}
              {dragging && (
                <div className="pointer-events-none absolute inset-2 grid place-items-center rounded-xl border-2 border-dashed border-primary bg-primary-soft/80">
                  <div className="text-center">
                    <CloudUpload className="mx-auto size-10 text-primary-text" aria-hidden />
                    <p className="mt-2 text-sm font-semibold text-primary-text">{t(`Lepas untuk mengunggah ke ~/${path}`, `Drop to upload to ~/${path}`)}</p>
                  </div>
                </div>
              )}
            </div>

            {/* footer */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line px-3 py-2 text-xs text-fg-muted">
              {!searching && list ? (
                <span>
                  {t(`${formatNumber(list.folders)} folder · ${formatNumber(list.files)} file`, `${formatNumber(list.folders)} folders · ${formatNumber(list.files)} files`)}
                  {items.length > 0 && ` · ${formatBytes(items.reduce((s, i) => s + (i.type === 'file' ? i.size : 0), 0))}`}
                </span>
              ) : (
                <span>{t(`${formatNumber(total)} hasil`, `${formatNumber(total)} results`)}</span>
              )}
              <span className="hidden xl:inline">
                {t('Seret untuk memindahkan · Delete untuk menghapus · F2 ganti nama', 'Drag to move · Delete to remove · F2 to rename')}
              </span>
              <span className="flex-1" />
              {account?.limits && account.limits.disk_mb !== undefined && (
                <span className="w-full sm:w-64">
                  <UsageMeter compact icon={HardDrive} unit="mb" label={t('Disk', 'Disk')} value={account.usage?.disk_mb} limit={account.limits.disk_mb} />
                </span>
              )}
            </div>
            {!searching && list && list.pages > 1 && (
              <div className="border-t border-line p-2">
                <Pagination page={list.page} perPage={list.perPage} total={list.total} onPageChange={setPage} />
              </div>
            )}
          </Card>
        </div>
      </div>

      {/* folders sheet for small screens */}
      <Sheet open={treeOpen} onOpenChange={setTreeOpen} side="left" size="sm" title={t('Folder', 'Folders')}>
        {tree}
      </Sheet>

      <NameDialog
        open={!!nameDlg}
        onOpenChange={(v) => !v && setNameDlg(null)}
        mode={nameDlg?.mode ?? 'file'}
        base={base}
        cwd={path}
        entry={nameDlg?.entry}
        onDone={() => { setNameDlg(null); refresh(); }}
      />
      <PermissionsDialog open={!!permEntries} onOpenChange={(v) => !v && setPermEntries(null)} entries={permEntries ?? []} base={base} onDone={() => { setPermEntries(null); refresh(); }} />
      <TransferDialog
        open={!!transfer}
        onOpenChange={(v) => !v && setTransfer(null)}
        mode={transfer?.mode ?? 'copy'}
        entries={transfer?.entries ?? []}
        base={base}
        cwd={path}
        onDone={() => { setTransfer(null); setSelected(new Set()); refresh(); }}
        onJob={(id) => { setTransfer(null); setJob({ id, title: t('Menyalin file', 'Copying files'), ok: t('Berhasil menyalin file', 'Files copied successfully') }); }}
      />
      <CompressDialog
        open={!!compressEntries}
        onOpenChange={(v) => !v && setCompressEntries(null)}
        entries={compressEntries ?? []}
        base={base}
        cwd={path}
        onJob={(id) => { setCompressEntries(null); setJob({ id, title: t('Mengompres file', 'Compressing files'), ok: t('Berhasil membuat arsip', 'Archive created successfully') }); }}
      />
      <ExtractDialog
        open={!!extractEntry}
        onOpenChange={(v) => !v && setExtractEntry(null)}
        entry={extractEntry}
        base={base}
        onJob={(id) => { setExtractEntry(null); setJob({ id, title: t('Mengekstrak arsip', 'Extracting archive'), ok: t('Berhasil mengekstrak arsip', 'Archive extracted successfully') }); }}
      />
      <JobProgressDialog
        jobId={job?.id}
        onClose={() => { setJob(null); refresh(); }}
        title={job?.title ?? ''}
        successMessage={job?.ok}
        onDone={refresh}
        onFailed={refresh}
      />
      <EditorDialog open={!!editPath} onOpenChange={(v) => !v && setEditPath(null)} base={base} path={editPath} onSaved={refresh} />
      <PreviewDialog open={!!preview} onOpenChange={(v) => !v && setPreview(null)} accountId={accountId} entry={preview} />
      <PropertiesDialog open={!!propsPath} onOpenChange={(v) => !v && setPropsPath(null)} base={base} path={propsPath} />
      <TrashDialog open={trashOpen} onOpenChange={setTrashOpen} base={base} onChanged={refresh} />
      <UploadPanel uploads={uploads} />
    </>
  );
}
