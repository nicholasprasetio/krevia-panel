import { Info } from 'lucide-react';
import { Dialog, ErrorState, KeyValueList, Skeleton } from '@/components/ui';
import { formatBytes, formatDate } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi } from '@/lib/query';
import { describeMode, displayPath, type Entry } from '../api';

/** Fresh details of one file or folder from GET /files/stat (the list row may be stale). */
export function PropertiesDialog({
  open, onOpenChange, base, path,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  base: string;
  path: string | null;
}) {
  const q = useApi<Entry>(open && path ? `${base}/stat` : null, { params: { path: path ?? '' }, staleTime: 0 });
  const e = q.data;
  const typeLabel = !e ? '' : e.type === 'dir' ? t('Folder', 'Folder') : e.type === 'link' ? t('Tautan simbolik', 'Symbolic link') : t('File', 'File');
  return (
    <Dialog
      open={open && !!path}
      onOpenChange={onOpenChange}
      icon={Info}
      size="md"
      title={t('Properti', 'Properties')}
    >
      {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !e ? <Skeleton className="h-56 w-full" /> : (
        <KeyValueList
          dense
          items={[
            { label: t('Nama', 'Name'), value: <span className="break-all">{e.name}</span> },
            { label: t('Jenis', 'Type'), value: typeLabel },
            { label: t('Lokasi', 'Location'), value: <span className="break-all">{displayPath(e.path)}</span>, mono: true, copy: e.path },
            { label: t('Ukuran', 'Size'), value: formatBytes(e.size), hidden: e.type === 'dir' },
            { label: t('Jenis isi', 'Content type'), value: e.mime ?? '', mono: true, hidden: !e.mime },
            { label: t('Diubah', 'Modified'), value: formatDate(e.mtime) },
            { label: t('Izin akses', 'Permissions'), value: `${e.mode} (${e.perms})`, mono: true, hint: describeMode(e.mode) || undefined },
            { label: t('Tujuan tautan', 'Link target'), value: <span className="break-all">{e.target ?? ''}</span>, mono: true, hidden: e.type !== 'link' || !e.target },
            { label: t('File tersembunyi', 'Hidden file'), value: t('Ya', 'Yes'), hidden: !e.hidden },
          ]}
        />
      )}
    </Dialog>
  );
}
