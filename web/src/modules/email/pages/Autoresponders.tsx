import { Pencil, Plus, Power, Reply, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { Alert, Button, confirm, DataTable, FormDialog, FormField, Input, PageHeader, Select, StatusBadge, Switch, Textarea, type Column } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useApiMutation, useListQuery } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { useAllMailboxes, useEmailBase, type Autoresponder } from '../api';

/** "YYYY-MM-DD HH:MM" <-> <input type="datetime-local"> value. */
const toInput = (s: string | null) => (s ? s.replace(' ', 'T').slice(0, 16) : '');
const toApi = (s: string) => (s ? s.replace('T', ' ') : null);

export default function Autoresponders() {
  const { base, accountId } = useEmailBase();
  const [params] = useSearchParams();
  const list = useListQuery<Autoresponder>(`${base}/autoresponders`, { perPage: 20 });
  const boxes = useAllMailboxes().data?.items ?? [];
  const [dialog, setDialog] = useState<{ row?: Autoresponder; mailboxId?: number } | null>(() => {
    const m = Number(params.get('mailbox'));
    return m ? { mailboxId: m } : null;
  });
  const used = new Set(list.items.map((a) => a.mailbox_id));
  const free = boxes.filter((b) => !used.has(b.id));
  const del = useApiMutation<Autoresponder>({ method: 'DELETE', url: (a) => `${base}/autoresponders/${a.id}`, invalidate: [base, `/api/accounts/${accountId}`], success: { id: 'Berhasil menghapus balasan otomatis', en: 'Autoresponder deleted' } });
  const toggle = useApiMutation<Autoresponder>({
    method: 'PUT', url: (a) => `${base}/autoresponders/${a.id}`, invalidate: [base],
    body: (a) => ({ mailbox_id: a.mailbox_id, subject: a.subject, body: a.body, interval_days: a.interval_days, start_at: a.start_at, end_at: a.end_at, enabled: !a.enabled }),
    success: (_r, a) => (a.enabled ? { id: 'Berhasil menonaktifkan balasan otomatis', en: 'Autoresponder turned off' } : { id: 'Berhasil mengaktifkan balasan otomatis', en: 'Autoresponder turned on' }),
  });
  const columns: Column<Autoresponder>[] = [
    { key: 'address', header: t('Alamat email', 'Mailbox'), primary: true, render: (a) => <span className="font-medium">{a.address}</span> },
    { key: 'subject', header: t('Subjek', 'Subject'), hideOnMobile: true, render: (a) => <span className="line-clamp-1">{a.subject}</span> },
    { key: 'status', header: t('Status', 'Status'), render: (a) => <StatusBadge status={a.status} label={a.status === 'scheduled' ? t('Terjadwal', 'Scheduled') : a.status === 'expired' ? t('Berakhir', 'Ended') : undefined} /> },
    {
      key: 'period', header: t('Periode', 'Period'), hideBelowLg: true,
      render: (a) => (a.start_at || a.end_at ? `${a.start_at ? a.start_at : t('sekarang', 'now')} → ${a.end_at ? a.end_at : t('tanpa batas', 'no end')}` : t('Selalu aktif', 'Always on')),
    },
  ];
  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Reply}
        title={t('Balasan Otomatis', 'Autoresponders')}
        description={t('Kirim balasan otomatis saat Anda libur atau sibuk. Cocok untuk cuti dan jam operasional.', 'Automatically reply while you are away or busy. Great for holidays and opening hours.')}
        actions={<Button icon={Plus} disabled={boxes.length > 0 && free.length === 0} onClick={() => setDialog({})}>{t('Buat balasan otomatis', 'Create autoresponder')}</Button>}
      />
      <DataTable
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari alamat…', 'Search addresses…')}
        onRowClick={(a) => setDialog({ row: a })}
        rowActions={(a) => [
          { label: t('Ubah', 'Edit'), icon: Pencil, onSelect: () => setDialog({ row: a }) },
          { label: a.enabled ? t('Nonaktifkan', 'Turn off') : t('Aktifkan', 'Turn on'), icon: Power, onSelect: () => toggle.mutate(a) },
          {
            label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true,
            onSelect: () => void confirm({
              title: t(`Hapus balasan otomatis ${a.address}?`, `Delete autoresponder for ${a.address}?`),
              description: t('Pengirim tidak lagi mendapat balasan otomatis.', 'Senders will no longer get an automatic reply.'),
              danger: true, confirmLabel: t('Hapus', 'Delete'), onConfirm: () => del.mutateAsync(a),
            }),
          },
        ]}
        empty={{
          icon: Reply,
          title: t('Belum ada balasan otomatis', 'No autoresponders yet'),
          description: t('Beri tahu pelanggan bahwa Anda sedang libur dan kapan Anda kembali. Anda bisa menjadwalkan awal dan akhirnya.', 'Tell customers you are away and when you are back. You can schedule the start and end.'),
          action: <Button icon={Plus} onClick={() => setDialog({})}>{t('Buat balasan otomatis', 'Create autoresponder')}</Button>,
        }}
      />
      {dialog && <AutoForm key={dialog.row?.id ?? 'new'} dialog={dialog} free={free} allBoxes={boxes} onClose={() => setDialog(null)} />}
    </div>
  );
}

function AutoForm({ dialog, free, allBoxes, onClose }: { dialog: { row?: Autoresponder; mailboxId?: number }; free: { id: number; address: string }[]; allBoxes: { id: number; address: string }[]; onClose: () => void }) {
  const { base, accountId } = useEmailBase();
  const row = dialog.row;
  const form = useForm(
    {
      mailbox_id: row?.mailbox_id ?? dialog.mailboxId ?? free[0]?.id ?? 0,
      subject: row?.subject ?? '', body: row?.body ?? '', interval_days: row?.interval_days ?? 1,
      scheduled: !!(row?.start_at || row?.end_at), start_at: toInput(row?.start_at ?? null), end_at: toInput(row?.end_at ?? null), enabled: row?.enabled ?? true,
    },
    {
      validate: (v) => ({
        mailbox_id: !v.mailbox_id && { id: 'Pilih akun email', en: 'Choose a mailbox' },
        subject: !v.subject.trim() ? { id: 'Isi subjek balasan', en: 'Enter a subject' } : v.subject.length > 200 && { id: 'Maksimal 200 karakter', en: 'At most 200 characters' },
        body: !v.body.trim() ? { id: 'Isi pesan balasan', en: 'Enter the reply message' } : v.body.length > 5000 && { id: 'Maksimal 5000 karakter', en: 'At most 5000 characters' },
        interval_days: (Number(v.interval_days) < 1 || Number(v.interval_days) > 30) && { id: 'Isi 1 sampai 30 hari', en: 'Enter 1 to 30 days' },
        end_at: v.scheduled && v.start_at && v.end_at && v.end_at <= v.start_at && { id: 'Akhir harus setelah awal', en: 'End must be after start' },
      }),
    },
  );
  const save = useApiMutation({
    method: row ? 'PUT' : 'POST',
    url: row ? `${base}/autoresponders/${row.id}` : `${base}/autoresponders`,
    invalidate: [base, `/api/accounts/${accountId}`],
    errorToast: false,
    success: row ? { id: 'Berhasil menyimpan balasan otomatis', en: 'Autoresponder saved' } : { id: 'Berhasil membuat balasan otomatis', en: 'Autoresponder created' },
  });
  const options = (row ? allBoxes : free.length ? free : allBoxes).map((b) => ({ value: b.id, label: b.address }));
  if (dialog.mailboxId && !options.some((o) => o.value === dialog.mailboxId)) options.push({ value: dialog.mailboxId, label: `#${dialog.mailboxId}` });
  return (
    <FormDialog
      open
      onOpenChange={(v) => { if (!v) onClose(); }}
      icon={Reply}
      size="lg"
      title={row ? t('Ubah balasan otomatis', 'Edit autoresponder') : t('Buat balasan otomatis', 'Create autoresponder')}
      submitLabel={row ? t('Simpan', 'Save') : t('Buat', 'Create')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        await save.mutateAsync({
          ...(row ? {} : { mailbox_id: Number(v.mailbox_id) }),
          ...(row ? { mailbox_id: row.mailbox_id } : {}),
          subject: v.subject.trim(), body: v.body, interval_days: Number(v.interval_days), enabled: v.enabled,
          start_at: v.scheduled ? toApi(v.start_at) : null, end_at: v.scheduled ? toApi(v.end_at) : null,
        });
        onClose();
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Akun email', 'Mailbox')} error={form.errors.mailbox_id} hint={row ? t('Akun email tidak bisa diganti. Hapus lalu buat baru bila perlu.', 'The mailbox cannot be changed. Delete and recreate if needed.') : t('Satu akun email hanya punya satu balasan otomatis.', 'Each mailbox can have one autoresponder.')}>
          <Select disabled={!!row} value={String(form.values.mailbox_id)} onChange={(e) => form.setValue('mailbox_id', Number(e.target.value))} options={options.map((o) => ({ value: String(o.value), label: o.label }))} />
        </FormField>
        <FormField label={t('Subjek', 'Subject')} error={form.errors.subject} required>
          <Input placeholder={t('Sedang cuti sampai 5 Januari', 'Away until January 5')} {...form.bind('subject')} />
        </FormField>
        <FormField label={t('Pesan balasan', 'Reply message')} error={form.errors.body} hint={t('Teks biasa. Tulis singkat dan sebut kapan Anda kembali atau siapa yang bisa dihubungi.', 'Plain text. Keep it short and say when you are back or who to contact.')} required>
          <Textarea rows={6} {...form.bind('body')} />
        </FormField>
        <FormField label={t('Balas pengirim yang sama paling cepat setiap', 'Reply to the same sender at most every')} error={form.errors.interval_days}>
          <Input type="number" min={1} max={30} suffix={t('hari', 'days')} className="max-w-[10rem]" {...form.bind('interval_days')} />
        </FormField>
        <div className="grid gap-3 rounded-lg border border-line p-4">
          <Switch {...form.bindCheck('scheduled')} label={t('Jadwalkan awal dan akhir', 'Schedule start and end')} description={t('Mati = aktif terus sampai Anda mematikannya. Waktu mengikuti zona waktu server.', 'Off = active until you turn it off. Times use the server time zone.')} />
          {form.values.scheduled && (
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label={t('Mulai', 'Starts')} error={form.errors.start_at} optional><Input type="datetime-local" {...form.bind('start_at')} /></FormField>
              <FormField label={t('Berakhir', 'Ends')} error={form.errors.end_at} optional><Input type="datetime-local" {...form.bind('end_at')} /></FormField>
            </div>
          )}
        </div>
        <Switch {...form.bindCheck('enabled')} label={t('Aktif', 'Enabled')} />
        {!form.values.enabled && <Alert tone="neutral">{t('Balasan disimpan tetapi tidak dikirim sampai diaktifkan.', 'The reply is saved but not sent until you enable it.')}</Alert>}
      </div>
    </FormDialog>
  );
}
