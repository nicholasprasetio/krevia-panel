import { Settings } from 'lucide-react';
import { Alert, FormField, Input, PageHeader, PageLoader, SaveBar, Section, SectionStack, Switch, ErrorState } from '@/components/ui';
import { formatBytes } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { ADMIN } from '../api';

interface S { enabled: boolean; min_free_mb: number; notify_on_failure: boolean; notify_email: string; default_retention: number; import_max_gb: number; orphan_retention_days: number }

export default function AdminSettings() {
  const q = useApi<S>(`${ADMIN}/settings`);
  if (q.isLoading) return <PageLoader />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  return <Form initial={q.data} />;
}

function Form({ initial }: { initial: S }) {
  const form = useForm<S>(initial);
  const save = useApiMutation<S, S>({ method: 'PUT', url: `${ADMIN}/settings`, invalidate: [`${ADMIN}/settings`, `${ADMIN}/summary`], errorToast: false, success: { id: 'Berhasil menyimpan pengaturan cadangan', en: 'Backup settings saved' } });
  const num = (k: keyof S) => ({ ...form.bind(k), type: 'number' as const, min: 0 });
  return (
    <div className="grid gap-6 pb-24">
      <PageHeader icon={Settings} title={t('Pengaturan cadangan', 'Backup settings')} description={t('Aturan umum untuk semua cadangan di server ini.', 'General rules for every backup on this server.')} />
      <SectionStack>
        <Section title={t('Cadangan', 'Backups')} description={t('Menghidupkan atau mematikan pembuatan cadangan oleh pelanggan dan jadwal otomatis.', 'Turn customer-made backups and automatic schedules on or off.')}>
          <Switch label={t('Cadangan aktif', 'Backups enabled')} description={t('Jika dimatikan, pelanggan tidak bisa membuat cadangan dan semua jadwal dijeda. Staf tetap bisa membuat cadangan.', 'When off, customers cannot create backups and all schedules are paused. Staff can still create backups.')} {...form.bindCheck('enabled')} />
          {!form.values.enabled && <Alert tone="warning">{t('Jadwal otomatis berhenti selama pengaturan ini mati. Menjalankan jadwal secara manual tetap bisa.', 'Automatic schedules stay paused while this is off. Running a schedule manually still works.')}</Alert>}
          <FormField label={t('Jumlah cadangan bawaan', 'Default backups to keep')} error={form.errors.default_retention} hint={t('Dipakai sebagai nilai awal saat membuat jadwal baru.', 'Used as the starting value when creating a new schedule.')}><Input {...num('default_retention')} /></FormField>
        </Section>
        <Section title={t('Ruang penyimpanan', 'Storage')} description={t('Mencegah disk penuh karena cadangan.', 'Stops backups from filling the disk.')}>
          <FormField label={t('Sisa ruang minimum', 'Minimum free space')} error={form.errors.min_free_mb} hint={t(`Cadangan, unggahan, dan impor ditolak jika ruang kosong di bawah ini (${formatBytes(Number(form.values.min_free_mb || 0) * 1048576)}).`, `Backups, uploads and imports are refused when free space is below this (${formatBytes(Number(form.values.min_free_mb || 0) * 1048576)}).`)}><Input suffix="MB" {...num('min_free_mb')} /></FormField>
          <FormField label={t('Simpan cadangan akun terhapus', 'Keep backups of deleted accounts')} error={form.errors.orphan_retention_days} hint={t('Setelah akun dihapus, cadangannya bisa dipakai membuat ulang akun selama sekian hari.', 'After an account is deleted, its backups can recreate the account for this many days.')}><Input suffix={t('hari', 'days')} {...num('orphan_retention_days')} /></FormField>
          <FormField label={t('Ukuran maksimum impor cPanel', 'Maximum cPanel import size')} error={form.errors.import_max_gb}><Input suffix="GB" {...num('import_max_gb')} /></FormField>
        </Section>
        <Section title={t('Pemberitahuan', 'Notifications')} description={t('Kabari staf jika cadangan terjadwal gagal.', 'Tell staff when a scheduled backup fails.')}>
          <Switch label={t('Beri tahu jika cadangan gagal', 'Notify on failure')} {...form.bindCheck('notify_on_failure')} />
          <FormField label={t('Kirim juga ke email', 'Also email')} optional error={form.errors.notify_email}><Input type="email" placeholder="admin@example.com" {...form.bind('notify_email')} /></FormField>
        </Section>
      </SectionStack>
      <SaveBar dirty={form.dirty} saving={form.submitting} onReset={() => form.reset()}
        onSave={form.handleSubmit(async (v) => { const res = await save.mutateAsync({ ...v, min_free_mb: Number(v.min_free_mb), default_retention: Number(v.default_retention), import_max_gb: Number(v.import_max_gb), orphan_retention_days: Number(v.orphan_retention_days) }); form.reset(res); })} />
    </div>
  );
}
