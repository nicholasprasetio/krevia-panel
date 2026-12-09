import { ArrowUpCircle, ExternalLink, FlaskConical, Info, LogIn, Palette, Puzzle, Replace, Settings2, SlidersHorizontal, Trash2, TriangleAlert, Wrench, LayoutDashboard, Archive } from 'lucide-react';
import { useSearchParams, useNavigate, useParams } from 'react-router';
import { Alert, Badge, Button, Card, CardContent, CardHeader, ErrorState, KeyValueList, PageHeader, PageLoader, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui';
import { formatDateTime, formatRelative } from '@/lib/format';
import { t, tm } from '@/lib/i18n';
import { hostingPath, useAccountId } from '@/lib/modules';
import { useApi } from '@/lib/query';
import { appsBase, isBusy, languageName, locationOf, useFeature, type InstallDetail as Detail } from '../api';
import { AppIcon } from '../components/AppIcon';
import { InstallStatus } from '../components/InstallStatus';
import { useInstallActions } from '../components/useInstallActions';
import { StagingTab } from '../components/wp/StagingTab';
import { wpUrl, type WpCtx } from '../components/wp/types';
import { WpExtensionsTab } from '../components/wp/WpExtensionsTab';
import { WpOverviewTab } from '../components/wp/WpOverviewTab';
import { WpSettingsTab } from '../components/wp/WpSettingsTab';
import { WpToolsTab } from '../components/wp/WpToolsTab';

export default function InstallDetail() {
  const accountId = useAccountId();
  const { installId } = useParams();
  const navigate = useNavigate();
  const [sp, setSp] = useSearchParams();
  const wpAllowed = useFeature('wordpress_manager');
  const url = `${appsBase(accountId)}/installs/${installId}`;
  // no polling while deleting: the record vanishes at the end (404); the delete progress dialog leaves the page instead
  const q = useApi<Detail>(url, { refetchInterval: (query) => { const s = (query.state.data as Detail | undefined)?.status ?? ''; return isBusy({ status: s }) && s !== 'deleting' ? 3000 : false; } });
  const listPath = hostingPath(accountId, 'apps/installed');
  // only leave when this install itself was deleted (a staging copy deleted from the Staging tab keeps us here)
  const actions = useInstallActions(accountId, { onDeleted: (i) => { if (String(i.id) !== String(installId)) return false; navigate(listPath); return true; } });

  if (q.isLoading) return <PageLoader />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} backTo={listPath} />;
  const d = q.data;
  const manager = d.is_wordpress && wpAllowed && d.status === 'ready';
  const tab = sp.get('tab') ?? (manager ? 'manage' : 'info');
  const setTab = (v: string) => setSp({ tab: v }, { replace: true });

  const ctx: WpCtx = {
    accountId,
    install: d,
    wp: wpUrl(accountId, d.id),
    watchJob: (w) => actions.watchJob(w),
    login: (u) => void actions.adminLogin(d, u),
  };

  const busy = isBusy(d);
  return (
    <div className="grid grid-cols-1 gap-6">
      <PageHeader
        back={{ to: listPath, label: t('Semua aplikasi terpasang', 'All installed apps') }}
        title={d.title}
        description={`${d.app_name} ${d.version} · ${locationOf(d)}`}
        badge={<InstallStatus install={d} />}
        actions={
          d.status === 'ready' ? (
            <>
              <Button variant="outline" icon={ExternalLink} href={d.url}>{t('Buka situs', 'Open site')}</Button>
              {d.admin_url && (
                <Button icon={LogIn} onClick={() => actions.adminLogin(d)}>
                  {d.is_wordpress ? t('Masuk admin (1 klik)', 'Admin sign-in (1 click)') : t('Buka halaman admin', 'Open admin page')}
                </Button>
              )}
            </>
          ) : undefined
        }
      />

      {busy && (
        <Alert tone="info" title={t('Sedang diproses…', 'Working on it…')} action={d.job_id ? <Button size="sm" variant="outline" onClick={() => (d.status === 'deleting' ? actions.watchDelete(d, d.job_id!) : actions.watchJob({ id: d.job_id!, title: d.title, success: t('Selesai', 'Done') }))}>{t('Lihat progres', 'Show progress')}</Button> : undefined}>
          {d.status === 'deleting' ? t('Aplikasi ini sedang dihapus.', 'This application is being deleted.') : t('Halaman ini diperbarui otomatis saat selesai.', 'This page refreshes automatically when it finishes.')}
        </Alert>
      )}
      {d.status === 'failed' && (
        <Alert tone="danger" icon={TriangleAlert} title={t('Pemasangan gagal', 'Installation failed')} action={<Button size="sm" variant="danger-outline" onClick={() => actions.askDelete(d)}>{t('Hapus catatan', 'Remove record')}</Button>}>
          {d.error ? tm(d.error) : t('Terjadi kesalahan. Semua perubahan sudah dibatalkan.', 'Something went wrong. All changes were rolled back.')}
        </Alert>
      )}
      {d.status === 'ready' && d.error && (
        <Alert tone="warning" icon={TriangleAlert} title={t('Pembaruan terakhir gagal dan sudah dibatalkan', 'The last update failed and was rolled back')}>
          {tm(d.error)} {t('Situs Anda tetap di versi lama dan berjalan normal.', 'Your site stays on the old version and works normally.')}
        </Alert>
      )}
      {d.status === 'ready' && d.update_available && d.can_upgrade && (
        <Alert tone="warning" icon={ArrowUpCircle} title={t(`Versi ${d.latest_version} tersedia`, `Version ${d.latest_version} is available`)} action={<Button size="sm" onClick={() => actions.askUpgrade(d)}>{t('Perbarui', 'Update')}</Button>}>
          {t(`Anda memakai ${d.version}. Cadangan dibuat otomatis sebelum memperbarui.`, `You are on ${d.version}. A backup is taken automatically before updating.`)}
        </Alert>
      )}
      {d.is_wordpress && d.status === 'ready' && !wpAllowed && (
        <Alert tone="neutral" icon={Settings2}>{t('Paket hosting Anda tidak menyertakan WordPress Manager (plugin, tema, staging). Hubungi penyedia hosting untuk meningkatkan paket.', 'Your hosting plan does not include the WordPress Manager (plugins, themes, staging). Contact your provider to upgrade.')}</Alert>
      )}

      <Tabs value={tab} onValueChange={setTab} className="min-w-0">
        <TabsList>
          {manager && <TabsTrigger value="manage" icon={LayoutDashboard}>{t('Ringkasan', 'Overview')}</TabsTrigger>}
          {manager && <TabsTrigger value="plugins" icon={Puzzle}>Plugin</TabsTrigger>}
          {manager && <TabsTrigger value="themes" icon={Palette}>{t('Tema', 'Themes')}</TabsTrigger>}
          {manager && <TabsTrigger value="settings" icon={SlidersHorizontal}>{t('Pengaturan', 'Settings')}</TabsTrigger>}
          {manager && <TabsTrigger value="tools" icon={Replace}>{t('Alat', 'Tools')}</TabsTrigger>}
          {manager && !d.is_staging && <TabsTrigger value="staging" icon={FlaskConical} count={d.staging.length || undefined}>Staging</TabsTrigger>}
          <TabsTrigger value="info" icon={Info}>{t('Detail', 'Details')}</TabsTrigger>
        </TabsList>
        {manager && (
          <>
            <TabsContent value="manage"><WpOverviewTab ctx={ctx} onTab={setTab} /></TabsContent>
            <TabsContent value="plugins"><WpExtensionsTab ctx={ctx} kind="plugins" /></TabsContent>
            <TabsContent value="themes"><WpExtensionsTab ctx={ctx} kind="themes" /></TabsContent>
            <TabsContent value="settings"><WpSettingsTab ctx={ctx} /></TabsContent>
            <TabsContent value="tools"><WpToolsTab ctx={ctx} /></TabsContent>
            <TabsContent value="staging"><StagingTab ctx={ctx} detail={d} onDelete={(i) => actions.askDelete(i)} /></TabsContent>
          </>
        )}
        <TabsContent value="info"><InfoTab d={d} onUpgrade={() => actions.askUpgrade(d)} onDelete={() => actions.askDelete(d)} /></TabsContent>
      </Tabs>
      {actions.dialogs}
    </div>
  );
}

function InfoTab({ d, onUpgrade, onDelete }: { d: Detail; onUpgrade: () => void; onDelete: () => void }) {
  return (
    <div className="grid gap-6">
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title={t('Informasi aplikasi', 'Application details')} icon={Info} />
          <CardContent>
            <KeyValueList
              dense
              items={[
                { label: t('Aplikasi', 'Application'), value: <span className="inline-flex items-center gap-2"><AppIcon app={d.app} category={d.category} size="sm" />{d.app_name}</span> },
                { label: t('Alamat', 'Address'), value: d.url, mono: true, copy: d.url },
                { label: t('Folder', 'Folder'), value: d.directory, mono: true, copy: d.directory },
                { label: t('Versi', 'Version'), value: <span className="inline-flex items-center gap-2">{d.version}{d.update_available && <Badge tone="warning" size="sm">{t(`Baru: ${d.latest_version}`, `New: ${d.latest_version}`)}</Badge>}</span> },
                { label: t('Bahasa', 'Language'), value: languageName(d.language) },
                { label: t('Admin', 'Admin'), value: d.admin_user ? `${d.admin_user} (${d.admin_email})` : null, hidden: !d.admin_user },
                { label: t('Dipasang', 'Installed'), value: formatDateTime(d.created_at) },
                { label: t('Pembaruan terakhir', 'Last update'), value: d.last_upgraded_at ? formatRelative(d.last_upgraded_at) : null },
                { label: t('Update otomatis', 'Auto-update'), value: d.auto_update ? t('Aktif', 'On') : t('Mati', 'Off'), hidden: !d.is_wordpress },
              ]}
            />
          </CardContent>
        </Card>
        <div className="grid content-start gap-6">
          {d.db && (
            <Card>
              <CardHeader title="Database" icon={Wrench} />
              <CardContent>
                <KeyValueList
                  dense
                  items={[
                    { label: t('Jenis', 'Engine'), value: d.db.engine === 'postgresql' ? 'PostgreSQL' : 'MySQL / MariaDB' },
                    { label: t('Nama', 'Name'), value: d.db.name, mono: true, copy: d.db.name },
                    { label: t('Pengguna', 'User'), value: d.db.user, mono: true, copy: d.db.user },
                    { label: t('Prefix tabel', 'Table prefix'), value: d.db.prefix, mono: true, hidden: !d.db.prefix },
                  ]}
                />
                <p className="mt-3 text-xs text-fg-subtle">{t('Kata sandi database disimpan hanya di file konfigurasi aplikasi.', 'The database password is stored only in the application’s configuration file.')}</p>
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader title={t('Cadangan otomatis', 'Automatic backups')} description={t('Dibuat sebelum setiap pembaruan; 2 terbaru disimpan.', 'Made before every update; the newest 2 are kept.')} icon={Archive} />
            <CardContent>
              {d.backups.length === 0 ? (
                <p className="text-sm text-fg-muted">{t('Belum ada cadangan. Satu dibuat otomatis saat Anda memperbarui.', 'No backups yet. One is created automatically when you update.')}</p>
              ) : (
                <ul className="divide-y divide-line">
                  {d.backups.map((b) => (
                    <li key={b.id} className="flex flex-wrap items-center gap-2 py-2 text-sm first:pt-0 last:pb-0">
                      <span className="font-medium text-fg">v{b.version}</span>
                      <span className="text-fg-muted">{formatDateTime(b.created_at)}</span>
                      <Badge size="sm" className="ml-auto">{b.has_db ? t('File + database', 'Files + database') : t('File saja', 'Files only')}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      {d.notes.length > 0 && (
        <Alert tone="info">
          {d.notes.map((n, i) => (
            <p key={i}>{tm(n)}</p>
          ))}
        </Alert>
      )}

      {d.status === 'ready' && !d.can_upgrade && (
        <Alert tone="neutral" icon={Info}>{t(`${d.app_name} diperbarui lewat dashboard adminnya sendiri.`, `${d.app_name} is updated from its own admin dashboard.`)}</Alert>
      )}
      {d.status === 'ready' && d.can_upgrade && !d.update_available && (
        <Alert tone="success" icon={ArrowUpCircle} action={<Button size="sm" variant="outline" onClick={onUpgrade}>{t('Perbarui paksa', 'Re-run update')}</Button>}>{t('Aplikasi sudah memakai versi terbaru.', 'The application is on the latest version.')}</Alert>
      )}

      <Card className="border-danger/40">
        <CardHeader title={t('Zona berbahaya', 'Danger zone')} icon={Trash2} />
        <CardContent className="flex flex-wrap items-center justify-between gap-3">
          <p className="max-w-xl text-sm text-fg-muted">{t('Menghapus aplikasi ini juga bisa menghapus file dan databasenya. Tindakan ini tidak bisa dibatalkan.', 'Deleting this application can also remove its files and database. This cannot be undone.')}</p>
          <Button variant="danger-outline" icon={Trash2} disabled={isBusy(d)} onClick={onDelete}>{t('Hapus aplikasi', 'Delete application')}</Button>
        </CardContent>
      </Card>
    </div>
  );
}
