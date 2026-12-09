import { BookOpenCheck, Database, RefreshCw, Settings2 } from 'lucide-react';
import { useState } from 'react';
import { Alert, Button, ErrorState, FormField, Input, JobProgressDialog, PageHeader, PageLoader, SaveBar, Section, SectionStack, Switch } from '@/components/ui';
import { formatNumber } from '@/lib/format';
import { t } from '@/lib/i18n';
import { invalidate, useApi, useApiMutation, type Job } from '@/lib/query';
import { useForm } from '@/lib/useForm';

interface Settings { sim_traffic: boolean; sample_days: number; notify_limits: boolean; ingest_max_mb: number }
const BASE = '/api/admin/metrics';

const inRange = (raw: unknown, min: number, max: number) => {
  const n = Number(raw);
  return String(raw ?? '').trim() !== '' && Number.isInteger(n) && n >= min && n <= max;
};

export default function MetricsSettings() {
  const q = useApi<Settings>(`${BASE}/settings`);
  if (q.error && !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  return q.data ? <Form initial={q.data} /> : <PageLoader />;
}

function Form({ initial }: { initial: Settings }) {
  const form = useForm<Settings>(initial, {
    validate: (v) => ({
      sample_days: !inRange(v.sample_days, 7, 90) && { id: 'Isi angka bulat dari 7 sampai 90', en: 'Enter a whole number from 7 to 90' },
      ingest_max_mb: !inRange(v.ingest_max_mb, 1, 512) && { id: 'Isi angka bulat dari 1 sampai 512', en: 'Enter a whole number from 1 to 512' },
    }),
  });
  const save = useApiMutation<Settings, Settings>({ method: 'PUT', url: `${BASE}/settings`, invalidate: [`${BASE}/settings`], errorToast: false, success: { id: 'Berhasil menyimpan pengaturan statistik', en: 'Statistics settings saved' } });
  const [job, setJob] = useState<{ id: number; kind: 'ingest' | 'usage' } | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const ingest = useApiMutation<void, { job: { id: number } }>({ url: `${BASE}/ingest`, onSuccess: (r) => setJob({ id: r.job.id, kind: 'ingest' }) });
  const usage = useApiMutation<void, { job: { id: number } }>({ url: `${BASE}/usage/refresh`, onSuccess: (r) => setJob({ id: r.job.id, kind: 'usage' }) });

  const onDone = (j: Job) => {
    void invalidate(`${BASE}`);
    const r = j.result;
    if (job?.kind === 'ingest' && r) setResult(t(`${formatNumber(r.lines)} baris log dibaca dari ${formatNumber(r.domains)} domain, ${formatNumber(r.skipped)} dilewati.`, `${formatNumber(r.lines)} log lines read from ${formatNumber(r.domains)} domains, ${formatNumber(r.skipped)} skipped.`));
    if (job?.kind === 'usage' && r) setResult(t(`Pemakaian ${formatNumber(r.accounts)} akun diperbarui.`, `Usage of ${formatNumber(r.accounts)} accounts updated.`));
  };

  return (
    <div className="grid gap-6 pb-24">
      <PageHeader icon={Settings2} title={t('Pengaturan statistik', 'Statistics settings')} description={t('Atur cara panel membaca log, menyimpan riwayat server, dan memberi peringatan kuota.', 'Control how the panel reads logs, keeps server history and warns about quotas.')} />
      <SectionStack>
        <Section title={t('Peringatan kuota', 'Quota warnings')} description={t('Pemilik akun diberi tahu saat disk atau bandwidth mencapai 90% dan 100%.', 'Account owners are notified when disk or bandwidth reaches 90% and 100%.')}>
          <Switch {...form.bindCheck('notify_limits')} label={t('Kirim notifikasi saat kuota hampir habis', 'Send a notification when a quota is almost full')} description={t('Panel tidak pernah menangguhkan akun karena bandwidth.', 'The panel never suspends an account because of bandwidth.')} />
        </Section>
        <Section title={t('Penyimpanan riwayat', 'History retention')} description={t('Sampel server diambil tiap menit.', 'Server samples are taken every minute.')}>
          <FormField label={t('Lama penyimpanan riwayat server', 'Server history retention')} hint={t('Antara 7 dan 90 hari.', 'Between 7 and 90 days.')} error={form.errors.sample_days}>
            <Input type="number" min={7} max={90} suffix={t('hari', 'days')} {...form.bind('sample_days')} />
          </FormField>
        </Section>
        <Section title={t('Pembacaan log', 'Log reading')} description={t('Batas ini menjaga server tetap ringan saat log sangat besar.', 'This limit keeps the server light when logs are very large.')}>
          <FormField label={t('Maksimum dibaca per domain per putaran', 'Max read per domain per run')} hint={t('Antara 1 dan 512 MB. Sisanya dibaca pada putaran berikutnya.', 'Between 1 and 512 MB. The rest is read on the next run.')} error={form.errors.ingest_max_mb}>
            <Input type="number" min={1} max={512} suffix="MB" {...form.bind('ingest_max_mb')} />
          </FormField>
          <Switch {...form.bindCheck('sim_traffic')} label={t('Buat lalu lintas contoh (mode simulasi)', 'Generate sample traffic (simulation mode)')} description={t('Hanya berlaku di mode simulasi. Matikan jika Anda mengisi log sendiri untuk pengujian.', 'Only applies in simulation mode. Turn off if you feed your own log lines for testing.')} />
        </Section>
        <Section title={t('Jalankan sekarang', 'Run now')} description={t('Statistik biasanya diperbarui otomatis. Gunakan tombol ini jika Anda ingin data terbaru segera.', 'Statistics normally update on their own. Use these buttons when you want fresh data right away.')}>
          <div className="flex flex-wrap gap-3">
            <Button variant="outline" icon={BookOpenCheck} loading={ingest.isPending} onClick={() => { setResult(null); ingest.mutate(undefined as never); }}>{t('Baca semua log sekarang', 'Read all logs now')}</Button>
            <Button variant="outline" icon={Database} loading={usage.isPending} onClick={() => { setResult(null); usage.mutate(undefined as never); }}>{t('Perbarui pemakaian semua akun', 'Refresh usage of all accounts')}</Button>
          </div>
          {result && <Alert tone="success" icon={RefreshCw}>{result}</Alert>}
        </Section>
      </SectionStack>
      <SaveBar dirty={form.dirty} saving={form.submitting} onReset={() => form.reset()} onSave={form.handleSubmit(async (v) => { const res = await save.mutateAsync({ ...v, sample_days: Number(v.sample_days), ingest_max_mb: Number(v.ingest_max_mb) }); form.reset(res); })} />
      <JobProgressDialog
        jobId={job?.id ?? null}
        onClose={() => setJob(null)}
        title={job?.kind === 'ingest' ? t('Membaca log akses', 'Reading access logs') : t('Memperbarui pemakaian akun', 'Refreshing account usage')}
        successMessage={job?.kind === 'ingest' ? t('Berhasil membaca log akses', 'Access logs read successfully') : t('Berhasil memperbarui pemakaian akun', 'Account usage refreshed successfully')}
        onDone={onDone}
      />
    </div>
  );
}
