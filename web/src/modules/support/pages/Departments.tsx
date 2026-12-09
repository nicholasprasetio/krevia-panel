import { Building2, Pencil, Plus, Star, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Badge, Button, confirm, DataTable, FormDialog, FormField, Input, PageHeader, Select, Switch, type Column } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { conflictTo } from '../api';

interface Dept {
  id: number; name: string; description: string | null; email: string | null; is_active: boolean; is_default: boolean; sort_order: number;
  created_at: string; ticket_count: number; open_count: number;
}
const BASE = '/api/admin/support/departments';
const REFRESH = [BASE, '/api/support/departments'];
const EMPTY = { name: '', description: '', email: '', sort_order: 0, is_active: true, is_default: false };

function DeptDialog({ open, onOpenChange, item }: { open: boolean; onOpenChange: (v: boolean) => void; item: Dept | null }) {
  const form = useForm(EMPTY);
  const save = useApiMutation<Record<string, unknown>, Dept>({
    method: item ? 'PATCH' : 'POST',
    url: item ? `${BASE}/${item.id}` : BASE,
    invalidate: REFRESH,
    errorToast: false,
    success: item ? { id: 'Berhasil menyimpan departemen', en: 'Department saved' } : { id: 'Berhasil membuat departemen', en: 'Department created' },
  });
  useEffect(() => {
    if (open) form.reset(item ? { name: item.name, description: item.description ?? '', email: item.email ?? '', sort_order: item.sort_order, is_active: item.is_active, is_default: item.is_default } : EMPTY);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, item?.id]);
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      icon={Building2}
      title={item ? t('Ubah departemen', 'Edit department') : t('Buat departemen', 'New department')}
      submitLabel={item ? t('Simpan', 'Save') : t('Buat', 'Create')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        await save.mutateAsync({ name: v.name.trim(), description: v.description.trim(), email: v.email.trim(), sort_order: Number(v.sort_order) || 0, is_active: v.is_active, is_default: v.is_default }).catch(conflictTo(form.setError, 'name'));
        onOpenChange(false);
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Nama', 'Name')} error={form.errors.name} required><Input autoFocus maxLength={80} {...form.bind('name')} /></FormField>
        <FormField label={t('Deskripsi', 'Description')} optional error={form.errors.description} hint={t('Ditampilkan kepada pelanggan saat memilih departemen.', 'Shown to customers when they pick a department.')}>
          <Input {...form.bind('description')} />
        </FormField>
        <FormField label={t('Email notifikasi', 'Notification email')} optional error={form.errors.email} hint={t('Menerima salinan setiap tiket baru di departemen ini.', 'Receives a copy of every new ticket in this department.')}>
          <Input type="email" inputMode="email" {...form.bind('email')} />
        </FormField>
        <FormField label={t('Urutan', 'Order')} error={form.errors.sort_order} hint={t('Angka kecil tampil lebih dulu.', 'Smaller numbers come first.')}>
          <Input type="number" min={0} {...form.bind('sort_order')} />
        </FormField>
        <div className="grid gap-3 rounded-lg border border-line p-4">
          <Switch {...form.bindCheck('is_active')} label={t('Aktif', 'Active')} description={t('Departemen nonaktif tidak bisa dipilih pelanggan.', 'Inactive departments cannot be chosen by customers.')} />
          <Switch {...form.bindCheck('is_default')} label={t('Departemen bawaan', 'Default department')} description={t('Dipilih otomatis saat membuat tiket.', 'Preselected when creating a ticket.')} />
        </div>
      </div>
    </FormDialog>
  );
}

function MoveDialog({ dept, others, onClose }: { dept: Dept | null; others: Dept[]; onClose: () => void }) {
  const form = useForm({ move_to: '' });
  const del = useApiMutation<string>({
    method: 'DELETE',
    url: (moveTo) => `${BASE}/${dept?.id}?move_to=${moveTo}`,
    invalidate: REFRESH,
    errorToast: false,
    success: { id: 'Berhasil menghapus departemen', en: 'Department deleted' },
  });
  return (
    <FormDialog
      open={!!dept}
      onOpenChange={(v) => { if (!v) { onClose(); form.reset(); } }}
      icon={Trash2}
      danger
      title={t(`Hapus departemen ${dept?.name ?? ''}?`, `Delete department ${dept?.name ?? ''}?`)}
      description={t(`${dept?.ticket_count ?? 0} tiket memakai departemen ini. Pindahkan ke departemen lain sebelum menghapus.`, `${dept?.ticket_count ?? 0} tickets use this department. Move them to another department first.`)}
      submitLabel={t('Pindahkan dan hapus', 'Move and delete')}
      submitDisabled={!form.values.move_to}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => { await del.mutateAsync(v.move_to); onClose(); form.reset(); })}
    >
      <FormField label={t('Pindahkan tiket ke', 'Move tickets to')} error={form.errors.move_to} required>
        <Select {...form.bind('move_to')} placeholder={t('Pilih departemen', 'Choose a department')} options={others.map((d) => ({ value: String(d.id), label: d.name }))} />
      </FormField>
    </FormDialog>
  );
}

export default function Departments() {
  const q = useApi<{ items: Dept[] }>(BASE);
  const [editing, setEditing] = useState<Dept | null>(null);
  const [open, setOpen] = useState(false);
  const [moving, setMoving] = useState<Dept | null>(null);
  const setDefault = useApiMutation<Dept>({ method: 'PATCH', url: (d) => `${BASE}/${d.id}`, body: () => ({ is_default: true }), invalidate: REFRESH, success: { id: 'Berhasil mengubah departemen bawaan', en: 'Default department changed' } });
  const del = useApiMutation<Dept>({ method: 'DELETE', url: (d) => `${BASE}/${d.id}`, invalidate: REFRESH, success: { id: 'Berhasil menghapus departemen', en: 'Department deleted' } });
  const items = q.data?.items ?? [];

  const edit = (d: Dept | null) => { setEditing(d); setOpen(true); };
  const columns: Column<Dept>[] = [
    {
      key: 'name', header: t('Departemen', 'Department'), primary: true, sortable: true,
      render: (d) => (
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{d.name}</span>{d.is_default && <Badge tone="primary" icon={Star}>{t('Bawaan', 'Default')}</Badge>}</div>
          {d.description && <div className="line-clamp-1 text-xs text-fg-muted">{d.description}</div>}
        </div>
      ),
    },
    { key: 'email', header: t('Email', 'Email'), hideBelowLg: true },
    { key: 'open_count', header: t('Tiket aktif / total', 'Active / total tickets'), align: 'right', render: (d) => `${d.open_count} / ${d.ticket_count}` },
    { key: 'is_active', header: t('Status', 'Status'), render: (d) => <Badge tone={d.is_active ? 'success' : 'neutral'} dot>{d.is_active ? t('Aktif', 'Active') : t('Nonaktif', 'Inactive')}</Badge> },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Building2}
        title={t('Departemen', 'Departments')}
        description={t('Kelompokkan tiket berdasarkan topik, misalnya teknis, tagihan, atau penjualan.', 'Group tickets by topic, such as technical, billing or sales.')}
        actions={<Button icon={Plus} onClick={() => edit(null)}>{t('Buat departemen', 'New department')}</Button>}
      />
      <DataTable
        rows={items}
        loading={q.isLoading}
        error={q.error}
        onRetry={() => void q.refetch()}
        columns={columns}
        pageSize={0}
        onRowClick={(d) => edit(d)}
        rowActions={(d) => [
          { label: t('Ubah', 'Edit'), icon: Pencil, onSelect: () => edit(d) },
          { label: t('Jadikan bawaan', 'Make default'), icon: Star, hidden: d.is_default || !d.is_active, onSelect: () => setDefault.mutate(d) },
          {
            label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true, disabled: items.length <= 1,
            onSelect: () => {
              if (d.ticket_count > 0) return setMoving(d);
              void confirm({
                title: t(`Hapus departemen ${d.name}?`, `Delete department ${d.name}?`),
                description: t('Departemen ini belum dipakai tiket mana pun.', 'No tickets use this department yet.'),
                danger: true, confirmLabel: t('Hapus', 'Delete'), onConfirm: () => del.mutateAsync(d),
              });
            },
          },
        ]}
        empty={{ icon: Building2, title: t('Belum ada departemen', 'No departments yet'), description: t('Buat minimal satu departemen agar pelanggan bisa mengirim tiket.', 'Create at least one department so customers can send tickets.'), action: <Button icon={Plus} onClick={() => edit(null)}>{t('Buat departemen', 'New department')}</Button> }}
      />
      <DeptDialog open={open} onOpenChange={setOpen} item={editing} />
      <MoveDialog dept={moving} others={items.filter((d) => d.id !== moving?.id && d.is_active)} onClose={() => setMoving(null)} />
    </div>
  );
}
