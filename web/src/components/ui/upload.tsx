import { CircleCheck, CircleX, CloudUpload, File as FileIcon, X } from 'lucide-react';
import { useRef, useState, type DragEvent } from 'react';
import { upload, type UploadHandle } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import { t, tm, type Text } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { Progress } from './display';

export type Uploader = (file: File, onProgress: (percent: number) => void) => UploadHandle<unknown> | Promise<unknown>;

export interface FileDropzoneProps {
  /** Upload URL (or a function of the file). The file is sent as multipart field `field`. */
  url?: string | ((file: File) => string);
  /** Multipart field name (default 'file'). */
  field?: string;
  /** Extra multipart fields sent with every file. */
  data?: Record<string, string>;
  /** Custom uploader instead of url/field (receives a progress callback). */
  uploader?: Uploader;
  /** e.g. '.zip,.tar.gz' or 'image/*' */
  accept?: string;
  multiple?: boolean;
  /** Max size per file in bytes. */
  maxSize?: number;
  /** Uploads run one by one (default 2 in parallel). */
  concurrency?: number;
  disabled?: boolean;
  /** Text under the main prompt (e.g. allowed types). */
  hint?: Text;
  /** Called after each successful file. */
  onUploaded?: (file: File, response: unknown) => void;
  /** Called once all queued files finished (successfully or not). */
  onComplete?: (results: { file: File; ok: boolean; response?: unknown; error?: string }[]) => void;
  /** Smaller drop area. */
  compact?: boolean;
  className?: string;
}

interface Item {
  id: number;
  file: File;
  progress: number;
  status: 'queued' | 'uploading' | 'done' | 'error';
  error?: string;
  handle?: { abort?: () => void };
}

let seq = 0;

/**
 * Drag & drop (or click) multi-file upload with per-file progress.
 *   <FileDropzone url={`/api/accounts/${id}/files/upload`} data={{ path: cwd }} onComplete={() => refetch()} />
 */
export function FileDropzone({ url, field = 'file', data, uploader, accept, multiple = true, maxSize, concurrency = 2, disabled, hint, onUploaded, onComplete, compact, className }: FileDropzoneProps) {
  const [items, setItems] = useState<Item[]>([]);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const patch = (id: number, p: Partial<Item>) => setItems((list) => list.map((i) => (i.id === id ? { ...i, ...p } : i)));

  const run = async (queue: Item[]) => {
    const results: { file: File; ok: boolean; response?: unknown; error?: string }[] = [];
    let cursor = 0;
    const worker = async () => {
      while (cursor < queue.length) {
        const item = queue[cursor++]!;
        if (item.status === 'error') {
          results.push({ file: item.file, ok: false, error: item.error });
          continue;
        }
        patch(item.id, { status: 'uploading' });
        try {
          const onProgress = (p: number) => patch(item.id, { progress: p });
          let h: UploadHandle<unknown> | Promise<unknown>;
          if (uploader) h = uploader(item.file, onProgress);
          else {
            const fd = new FormData();
            for (const [k, v] of Object.entries(data ?? {})) fd.append(k, v);
            fd.append(field, item.file, item.file.name);
            h = upload(typeof url === 'function' ? url(item.file) : url!, fd, onProgress);
          }
          patch(item.id, { handle: h as { abort?: () => void } });
          const res = await h;
          patch(item.id, { status: 'done', progress: 100 });
          results.push({ file: item.file, ok: true, response: res });
          onUploaded?.(item.file, res);
        } catch (e) {
          const message = e instanceof Error ? e.message : t('Unggahan gagal.', 'Upload failed.');
          patch(item.id, { status: 'error', error: message });
          results.push({ file: item.file, ok: false, error: message });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
    onComplete?.(results);
  };

  const add = (files: FileList | File[] | null) => {
    if (!files || disabled) return;
    const list = Array.from(files).slice(0, multiple ? undefined : 1);
    if (!list.length) return;
    const queued: Item[] = list.map((file) => {
      const tooBig = maxSize && file.size > maxSize;
      return {
        id: ++seq,
        file,
        progress: 0,
        status: tooBig ? 'error' : 'queued',
        error: tooBig ? t(`Melebihi batas ${formatBytes(maxSize)}.`, `Larger than ${formatBytes(maxSize)}.`) : undefined,
      };
    });
    setItems((prev) => [...prev.filter((i) => i.status === 'uploading' || i.status === 'queued'), ...queued]);
    void run(queued);
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    add(e.dataTransfer.files);
  };

  return (
    <div className={cn('grid grid-cols-[minmax(0,1fr)] gap-3', className)}>
      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-disabled={disabled || undefined}
        onClick={() => !disabled && input.current?.click()}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), input.current?.click())}
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled) setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        className={cn(
          'kp-focus flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-line-strong bg-surface-2 text-center transition-colors',
          compact ? 'px-4 py-5' : 'px-6 py-10',
          over ? 'border-primary bg-primary-soft' : 'hover:border-primary/60 hover:bg-primary-soft/40',
          disabled && 'pointer-events-none opacity-55',
        )}
      >
        <span className={cn('grid place-items-center rounded-full bg-primary-soft text-primary-text', compact ? 'size-9' : 'size-12')}>
          <CloudUpload className={compact ? 'size-5' : 'size-6'} aria-hidden />
        </span>
        <div className="text-sm font-semibold text-fg">
          {t('Tarik & lepas file di sini, atau ', 'Drag & drop files here, or ')}
          <span className="text-primary-text underline underline-offset-4">{t('pilih file', 'browse')}</span>
        </div>
        {(hint || maxSize) && (
          <div className="text-[13px] text-fg-subtle">
            {tm(hint)}
            {hint && maxSize ? ' · ' : ''}
            {maxSize ? t(`Maks. ${formatBytes(maxSize)} per file`, `Max ${formatBytes(maxSize)} per file`) : ''}
          </div>
        )}
        <input
          ref={input}
          type="file"
          hidden
          accept={accept}
          multiple={multiple}
          onChange={(e) => {
            add(e.target.files);
            e.target.value = '';
          }}
        />
      </div>

      {items.length > 0 && (
        <ul className="grid grid-cols-[minmax(0,1fr)] gap-2" aria-live="polite">
          {items.map((i) => (
            <li key={i.id} className="flex items-center gap-3 rounded-lg border border-line bg-surface px-3 py-2.5">
              <FileIcon className="size-4 shrink-0 text-fg-subtle" aria-hidden />
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2 text-sm">
                  <span className="truncate font-medium text-fg">{i.file.name}</span>
                  <span className="shrink-0 text-xs tabular-nums text-fg-subtle">
                    {i.status === 'uploading' ? `${i.progress}%` : formatBytes(i.file.size)}
                  </span>
                </div>
                {i.status === 'error' ? (
                  <div className="text-xs text-danger">{i.error}</div>
                ) : (
                  <Progress value={i.progress} size="xs" tone={i.status === 'done' ? 'success' : 'primary'} className="mt-1.5" />
                )}
              </div>
              {i.status === 'done' && <CircleCheck className="size-4 shrink-0 text-success" aria-label={t('Selesai', 'Done')} />}
              {i.status === 'error' && <CircleX className="size-4 shrink-0 text-danger" aria-label={t('Gagal', 'Failed')} />}
              {(i.status === 'uploading' || i.status === 'error' || i.status === 'done') && (
                <button
                  type="button"
                  className="kp-focus grid size-7 place-items-center rounded-md text-fg-subtle hover:bg-surface-3 hover:text-fg"
                  aria-label={i.status === 'uploading' ? t('Batalkan', 'Cancel') : t('Tutup', 'Dismiss')}
                  onClick={() => (i.status === 'uploading' ? i.handle?.abort?.() : setItems((l) => l.filter((x) => x.id !== i.id)))}
                >
                  <X className="size-4" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
