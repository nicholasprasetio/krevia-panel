import { MessageSquareText, Pencil, Plus, Trash2, Users } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Alert, Badge, Button, confirm, DataTable, FormDialog, FormField, Input, PageHeader, Select, Switch, Textarea, type Column } from '@/components/ui';
import { isSuperAdmin, useMe } from '@/lib/auth';
import { formatRelative } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import type { Department } from '../api';

interface Canned { id: number; title: string; body: string; department_id: number | null; shared: boolean; mine: boolean; updated_at: string }
const BASE = '/api/admin/support/canned-replies';
const EMPTY = { title: '', body: '', department_id: '', shared: false };

function CannedDialog({ open, onOpenChange, item, superAdmin, depts }: { open: boolean; onOpenChange: (v: boolean) => void; item: Canned | null; superAdmin: boolean; depts: Department[] }) {
  const form = useForm(EMPTY);
  const save = useApiMutation<Record<string, unknown>, Canned>({
    method: item ? 'PATCH' : 'POST',
    url: item ? `${BASE}/${item.id}` : BASE,
    invalidate: [BASE],
    errorToast: false,
    success: item ? { id: 'Berhasil menyimpan balasan cepat', en: 'Canned reply saved' } : { id: 'Berhasil membuat balasan cepat', en: 'Canned reply created' },
  });
  useEffect(() => {
    if (open) form.reset(item ? { title: item.title, body: item.body, department_id: item.department_id ? String(item.department_id) : '', shared: item.shared } : EMPTY);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, item?.id]);
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      icon={MessageSquareText}
      size="lg"
      title={item ? t('Ubah balasan cepat', 'Edit canned reply') : t('Buat balasan cepat', 'New canned reply')}
      description={t('Teks siap pakai yang bisa disisipkan ke balasan tiket dengan satu klik.', 'Ready-made text you can insert into a ticket reply with one click.')}
      submitLabel={item ? t('Simpan', 'Save') : t('Buat', 'Create')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        await save.mutateAsync({ title: v.title.trim(), body: v.body, department_id: v.department_id ? Number(v.department_id) : null, shared: superAdmin ? v.shared : undefined });
        onOpenChange(false);
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Judul', 'Title')} error={form.errors.title} required hint={t('Nama singkat agar mudah dicari, mis. "Reset kata sandi".', 'A short name that is easy to find, e.g. "Password reset".')}>
          <Input autoFocus maxLength={120} {...form.bind('title')} />
        </FormField>
        <FormField label={t('Isi balasan', 'Reply text')} error={form.errors.body} required>
          <Textarea rows={8} maxLength={10000} {...form.bind('body')} />
        </FormField>
        <FormField label={t('Departemen', 'Department')} optional hint={t('Jika dipilih, hanya muncul di tiket departemen itu.', 'If set, it only appears on tickets of that department.')} error={form.errors.department_id}>
          <Select {...form.bind('department_id')} placeholder={t('Semua departemen', 'All departments')} options={depts.map((d) => ({ value: String(d.id), label: d.name }))} />
        </FormField>
        {superAdmin && <Switch {...form.bindCheck('shared')} label={t('Bagikan ke semua staf', 'Share with all staff')} description={t('Reseller juga bisa memakainya, tetapi tidak bisa mengubahnya.', 'Resellers can use it but not change it.')} />}
      </div>
    </FormDialog>
  );
}

export default function CannedReplies() {
  const superAdmin = isSuperAdmin(useMe());
  const q = useApi<{ items: Canned[] }>(BASE);
  const depts = useApi<{ items: Department[] }>('/api/support/departments', { staleTime: 5 * 60_000 });
  const [editing, setEditing] = useState<Canned | null>(null);
  const [open, setOpen] = useState(false);
  const del = useApiMutation<Canned>({ method: 'DELETE', url: (c) => `${BASE}/${c.id}`, invalidate: [BASE], success: { id: 'Berhasil menghapus balasan cepat', en: 'Canned reply deleted' } });
  const deptName = (id: number | null) => depts.data?.items.find((d) => d.id === id)?.name;
  const editable = (c: Canned) => (c.shared ? superAdmin : c.mine || superAdmin);

  const edit = (c: Canned | null) => { setEditing(c); setOpen(true); };
  const columns: Column<Canned>[] = [
    {
      key: 'title', header: t('Judul', 'Title'), primary: true, sortable: true,
      render: (c) => (
        <div className="min-w-0">
          <div className="flex items-center gap-2"><span className="truncate font-medium">{c.title}</span>{c.shared && <Badge tone="info" icon={Users}>{t('Dibagikan', 'Shared')}</Badge>}</div>
          <div className="line-clamp-1 text-xs text-fg-muted">{c.body}</div>
        </div>
      ),
    },
    { key: 'department_id', header: t('Departemen', 'Department'), hideBelowLg: true, render: (c) => deptName(c.department_id) ?? <span className="text-fg-subtle">{t('Semua', 'All')}</span> },
    { key: 'updated_at', header: t('Diperbarui', 'Updated'), hideBelowLg: true, render: (c) => <span className="text-fg-muted">{formatRelative(c.updated_at)}</span> },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={MessageSquareText}
        title={t('Balasan cepat', 'Canned replies')}
        description={t('Simpan jawaban yang sering dipakai, lalu sisipkan saat membalas tiket.', 'Save answers you use often and insert them when replying to tickets.')}
        actions={<Button icon={Plus} onClick={() => edit(null)}>{t('Buat balasan cepat', 'New canned reply')}</Button>}
      />
      {q.data && q.data.items.some((c) => c.shared && !superAdmin) && (
        <Alert tone="info">{t('Balasan yang dibagikan super admin bisa Anda pakai, tetapi hanya super admin yang bisa mengubahnya.', 'Replies shared by the super admin can be used by you, but only the super admin can change them.')}</Alert>
      )}
      <DataTable
        rows={q.data?.items}
        loading={q.isLoading}
        error={q.error}
        onRetry={() => void q.refetch()}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari balasan…', 'Search replies…')}
        onRowClick={(c) => editable(c) && edit(c)}
        rowActions={(c) => [
          { label: t('Ubah', 'Edit'), icon: Pencil, hidden: !editable(c), onSelect: () => edit(c) },
          {
            label: t('Hapus', 'Delete'), icon: Trash2, danger: true, hidden: !editable(c), separator: true,
            onSelect: () => void confirm({
              title: t(`Hapus "${c.title}"?`, `Delete "${c.title}"?`),
              description: t('Balasan cepat ini hilang dari daftar. Balasan yang sudah terkirim tidak terpengaruh.', 'This canned reply is removed from the list. Replies already sent are not affected.'),
              danger: true, confirmLabel: t('Hapus', 'Delete'), onConfirm: () => del.mutateAsync(c),
            }),
          },
        ]}
        empty={{
          icon: MessageSquareText,
          title: t('Belum ada balasan cepat', 'No canned replies yet'),
          description: t('Jawaban untuk pertanyaan yang sama berulang kali, seperti reset kata sandi atau cara mengarahkan domain, cocok disimpan di sini.', 'Answers to the same questions again and again, like password resets or pointing a domain, belong here.'),
          action: <Button icon={Plus} onClick={() => edit(null)}>{t('Buat balasan cepat', 'New canned reply')}</Button>,
        }}
      />
      <CannedDialog open={open} onOpenChange={setOpen} item={editing} superAdmin={superAdmin} depts={depts.data?.items ?? []} />
    </div>
  );
}
