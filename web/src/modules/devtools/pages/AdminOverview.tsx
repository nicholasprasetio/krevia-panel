import { AlertTriangle, Boxes, CalendarClock, Code2, Database, FolderGit2, RefreshCw, TerminalSquare } from 'lucide-react';
import { Alert, Badge, Button, Card, CardContent, CardHeader, DataTable, ErrorState, PageHeader, StatCard, type Column } from '@/components/ui';
import { useState } from 'react';
import { toast } from 'sonner';
import { api, errorMessage } from '@/lib/api';
import { formatNumber } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { useApi } from '@/lib/query';
import { RUNTIME_LABEL, type Runtime } from '../api';

interface Overview {
  apps: { total: number; running: number; failed: number };
  repos: { total: number; auto_deploy: number };
  cron: { total: number; enabled: number };
  redis: { total: number; running: number };
  terminals: { active: number };
}
interface RuntimeRow { runtime: Runtime; version: string; full_version: string; binary: string; default: boolean; apps: number }
interface MissingRow { runtime: Runtime; version: string; apps: number }

export default function AdminOverview() {
  const ov = useApi<Overview>('/api/admin/devtools/overview', { refetchInterval: 15_000 });
  const rt = useApi<{ items: RuntimeRow[]; missing: MissingRow[] }>('/api/admin/devtools/runtimes');
  const [detecting, setDetecting] = useState(false);
  // ?refresh=1 makes the server look for installed runtimes again instead of using its cache.
  const detect = async () => {
    setDetecting(true);
    try {
      await api('/api/admin/devtools/runtimes', { query: { refresh: 1 } });
      await Promise.all([rt.refetch(), ov.refetch()]);
      toast.success(t('Berhasil mendeteksi ulang runtime', 'Runtimes detected again'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setDetecting(false);
    }
  };
  if (ov.error) return <ErrorState error={ov.error} onRetry={ov.refetch} />;
  const d = ov.data;
  const columns: Column<RuntimeRow>[] = [
    { key: 'runtime', header: t('Runtime', 'Runtime'), primary: true, render: (r) => <span className="font-medium">{RUNTIME_LABEL[r.runtime] ?? r.runtime} {r.version}</span> },
    { key: 'full_version', header: t('Versi lengkap', 'Full version'), mono: true },
    { key: 'binary', header: 'Binary', mono: true, hideBelowLg: true },
    { key: 'default', header: t('Bawaan', 'Default'), render: (r) => (r.default ? <Badge tone="primary" size="sm">{t('Bawaan', 'Default')}</Badge> : null) },
    { key: 'apps', header: t('Dipakai aplikasi', 'Used by apps'), align: 'right', render: (r) => formatNumber(r.apps) },
  ];
  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Code2}
        title={t('Alat Pengembang', 'Developer tools')}
        description={t('Ringkasan aplikasi, Git, cron, Redis dan terminal di seluruh akun yang Anda kelola.', 'Overview of apps, Git, cron, Redis and terminals across the accounts you manage.')}
        actions={<Button variant="outline" to={adminPath('devtools/apps')} icon={Boxes}>{t('Semua aplikasi', 'All apps')}</Button>}
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <StatCard loading={!d} label={t('Aplikasi', 'Applications')} value={d ? `${d.apps.running}/${d.apps.total}` : ''} hint={d ? t(`berjalan · ${d.apps.failed} gagal`, `running · ${d.apps.failed} failed`) : undefined} tone={d && d.apps.failed ? 'warning' : undefined} icon={Boxes} to={adminPath('devtools/apps')} />
        <StatCard loading={!d} label={t('Repositori Git', 'Git repositories')} value={d ? formatNumber(d.repos.total) : ''} hint={d ? t(`${d.repos.auto_deploy} deploy otomatis`, `${d.repos.auto_deploy} auto-deploy`) : undefined} icon={FolderGit2} />
        <StatCard loading={!d} label={t('Jadwal cron', 'Cron jobs')} value={d ? formatNumber(d.cron.total) : ''} hint={d ? t(`${d.cron.enabled} aktif`, `${d.cron.enabled} enabled`) : undefined} icon={CalendarClock} />
        <StatCard loading={!d} label="Redis" value={d ? `${d.redis.running}/${d.redis.total}` : ''} hint={t('berjalan', 'running')} icon={Database} />
        <StatCard loading={!d} label={t('Terminal aktif', 'Active terminals')} value={d ? formatNumber(d.terminals.active) : ''} icon={TerminalSquare} />
      </div>
      {rt.data?.missing?.length ? (
        <Alert tone="danger" icon={AlertTriangle} title={t('Ada versi runtime yang hilang dari server', 'Some runtime versions are missing from the server')}>
          {rt.data.missing.map((m) => t(`${RUNTIME_LABEL[m.runtime] ?? m.runtime} ${m.version} (dipakai ${m.apps} aplikasi)`, `${RUNTIME_LABEL[m.runtime] ?? m.runtime} ${m.version} (used by ${m.apps} apps)`)).join(', ')}.{' '}
          {t('Pasang kembali versinya atau minta pelanggan memilih versi lain.', 'Reinstall that version or ask customers to pick another one.')}
        </Alert>
      ) : null}
      <Card>
        <CardHeader
          title={t('Runtime terpasang', 'Installed runtimes')}
          description={t('Versi Node.js, Python dan Ruby yang bisa dipilih pelanggan.', 'Node.js, Python and Ruby versions customers can choose.')}
          actions={<Button size="sm" variant="outline" icon={RefreshCw} loading={detecting || rt.isFetching} onClick={() => void detect()}>{t('Deteksi ulang', 'Detect again')}</Button>}
        />
        <CardContent>
          <DataTable
            rows={rt.data?.items ?? []}
            loading={rt.isLoading}
            columns={columns}
            hidePagination
            rowKey={(r) => `${r.runtime}-${r.version}`}
            empty={{ icon: Boxes, title: t('Belum ada runtime terdeteksi', 'No runtimes detected'), description: t('Pasang Node.js atau Python di server, atau tambahkan lewat Pengaturan.', 'Install Node.js or Python on the server, or add one in Settings.') }}
          />
        </CardContent>
      </Card>
    </div>
  );
}
