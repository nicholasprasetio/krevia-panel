import { Bug, RefreshCw, Wrench } from 'lucide-react';
import { useState } from 'react';
import { Alert, Button, CodeBlock, ErrorState, FormField, PageLoader, Section, SectionStack, Select, Skeleton, Switch } from '@/components/ui';
import { formatBytes } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { useWpOverview, type WpCtx, type WpOverview } from './types';

export function WpSettingsTab({ ctx }: { ctx: WpCtx }) {
  const { data, isLoading, error, refetch } = useWpOverview(ctx.wp);
  if (isLoading) return <PageLoader />;
  if (error || !data) return <ErrorState error={error} onRetry={() => refetch()} />;
  return (
    <SectionStack>
      <Maintenance ctx={ctx} data={data} />
      <AutoUpdate ctx={ctx} data={data} />
      <Debug ctx={ctx} data={data} />
    </SectionStack>
  );
}

function Maintenance({ ctx, data }: { ctx: WpCtx; data: WpOverview }) {
  const m = useApiMutation<{ enabled: boolean }, { maintenance: boolean }>({
    method: 'PUT',
    url: `${ctx.wp}/maintenance`,
    invalidate: [`${ctx.wp}/overview`],
    success: (r) => (r.maintenance ? { id: 'Berhasil mengaktifkan mode pemeliharaan', en: 'Maintenance mode enabled' } : { id: 'Berhasil menonaktifkan mode pemeliharaan', en: 'Maintenance mode disabled' }),
  });
  return (
    <Section title={t('Mode pemeliharaan', 'Maintenance mode')} description={t('Tampilkan halaman “sedang diperbarui” saat Anda mengubah situs. Administrator tetap bisa masuk.', 'Show an “under maintenance” page while you work on the site. Administrators can still sign in.')}>
      <Switch checked={data.maintenance} disabled={m.isPending} onCheckedChange={(v) => m.mutate({ enabled: v })} label={data.maintenance ? t('Aktif — pengunjung melihat halaman pemeliharaan', 'On — visitors see the maintenance page') : t('Mati — situs tampil normal', 'Off — the site is shown normally')} />
    </Section>
  );
}

function AutoUpdate({ ctx, data }: { ctx: WpCtx; data: WpOverview }) {
  const m = useApiMutation<Partial<WpOverview['auto_update']>>({
    method: 'PUT',
    url: `${ctx.wp}/auto-update`,
    invalidate: [`${ctx.wp}/overview`, `${ctx.wp}/plugins`, `${ctx.wp}/themes`],
    success: { id: 'Berhasil menyimpan update otomatis', en: 'Auto-update saved' },
  });
  const a = data.auto_update;
  return (
    <Section title={t('Update otomatis', 'Automatic updates')} description={t('Biarkan WordPress memperbarui dirinya sendiri agar celah keamanan cepat tertutup.', 'Let WordPress update itself so security holes are closed quickly.')}>
      <div className="grid gap-4">
        <FormField label={t('Inti WordPress', 'WordPress core')} hint={t('“Hanya kecil” memasang rilis keamanan tanpa mengubah fitur.', '“Minor only” installs security releases without changing features.')}>
          <Select
            value={a.core}
            disabled={m.isPending}
            onChange={(e) => m.mutate({ core: e.target.value as WpOverview['auto_update']['core'] })}
            options={[
              { value: 'minor', label: t('Hanya pembaruan kecil (disarankan)', 'Minor updates only (recommended)') },
              { value: 'all', label: t('Semua pembaruan', 'All updates') },
              { value: 'off', label: t('Mati', 'Off') },
            ]}
          />
        </FormField>
        <Switch checked={a.plugins} disabled={m.isPending} onCheckedChange={(v) => m.mutate({ plugins: v })} label={t('Semua plugin', 'All plugins')} description={t('Sesekali update plugin bisa mengubah tampilan; cek situs Anda secara berkala.', 'Plugin updates can occasionally change how the site looks; check your site now and then.')} />
        <Switch checked={a.themes} disabled={m.isPending} onCheckedChange={(v) => m.mutate({ themes: v })} label={t('Semua tema', 'All themes')} />
      </div>
    </Section>
  );
}

function Debug({ ctx, data }: { ctx: WpCtx; data: WpOverview }) {
  const [lines, setLines] = useState('200');
  const [showLog, setShowLog] = useState(false);
  const m = useApiMutation<{ enabled: boolean; log: boolean; display: boolean }>({
    method: 'PUT',
    url: `${ctx.wp}/debug`,
    invalidate: [`${ctx.wp}/overview`, `${ctx.wp}/debug-log`],
    success: { id: 'Berhasil menyimpan mode debug', en: 'Debug settings saved' },
  });
  const d = data.debug;
  const log = useApi<{ exists: boolean; size: number; lines: string[] }>(showLog ? `${ctx.wp}/debug-log` : null, { params: { lines }, staleTime: 0 });
  return (
    <Section title={t('Mode debug', 'Debug mode')} description={t('Untuk mencari penyebab layar putih atau error. Matikan lagi setelah selesai.', 'For tracking down a white screen or errors. Turn it off when you are done.')}>
      <div className="grid gap-4">
        <Switch checked={d.enabled} disabled={m.isPending} onCheckedChange={(v) => m.mutate({ enabled: v, log: v ? true : d.log, display: false })} label="WP_DEBUG" description={t('Catat pesan error WordPress, plugin dan tema.', 'Record errors from WordPress, plugins and themes.')} />
        {d.enabled && (
          <>
            <Switch checked={d.log} disabled={m.isPending} onCheckedChange={(v) => m.mutate({ enabled: true, log: v, display: d.display })} label={t('Simpan ke file log', 'Save to a log file')} description="wp-content/debug.log" />
            <Switch checked={d.display} disabled={m.isPending} onCheckedChange={(v) => m.mutate({ enabled: true, log: d.log, display: v })} label={t('Tampilkan error di halaman', 'Show errors on the page')} description={t('Pengunjung ikut melihat error. Jangan dibiarkan menyala di situs publik.', 'Visitors see the errors too. Do not leave it on for a public site.')} />
            {d.display && <Alert tone="warning">{t('Error tampil ke semua pengunjung dan bisa membocorkan informasi server.', 'Errors are visible to every visitor and may leak server details.')}</Alert>}
          </>
        )}
        <div className="grid gap-3 border-t border-line pt-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-auto text-sm font-medium text-fg">{t('Log error', 'Error log')}</span>
            {showLog && (
              <Select className="w-36" aria-label={t('Jumlah baris', 'Lines')} value={lines} onChange={(e) => setLines(e.target.value)} options={['50', '200', '500', '1000'].map((n) => ({ value: n, label: t(`${n} baris`, `${n} lines`) }))} />
            )}
            <Button size="sm" variant="outline" icon={showLog ? RefreshCw : Bug} loading={log.isFetching} onClick={() => (showLog ? void log.refetch() : setShowLog(true))}>
              {showLog ? t('Segarkan', 'Refresh') : t('Lihat log', 'View log')}
            </Button>
          </div>
          {showLog && log.isLoading && <Skeleton className="h-32 rounded-lg" />}
          {showLog && log.error && <ErrorState error={log.error} onRetry={() => log.refetch()} />}
          {showLog && log.data && (log.data.exists && log.data.lines.length ? <CodeBlock code={log.data.lines.join('\n')} title={`debug.log · ${formatBytes(log.data.size)}`} maxHeight="320px" /> : <p className="flex items-center gap-2 text-sm text-fg-muted"><Wrench className="size-4" />{t('Log kosong atau belum ada. Itu kabar baik: belum ada error tercatat.', 'The log is empty or does not exist yet — good news: no errors recorded.')}</p>)}
        </div>
      </div>
    </Section>
  );
}
