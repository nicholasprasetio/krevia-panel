import { Database, EyeOff, KeyRound, LogIn, Palette, Puzzle, ShieldAlert, Cpu, Wrench } from 'lucide-react';
import { Alert, Badge, Button, Card, CardContent, CardHeader, ErrorState, Skeleton, StatCard, Switch } from '@/components/ui';
import { formatMB } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApiMutation } from '@/lib/query';
import { useWpOverview, type WpCtx } from './types';

export function WpOverviewTab({ ctx, onTab }: { ctx: WpCtx; onTab: (tab: string) => void }) {
  const { data, isLoading, error, refetch } = useWpOverview(ctx.wp);
  const maint = useApiMutation<{ enabled: boolean }, { maintenance: boolean }>({
    method: 'PUT',
    url: `${ctx.wp}/maintenance`,
    invalidate: [`${ctx.wp}/overview`],
    success: (r) => (r.maintenance ? { id: 'Berhasil mengaktifkan mode pemeliharaan', en: 'Maintenance mode enabled' } : { id: 'Berhasil menonaktifkan mode pemeliharaan', en: 'Maintenance mode disabled' }),
  });

  if (isLoading) {
    return (
      <div className="grid gap-4">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-24 rounded-xl" />)}</div>
        <Skeleton className="h-40 rounded-xl" />
      </div>
    );
  }
  if (error || !data) return <ErrorState error={error} onRetry={() => refetch()} />;

  return (
    <div className="grid gap-6">
      {data.maintenance && (
        <Alert tone="info" icon={Wrench} title={t('Situs sedang dalam mode pemeliharaan', 'Site is in maintenance mode')}>
          {t('Pengunjung melihat halaman “sedang diperbarui”. Matikan jika pekerjaan sudah selesai.', 'Visitors see an “under maintenance” page. Turn it off when you are done.')}
        </Alert>
      )}
      {!data.search_visible && (
        <Alert tone="neutral" icon={EyeOff}>{t('Mesin pencari diminta tidak mengindeks situs ini (normal untuk staging).', 'Search engines are asked not to index this site (normal for staging).')}</Alert>
      )}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="WordPress" value={data.version} icon={ShieldAlert} tone={data.core_update ? 'warning' : 'success'} hint={data.core_update ? t(`Terbaru: ${data.core_update}`, `Latest: ${data.core_update}`) : t('Sudah versi terbaru', 'Up to date')} />
        <StatCard label="Plugin" value={`${data.plugins.active}/${data.plugins.total}`} icon={Puzzle} tone={data.plugins.updates ? 'warning' : 'neutral'} hint={data.plugins.updates ? t(`${data.plugins.updates} perlu diperbarui`, `${data.plugins.updates} need updating`) : t('aktif / total', 'active / total')} />
        <StatCard label={t('Tema', 'Themes')} value={data.themes.total} icon={Palette} tone={data.themes.updates ? 'warning' : 'neutral'} hint={data.themes.updates ? t(`${data.themes.updates} perlu diperbarui`, `${data.themes.updates} need updating`) : data.themes.active ? t(`Aktif: ${data.themes.active}`, `Active: ${data.themes.active}`) : undefined} />
        <StatCard label="PHP" value={data.php_version} icon={Cpu} hint={t(`Database ${formatMB(data.db_size_mb)}`, `Database ${formatMB(data.db_size_mb)}`)} />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title={t('Tindakan cepat', 'Quick actions')} description={t('Yang paling sering dipakai.', 'The things you do most often.')} icon={Wrench} />
          <CardContent className="grid gap-4">
            <Switch
              checked={data.maintenance}
              disabled={maint.isPending}
              onCheckedChange={(v) => maint.mutate({ enabled: v })}
              label={t('Mode pemeliharaan', 'Maintenance mode')}
              description={t('Tampilkan halaman “sedang diperbarui” ke pengunjung (admin tetap bisa masuk).', 'Show an “under maintenance” page to visitors (admins can still sign in).')}
            />
            <div className="flex flex-wrap gap-2">
              {data.plugins.updates > 0 && <Button size="sm" variant="outline" icon={Puzzle} onClick={() => onTab('plugins')}>{t(`Perbarui ${data.plugins.updates} plugin`, `Update ${data.plugins.updates} plugins`)}</Button>}
              {data.themes.updates > 0 && <Button size="sm" variant="outline" icon={Palette} onClick={() => onTab('themes')}>{t(`Perbarui ${data.themes.updates} tema`, `Update ${data.themes.updates} themes`)}</Button>}
              <Button size="sm" variant="outline" icon={Database} onClick={() => onTab('tools')}>{t('Ganti alamat situs', 'Change site address')}</Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader title={t('Pengguna administrator', 'Administrator users')} description={t('Masuk tanpa mengetik kata sandi.', 'Sign in without typing a password.')} icon={KeyRound} />
          <CardContent>
            {data.admins.length === 0 ? (
              <p className="text-sm text-fg-muted">{t('Tidak ada pengguna administrator.', 'No administrator users.')}</p>
            ) : (
              <ul className="divide-y divide-line">
                {data.admins.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-fg">{a.username} {a.username === ctx.install.admin_user && <Badge size="sm" tone="primary">{t('Pemilik', 'Owner')}</Badge>}</div>
                      <div className="truncate text-xs text-fg-muted">{a.email}</div>
                    </div>
                    <Button size="sm" variant="outline" icon={LogIn} onClick={() => ctx.login(a.username)}>{t('Masuk', 'Sign in')}</Button>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
