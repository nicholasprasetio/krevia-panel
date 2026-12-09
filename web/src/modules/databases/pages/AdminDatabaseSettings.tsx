import { Cpu, Gauge, RotateCw, ShieldCheck, SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { Alert, Button, ErrorState, FormField, Input, PageHeader, PageLoader, RadioGroup, SaveBar, Section, SectionStack, Switch, Tabs, TabsContent, TabsList, TabsTrigger, confirm } from '@/components/ui';
import { t } from '@/lib/i18n';
import { invalidate, useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { ENGINE_LABEL, type Engine } from '../api';

const BASE = '/api/admin/databases';

interface Tunable { key: string; type: 'int' | 'size' | 'bool' | 'float'; dynamic: boolean; min?: number | null; max?: number | null; label: string; description?: string; value: number | string | boolean }
interface EngineSettings { engine: Engine; preset: string; values: Record<string, number | string | boolean>; tunables: Tunable[]; restart_required?: boolean; restart_keys?: string[] }
interface Policy { allow_remote: boolean; allow_any_host: boolean; max_remote_hosts: number; backup_keep: number; max_upload_mb: number; manager_max_rows: number; manager_timeout_s: number; export_max_rows: number }
interface Preset { key: string; label: string; ram: string }
interface SettingsResponse { policy: Policy; presets: Preset[]; engines: EngineSettings[] }

export default function AdminDatabaseSettings() {
  const q = useApi<SettingsResponse>(`${BASE}/settings`);
  const [tab, setTab] = useState<string>('mysql');
  if (q.isLoading) return <PageLoader />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const d = q.data;
  return (
    <div className="grid gap-6">
      <PageHeader
        icon={SlidersHorizontal}
        title={t('Pengaturan database', 'Database settings')}
        description={t('Atur performa server database sesuai RAM, dan tentukan aturan untuk semua pelanggan.', 'Tune database server performance to your RAM and set rules for every customer.')}
      />
      <Tabs value={tab} onValueChange={setTab} className="min-w-0">
        <TabsList>
          {d.engines.map((e) => <TabsTrigger key={e.engine} value={e.engine} icon={Cpu}>{t(`Performa ${ENGINE_LABEL[e.engine]}`, `${ENGINE_LABEL[e.engine]} tuning`)}</TabsTrigger>)}
          <TabsTrigger value="policy" icon={ShieldCheck}>{t('Kebijakan', 'Policy')}</TabsTrigger>
        </TabsList>
        {d.engines.map((e) => (
          <TabsContent key={e.engine} value={e.engine} className="pt-6"><TuningForm engine={e} presets={d.presets} /></TabsContent>
        ))}
        <TabsContent value="policy" className="pt-6"><PolicyForm initial={d.policy} /></TabsContent>
      </Tabs>
    </div>
  );
}

function fmtValue(v: unknown) { return v === undefined || v === null ? '' : String(v); }

function TuningForm({ engine, presets }: { engine: EngineSettings; presets: Preset[] }) {
  const initial = { preset: engine.preset, values: Object.fromEntries(engine.tunables.map((tn) => [tn.key, tn.type === 'bool' ? !!tn.value : fmtValue(tn.value)])) as Record<string, string | boolean> };
  const form = useForm(initial);
  const [result, setResult] = useState<{ restart_required?: boolean; restart_keys?: string[] } | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const save = useApiMutation<unknown, EngineSettings>({
    method: 'PUT', url: `${BASE}/settings/${engine.engine}`, invalidate: [`${BASE}/settings`, `${BASE}/health`], errorToast: false,
    success: { id: `Berhasil menyimpan pengaturan ${ENGINE_LABEL[engine.engine]}`, en: `${ENGINE_LABEL[engine.engine]} settings saved` },
  });
  const restart = useApiMutation<void>({ url: `${BASE}/service/${engine.engine}/restart`, success: { id: 'Berhasil memulai ulang layanan database', en: 'Database service restarted' } });

  const presetChanged = form.values.preset !== initial.preset;
  const touched = engine.tunables.filter((tn) => String(form.values.values[tn.key]) !== String(initial.values[tn.key]));
  const setVal = (k: string, v: string | boolean) => form.setValue('values', { ...form.values.values, [k]: v });

  const options = [...presets.map((p) => ({ value: p.key, label: p.label, description: t(`Untuk server dengan RAM sekitar ${p.ram}`, `For servers with about ${p.ram} RAM`) })),
    { value: 'custom', label: t('Kustom', 'Custom'), description: t('Atur sendiri di bagian lanjutan', 'Set values yourself in the advanced section'), disabled: engine.preset !== 'custom' && !touched.length }];

  const submit = form.handleSubmit(async (v) => {
    let body: Record<string, unknown>;
    if (touched.length) {
      const values: Record<string, number | string | boolean> = {};
      for (const tn of touched) {
        const raw = v.values[tn.key];
        values[tn.key] = tn.type === 'bool' ? !!raw : tn.type === 'size' ? String(raw).trim() : Number(raw);
      }
      body = { values };
      if (presetChanged && v.preset !== 'custom') body = { preset: v.preset, values };
    } else {
      body = { preset: v.preset };
    }
    const res = await save.mutateAsync(body);
    setResult({ restart_required: res.restart_required, restart_keys: res.restart_keys });
    form.reset({ preset: res.preset, values: Object.fromEntries(res.tunables.map((tn) => [tn.key, tn.type === 'bool' ? !!tn.value : fmtValue(tn.value)])) as Record<string, string | boolean> });
  });

  return (
    <div className="grid gap-6 pb-24">
      {(result?.restart_required) && (
        <Alert tone="warning" title={t('Perlu mulai ulang layanan', 'Service restart needed')}
          action={<Button size="sm" variant="outline" icon={RotateCw} loading={restart.isPending} onClick={() => void confirm({
            title: t(`Mulai ulang ${ENGINE_LABEL[engine.engine]}?`, `Restart ${ENGINE_LABEL[engine.engine]}?`),
            description: t('Koneksi database terputus beberapa detik. Sebaiknya lakukan saat trafik sepi.', 'Database connections drop for a few seconds. Best done when traffic is low.'),
            danger: true, confirmLabel: t('Mulai ulang', 'Restart'),
            onConfirm: async () => { await restart.mutateAsync(); setResult(null); void invalidate(`${BASE}/health`); },
          })}>{t('Mulai ulang sekarang', 'Restart now')}</Button>}>
          {t('Sebagian pengaturan baru berlaku setelah layanan dimulai ulang', 'Some new settings only apply after the service restarts')}
          {result.restart_keys?.length ? `: ${result.restart_keys.join(', ')}` : '.'}
        </Alert>
      )}
      <SectionStack>
        <Section title={t('Profil performa', 'Performance profile')} description={t('Pilih sesuai RAM server. Panel mengisi semua angka yang cocok untuk Anda.', 'Pick the one matching your server RAM. The panel fills in all matching numbers for you.')}>
          <RadioGroup variant="cards" columns={3} value={form.values.preset} onValueChange={(v) => form.setValue('preset', v)} options={options} />
        </Section>
        <Section
          title={t('Pengaturan lanjutan', 'Advanced settings')}
          description={t('Mengubah angka di sini membuat profil menjadi "Kustom". Nilai ukuran bisa ditulis seperti 512M atau 2G.', 'Changing values here switches the profile to "Custom". Sizes can be written like 512M or 2G.')}
          actions={showAdvanced ? <Button size="sm" variant="ghost" icon={Gauge} onClick={() => setShowAdvanced(false)}>{t('Sembunyikan', 'Hide')}</Button> : undefined}
        >
          {showAdvanced ? (
            <div className="grid gap-4 md:grid-cols-2">
              {engine.tunables.map((tn) => tn.type === 'bool' ? (
                <Switch key={tn.key} checked={!!form.values.values[tn.key]} onCheckedChange={(v) => setVal(tn.key, v)} label={tn.label} description={tn.description} />
              ) : (
                <FormField key={tn.key} label={tn.label} hint={`${tn.description ?? ''}${tn.dynamic ? '' : ` ${t('(perlu mulai ulang)', '(needs restart)')}`}`.trim()} error={form.errors[`values.${tn.key}`]}>
                  <Input mono value={String(form.values.values[tn.key] ?? '')} onChange={(e) => setVal(tn.key, e.target.value)} inputMode={tn.type === 'size' ? 'text' : 'decimal'} />
                </FormField>
              ))}
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-fg-muted">{t(`${engine.tunables.length} pengaturan tersedia. Biasanya cukup memilih profil di atas.`, `${engine.tunables.length} settings available. Picking a profile above is usually enough.`)}</p>
              <Button size="sm" variant="outline" icon={Gauge} onClick={() => setShowAdvanced(true)}>{t('Tampilkan pengaturan', 'Show settings')}</Button>
            </div>
          )}
        </Section>
      </SectionStack>
      <SaveBar dirty={presetChanged || touched.length > 0} saving={form.submitting} onReset={() => form.reset()} onSave={submit}
        message={t('Ada perubahan yang belum disimpan', 'You have unsaved changes')} />
    </div>
  );
}

function PolicyForm({ initial }: { initial: Policy }) {
  const form = useForm<Policy>(initial);
  const save = useApiMutation<Partial<Policy>, { policy: Policy; restart_required?: boolean }>({
    method: 'PUT', url: `${BASE}/policy`, invalidate: [`${BASE}/settings`], errorToast: false,
    success: { id: 'Berhasil menyimpan kebijakan database', en: 'Database policy saved' },
  });
  const num = (k: keyof Policy, label: string, hint: string, min: number, max: number) => (
    <FormField label={label} hint={hint} error={form.errors[k]}>
      <Input type="number" min={min} max={max} {...form.bind(k)} />
    </FormField>
  );
  return (
    <div className="grid gap-6 pb-24">
      <SectionStack>
        <Section title={t('Akses dari luar server', 'Access from outside')} description={t('Mengubah ini menulis ulang pengaturan bind-address MariaDB dan listen_addresses PostgreSQL. Firewall tidak diubah oleh panel.', 'Changing this rewrites MariaDB bind-address and PostgreSQL listen_addresses. The panel does not touch the firewall.')}>
          <div className="grid gap-4">
            <Switch {...form.bindCheck('allow_remote')} label={t('Izinkan akses jarak jauh', 'Allow remote access')} description={t('Pelanggan boleh menambahkan alamat IP untuk terhubung dari luar.', 'Customers may add IP addresses to connect from outside.')} />
            <Switch {...form.bindCheck('allow_any_host')} disabled={!form.values.allow_remote} label={t('Izinkan rentang luas dan "%"', 'Allow wide ranges and "%"')} description={t('Tidak disarankan: siapa pun di internet bisa mencoba masuk.', 'Not recommended: anyone on the internet can try to log in.')} />
            {num('max_remote_hosts', t('Maks. alamat jarak jauh per akun', 'Max remote hosts per account'), t('1 sampai 500.', '1 to 500.'), 1, 500)}
          </div>
        </Section>
        <Section title={t('Cadangan & impor', 'Backups & imports')}>
          <div className="grid gap-4 sm:grid-cols-2">
            {num('backup_keep', t('Cadangan per database', 'Backups per database'), t('Cadangan otomatis sebelum pemulihan dihapus lebih dulu.', 'Automatic pre-restore backups are pruned first.'), 1, 50)}
            {num('max_upload_mb', t('Ukuran impor maks. (MB)', 'Max import size (MB)'), t('1 sampai 10.240 MB.', '1 to 10,240 MB.'), 1, 10240)}
          </div>
        </Section>
        <Section title={t('Pengelola database', 'Database manager')} description={t('Batas agar satu query besar tidak menghabiskan memori panel.', 'Limits so one huge query cannot exhaust panel memory.')}>
          <div className="grid gap-4 sm:grid-cols-3">
            {num('manager_max_rows', t('Maks. baris hasil', 'Max result rows'), t('10 sampai 100.000.', '10 to 100,000.'), 10, 100000)}
            {num('manager_timeout_s', t('Batas waktu query (detik)', 'Query timeout (s)'), t('1 sampai 600 detik.', '1 to 600 seconds.'), 1, 600)}
            {num('export_max_rows', t('Maks. baris ekspor CSV', 'Max CSV export rows'), t('100 sampai 50 juta.', '100 to 50 million.'), 100, 50_000_000)}
          </div>
        </Section>
      </SectionStack>
      <SaveBar dirty={form.dirty} saving={form.submitting} onReset={() => form.reset()}
        onSave={form.handleSubmit(async (v) => {
          const res = await save.mutateAsync({
            ...v, max_remote_hosts: Number(v.max_remote_hosts), backup_keep: Number(v.backup_keep), max_upload_mb: Number(v.max_upload_mb),
            manager_max_rows: Number(v.manager_max_rows), manager_timeout_s: Number(v.manager_timeout_s), export_max_rows: Number(v.export_max_rows),
          });
          form.reset(res.policy);
        })} />
    </div>
  );
}
