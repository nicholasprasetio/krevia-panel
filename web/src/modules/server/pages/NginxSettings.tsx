import { CheckCircle2, Eye, FileCode2, RotateCcw, Server } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  Alert, Badge, Button, CodeBlock, CodeEditor, confirm, Dialog, ErrorState, FormField, Input, KeyValueList, PageHeader, PageLoader, SaveBar,
  Section, SectionStack, Select, Switch, Tabs, TabsContent, TabsList, TabsTrigger,
} from '@/components/ui';
import { t } from '@/lib/i18n';
import { api, isApiError } from '@/lib/api';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { ADMIN } from '../api';

interface NginxSettingsData {
  worker_processes: string | number;
  worker_connections: number;
  client_max_body_size: string;
  keepalive_timeout: number;
  keepalive_requests: number;
  server_tokens: boolean;
  gzip: boolean;
  gzip_comp_level: number;
  gzip_min_length: number;
  fastcgi_read_timeout: number;
  server_names_hash_bucket_size: number;
  custom_http: string;
}
interface NginxResponse {
  settings: NginxSettingsData;
  defaults: NginxSettingsData;
  version: string;
  files: { main: string; global: string; custom: string; original_backup: string };
  managed: boolean;
}

export default function NginxSettings() {
  const q = useApi<NginxResponse>(`${ADMIN}/nginx`);
  if (q.error) {
    return (
      <div className="grid gap-6">
        <PageHeader icon={Server} title={t('Pengaturan Nginx', 'Nginx settings')} />
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </div>
    );
  }
  if (!q.data) return <PageLoader />;
  return <NginxForm data={q.data} />;
}

const toForm = (s: NginxSettingsData) => ({ ...s, worker_processes: String(s.worker_processes) });
type FormValues = ReturnType<typeof toForm>;

function toBody(v: FormValues) {
  const n = (x: unknown) => Number(x);
  return {
    worker_processes: v.worker_processes === 'auto' ? 'auto' : n(v.worker_processes),
    worker_connections: n(v.worker_connections),
    client_max_body_size: String(v.client_max_body_size).trim(),
    keepalive_timeout: n(v.keepalive_timeout),
    keepalive_requests: n(v.keepalive_requests),
    server_tokens: v.server_tokens,
    gzip: v.gzip,
    gzip_comp_level: n(v.gzip_comp_level),
    gzip_min_length: n(v.gzip_min_length),
    fastcgi_read_timeout: n(v.fastcgi_read_timeout),
    server_names_hash_bucket_size: n(v.server_names_hash_bucket_size),
    custom_http: v.custom_http,
  };
}

function NginxForm({ data }: { data: NginxResponse }) {
  const form = useForm<FormValues>(toForm(data.settings));
  const [preview, setPreview] = useState<{ main: string; global: string; custom: string } | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; output: string } | null>(null);
  const save = useApiMutation<ReturnType<typeof toBody>, NginxResponse>({
    method: 'PUT',
    url: `${ADMIN}/nginx`,
    invalidate: [`${ADMIN}/nginx`],
    errorToast: false,
    success: { id: 'Berhasil menyimpan pengaturan Nginx dan memuat ulang server web', en: 'Nginx settings saved and web server reloaded' },
  });
  const reset = useApiMutation<{ confirm: true }, NginxResponse>({
    url: `${ADMIN}/nginx/reset`,
    invalidate: [`${ADMIN}/nginx`],
    success: { id: 'Berhasil mengembalikan pengaturan Nginx ke bawaan', en: 'Nginx settings restored to defaults' },
    onSuccess: (r) => form.reset(toForm(r.settings)),
  });
  const v = form.values;

  const runTest = async () => {
    setTesting(true);
    try {
      setTestResult(await api<{ ok: boolean; output: string }>(`${ADMIN}/nginx/test`, { method: 'POST' }));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setTesting(false);
    }
  };
  const runPreview = async () => {
    setPreviewing(true);
    try {
      setPreview(await api(`${ADMIN}/nginx/preview`, { method: 'POST', body: toBody(form.values) }));
    } catch (e) {
      form.applyApiError(e);
      toast.error((e as Error).message);
    } finally {
      setPreviewing(false);
    }
  };

  const num = (k: keyof FormValues, label: string, labelEn: string, hint?: [string, string], suffix?: string) => (
    <FormField label={t(label, labelEn)} error={form.errors[k]} hint={hint ? t(hint[0], hint[1]) : undefined}>
      <Input type="number" suffix={suffix} {...form.bind(k)} />
    </FormField>
  );

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6 pb-24">
      <PageHeader
        icon={Server}
        title={t('Pengaturan Nginx', 'Nginx settings')}
        description={t('Pengaturan server web untuk seluruh server. Perubahan dicek dulu dengan nginx -t; jika gagal, pengaturan lama dikembalikan.', 'Web server settings for the whole server. Changes are checked with nginx -t first; if it fails the old settings are restored.')}
        badge={<Badge tone="neutral">{`nginx ${data.version}`}</Badge>}
        actions={
          <>
            <Button variant="outline" icon={CheckCircle2} loading={testing} onClick={() => void runTest()}>{t('Tes konfigurasi', 'Test config')}</Button>
            <Button variant="outline" icon={Eye} loading={previewing} onClick={() => void runPreview()}>{t('Pratinjau berkas', 'Preview files')}</Button>
            <Button
              variant="danger-outline"
              icon={RotateCcw}
              onClick={() =>
                void confirm({
                  title: t('Kembalikan ke pengaturan bawaan?', 'Restore default settings?'),
                  description: t('Semua nilai di halaman ini kembali ke bawaan dan potongan kustom dikosongkan. Nginx dimuat ulang.', 'Every value on this page goes back to its default and the custom snippet is cleared. Nginx is reloaded.'),
                  danger: true,
                  confirmLabel: t('Kembalikan', 'Restore'),
                  onConfirm: () => reset.mutateAsync({ confirm: true }),
                })
              }
            >
              {t('Kembalikan bawaan', 'Restore defaults')}
            </Button>
          </>
        }
      />
      {testResult && (
        <Alert tone={testResult.ok ? 'success' : 'danger'} title={testResult.ok ? t('Konfigurasi Nginx valid', 'Nginx configuration is valid') : t('Konfigurasi Nginx bermasalah', 'Nginx configuration has a problem')} onDismiss={() => setTestResult(null)}>
          <pre className="mt-1 whitespace-pre-wrap break-all font-mono text-xs">{testResult.output}</pre>
        </Alert>
      )}
      <Alert tone="info" title={t('Catatan untuk situs pelanggan', 'Note for customer sites')}>
        {t(
          'Batas unggah (client_max_body_size) dan waktu tunggu PHP (fastcgi_read_timeout) di sini berlaku untuk panel dan blok server yang tidak menentukan nilainya sendiri. Situs pelanggan saat ini memakai nilai tetap 256 MB dan 300 detik.',
          'The upload limit (client_max_body_size) and PHP timeout (fastcgi_read_timeout) here apply to the panel and any server block that does not set its own. Customer sites currently use fixed values of 256 MB and 300 seconds.',
        )}
      </Alert>
      <SectionStack>
        <Section title={t('Kinerja', 'Performance')} description={t('Berapa banyak proses dan koneksi yang boleh dipakai Nginx.', 'How many processes and connections Nginx may use.')}>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label={t('Proses pekerja', 'Worker processes')} error={form.errors.worker_processes} hint={t('"auto" mengikuti jumlah core CPU.', '"auto" follows the number of CPU cores.')}>
              <Input mono {...form.bind('worker_processes')} />
            </FormField>
            {num('worker_connections', 'Koneksi per pekerja', 'Connections per worker', ['128 sampai 65536', '128 to 65536'])}
            {num('keepalive_timeout', 'Keepalive timeout', 'Keepalive timeout', ['0 mematikan keepalive', '0 turns keepalive off'], t('detik', 'sec'))}
            {num('keepalive_requests', 'Permintaan per koneksi keepalive', 'Requests per keepalive connection')}
            <FormField label={t('Batas ukuran unggahan', 'Upload size limit')} error={form.errors.client_max_body_size} hint={t('Contoh: 128m atau 1g (maks. 10g).', 'Example: 128m or 1g (max 10g).')}>
              <Input mono {...form.bind('client_max_body_size')} />
            </FormField>
            {num('fastcgi_read_timeout', 'Waktu tunggu PHP', 'PHP read timeout', ['5 sampai 3600 detik', '5 to 3600 seconds'], t('detik', 'sec'))}
            <FormField label={t('Ukuran hash nama server', 'Server names hash bucket size')} error={form.errors.server_names_hash_bucket_size} hint={t('Naikkan jika Nginx mengeluh soal nama domain yang panjang.', 'Raise it if Nginx complains about long domain names.')}>
              <Select options={[32, 64, 128, 256, 512].map((x) => ({ value: x, label: String(x) }))} {...form.bind('server_names_hash_bucket_size')} />
            </FormField>
          </div>
        </Section>
        <Section title={t('Kompresi (gzip)', 'Compression (gzip)')} description={t('Mengecilkan ukuran halaman agar website terasa lebih cepat.', 'Shrinks pages so websites feel faster.')}>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Switch {...form.bindCheck('gzip')} label={t('Aktifkan kompresi gzip', 'Enable gzip compression')} />
            </div>
            {num('gzip_comp_level', 'Tingkat kompresi', 'Compression level', ['1 (cepat) sampai 9 (paling kecil)', '1 (fast) to 9 (smallest)'])}
            {num('gzip_min_length', 'Ukuran minimum', 'Minimum size', ['File lebih kecil dari ini tidak dikompres.', 'Files smaller than this are not compressed.'], 'bytes')}
          </div>
        </Section>
        <Section title={t('Keamanan', 'Security')}>
          <Switch {...form.bindCheck('server_tokens')} label={t('Tampilkan versi Nginx di header dan halaman error', 'Show the Nginx version in headers and error pages')} description={t('Disarankan mati agar penyerang tidak tahu versi yang dipakai.', 'Recommended off so attackers cannot tell which version runs.')} />
        </Section>
        <Section
          title={t('Lanjutan: potongan http kustom', 'Advanced: custom http snippet')}
          description={t('Direktif tambahan di level http {} (mis. map, upstream, log_format, limit_req_zone). Direktif berbahaya ditolak server.', 'Extra directives at the http {} level (e.g. map, upstream, log_format, limit_req_zone). Dangerous directives are rejected.')}
        >
          <div className="grid gap-2">
            <CodeEditor value={v.custom_http} onChange={(x) => form.setValue('custom_http', x)} filename="custom.conf" language="text" height="240px" placeholder="# limit_req_zone $binary_remote_addr zone=api:10m rate=10r/s;" />
            {form.errors.custom_http && <p role="alert" className="text-sm text-danger">{form.errors.custom_http}</p>}
          </div>
        </Section>
        <Section title={t('Berkas yang dikelola panel', 'Files managed by the panel')} plain>
          <KeyValueList
            dense
            items={[
              { label: 'nginx.conf', value: data.files.main, mono: true, copy: data.files.main },
              { label: t('Pengaturan global', 'Global settings'), value: data.files.global, mono: true, copy: data.files.global },
              { label: t('Potongan kustom', 'Custom snippet'), value: data.files.custom, mono: true, copy: data.files.custom },
              { label: t('Cadangan asli', 'Original backup'), value: data.files.original_backup, mono: true },
            ]}
          />
        </Section>
      </SectionStack>
      <SaveBar
        dirty={form.dirty}
        saving={form.submitting}
        onReset={() => form.reset()}
        onSave={form.handleSubmit(async (vals) => {
          try {
            const res = await save.mutateAsync(toBody(vals));
            form.reset(toForm(res.settings));
            setTestResult(null);
          } catch (e) {
            // 409 = nginx -t rejected the new files (already rolled back); keep the output on screen, not only in a toast.
            if (isApiError(e) && e.status === 409) {
              setTestResult({ ok: false, output: e.message });
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }
            throw e;
          }
        })}
      />
      <Dialog open={!!preview} onOpenChange={(o) => !o && setPreview(null)} size="2xl" icon={FileCode2} title={t('Pratinjau berkas Nginx', 'Nginx files preview')} description={t('Belum ditulis ke server. Ini isi yang akan dibuat jika Anda menyimpan.', 'Not written yet. This is what would be generated if you save.')}>
        {preview && (
          <Tabs defaultValue="global">
            <TabsList variant="pills">
              <TabsTrigger value="global">{t('Global', 'Global')}</TabsTrigger>
              <TabsTrigger value="main">nginx.conf</TabsTrigger>
              <TabsTrigger value="custom">{t('Kustom', 'Custom')}</TabsTrigger>
            </TabsList>
            <TabsContent value="global"><CodeBlock code={preview.global} maxHeight="50vh" /></TabsContent>
            <TabsContent value="main"><CodeBlock code={preview.main} maxHeight="50vh" /></TabsContent>
            <TabsContent value="custom"><CodeBlock code={preview.custom || '# (kosong)'} maxHeight="50vh" /></TabsContent>
          </Tabs>
        )}
      </Dialog>
    </div>
  );
}
