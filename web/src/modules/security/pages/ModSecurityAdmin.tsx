import { ShieldHalf } from 'lucide-react';
import { useState } from 'react';
import { Alert, Button, Card, CardContent, CardHeader, ErrorState, FormField, Input, KeyValueList, PageHeader, Select, Skeleton, StatusBadge, Switch, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { ModsecEvents, type ModsecEvent } from '../components/Events';

interface Settings { enabled: boolean; mode: 'On' | 'DetectionOnly'; crs: boolean; paranoia: number; anomaly_threshold: number }
interface Res { settings: Settings; installed: boolean; packages: string[]; domains_enabled: number; config_file: string }
const B = '/api/admin/security/modsecurity';

export default function ModSecurityAdmin() {
  const q = useApi<Res>(B);
  const events = useApi<{ items: ModsecEvent[] }>(B + '/events', { params: { limit: 300 } });
  const d = q.data;
  if (q.error) return <div className="grid gap-6"><PageHeader icon={ShieldHalf} title="ModSecurity" /><ErrorState error={q.error} onRetry={() => void q.refetch()} /></div>;
  return (
    <div className="grid gap-6">
      <PageHeader icon={ShieldHalf} title="ModSecurity" description={t('Firewall aplikasi web (WAF) dengan aturan OWASP CRS. Nyalakan di sini agar pelanggan bisa mengaktifkannya per situs.', 'A web application firewall (WAF) with OWASP CRS rules. Turn it on here so customers can enable it per site.')}
        badge={d ? <StatusBadge status={d.settings.enabled ? 'active' : 'disabled'} label={d.settings.enabled ? (d.settings.mode === 'DetectionOnly' ? t('Hanya mencatat', 'Detect only') : t('Memblokir', 'Blocking')) : t('Mati', 'Off')} /> : undefined} />
      {d && !d.installed && <Alert tone="warning" title={t('Paket ModSecurity belum terpasang', 'ModSecurity packages are not installed')}>{t(`Pasang dengan perintah: apt install ${d.packages.join(' ')}`, `Install with: apt install ${d.packages.join(' ')}`)}</Alert>}
      <Tabs className="min-w-0" defaultValue="settings">
        <TabsList><TabsTrigger value="settings">{t('Pengaturan', 'Settings')}</TabsTrigger><TabsTrigger value="events">{t('Peristiwa semua akun', 'Events (all accounts)')}</TabsTrigger></TabsList>
        <TabsContent value="settings" className="pt-4">{!d ? <Skeleton className="h-72 w-full" /> : <ModForm d={d} />}</TabsContent>
        <TabsContent value="events" className="pt-4"><ModsecEvents rows={events.data?.items ?? []} loading={events.isLoading} error={events.error} onRetry={() => void events.refetch()} /></TabsContent>
      </Tabs>
    </div>
  );
}

function ModForm({ d }: { d: Res }) {
  const s = d.settings;
  const form = useForm({ enabled: s.enabled, mode: s.mode as string, crs: s.crs, paranoia: String(s.paranoia), anomaly: String(s.anomaly_threshold) });
  const [, setN] = useState(0);
  const save = useApiMutation<Record<string, unknown>>({ method: 'PUT', url: B, errorToast: false, invalidate: [B, '/api/admin/security/advisor'], success: { id: 'Berhasil menyimpan pengaturan ModSecurity', en: 'ModSecurity settings saved successfully' } });
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
      <Card>
        <CardHeader title={t('Pengaturan global', 'Global settings')} description={t('Perubahan menulis ulang konfigurasi nginx, diuji dengan nginx -t, lalu dimuat ulang. Jika gagal, semuanya dikembalikan.', 'Changes rewrite the nginx config, are tested with nginx -t and reloaded. If anything fails it is all rolled back.')} />
        <CardContent>
          <form noValidate className="grid gap-5" onSubmit={form.handleSubmit(async (v) => {
            const paranoia = Number(v.paranoia); const anomaly = Number(v.anomaly);
            if (!Number.isInteger(anomaly) || anomaly < 1 || anomaly > 100) { form.setError('anomaly', t('Isi angka 1 sampai 100.', 'Enter a number from 1 to 100.')); return; }
            await save.mutateAsync({ enabled: v.enabled, mode: v.mode, crs: v.crs, paranoia, anomaly_threshold: anomaly });
            setN((n) => n + 1);
          })}>
            <Switch checked={form.values.enabled} onCheckedChange={(v) => form.setValue('enabled', v)} disabled={!d.installed && !form.values.enabled} label={t('Aktifkan ModSecurity di server', 'Turn on ModSecurity on the server')} description={t('Setelah aktif, pelanggan bisa memilih situs mana yang dilindungi.', 'Once on, customers can choose which sites are protected.')} />
            <FormField label={t('Mode', 'Mode')} error={form.errors.mode} hint={t('Mulai dengan "Hanya mencatat" untuk melihat dampaknya sebelum benar-benar memblokir.', 'Start with "Detect only" to see the impact before actually blocking.')}>
              <Select className="max-w-72" value={form.values.mode} onChange={(e) => form.setValue('mode', e.target.value)} options={[{ value: 'On', label: t('Memblokir serangan', 'Block attacks') }, { value: 'DetectionOnly', label: t('Hanya mencatat', 'Detect only') }]} />
            </FormField>
            <Switch checked={form.values.crs} onCheckedChange={(v) => form.setValue('crs', v)} label={t('Pakai aturan OWASP CRS', 'Use OWASP CRS rules')} description={t('Kumpulan aturan standar untuk SQL injection, XSS dan serangan umum lain.', 'The standard ruleset for SQL injection, XSS and other common attacks.')} />
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label={t('Tingkat paranoia', 'Paranoia level')} error={form.errors.paranoia} hint={t('Makin tinggi makin ketat, tapi makin sering salah blokir pengunjung sah.', 'Higher is stricter but blocks legitimate visitors more often.')}>
                <Select value={form.values.paranoia} onChange={(e) => form.setValue('paranoia', e.target.value)} options={[{ value: '1', label: t('1 - Standar (disarankan)', '1 - Standard (recommended)') }, { value: '2', label: t('2 - Ketat', '2 - Strict') }, { value: '3', label: t('3 - Sangat ketat', '3 - Very strict') }, { value: '4', label: t('4 - Maksimum', '4 - Maximum') }]} />
              </FormField>
              <FormField label={t('Ambang skor anomali', 'Anomaly score threshold')} error={form.errors.anomaly} hint={t('Permintaan diblokir bila skornya mencapai angka ini. Default 5.', 'A request is blocked when its score reaches this. Default 5.')}>
                <Input type="number" min={1} max={100} {...form.bind('anomaly')} />
              </FormField>
            </div>
            <div><Button type="submit" loading={form.submitting}>{t('Simpan dan terapkan', 'Save and apply')}</Button></div>
          </form>
        </CardContent>
      </Card>
      <Card>
        <CardHeader title={t('Kondisi saat ini', 'Current state')} />
        <CardContent>
          <KeyValueList items={[
            { label: t('Paket', 'Packages'), value: d.installed ? t('Terpasang', 'Installed') : t('Belum terpasang', 'Not installed') },
            { label: t('Situs terlindungi', 'Protected sites'), value: String(d.domains_enabled) },
            { label: t('Berkas konfigurasi', 'Config file'), value: <span className="break-all font-mono text-xs">{d.config_file}</span> },
          ]} />
        </CardContent>
      </Card>
    </div>
  );
}
