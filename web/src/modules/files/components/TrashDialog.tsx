import { ArchiveRestore, Folder, FileText, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button, confirm, DataTable, Dialog, type Column } from '@/components/ui';
import { api } from '@/lib/api';
import { formatBytes, formatRelative } from '@/lib/format';
import { t } from '@/lib/i18n';
import { invalidate, useApiMutation, useListQuery } from '@/lib/query';
import { toast } from 'sonner';
import { ApiError } from '@/lib/api';
import type { TrashItem } from '../api';

/** Trash: restore or purge deleted items (kept 30 days). */
export function TrashDialog({
  open, onOpenChange, base, onChanged,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  base: string;
  onChanged: () => void;
}) {
  const list = useListQuery<TrashItem>(open ? `${base}/trash` : null, { perPage: 10 });
  const meta = list.data as (typeof list.data & { total_size?: number; retention_days?: number }) | undefined;
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    await invalidate(`${base}/trash`);
    onChanged();
  };

  const restore = async (items: TrashItem[], clear?: () => void) => {
    setBusy(true);
    try {
      await api(`${base}/trash/restore`, { method: 'POST', body: { ids: items.map((i) => i.id) } });
      toast.success(t(`Berhasil memulihkan ${items.length} item`, `Restored ${items.length} item(s) successfully`));
      clear?.();
      await refresh();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        const ok = await confirm({
          title: t('Ada file dengan nama yang sama', 'A file with the same name exists'),
          description: t('Di lokasi asalnya sudah ada file atau folder dengan nama yang sama. Timpa dengan yang dipulihkan?', 'The original location already has an item with that name. Overwrite it with the restored one?'),
          danger: true,
          confirmLabel: t('Timpa', 'Overwrite'),
        });
        if (ok) {
          try {
            await api(`${base}/trash/restore`, { method: 'POST', body: { ids: items.map((i) => i.id), overwrite: true } });
            toast.success(t(`Berhasil memulihkan ${items.length} item`, `Restored ${items.length} item(s) successfully`));
            clear?.();
            await refresh();
          } catch (e2) {
            toast.error((e2 as Error).message);
          }
        }
      } else toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const empty = useApiMutation<{ ids?: number[] }>({
    url: `${base}/trash/empty`,
    invalidate: [`${base}/trash`],
    success: (r: any) => ({ id: `Berhasil menghapus permanen — ${formatBytes(r?.freed_bytes ?? 0)} dibebaskan`, en: `Deleted permanently — ${formatBytes(r?.freed_bytes ?? 0)} freed` }),
    onSuccess: () => onChanged(),
  });

  const purge = (items: TrashItem[], clear?: () => void) =>
    void confirm({
      title: t(`Hapus permanen ${items.length} item?`, `Permanently delete ${items.length} item(s)?`),
      description: t('Item ini dihapus selamanya dan tidak bisa dipulihkan lagi.', 'These items are deleted for good and cannot be restored.'),
      danger: true,
      confirmLabel: t('Hapus permanen', 'Delete permanently'),
      onConfirm: async () => {
        await empty.mutateAsync({ ids: items.map((i) => i.id) });
        clear?.();
      },
    });

  const columns: Column<TrashItem>[] = [
    {
      key: 'name', header: t('Nama', 'Name'), primary: true,
      render: (i) => (
        <span className="flex min-w-0 items-center gap-2">
          {i.is_dir ? <Folder className="size-4 shrink-0 text-primary-text" /> : <FileText className="size-4 shrink-0 text-fg-muted" />}
          <span className="min-w-0">
            <span className="block truncate font-medium">{i.name}</span>
            <span className="block truncate font-mono text-xs text-fg-subtle">~/{i.original_path}</span>
          </span>
        </span>
      ),
    },
    { key: 'size', header: t('Ukuran', 'Size'), align: 'right', render: (i) => (i.is_dir ? '—' : formatBytes(i.size)) },
    { key: 'deleted_at', header: t('Dihapus', 'Deleted'), hideOnMobile: true, render: (i) => formatRelative(i.deleted_at) },
  ];

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="xl"
      icon={Trash2}
      title={t('Tempat sampah', 'Trash')}
      description={t(
        `File yang dihapus disimpan ${meta?.retention_days ?? 30} hari sebelum dihapus otomatis. Ruang yang dipakai: ${formatBytes(meta?.total_size ?? 0)}.`,
        `Deleted files are kept for ${meta?.retention_days ?? 30} days before they are removed automatically. Space used: ${formatBytes(meta?.total_size ?? 0)}.`,
      )}
      footer={
        <>
          <Button
            variant="danger-outline"
            icon={Trash2}
            disabled={!list.total}
            onClick={() =>
              void confirm({
                title: t('Kosongkan tempat sampah?', 'Empty the trash?'),
                description: t(`${list.total} item dihapus selamanya dan tidak bisa dipulihkan.`, `${list.total} item(s) are deleted for good and cannot be restored.`),
                danger: true,
                confirmLabel: t('Kosongkan', 'Empty trash'),
                typeToConfirm: t('KOSONGKAN', 'EMPTY'),
                onConfirm: () => empty.mutateAsync({}),
              })
            }
          >
            {t('Kosongkan sampah', 'Empty trash')}
          </Button>
          <span className="flex-1" />
          <Button variant="outline" onClick={() => onOpenChange(false)}>{t('Tutup', 'Close')}</Button>
        </>
      }
    >
      <DataTable
        list={list}
        columns={columns}
        card={false}
        dense
        searchable
        searchPlaceholder={t('Cari di sampah…', 'Search the trash…')}
        selectable
        bulkActions={[
          { label: t('Pulihkan', 'Restore'), icon: ArchiveRestore, onSelect: (rows, clear) => void restore(rows, clear) },
          { label: t('Hapus permanen', 'Delete permanently'), icon: Trash2, danger: true, onSelect: (rows, clear) => purge(rows, clear) },
        ]}
        rowActions={(i) => [
          { label: t('Pulihkan', 'Restore'), icon: ArchiveRestore, onSelect: () => void restore([i]), disabled: busy },
          { label: t('Hapus permanen', 'Delete permanently'), icon: Trash2, danger: true, separator: true, onSelect: () => purge([i]) },
        ]}
        empty={{
          icon: Trash2,
          title: t('Tempat sampah kosong', 'The trash is empty'),
          description: t('File yang Anda hapus muncul di sini dan bisa dipulihkan selama 30 hari.', 'Files you delete show up here and can be restored for 30 days.'),
        }}
      />
    </Dialog>
  );
}
