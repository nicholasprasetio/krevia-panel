import { FileText, Save } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Badge, Button, CodeEditor, confirm, Dialog, ErrorState, Skeleton, Switch } from '@/components/ui';
import { api, ApiError, errorMessage } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import { t } from '@/lib/i18n';
import { invalidate, useApi } from '@/lib/query';
import { baseName } from '../api';

interface Content { path: string; name: string; content: string; size: number; mtime: string; mtime_ms: number; mode: string; encoding: string }

/** Text editor for a file (CodeMirror), saves atomically with conflict detection. */
export function EditorDialog({
  open, onOpenChange, base, path, onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  base: string;
  path: string | null;
  onSaved: () => void;
}) {
  const url = open && path ? `${base}/content` : null;
  const { data, isLoading, error, refetch } = useApi<Content>(url, { params: { path: path ?? '' }, staleTime: 0, retry: false });
  const [text, setText] = useState('');
  const [wrap, setWrap] = useState(false);
  const [saving, setSaving] = useState(false);
  const mtime = useRef<number | undefined>(undefined);
  const loaded = useRef('');

  useEffect(() => {
    if (data) {
      setText(data.content);
      loaded.current = data.content;
      mtime.current = data.mtime_ms;
    }
  }, [data]);

  const dirty = !!data && text !== loaded.current;
  const name = path ? baseName(path) : '';

  const save = async () => {
    if (!path || saving) return;
    setSaving(true);
    try {
      const res = await api<{ mtime_ms: number }>(`${base}/content`, { method: 'PUT', body: { path, content: text, expected_mtime_ms: mtime.current } });
      mtime.current = res.mtime_ms;
      loaded.current = text;
      toast.success(t(`Berhasil menyimpan ${name}`, `${name} saved successfully`));
      await invalidate(base);
      onSaved();
      // force re-render of the dirty flag
      setText((v) => v);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        const ok = await confirm({
          title: t('File ini berubah di tempat lain', 'This file changed elsewhere'),
          description: t(
            'Sejak Anda membukanya, file ini diubah (misalnya lewat FTP atau tab lain). Menyimpan sekarang akan menimpa perubahan itu.',
            'Since you opened it, the file was changed (for example over FTP or in another tab). Saving now will overwrite that change.',
          ),
          danger: true,
          confirmLabel: t('Timpa dan simpan', 'Overwrite and save'),
        });
        if (ok) {
          try {
            const res = await api<{ mtime_ms: number }>(`${base}/content`, { method: 'PUT', body: { path, content: text } });
            mtime.current = res.mtime_ms;
            loaded.current = text;
            toast.success(t(`Berhasil menyimpan ${name}`, `${name} saved successfully`));
            onSaved();
            setText((v) => v);
          } catch (e2) {
            toast.error(errorMessage(e2));
          }
        }
      } else {
        toast.error(errorMessage(e));
      }
    } finally {
      setSaving(false);
    }
  };

  const close = async (v: boolean) => {
    if (!v && dirty) {
      const ok = await confirm({
        title: t('Buang perubahan?', 'Discard changes?'),
        description: t('Ada perubahan yang belum disimpan. Jika ditutup, perubahan itu hilang.', 'You have unsaved changes. If you close now they are lost.'),
        danger: true,
        confirmLabel: t('Buang perubahan', 'Discard changes'),
      });
      if (!ok) return;
    }
    onOpenChange(v);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => void close(v)}
      size="2xl"
      icon={FileText}
      title={
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-sm sm:text-base">{name}</span>
          {dirty && <Badge tone="warning" dot size="sm">{t('Belum disimpan', 'Unsaved')}</Badge>}
        </span>
      }
      description={path ? `~/${path}${data ? ` · ${formatBytes(data.size)}` : ''}` : undefined}
      footer={
        <>
          <Switch size="sm" checked={wrap} onCheckedChange={setWrap} label={t('Bungkus baris', 'Wrap lines')} />
          <span className="flex-1" />
          <Button variant="outline" onClick={() => void close(false)}>{dirty ? t('Batal', 'Cancel') : t('Tutup', 'Close')}</Button>
          <Button icon={Save} loading={saving} disabled={!dirty} onClick={() => void save()}>{t('Simpan', 'Save')}</Button>
        </>
      }
    >
      {isLoading ? (
        <Skeleton className="h-[50vh] w-full" />
      ) : error || !data ? (
        <ErrorState error={error} onRetry={() => void refetch()} title={t('File ini tidak bisa dibuka di editor', 'This file cannot be opened in the editor')} />
      ) : (
        <CodeEditor value={text} onChange={setText} filename={name} wrap={wrap} height="55vh" onSave={() => void save()} autoFocus />
      )}
    </Dialog>
  );
}
