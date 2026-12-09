import { FileText, Paperclip, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { Button, IconButton, Progress, Spinner } from '@/components/ui';
import { api, errorMessage, upload } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi } from '@/lib/query';
import type { Attachment } from '../api';

interface Rules { max_bytes: number; max_per_message: number; extensions: string[] }

interface Item { key: number; name: string; size: number; progress: number; status: 'uploading' | 'done' | 'error'; id?: number; error?: string; abort?: () => void }

let seq = 0;

/** Upload state for one message. `ids` go into `attachments` of the ticket/reply request. */
export function useAttachments() {
  const rules = useApi<Rules>('/api/support/attachment-rules', { staleTime: 10 * 60_000 });
  const [items, setItems] = useState<Item[]>([]);
  const patch = (key: number, p: Partial<Item>) => setItems((l) => l.map((i) => (i.key === key ? { ...i, ...p } : i)));
  const max = rules.data?.max_per_message ?? 5;

  const add = (files: FileList | File[]) => {
    const list = Array.from(files);
    const r = rules.data;
    let slots = max - items.filter((i) => i.status !== 'error').length;
    for (const file of list) {
      const key = ++seq;
      const ext = file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase() : '';
      let error: string | undefined;
      if (slots <= 0) error = t(`Maksimal ${max} lampiran per pesan.`, `At most ${max} attachments per message.`);
      else if (r && !r.extensions.includes(ext)) error = t('Jenis file ini tidak diizinkan.', 'This file type is not allowed.');
      else if (r && file.size > r.max_bytes) error = t(`File terlalu besar (maks. ${formatBytes(r.max_bytes)}).`, `File too large (max ${formatBytes(r.max_bytes)}).`);
      else if (file.size === 0) error = t('File kosong.', 'The file is empty.');
      if (error) {
        setItems((l) => [...l, { key, name: file.name, size: file.size, progress: 0, status: 'error', error }]);
        continue;
      }
      slots--;
      const fd = new FormData();
      fd.append('file', file);
      const handle = upload<Attachment>('/api/support/attachments', fd, (p) => patch(key, { progress: p }));
      setItems((l) => [...l, { key, name: file.name, size: file.size, progress: 0, status: 'uploading', abort: handle.abort }]);
      handle.then(
        (res) => patch(key, { status: 'done', progress: 100, id: res.id }),
        (e) => patch(key, { status: 'error', error: errorMessage(e) }),
      );
    }
  };

  const remove = (item: Item) => {
    item.abort?.();
    setItems((l) => l.filter((i) => i.key !== item.key));
    if (item.id) void api.del(`/api/support/attachments/${item.id}`).catch(() => undefined);
  };

  /** After a successful send: the server owns the files now. */
  const clear = () => setItems([]);
  /** Dialog cancelled: remove unsent uploads. */
  const discard = () => {
    for (const i of items) {
      i.abort?.();
      if (i.id) void api.del(`/api/support/attachments/${i.id}`).catch(() => undefined);
    }
    setItems([]);
  };

  return {
    items,
    ids: items.filter((i) => i.status === 'done' && i.id).map((i) => i.id as number),
    busy: items.some((i) => i.status === 'uploading'),
    rules: rules.data,
    add,
    remove,
    clear,
    discard,
  };
}

export function AttachmentPicker({ att, disabled }: { att: ReturnType<typeof useAttachments>; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const accept = att.rules ? att.rules.extensions.map((e) => `.${e}`).join(',') : undefined;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <input
          ref={input}
          type="file"
          multiple
          hidden
          accept={accept}
          aria-label={t('Pilih file lampiran', 'Choose attachment files')}
          onChange={(e) => {
            if (e.target.files) att.add(e.target.files);
            e.target.value = '';
          }}
        />
        <Button type="button" variant="outline" size="sm" icon={Paperclip} disabled={disabled} onClick={() => input.current?.click()}>
          {t('Lampirkan file', 'Attach files')}
        </Button>
        <span className="text-xs text-fg-muted">
          {att.rules
            ? t(`Maks. ${att.rules.max_per_message} file, masing-masing ${formatBytes(att.rules.max_bytes)}.`, `Up to ${att.rules.max_per_message} files, ${formatBytes(att.rules.max_bytes)} each.`)
            : t('Tangkapan layar, log, atau dokumen membantu kami menjawab lebih cepat.', 'Screenshots, logs or documents help us answer faster.')}
        </span>
      </div>
      {att.items.length > 0 && (
        <ul className="grid gap-2">
          {att.items.map((i) => (
            <li key={i.key} className="flex items-center gap-3 rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm">
              {i.status === 'uploading' ? <Spinner size="sm" /> : <FileText className="size-4 shrink-0 text-fg-muted" aria-hidden />}
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium text-fg">{i.name} <span className="font-normal text-fg-muted">· {formatBytes(i.size)}</span></div>
                {i.status === 'uploading' && <Progress value={i.progress} size="sm" className="mt-1" />}
                {i.status === 'error' && <div className="text-xs text-danger" role="alert">{i.error}</div>}
              </div>
              <IconButton icon={X} label={t(`Hapus lampiran ${i.name}`, `Remove attachment ${i.name}`)} variant="ghost" size="sm" onClick={() => att.remove(i)} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
