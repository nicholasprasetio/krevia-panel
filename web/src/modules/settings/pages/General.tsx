import { Settings2 } from 'lucide-react';
import { Alert, ErrorState, FormField, Input, PageHeader, PageLoader, SaveBar, Section, SectionStack, Select } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { fe, API, range, type GeneralSettings } from '../api';

const URL_ = `${API}/settings/general`;
const FIELDS = ['default_locale', 'timezone', 'admin_email', 'panel_url', 'retention_audit_days', 'retention_command_days', 'retention_jobs_days', 'retention_outbox_days'] as const;
type Values = Pick<GeneralSettings, (typeof FIELDS)[number]>;
const pick = (g: GeneralSettings): Values => Object.fromEntries(FIELDS.map((k) => [k, g[k]])) as Values;

export default function General() {
  const q = useApi<GeneralSettings>(URL_);
  if (q.error && !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return q.data ? <GeneralForm data={q.data} /> : <PageLoader />;
}

function GeneralForm({ data }: { data: GeneralSettings }) {
  const form = useForm<Values>(pick(data), {
    validate: (v) => ({
      retention_audit_days: range(v.retention_audit_days, 0, 3650),
      retention_command_days: range(v.retention_command_days, 1, 3650),
      retention_jobs_days: range(v.retention_jobs_days, 1, 3650),
      retention_outbox_days: range(v.retention_outbox_days, 1, 3650),
    }),
  });
  const save = useApiMutation<Values, GeneralSettings>({ method: 'PUT', url: URL_, errorToast: false, invalidate: [URL_, '/api/auth/meta'],
    success: { id: 'Berhasil menyimpan pengaturan umum', en: 'General settings saved' } });
  const tzChanged = form.values.timezone !== data.timezone;
  const days = (key: 'retention_audit_days' | 'retention_command_days' | 'retention_jobs_days' | 'retention_outbox_days', label: string, hint: string, min = 1) => (
    <FormField label={label} hint={hint} error={fe(form.errors[key])}><Input type="number" min={min} max={3650} suffix={t('hari', 'days')} {...form.bind(key)} /></FormField>
  );
  return (
    <div className="grid gap-6 pb-24">
      <PageHeader icon={Settings2} title={t('Pengaturan umum', 'General settings')} description={t('Bahasa, zona waktu, alamat panel, dan berapa lama log disimpan.', 'Language, time zone, panel address and how long logs are kept.')} />
      <SectionStack>
        <Section title={t('Dasar', 'Basics')} description={t('Dipakai sebagai nilai awal untuk pengguna baru dan di semua laporan waktu.', 'Used as the default for new users and in every timestamp.')}>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label={t('Bahasa bawaan', 'Default language')} hint={t('Pengguna tetap bisa memilih bahasanya sendiri.', 'Users can still pick their own language.')} error={fe(form.errors.default_locale)}>
              <Select options={data.locales.map((l) => ({ value: l, label: l === 'id' ? 'Bahasa Indonesia' : 'English' }))} {...form.bind('default_locale')} />
            </FormField>
            <FormField label={t('Zona waktu server', 'Server time zone')} error={fe(form.errors.timezone)}>
              <Select options={data.timezones.map((z) => ({ value: z, label: z }))} {...form.bind('timezone')} />
            </FormField>
            <FormField label={t('Email admin', 'Admin email')} hint={t('Tujuan pemberitahuan penting dari server.', 'Where important server notices go.')} error={fe(form.errors.admin_email)}>
              <Input type="email" {...form.bind('admin_email')} />
            </FormField>
            <FormField label={t('Alamat panel', 'Panel URL')} hint={t('Contoh: https://panel.perusahaan.id. Dipakai pada tautan di email.', 'Example: https://panel.company.com. Used for links in emails.')} error={fe(form.errors.panel_url)} optional>
              <Input type="url" placeholder="https://" {...form.bind('panel_url')} />
            </FormField>
          </div>
          {tzChanged && <Alert tone="info" className="mt-4">{t('Mengubah zona waktu juga mengubah zona waktu sistem operasi server.', 'Changing the time zone also changes the operating system time zone of the server.')}</Alert>}
        </Section>

        <Section title={t('Penyimpanan log', 'Log retention')} description={t('Data lama dihapus otomatis setiap beberapa jam supaya database tidak membengkak.', 'Old data is cleaned up automatically every few hours so the database stays small.')}>
          <div className="grid gap-4 sm:grid-cols-2">
            {days('retention_audit_days', t('Log audit', 'Audit log'), t('0 = simpan selamanya.', '0 = keep forever.'), 0)}
            {days('retention_command_days', t('Log perintah sistem', 'System command log'), t('Perintah yang dijalankan panel.', 'Commands the panel ran.'))}
            {days('retention_jobs_days', t('Tugas latar belakang selesai', 'Finished background jobs'), t('Tugas yang masih berjalan tidak dihapus.', 'Running jobs are never removed.'))}
            {days('retention_outbox_days', t('Kotak keluar email', 'Mail outbox'), t('Email yang masih antre tidak dihapus.', 'Queued mail is never removed.'))}
          </div>
        </Section>
      </SectionStack>
      <SaveBar dirty={form.dirty} saving={form.submitting} onReset={() => form.reset()}
        onSave={form.handleSubmit(async (v) => { const res = await save.mutateAsync(v); form.reset(pick(res)); })} />
    </div>
  );
}
