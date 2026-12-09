import { Settings2 } from 'lucide-react';
import { ErrorState, FormField, Input, PageHeader, PageLoader, SaveBar, Section, SectionStack, Switch } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';

interface Settings { max_open_tickets: number; auto_close_days: number; reopen_days: number; scan_attachments: boolean; email_notifications: boolean }
const URL = '/api/admin/support/settings';

export default function SupportSettings() {
  const q = useApi<Settings>(URL);
  if (q.isLoading) return <PageLoader />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return <SettingsForm initial={q.data} />;
}

function SettingsForm({ initial }: { initial: Settings }) {
  const range = (v: unknown, max: number) => {
    const n = Number(v);
    return v === '' || !Number.isInteger(n) || n < 0 || n > max ? { id: `Isi angka bulat 0 sampai ${max}.`, en: `Enter a whole number from 0 to ${max}.` } : null;
  };
  const form = useForm(initial, {
    validate: (v) => ({ max_open_tickets: range(v.max_open_tickets, 1000), auto_close_days: range(v.auto_close_days, 365), reopen_days: range(v.reopen_days, 3650) }),
  });
  const save = useApiMutation<Settings, Settings>({ method: 'PUT', url: URL, invalidate: [URL], errorToast: false, success: { id: 'Berhasil menyimpan pengaturan bantuan', en: 'Support settings saved' } });
  const num = (k: keyof Settings) => ({ ...form.bind(k), type: 'number' as const, min: 0 });
  return (
    <div className="grid gap-6 pb-24">
      <PageHeader icon={Settings2} title={t('Pengaturan bantuan', 'Support settings')} description={t('Atur batas tiket, penutupan otomatis, dan notifikasi untuk seluruh panel.', 'Control ticket limits, auto-close and notifications for the whole panel.')} />
      <SectionStack>
        <Section title={t('Batas dan waktu', 'Limits and timing')} description={t('Mencegah tiket menumpuk dan menjaga antrean tetap rapi.', 'Keeps tickets from piling up and the queue tidy.')}>
          <div className="grid max-w-xl gap-4">
            <FormField label={t('Maks. tiket aktif per pengguna', 'Max active tickets per user')} hint={t('0 = tak terbatas', '0 = unlimited')} error={form.errors.max_open_tickets}>
              <Input {...num('max_open_tickets')} max={1000} />
            </FormField>
            <FormField label={t('Tutup otomatis setelah dijawab', 'Auto-close after an answer')} hint={t('Tiket berstatus "Sudah dijawab" tanpa balasan pelanggan ditutup setelah sekian hari. 0 = tidak pernah.', 'Answered tickets without a customer reply are closed after this many days. 0 = never.')} error={form.errors.auto_close_days}>
              <Input {...num('auto_close_days')} max={365} suffix={t('hari', 'days')} />
            </FormField>
            <FormField label={t('Batas membuka kembali tiket', 'Reopen window')} hint={t('Pelanggan masih bisa membalas atau membuka kembali tiket tertutup selama sekian hari. 0 = selalu bisa.', 'Customers can still reply to or reopen a closed ticket for this many days. 0 = always.')} error={form.errors.reopen_days}>
              <Input {...num('reopen_days')} max={3650} suffix={t('hari', 'days')} />
            </FormField>
          </div>
        </Section>
        <Section title={t('Lampiran', 'Attachments')} description={t('Lampiran disimpan privat dan tidak pernah disajikan langsung oleh web server.', 'Attachments are stored privately and never served directly by the web server.')}>
          <Switch {...form.bindCheck('scan_attachments')} label={t('Pindai virus pada setiap unggahan', 'Scan every upload for viruses')} description={t('Memerlukan ClamAV di server. Jika tidak tersedia, unggahan tetap diterima.', 'Requires ClamAV on the server. If it is not available, uploads are still accepted.')} />
        </Section>
        <Section title={t('Notifikasi', 'Notifications')} description={t('Notifikasi di dalam panel selalu aktif.', 'In-panel notifications are always on.')}>
          <Switch {...form.bindCheck('email_notifications')} label={t('Kirim notifikasi lewat email', 'Send notifications by email')} description={t('Balasan dan tiket baru juga dikirim ke email penerima. Perlu pengaturan email panel.', 'Replies and new tickets are also emailed to the recipient. Needs the panel email settings.')} />
        </Section>
      </SectionStack>
      <SaveBar
        dirty={form.dirty}
        saving={form.submitting}
        onReset={() => form.reset()}
        onSave={form.handleSubmit(async (v) => {
          const res = await save.mutateAsync({ max_open_tickets: Number(v.max_open_tickets) || 0, auto_close_days: Number(v.auto_close_days) || 0, reopen_days: Number(v.reopen_days) || 0, scan_attachments: v.scan_attachments, email_notifications: v.email_notifications });
          form.reset(res);
        })}
      />
    </div>
  );
}
