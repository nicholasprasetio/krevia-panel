import { CircleAlert, CircleCheck, ChevronDown, ChevronUp, CloudUpload, Loader2, RotateCcw, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, IconButton, Progress } from '@/components/ui';
import { ApiError, upload, type UploadHandle } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';

export interface UploadItem {
  id: number;
  file: File;
  /** Name sent to the server (may contain dir/name for folder uploads). */
  name: string;
  dest: string;
  progress: number;
  status: 'queued' | 'uploading' | 'done' | 'skipped' | 'error';
  message?: string;
  overwrite?: boolean;
}

export interface PickedFile { file: File; rel?: string }

let seq = 0;

/** Flatten a DataTransfer (including dropped folders) into files with relative paths. */
export async function filesFromDataTransfer(dt: DataTransfer): Promise<PickedFile[]> {
  const out: PickedFile[] = [];
  const items = Array.from(dt.items ?? []);
  const entries = items.map((i) => (typeof (i as any).webkitGetAsEntry === 'function' ? (i as any).webkitGetAsEntry() : null)).filter(Boolean);
  if (!entries.length) return Array.from(dt.files).map((file) => ({ file }));

  const readAll = (reader: any): Promise<any[]> =>
    new Promise((resolve, reject) => {
      const acc: any[] = [];
      const next = () =>
        reader.readEntries((batch: any[]) => {
          if (!batch.length) resolve(acc);
          else {
            acc.push(...batch);
            next();
          }
        }, reject);
      next();
    });
  const walk = async (entry: any, prefix: string) => {
    if (entry.isFile) {
      const file: File = await new Promise((res, rej) => entry.file(res, rej));
      out.push({ file, rel: prefix + entry.name });
    } else if (entry.isDirectory) {
      const kids = await readAll(entry.createReader());
      for (const k of kids) await walk(k, `${prefix}${entry.name}/`);
    }
  };
  for (const e of entries) await walk(e, '');
  return out;
}

/**
 * Upload queue: one request per file (per-file progress), 2 in parallel.
 * `onFinished` is called once the queue drains so the caller can refresh its listing.
 */
export function useUploads(base: string, onFinished: () => void) {
  const [items, setItems] = useState<UploadItem[]>([]);
  const handles = useRef(new Map<number, UploadHandle<any>>());
  const running = useRef(0);
  const finishedRef = useRef(onFinished);
  finishedRef.current = onFinished;
  const itemsRef = useRef<UploadItem[]>([]);
  itemsRef.current = items;
  const dirty = useRef(false);

  const patch = useCallback((id: number, p: Partial<UploadItem>) => setItems((l) => l.map((i) => (i.id === id ? { ...i, ...p } : i))), []);

  const pump = useCallback(() => {
    const list = itemsRef.current;
    while (running.current < 2) {
      const next = list.find((i) => i.status === 'queued' && !handles.current.has(i.id));
      if (!next) break;
      running.current++;
      const fd = new FormData();
      fd.append('path', next.dest);
      if (next.overwrite) fd.append('overwrite', '1');
      fd.append('file', next.file, next.name);
      patch(next.id, { status: 'uploading', progress: 0 });
      const h = upload<{ uploaded: unknown[]; skipped: { name: string; reason: string }[] }>(`${base}/upload`, fd, (p) => patch(next.id, { progress: p }));
      handles.current.set(next.id, h);
      h
        .then((res) => {
          const skipped = res?.skipped?.[0];
          if (skipped && !res.uploaded?.length) patch(next.id, { status: 'skipped', message: skipped.reason });
          else patch(next.id, { status: 'done', progress: 100 });
          dirty.current = true;
        })
        .catch((e) => {
          if (e?.name === 'AbortError' || /abort/i.test(String(e?.message))) patch(next.id, { status: 'error', message: t('Dibatalkan', 'Cancelled') });
          else if (e instanceof ApiError && e.status === 409) patch(next.id, { status: 'skipped', message: t('Sudah ada di folder ini.', 'Already exists in this folder.') });
          else patch(next.id, { status: 'error', message: e instanceof Error ? e.message : t('Gagal mengunggah', 'Upload failed') });
        })
        .finally(() => {
          handles.current.delete(next.id);
          running.current--;
          const stillBusy = itemsRef.current.some((i) => i.id !== next.id && (i.status === 'queued' || i.status === 'uploading'));
          if (!stillBusy && dirty.current) {
            dirty.current = false;
            finishedRef.current();
          }
          // re-run the pump on the next tick so state is flushed
          setTimeout(pump, 0);
        });
    }
  }, [base, patch]);

  const add = useCallback(
    (picked: PickedFile[], dest: string, overwrite = false) => {
      if (!picked.length) return;
      const added: UploadItem[] = picked.map((p) => ({
        id: ++seq,
        file: p.file,
        name: p.rel ?? p.file.name,
        dest,
        progress: 0,
        status: 'queued',
        overwrite,
      }));
      itemsRef.current = [...itemsRef.current, ...added];
      setItems(itemsRef.current);
      setTimeout(pump, 0);
    },
    [pump],
  );

  const retry = useCallback(
    (id: number, overwrite: boolean) => {
      itemsRef.current = itemsRef.current.map((i) => (i.id === id ? { ...i, status: 'queued', progress: 0, message: undefined, overwrite } : i));
      setItems(itemsRef.current);
      setTimeout(pump, 0);
    },
    [pump],
  );

  const cancel = useCallback((id: number) => {
    const h = handles.current.get(id);
    if (h) h.abort();
    else setItems((l) => l.filter((i) => i.id !== id));
  }, []);

  const clearFinished = useCallback(() => setItems((l) => l.filter((i) => i.status === 'queued' || i.status === 'uploading')), []);

  return { items, add, retry, cancel, clearFinished };
}

/** Floating panel (bottom right) listing uploads. */
export function UploadPanel({ uploads }: { uploads: ReturnType<typeof useUploads> }) {
  const { items, retry, cancel, clearFinished } = uploads;
  const [collapsed, setCollapsed] = useState(false);
  const active = items.filter((i) => i.status === 'queued' || i.status === 'uploading').length;
  const failed = items.filter((i) => i.status === 'error' || i.status === 'skipped').length;

  useEffect(() => {
    if (active > 0) setCollapsed(false);
  }, [active]);

  if (!items.length) return null;
  const total = items.length;
  const done = items.filter((i) => i.status === 'done').length;

  return (
    <div role="region" aria-label={t('Unggahan', 'Uploads')} className="fixed bottom-4 right-4 z-40 w-[min(26rem,calc(100vw-2rem))] overflow-hidden rounded-xl border border-line bg-surface shadow-xl">
      <div className="flex items-center gap-2 border-b border-line bg-surface-2 px-3 py-2">
        {active > 0 ? <Loader2 className="size-4 animate-spin text-primary-text" aria-hidden /> : failed ? <CircleAlert className="size-4 text-warning" aria-hidden /> : <CircleCheck className="size-4 text-success" aria-hidden />}
        <div className="min-w-0 flex-1 text-[13px] font-semibold">
          {active > 0
            ? t(`Mengunggah… ${total - active} dari ${total} file selesai`, `Uploading… ${total - active} of ${total} files finished`)
            : failed
              ? t(`${done} berhasil, ${failed} perlu dicek`, `${done} done, ${failed} need attention`)
              : t(`${done} file berhasil diunggah`, `${done} file(s) uploaded successfully`)}
        </div>
        <IconButton icon={collapsed ? ChevronUp : ChevronDown} label={collapsed ? t('Buka daftar', 'Expand list') : t('Ciutkan daftar', 'Collapse list')} variant="ghost" size="sm" onClick={() => setCollapsed((v) => !v)} />
        {active === 0 && <IconButton icon={X} label={t('Tutup', 'Close')} variant="ghost" size="sm" onClick={clearFinished} />}
      </div>
      {!collapsed && (
        <ul className="max-h-72 divide-y divide-line overflow-auto">
          {items.map((i) => (
            <li key={i.id} className="grid gap-1.5 px-3 py-2">
              <div className="flex items-center gap-2">
                <CloudUpload className={cn('size-4 shrink-0', i.status === 'done' ? 'text-success' : i.status === 'error' ? 'text-danger' : i.status === 'skipped' ? 'text-warning' : 'text-fg-muted')} aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium" title={i.name}>{i.name}</div>
                  <div className="text-xs text-fg-muted">
                    {i.status === 'uploading' ? `${i.progress}% · ${formatBytes(i.file.size)}` : i.status === 'queued' ? t('Menunggu…', 'Waiting…') : i.status === 'done' ? formatBytes(i.file.size) : i.message}
                  </div>
                </div>
                {i.status === 'skipped' && (
                  <Button size="xs" variant="outline" onClick={() => retry(i.id, true)}>{t('Timpa', 'Replace')}</Button>
                )}
                {i.status === 'error' && <IconButton icon={RotateCcw} label={t('Coba lagi', 'Retry')} size="sm" variant="ghost" onClick={() => retry(i.id, false)} />}
                {(i.status === 'queued' || i.status === 'uploading') && <IconButton icon={X} label={t('Batalkan', 'Cancel')} size="sm" variant="ghost" onClick={() => cancel(i.id)} />}
              </div>
              {(i.status === 'uploading' || i.status === 'queued') && <Progress value={i.progress} size="sm" />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
