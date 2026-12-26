import { ArrowLeftRight, CheckCircle2, Eye, RefreshCw, RotateCcw, Server, Trash2, Zap } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  Alert, Badge, Button, CodeBlock, confirm, Dialog, ErrorState, FormField, Input, KeyValueList, PageHeader, PageLoader,
  SaveBar, Section, SectionStack, Select, Switch, Tabs, TabsContent, TabsList, TabsTrigger,
} from '@/components/ui';
import { api, isApiError } from '@/lib/api';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { ADMIN } from '../api';

interface OlsSettingsData {
  enable_lscache: boolean;
  lscache_ttl: number;
  enable_gzip: boolean;
  gzip_level: number;
  enable_brotli: boolean;
  brotli_level: number;
  enable_http3: boolean;
  max_connections: number;
  keep_alive_timeout: number;
  webadmin_enabled: boolean;
  default_lsphp: string;
}

interface WebServerStateResponse {
  active_engine: 'nginx' | 'openlitespeed';
  configured_engine: 'nginx' | 'openlitespeed';
  engines: {
    nginx: { installed: boolean; active: boolean; version: string; unit: string };
    openlitespeed: {
      installed: boolean;
      active: boolean;
      version: string;
      unit: string;
      managed: boolean;
      lsphp_versions: string[];
      webadmin_port: number;
    };
  };
  ols_settings: OlsSettingsData;
  ols_defaults: OlsSettingsData;
  sites_count: number;
  sites: { domain: string; has_ssl: boolean; proxy_port: number | null; redirects: number }[];
}

interface OlsPreviewResponse {
  main: string;
  panel: { path: string; content: string };
  vhosts: { domain: string; path: string; content: string }[];
}

export default function WebServerEngine() {
  const q = useApi<WebServerStateResponse>(`${ADMIN}/webserver`);
  if (q.error) {
    return (
      <div className="grid gap-6">
        <PageHeader icon={Zap} title={t('Web Server & OpenLiteSpeed', 'Web Server & OpenLiteSpeed')} />
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </div>
    );
  }
  if (!q.data) return <PageLoader />;
  return <WebServerView data={q.data} onRefresh={() => void q.refetch()} />;
}

function WebServerView({ data, onRefresh }: { data: WebServerStateResponse; onRefresh: () => void }) {
  const form = useForm<OlsSettingsData>({ ...data.ols_settings });
  const [preview, setPreview] = useState<OlsPreviewResponse | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [testing, setTesting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [flushing, setFlushing] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; output: string } | null>(null);

  const save = useApiMutation<OlsSettingsData, WebServerStateResponse>({
    method: 'PUT',
    url: `${ADMIN}/webserver/openlitespeed`,
    invalidate: [`${ADMIN}/webserver`],
    success: { id: 'Pengaturan OpenLiteSpeed berhasil disimpan dan disinkronkan.', en: 'OpenLiteSpeed settings saved and synced.' },
  });

  const targetEngine: 'nginx' | 'openlitespeed' = data.active_engine === 'nginx' ? 'openlitespeed' : 'nginx';
  const targetInstalled = targetEngine === 'openlitespeed' ? data.engines.openlitespeed.installed : data.engines.nginx.installed;

  async function onPreview() {
    setPreviewing(true);
    try {
      const r = await api.post<OlsPreviewResponse>(`${ADMIN}/webserver/openlitespeed/preview`, {
        ...form.values,
        lscache_ttl: Number(form.values.lscache_ttl),
        gzip_level: Number(form.values.gzip_level),
        brotli_level: Number(form.values.brotli_level),
        max_connections: Number(form.values.max_connections),
        keep_alive_timeout: Number(form.values.keep_alive_timeout),
      });
      setPreview(r);
    } catch (e) {
      toast.error(isApiError(e) ? e.message : t('Gagal memuat pratinjau konfigurasi.', 'Failed to load configuration preview.'));
    } finally {
      setPreviewing(false);
    }
  }

  async function onTestOls() {
    setTesting(true);
    try {
      const r = await api.post<{ ok: boolean; output: string }>(`${ADMIN}/webserver/openlitespeed/test`, {});
      setTestResult(r);
      if (r.ok) toast.success(t('Konfigurasi OpenLiteSpeed valid.', 'OpenLiteSpeed configuration is valid.'));
      else toast.error(t('Konfigurasi OpenLiteSpeed bermasalah.', 'OpenLiteSpeed configuration has errors.'));
    } catch (e) {
      toast.error(isApiError(e) ? e.message : t('Gagal menguji konfigurasi.', 'Configuration test failed.'));
    } finally {
      setTesting(false);
    }
  }

  async function onSyncOls() {
    setSyncing(true);
    try {
      const r = await api.post<{ synced: number; test: { ok: boolean; output: string } }>(`${ADMIN}/webserver/openlitespeed/sync`, {});
      setTestResult(r.test);
      toast.success(t(`Berhasil menyinkronkan ${r.synced} situs ke konfigurasi OpenLiteSpeed.`, `Synced ${r.synced} sites to OpenLiteSpeed configuration.`));
      onRefresh();
    } catch (e) {
      toast.error(isApiError(e) ? e.message : t('Gagal menyinkronkan vhost OpenLiteSpeed.', 'Failed to sync OpenLiteSpeed vhosts.'));
    } finally {
      setSyncing(false);
    }
  }

  async function onFlushCache() {
    setFlushing(true);
    try {
      const r = await api.post<{ cleared: number }>(`${ADMIN}/webserver/openlitespeed/flush-cache`, {});
      toast.success(t(`LSCache dibersihkan (${r.cleared} entri).`, `LSCache flushed (${r.cleared} entries).`));
    } catch (e) {
      toast.error(isApiError(e) ? e.message : t('Gagal membersihkan LSCache.', 'Failed to flush LSCache.'));
    } finally {
      setFlushing(false);
    }
  }

  async function onEngineAction(action: 'reload' | 'restart') {
    setActionBusy(true);
    try {
      const r = await api.post<{ ok: boolean; engine: string }>(`${ADMIN}/webserver/action`, { action });
      if (r.ok) {
        toast.success(t(`${r.engine} berhasil di-${action}.`, `${r.engine} ${action}ed successfully.`));
        onRefresh();
      } else {
        toast.error(t('Gagal menjalankan aksi layanan.', 'Service action failed.'));
      }
    } catch (e) {
      toast.error(isApiError(e) ? e.message : t('Gagal menjalankan aksi layanan.', 'Service action failed.'));
    } finally {
      setActionBusy(false);
    }
  }

  async function onSwitch() {
    const label = targetEngine === 'openlitespeed' ? 'OpenLiteSpeed' : 'Nginx';
    const ok = await confirm({
      title: t(`Beralih server web ke ${label}?`, `Switch web server to ${label}?`),
      description: t(
        `Krevia Panel akan memvalidasi konfigurasi ${label}, menghentikan server web saat ini, lalu menyalakan ${label}. Jika health check gagal, server otomatis kembali ke engine sebelumnya.`,
        `Krevia Panel will validate the ${label} configuration, stop the current web server, and start ${label}. If the health check fails, it automatically rolls back to the previous engine.`,
      ),
      confirmLabel: t(`Beralih ke ${label}`, `Switch to ${label}`),
      
    });
    if (!ok) return;
    setSwitching(true);
    try {
      const r = await api.post<{ message: string }>(`${ADMIN}/webserver/switch`, { engine: targetEngine, confirm: true });
      toast.success(r.message);
      onRefresh();
    } catch (e) {
      toast.error(isApiError(e) ? e.message : t('Gagal mengganti server web.', 'Failed to switch web server.'));
      onRefresh();
    } finally {
      setSwitching(false);
    }
  }

  const lsphpOptions = (data.engines.openlitespeed.lsphp_versions.length
    ? data.engines.openlitespeed.lsphp_versions
    : [form.values.default_lsphp || 'lsphp84']
  ).map((v) => ({ value: v, label: v.toUpperCase() }));

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Zap}
        title={t('Web Server & OpenLiteSpeed', 'Web Server & OpenLiteSpeed')}
        description={t(
          'Kelola engine server web (Nginx atau OpenLiteSpeed open-source), sinkronisasi vhost, LSCache, dan HTTP/3.',
          'Manage the web server engine (Nginx or open-source OpenLiteSpeed), vhost sync, LSCache, and HTTP/3.',
        )}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => void onEngineAction('reload')} disabled={actionBusy}>
              <RefreshCw className="h-4 w-4" />
              {t('Muat ulang aktif', 'Reload active')}
            </Button>
            <Button variant="outline" size="sm" onClick={() => void onEngineAction('restart')} disabled={actionBusy}>
              <RotateCcw className="h-4 w-4" />
              {t('Mulai ulang aktif', 'Restart active')}
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => void onSwitch()}
              disabled={switching || !targetInstalled}
            >
              <ArrowLeftRight className="h-4 w-4" />
              {t(
                `Beralih ke ${targetEngine === 'openlitespeed' ? 'OpenLiteSpeed' : 'Nginx'}`,
                `Switch to ${targetEngine === 'openlitespeed' ? 'OpenLiteSpeed' : 'Nginx'}`,
              )}
            </Button>
          </div>
        }
      />

      <SectionStack>
        <div className="grid gap-4 md:grid-cols-2">
          <Section
            title="Nginx"
            description={t('Web server default yang stabil untuk semua situs dan panel.', 'Stable default web server for all sites and the panel.')}
            actions={
              <Badge tone={data.engines.nginx.active ? 'success' : 'neutral'}>
                {data.engines.nginx.active ? t('Aktif', 'Active') : t('Siaga', 'Standby')}
              </Badge>
            }
          >
            <KeyValueList
              items={[
                { label: t('Status instalasi', 'Installed'), value: data.engines.nginx.installed ? t('Terpasang', 'Installed') : t('Belum terpasang', 'Not installed') },
                { label: t('Versi', 'Version'), value: data.engines.nginx.version || '—' },
                { label: t('Unit systemd', 'Systemd unit'), value: data.engines.nginx.unit },
              ]}
            />
          </Section>

          <Section
            title="OpenLiteSpeed (Open-Source)"
            description={t('Gratis/open-source dengan LSCache, Brotli, .htaccess, dan HTTP/3 QUIC.', 'Free/open-source with LSCache, Brotli, .htaccess, and HTTP/3 QUIC.')}
            actions={
              <Badge tone={data.engines.openlitespeed.active ? 'success' : data.engines.openlitespeed.installed ? 'info' : 'neutral'}>
                {data.engines.openlitespeed.active
                  ? t('Aktif', 'Active')
                  : data.engines.openlitespeed.installed
                    ? t('Siap / Siaga', 'Ready / Standby')
                    : t('Belum terpasang', 'Not installed')}
              </Badge>
            }
          >
            <KeyValueList
              items={[
                { label: t('Versi', 'Version'), value: data.engines.openlitespeed.version || '—' },
                { label: t('LSPHP terpasang', 'Installed LSPHP'), value: data.engines.openlitespeed.lsphp_versions.join(', ') || '—' },
                { label: t('Situs terdaftar', 'Managed sites'), value: String(data.sites_count) },
                { label: t('LSCache', 'LSCache'), value: data.ols_settings.enable_lscache ? t('Aktif', 'Enabled') : t('Nonaktif', 'Disabled') },
              ]}
            />
          </Section>
        </div>

        <Section
          title={t('Aksi OpenLiteSpeed', 'OpenLiteSpeed actions')}
          description={t(
            'Sinkronkan vhost, uji sintaks konfigurasi, pratinjau file config, atau bersihkan LSCache tanpa mengganggu Nginx yang sedang berjalan.',
            'Sync vhosts, test config syntax, preview generated files, or flush LSCache without interrupting running Nginx.',
          )}
        >
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => void onSyncOls()} disabled={syncing || !data.engines.openlitespeed.installed}>
              <Server className="h-4 w-4" />
              {t('Sinkronkan Vhost OLS', 'Sync OLS Vhosts')}
            </Button>
            <Button variant="outline" size="sm" onClick={() => void onTestOls()} disabled={testing || !data.engines.openlitespeed.installed}>
              <CheckCircle2 className="h-4 w-4" />
              {t('Uji Konfigurasi (-t)', 'Test Config (-t)')}
            </Button>
            <Button variant="outline" size="sm" onClick={() => void onPreview()} disabled={previewing}>
              <Eye className="h-4 w-4" />
              {t('Pratinjau Konfigurasi', 'Preview Configs')}
            </Button>
            <Button variant="outline" size="sm" onClick={() => void onFlushCache()} disabled={flushing || !data.engines.openlitespeed.installed}>
              <Trash2 className="h-4 w-4" />
              {t('Bersihkan LSCache', 'Flush LSCache')}
            </Button>
          </div>
          {testResult && (
            <div className="mt-4">
              <Alert tone={testResult.ok ? 'success' : 'danger'} title={testResult.ok ? t('Uji konfigurasi berhasil', 'Configuration test passed') : t('Uji konfigurasi gagal', 'Configuration test failed')}>
                <pre className="mt-1 whitespace-pre-wrap text-xs">{testResult.output}</pre>
              </Alert>
            </div>
          )}
        </Section>

        <Section
          title={t('Pengaturan OpenLiteSpeed', 'OpenLiteSpeed settings')}
          description={t('Berlaku untuk seluruh vhost OpenLiteSpeed yang dihasilkan oleh Krevia Panel.', 'Applies to all OpenLiteSpeed vhosts generated by Krevia Panel.')}
        >
          <div className="grid gap-4 md:grid-cols-2">
            <FormField label={t('Aktifkan LSCache', 'Enable LSCache')}>
              <Switch
                checked={form.values.enable_lscache}
                onCheckedChange={(v) => form.setValue('enable_lscache', v)}
              />
            </FormField>
            <FormField label={t('TTL LSCache (detik)', 'LSCache TTL (seconds)')}>
              <Input
                type="number"
                value={form.values.lscache_ttl}
                onChange={(e) => form.setValue('lscache_ttl', Number(e.target.value))}
              />
            </FormField>
            <FormField label={t('Kompresi Gzip', 'Gzip compression')}>
              <Switch
                checked={form.values.enable_gzip}
                onCheckedChange={(v) => form.setValue('enable_gzip', v)}
              />
            </FormField>
            <FormField label={t('Level Gzip (1-9)', 'Gzip level (1-9)')}>
              <Input
                type="number"
                min={1}
                max={9}
                value={form.values.gzip_level}
                onChange={(e) => form.setValue('gzip_level', Number(e.target.value))}
              />
            </FormField>
            <FormField label={t('Kompresi Brotli', 'Brotli compression')}>
              <Switch
                checked={form.values.enable_brotli}
                onCheckedChange={(v) => form.setValue('enable_brotli', v)}
              />
            </FormField>
            <FormField label={t('Level Brotli (1-11)', 'Brotli level (1-11)')}>
              <Input
                type="number"
                min={1}
                max={11}
                value={form.values.brotli_level}
                onChange={(e) => form.setValue('brotli_level', Number(e.target.value))}
              />
            </FormField>
            <FormField label={t('HTTP/3 (QUIC)', 'HTTP/3 (QUIC)')}>
              <Switch
                checked={form.values.enable_http3}
                onCheckedChange={(v) => form.setValue('enable_http3', v)}
              />
            </FormField>
            <FormField label={t('Aktifkan WebAdmin (port 7080)', 'Enable WebAdmin (port 7080)')}>
              <Switch
                checked={form.values.webadmin_enabled}
                onCheckedChange={(v) => form.setValue('webadmin_enabled', v)}
              />
            </FormField>
            <FormField label={t('Maksimal Koneksi', 'Max Connections')}>
              <Input
                type="number"
                value={form.values.max_connections}
                onChange={(e) => form.setValue('max_connections', Number(e.target.value))}
              />
            </FormField>
            <FormField label={t('Keep-Alive Timeout (detik)', 'Keep-Alive Timeout (seconds)')}>
              <Input
                type="number"
                value={form.values.keep_alive_timeout}
                onChange={(e) => form.setValue('keep_alive_timeout', Number(e.target.value))}
              />
            </FormField>
            <FormField label={t('Default LSPHP', 'Default LSPHP')}>
              <Select
                value={form.values.default_lsphp}
                onChange={(e) => form.setValue('default_lsphp', e.target.value)}
              >
                {lsphpOptions.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </Select>
            </FormField>
          </div>

          <SaveBar
            dirty={form.dirty}
            saving={save.isPending}
            onReset={() => form.reset()}
            onSave={() =>
              void save.mutateAsync({
                ...form.values,
                lscache_ttl: Number(form.values.lscache_ttl),
                gzip_level: Number(form.values.gzip_level),
                brotli_level: Number(form.values.brotli_level),
                max_connections: Number(form.values.max_connections),
                keep_alive_timeout: Number(form.values.keep_alive_timeout),
              }).then((r) => form.reset({ ...r.ols_settings }))
            }
          />
        </Section>
      </SectionStack>

      <Dialog
        open={!!preview}
        onOpenChange={(open) => !open && setPreview(null)}
        title={t('Pratinjau Konfigurasi OpenLiteSpeed', 'OpenLiteSpeed Configuration Preview')}
        size="xl"
      >
        {preview && (
          <Tabs defaultValue="main">
            <TabsList>
              <TabsTrigger value="main">httpd_config.conf</TabsTrigger>
              <TabsTrigger value="panel">kp-panel</TabsTrigger>
              {preview.vhosts.slice(0, 6).map((v) => (
                <TabsTrigger key={v.domain} value={v.domain}>{v.domain}</TabsTrigger>
              ))}
            </TabsList>
            <TabsContent value="main">
              <CodeBlock code={preview.main} />
            </TabsContent>
            <TabsContent value="panel">
              <CodeBlock code={preview.panel.content} />
            </TabsContent>
            {preview.vhosts.slice(0, 6).map((v) => (
              <TabsContent key={v.domain} value={v.domain}>
                <CodeBlock code={v.content} />
              </TabsContent>
            ))}
          </Tabs>
        )}
      </Dialog>
    </div>
  );
}
