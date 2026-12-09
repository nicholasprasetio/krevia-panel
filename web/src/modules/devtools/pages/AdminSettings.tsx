import { Plus, Trash2, Wrench } from 'lucide-react';
import { Button, ErrorState, FormField, IconButton, Input, PageHeader, PageLoader, SaveBar, Section, SectionStack, Select } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { RUNTIME_LABEL } from '../api';

interface Settings {
  port_min: number; port_max: number; terminal_idle_minutes: number; terminal_max_per_account: number; redis_max_mb: number;
  hook_public_url: string; hook_local_url: string; git_timeout_minutes: number; deploy_timeout_minutes: number;
  extra_runtimes: Array<{ runtime: string; version: string; binary: string }>;
}

export default function AdminSettings() {
  const { data, isLoading, error, refetch } = useApi<{ settings: Settings; defaults: Settings }>('/api/admin/devtools/settings');
  if (isLoading) return <PageLoader />;
  if (error || !data) return <ErrorState error={error} onRetry={refetch} />;
  return <SettingsForm initial={data.settings} defaults={data.defaults} />;
}

function SettingsForm({ initial, defaults }: { initial: Settings; defaults: Settings }) {
  const form = useForm<Settings>({ ...initial, extra_runtimes: initial.extra_runtimes ?? [] });
  const save = useApiMutation<Settings, { settings: Settings }>({ method: 'PUT', url: '/api/admin/devtools/settings', invalidate: ['/api/admin/devtools'], errorToast: false, success: { id: 'Berhasil menyimpan pengaturan', en: 'Settings saved' } });
  const num = (k: keyof Settings, label: string, hint?: string, suffix?: string) => (
    <FormField label={label} hint={hint ?? t(`Bawaan: ${String(defaults[k])}`, `Default: ${String(defaults[k])}`)} error={form.errors[k]}>
      <Input type="number" suffix={suffix} {...form.bind(k)} />
    </FormField>
  );
  const rows = form.values.extra_runtimes;
  const setRow = (i: number, patch: Partial<Settings['extra_runtimes'][number]>) => form.setValue('extra_runtimes', rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  const minutes = t('menit', 'min');
  return (
    <div className="grid gap-6 pb-24">
      <PageHeader icon={Wrench} title={t('Pengaturan Dev Tools', 'Dev tools settings')} description={t('Port aplikasi, batas terminal, Redis, webhook Git, dan runtime tambahan.', 'App ports, terminal limits, Redis, Git webhooks and extra runtimes.')} />
      <SectionStack>
        <Section title={t('Port aplikasi', 'Application ports')} description={t('Rentang port lokal yang dibagikan ke aplikasi pelanggan. Port ini hanya didengarkan di 127.0.0.1 dan jangan dibuka di firewall.', 'Range of local ports handed to customer apps. They only listen on 127.0.0.1 and must stay closed in the firewall.')}>
          <div className="grid gap-4 sm:grid-cols-2">
            {num('port_min', t('Port awal', 'First port'))}
            {num('port_max', t('Port akhir', 'Last port'), t('Minimal 100 port dari port awal.', 'At least 100 ports from the first port.'))}
          </div>
        </Section>
        <Section title="Terminal">
          <div className="grid gap-4 sm:grid-cols-2">
            {num('terminal_idle_minutes', t('Tutup bila tidak aktif', 'Close when idle'), t('0 = tidak pernah ditutup. Bawaan 30.', '0 = never closed. Default 30.'), minutes)}
            {num('terminal_max_per_account', t('Sesi maksimum per akun', 'Max sessions per account'), t('1 sampai 20.', '1 to 20.'))}
          </div>
        </Section>
        <Section title="Redis & Git">
          <div className="grid gap-4 sm:grid-cols-2">
            {num('redis_max_mb', t('Batas memori Redis per akun', 'Redis memory cap per account'), undefined, 'MB')}
            {num('git_timeout_minutes', t('Batas waktu clone/pull', 'Clone/pull timeout'), undefined, minutes)}
            {num('deploy_timeout_minutes', t('Batas waktu deploy', 'Deploy timeout'), undefined, minutes)}
          </div>
        </Section>
        <Section title={t('Webhook push-to-deploy', 'Push-to-deploy webhook')} description={t('Isi hanya bila panel diakses lewat alamat lain dari bawaan.', 'Only fill in when the panel is reached through a different address than the default.')}>
          <div className="grid gap-4">
            <FormField label={t('URL publik', 'Public URL')} hint={t('Dipakai di alamat webhook GitHub/GitLab. Contoh: https://panel.contoh.id', 'Used in the GitHub/GitLab webhook address. Example: https://panel.example.com')} error={form.errors.hook_public_url}>
              <Input mono placeholder="https://panel.contoh.id" {...form.bind('hook_public_url')} />
            </FormField>
            <FormField label={t('URL lokal', 'Local URL')} hint={t('Dipakai hook post-receive di server. Kosong = 127.0.0.1 dengan port panel.', 'Used by the post-receive hook on the server. Empty = 127.0.0.1 with the panel port.')} error={form.errors.hook_local_url}>
              <Input mono placeholder="http://127.0.0.1:2087" {...form.bind('hook_local_url')} />
            </FormField>
          </div>
        </Section>
        <Section title={t('Runtime tambahan', 'Extra runtimes')} description={t('Daftarkan versi Node.js/Python/Ruby di luar yang terdeteksi otomatis (maks. 20).', 'Register Node.js/Python/Ruby versions beyond the auto-detected ones (max 20).')}>
          <div className="grid gap-3">
            {rows.length === 0 && <p className="text-sm text-fg-muted">{t('Belum ada runtime tambahan.', 'No extra runtimes yet.')}</p>}
            {rows.map((r, i) => (
              <div key={i} className="grid gap-2 sm:grid-cols-[9rem_6rem_minmax(0,1fr)_auto] sm:items-center">
                <Select aria-label={t('Jenis', 'Type')} value={r.runtime} onChange={(e) => setRow(i, { runtime: e.target.value })} options={Object.entries(RUNTIME_LABEL).map(([v, l]) => ({ value: v, label: l }))} />
                <Input aria-label={t('Versi', 'Version')} placeholder="20" value={r.version} onChange={(e) => setRow(i, { version: e.target.value })} />
                <Input mono aria-label="Binary" placeholder="/opt/krevia/node/20/bin/node" value={r.binary} onChange={(e) => setRow(i, { binary: e.target.value })} />
                <IconButton icon={Trash2} label={t('Hapus baris', 'Remove row')} variant="ghost" onClick={() => form.setValue('extra_runtimes', rows.filter((_, idx) => idx !== i))} />
              </div>
            ))}
            {form.errors.extra_runtimes && <p role="alert" className="text-sm text-danger">{form.errors.extra_runtimes}</p>}
            <div><Button variant="outline" size="sm" icon={Plus} disabled={rows.length >= 20} onClick={() => form.setValue('extra_runtimes', [...rows, { runtime: 'node', version: '', binary: '' }])}>{t('Tambah runtime', 'Add runtime')}</Button></div>
          </div>
        </Section>
      </SectionStack>
      <SaveBar
        dirty={form.dirty}
        saving={form.submitting}
        onReset={() => form.reset()}
        onSave={form.handleSubmit(async (v) => {
          const body = { ...v, port_min: Number(v.port_min), port_max: Number(v.port_max), terminal_idle_minutes: Number(v.terminal_idle_minutes), terminal_max_per_account: Number(v.terminal_max_per_account), redis_max_mb: Number(v.redis_max_mb), git_timeout_minutes: Number(v.git_timeout_minutes), deploy_timeout_minutes: Number(v.deploy_timeout_minutes) };
          const res = await save.mutateAsync(body);
          form.reset({ ...res.settings, extra_runtimes: res.settings.extra_runtimes ?? [] });
        })}
      />
    </div>
  );
}
