import { Eye, EyeOff, Megaphone, Pencil, Pin, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Alert, Badge, Button, confirm, DataTable, FormDialog, FormField, Input, PageHeader, Select, Switch, Tabs, TabsList, TabsTrigger, type Column } from '@/components/ui';
import { api } from '@/lib/api';
import { isSuperAdmin, useMe } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation, useListQuery } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { apiToWib, levelLabel, wibToApi } from '../api';
import { MarkdownEditor } from '../components/MarkdownEditor';
import type { Announcement } from './Announcements';

interface AdminAnnouncement extends Announcement { is_published: boolean; status: 'draft' | 'scheduled' | 'expired' | 'active'; reseller: { id: number; name: string | null } | null }

const STATUS: Record<string, { label: string; tone: 'success' | 'info' | 'neutral' | 'warning' }> = {
  active: { label: 'Tayang', tone: 'success' },
  scheduled: { label: 'Terjadwal', tone: 'info' },
  expired: { label: 'Berakhir', tone: 'neutral' },
  draft: { label: 'Draf', tone: 'warning' },
};
const STATUS_EN: Record<string, string> = { active: 'Live', scheduled: 'Scheduled', expired: 'Expired', draft: 'Draft' };

const EMPTY = { title: '', body: '', audience: 'all', reseller_id: '', level: 'info', pinned: false, is_published: true, starts_at: '', ends_at: '', notify: false };

function AnnouncementDialog({ open, onOpenChange, item, superAdmin }: { open: boolean; onOpenChange: (v: boolean) => void; item: AdminAnnouncement | null; superAdmin: boolean }) {
  const form = useForm(EMPTY);
  const resellers = useApi<{ items: { id: number; name: string | null; username: string }[] }>(open && superAdmin ? '/api/admin/resellers' : null, { params: { perPage: 100 }, retry: false });
  const save = useApiMutation<Record<string, unknown>, AdminAnnouncement>({
    method: item ? 'PATCH' : 'POST',
    url: item ? `/api/admin/support/announcements/${item.id}` : '/api/admin/support/announcements',
    invalidate: ['/api/admin/support/announcements', '/api/announcements'],
    errorToast: false,
    success: item ? { id: 'Berhasil menyimpan pengumuman', en: 'Announcement saved' } : { id: 'Berhasil membuat pengumuman', en: 'Announcement created' },
  });

  useEffect(() => {
    if (!open) return;
    form.reset(
      item
        ? { title: item.title, body: item.body, audience: item.audience, reseller_id: item.reseller ? String(item.reseller.id) : '', level: item.level, pinned: item.pinned, is_published: item.is_published, starts_at: apiToWib(item.starts_at), ends_at: apiToWib(item.ends_at), notify: false }
        : EMPTY,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, item?.id]);

  const v = form.values;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      icon={Megaphone}
      size="xl"
      title={item ? t('Ubah pengumuman', 'Edit announcement') : t('Buat pengumuman', 'New announcement')}
      description={t('Pengumuman tampil di beranda hosting dan dasbor admin sesuai audiens dan jadwalnya.', 'Announcements appear on the hosting home and admin dashboard according to audience and schedule.')}
      submitLabel={item ? t('Simpan', 'Save') : v.is_published ? t('Terbitkan', 'Publish') : t('Simpan draf', 'Save draft')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (x) => {
        const body: Record<string, unknown> = {
          title: x.title.trim(), body: x.body, level: x.level, pinned: x.pinned, is_published: x.is_published,
          starts_at: wibToApi(x.starts_at), ends_at: wibToApi(x.ends_at), notify: x.notify,
        };
        if (superAdmin) {
          body.audience = x.audience;
          if (x.audience === 'reseller_customers') body.reseller_id = x.reseller_id ? Number(x.reseller_id) : undefined;
        }
        await save.mutateAsync(body);
        onOpenChange(false);
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Judul', 'Title')} error={form.errors.title} required>
          <Input autoFocus maxLength={200} {...form.bind('title')} />
        </FormField>
        <FormField label={t('Isi pengumuman', 'Body')} error={form.errors.body} hint={t('Mendukung format markdown: **tebal**, daftar, tautan.', 'Markdown is supported: **bold**, lists, links.')} htmlFor="an-body" required>
          <MarkdownEditor id="an-body" value={v.body} onChange={(x) => form.setValue('body', x)} invalid={!!form.errors.body} />
        </FormField>
        <div className="grid gap-4 sm:grid-cols-2">
          {superAdmin ? (
            <FormField label={t('Audiens', 'Audience')} error={form.errors.audience}>
              <Select
                {...form.bind('audience')}
                options={[
                  { value: 'all', label: t('Semua pengguna', 'Everyone') },
                  { value: 'customers', label: t('Semua pelanggan', 'All customers') },
                  { value: 'admins', label: t('Admin dan reseller', 'Admins and resellers') },
                  { value: 'reseller_customers', label: t('Pelanggan satu reseller', 'One reseller\'s customers') },
                ]}
              />
            </FormField>
          ) : (
            <Alert tone="info" className="sm:col-span-2">{t('Pengumuman Anda hanya tampil untuk pelanggan Anda sendiri.', 'Your announcement is only shown to your own customers.')}</Alert>
          )}
          {superAdmin && v.audience === 'reseller_customers' && (
            <FormField label={t('Reseller', 'Reseller')} error={form.errors.reseller_id} required>
              <Select {...form.bind('reseller_id')} placeholder={t('Pilih reseller', 'Choose a reseller')} options={(resellers.data?.items ?? []).map((r) => ({ value: String(r.id), label: r.name || r.username }))} />
            </FormField>
          )}
          <FormField label={t('Jenis', 'Style')} error={form.errors.level}>
            <Select {...form.bind('level')} options={['info', 'success', 'warning', 'danger'].map((l) => ({ value: l, label: levelLabel(l) }))} />
          </FormField>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label={t('Mulai tayang', 'Starts at')} optional hint={t('Waktu WIB. Kosong = langsung.', 'WIB time. Empty = immediately.')} error={form.errors.starts_at}>
            <Input type="datetime-local" {...form.bind('starts_at')} />
          </FormField>
          <FormField label={t('Berakhir', 'Ends at')} optional hint={t('Waktu WIB. Kosong = tanpa batas.', 'WIB time. Empty = no end.')} error={form.errors.ends_at}>
            <Input type="datetime-local" {...form.bind('ends_at')} />
          </FormField>
        </div>
        <div className="grid gap-3 rounded-lg border border-line p-4">
          <Switch {...form.bindCheck('is_published')} label={t('Terbitkan', 'Published')} description={t('Matikan untuk menyimpan sebagai draf.', 'Turn off to keep it as a draft.')} />
          <Switch {...form.bindCheck('pinned')} label={t('Sematkan di atas', 'Pin to the top')} description={t('Pengumuman yang disematkan tidak bisa disembunyikan pengguna.', 'Pinned announcements cannot be hidden by users.')} />
          <Switch {...form.bindCheck('notify')} label={t('Kirim juga sebagai notifikasi', 'Also send as a notification')} description={t('Hanya berlaku saat pengumuman diterbitkan dan sedang tayang.', 'Only applies when it is published and live.')} />
        </div>
      </div>
    </FormDialog>
  );
}

export default function AdminAnnouncements() {
  const me = useMe();
  const superAdmin = isSuperAdmin(me);
  const list = useListQuery<AdminAnnouncement>('/api/admin/support/announcements', { perPage: 20, status: '' });
  const [editing, setEditing] = useState<AdminAnnouncement | null>(null);
  const [open, setOpen] = useState(false);

  const toggle = useApiMutation<AdminAnnouncement>({
    method: 'PATCH',
    url: (a) => `/api/admin/support/announcements/${a.id}`,
    body: (a) => ({ is_published: !a.is_published }),
    invalidate: ['/api/admin/support/announcements', '/api/announcements'],
    success: { id: 'Berhasil memperbarui pengumuman', en: 'Announcement updated' },
  });
  const del = useApiMutation<AdminAnnouncement>({
    method: 'DELETE',
    url: (a) => `/api/admin/support/announcements/${a.id}`,
    invalidate: [{ url: '/api/admin/support/announcements', exact: true }, '/api/announcements'],
    success: { id: 'Berhasil menghapus pengumuman', en: 'Announcement deleted' },
  });

  const edit = async (a: AdminAnnouncement) => {
    const fresh = await api<AdminAnnouncement>(`/api/admin/support/announcements/${a.id}`).catch(() => a);
    setEditing(fresh);
    setOpen(true);
  };
  const create = () => { setEditing(null); setOpen(true); };

  const columns: Column<AdminAnnouncement>[] = [
    {
      key: 'title', header: t('Judul', 'Title'), primary: true,
      render: (a) => (
        <div className="min-w-0">
          <div className="flex items-center gap-2"><span className="truncate font-medium">{a.title}</span>{a.pinned && <Pin className="size-3.5 shrink-0 text-primary-text" aria-label={t('Disematkan', 'Pinned')} />}</div>
          <div className="text-xs text-fg-muted">{levelLabel(a.level)}</div>
        </div>
      ),
    },
    { key: 'status', header: t('Status', 'Status'), render: (a) => <Badge tone={STATUS[a.status]?.tone ?? 'neutral'} dot>{t(STATUS[a.status]?.label ?? a.status, STATUS_EN[a.status] ?? a.status)}</Badge> },
    {
      key: 'audience', header: t('Audiens', 'Audience'), hideBelowLg: true,
      render: (a) => {
        const label = { all: t('Semua pengguna', 'Everyone'), customers: t('Semua pelanggan', 'All customers'), admins: t('Admin & reseller', 'Admins & resellers'), reseller_customers: t('Pelanggan reseller', 'Reseller customers') }[a.audience] ?? a.audience;
        return <span className="text-fg-muted">{label}{a.reseller?.name ? ` · ${a.reseller.name}` : ''}</span>;
      },
    },
    { key: 'starts_at', header: t('Jadwal', 'Schedule'), hideBelowLg: true, render: (a) => <span className="text-fg-muted">{a.starts_at ? formatDateTime(a.starts_at) : t('Langsung', 'Immediately')}{a.ends_at ? ` → ${formatDateTime(a.ends_at)}` : ''}</span> },
    { key: 'author', header: t('Penulis', 'Author'), hideBelowLg: true, render: (a) => a.author?.name ?? '—' },
  ];

  const tabs = [['', t('Semua', 'All')], ['active', t('Tayang', 'Live')], ['scheduled', t('Terjadwal', 'Scheduled')], ['draft', t('Draf', 'Drafts')], ['expired', t('Berakhir', 'Expired')]];

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <PageHeader
        icon={Megaphone}
        title={t('Pengumuman', 'Announcements')}
        description={t('Sampaikan jadwal pemeliharaan atau kabar baru ke pelanggan di beranda hosting mereka.', 'Share maintenance windows or news with customers on their hosting home.')}
        actions={<Button icon={Plus} onClick={create}>{t('Buat pengumuman', 'New announcement')}</Button>}
      />
      <Tabs value={String(list.params.status ?? '')} onValueChange={(v) => list.setParams({ status: v })}>
        <TabsList variant="pills" aria-label={t('Filter status', 'Status filter')}>
          {tabs.map(([v, l]) => <TabsTrigger key={v} value={v}>{l}</TabsTrigger>)}
        </TabsList>
      </Tabs>
      <DataTable
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari pengumuman…', 'Search announcements…')}
        onRowClick={(a) => void edit(a)}
        rowActions={(a) => [
          { label: t('Ubah', 'Edit'), icon: Pencil, onSelect: () => void edit(a) },
          { label: a.is_published ? t('Tarik jadi draf', 'Unpublish') : t('Terbitkan', 'Publish'), icon: a.is_published ? EyeOff : Eye, onSelect: () => toggle.mutate(a) },
          {
            label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true,
            onSelect: () => void confirm({
              title: t(`Hapus "${a.title}"?`, `Delete "${a.title}"?`),
              description: t('Pengumuman ini hilang dari beranda semua pengguna dan tidak bisa dikembalikan.', 'This announcement disappears from every user\'s home and cannot be recovered.'),
              danger: true, confirmLabel: t('Hapus', 'Delete'), onConfirm: () => del.mutateAsync(a),
            }),
          },
        ]}
        empty={{
          icon: Megaphone,
          title: t('Belum ada pengumuman', 'No announcements yet'),
          description: t('Beri tahu pelanggan sebelum pemeliharaan server atau saat ada fitur baru.', 'Tell customers before server maintenance or when there is a new feature.'),
          action: <Button icon={Plus} onClick={create}>{t('Buat pengumuman', 'New announcement')}</Button>,
        }}
      />
      <AnnouncementDialog open={open} onOpenChange={setOpen} item={editing} superAdmin={superAdmin} />
    </div>
  );
}
