import { Ban, CornerUpRight, Inbox, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Alert, Badge, Button, DataTable, FormDialog, FormField, Input, PageHeader, RadioGroup, Textarea, type Column } from '@/components/ui';
import { t } from '@/lib/i18n';
import { hostingPath } from '@/lib/modules';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { apiErrorToField, EMAIL_RE, useEmailBase, type DefaultAddress as DA } from '../api';

const actionLabel = (a: string) => a === 'forward' ? t('Teruskan', 'Forward') : a === 'discard' ? t('Buang diam-diam', 'Discard silently') : t('Tolak dengan pesan', 'Reject with message');

export default function DefaultAddress() {
  const { base, accountId } = useEmailBase();
  const q = useApi<{ items: DA[] }>(`${base}/default-address`);
  const [edit, setEdit] = useState<DA | null>(null);
  const columns: Column<DA>[] = [
    { key: 'domain', header: t('Domain', 'Domain'), primary: true, render: (d) => <span className="font-medium">@{d.domain}</span> },
    {
      key: 'action', header: t('Email ke alamat yang tidak ada', 'Mail to unknown addresses'),
      render: (d) => (
        <div className="grid gap-0.5">
          <span><Badge tone={d.action === 'forward' ? 'info' : d.action === 'discard' ? 'warning' : 'neutral'} size="sm">{actionLabel(d.action)}</Badge></span>
          {d.action === 'forward' && d.target && <span className="text-xs text-fg-muted">{d.target}</span>}
          {d.action === 'reject' && d.message && <span className="text-xs text-fg-muted">“{d.message}”</span>}
          {d.domain_forwarder && <span className="text-xs text-warning">{t('Domain ini sedang diteruskan seluruhnya, jadi pengaturan ini belum dipakai.', 'This domain is forwarded as a whole, so this setting is not applied yet.')}</span>}
        </div>
      ),
    },
  ];
  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Inbox}
        title={t('Alamat Bawaan', 'Default Address')}
        description={t('Tentukan apa yang terjadi bila ada email ke alamat di domain Anda yang tidak terdaftar (catch-all).', 'Choose what happens to mail sent to an address in your domain that does not exist (catch-all).')}
        actions={<Button variant="outline" to={hostingPath(accountId, 'email/forwarders')}>{t('Penerusan', 'Forwarders')}</Button>}
      />
      <Alert tone="info">{t('Tip: menerima semua email ke alamat sembarang sering mengundang spam. "Tolak" adalah pilihan paling aman.', 'Tip: catching mail for every random address attracts spam. "Reject" is the safest choice.')}</Alert>
      <DataTable
        rows={q.data?.items ?? []}
        loading={q.isLoading}
        error={q.error}
        onRetry={() => void q.refetch()}
        rowKey={(d) => d.domain_id}
        columns={columns}
        pageSize={0}
        onRowClick={setEdit}
        rowActions={(d) => [{ label: t('Ubah', 'Change'), icon: Pencil, onSelect: () => setEdit(d) }]}
        empty={{ icon: Inbox, title: t('Belum ada domain email', 'No mail domains yet'), description: t('Tambahkan domain terlebih dulu untuk mengatur alamat bawaan.', 'Add a domain first to set a default address.') }}
      />
      {edit && <DefaultForm key={edit.domain_id} row={edit} base={base} onClose={() => setEdit(null)} />}
    </div>
  );
}

function DefaultForm({ row, base, onClose }: { row: DA; base: string; onClose: () => void }) {
  const form = useForm(
    { action: row.action as string, target: row.target ?? '', message: row.message ?? '' },
    {
      validate: (v) => ({
        target: v.action === 'forward' && !EMAIL_RE.test(v.target.trim()) && { id: 'Isi alamat tujuan yang valid', en: 'Enter a valid destination address' },
        message: v.message.length > 200 && { id: 'Maksimal 200 karakter', en: 'At most 200 characters' },
      }),
    },
  );
  const save = useApiMutation({ method: 'PUT', url: `${base}/default-address/${row.domain_id}`, invalidate: [`${base}/default-address`], errorToast: false, success: { id: 'Berhasil menyimpan alamat bawaan', en: 'Default address saved' } });
  const a = form.values.action;
  return (
    <FormDialog
      open
      onOpenChange={(v) => { if (!v) onClose(); }}
      icon={Inbox}
      title={t(`Alamat bawaan @${row.domain}`, `Default address @${row.domain}`)}
      submitLabel={t('Simpan', 'Save')}
      submitting={form.submitting}
      submitDisabled={!form.dirty}
      onSubmit={form.handleSubmit(async (v) => {
        try {
          await save.mutateAsync(v.action === 'forward' ? { action: 'forward', target: v.target.trim() } : v.action === 'reject' ? { action: 'reject', message: v.message.trim() || undefined } : { action: 'discard' });
        } catch (e) {
          // 409 = target mailbox missing / domain forwarder conflict: show it next to the target field.
          if (v.action === 'forward' && apiErrorToField(e, [409, 400], (m) => form.setError('target', m))) return;
          throw e;
        }
        onClose();
      })}
    >
      <div className="grid gap-4">
        <RadioGroup
          value={a}
          onValueChange={(v) => form.setValue('action', v)}
          options={[
            { value: 'reject', label: t('Tolak dengan pesan', 'Reject with a message'), description: t('Pengirim langsung diberi tahu alamat tidak ada.', 'The sender is told right away the address does not exist.'), icon: Ban },
            { value: 'forward', label: t('Teruskan ke satu alamat', 'Forward to one address'), description: t('Semua email nyasar masuk ke satu kotak surat.', 'All stray mail lands in one mailbox.'), icon: CornerUpRight },
            { value: 'discard', label: t('Buang diam-diam', 'Discard silently'), description: t('Email dihapus tanpa memberi tahu pengirim.', 'Mail is deleted without telling the sender.'), icon: Trash2 },
          ]}
        />
        {a === 'forward' && (
          <FormField label={t('Teruskan ke', 'Forward to')} error={form.errors.target} hint={t('Alamat di domain Anda harus sudah ada.', 'An address in your domain must already exist.')} required>
            <Input type="email" placeholder={`info@${row.domain}`} {...form.bind('target')} />
          </FormField>
        )}
        {a === 'reject' && (
          <FormField label={t('Pesan penolakan', 'Rejection message')} error={form.errors.message} optional hint={t('Maksimal 200 karakter, tanpa huruf beraksen.', 'Up to 200 characters, plain ASCII works best.')}>
            <Textarea rows={2} placeholder={t('Alamat tidak ada.', 'No such address.')} {...form.bind('message')} />
          </FormField>
        )}
        {row.domain_forwarder && a !== 'forward' && (
          <Alert tone="warning">{t('Domain ini sedang diteruskan seluruhnya. Pilihan ini tersimpan tetapi baru berlaku setelah penerusan domain dihapus.', 'This domain is forwarded as a whole. This choice is saved but only applies once the domain forwarder is removed.')}</Alert>
        )}
      </div>
    </FormDialog>
  );
}
