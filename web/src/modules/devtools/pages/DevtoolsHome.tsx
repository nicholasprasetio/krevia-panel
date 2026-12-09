import { CalendarClock, Code2, Database, FolderGit2, Lock, Package, TerminalSquare, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Badge, Card, CardContent, ErrorState, PageHeader, Skeleton, UsageMeter } from '@/components/ui';
import { isStaff, isSuperAdmin, useCan, useMe } from '@/lib/auth';
import { t } from '@/lib/i18n';
import { hostingPath, useAccount, useAccountId } from '@/lib/modules';
import { useApi } from '@/lib/query';

interface Summary {
  apps: { used: number; limit: number; running: number };
  git: { repos: number; keys: number };
  cron: { used: number; limit: number };
  redis: { enabled: boolean };
  terminal: { shell_access: boolean };
}

export default function DevtoolsHome() {
  const accountId = useAccountId();
  const { account } = useAccount();
  const { data, isLoading, error, refetch } = useApi<Summary>(`/api/accounts/${accountId}/devtools`);
  const me = useMe();
  const mayTerm = useCan('devtools.terminal');
  const termBlocked = isStaff(me) && !isSuperAdmin(me) && !mayTerm;
  const has = (f: string) => !account?.features || account.features.includes(f);

  if (error) return <ErrorState error={error} onRetry={refetch} />;

  const tiles: Array<{ key: string; feature: string; icon: LucideIcon; title: string; text: string; to: string; body: ReactNode }> = [
    {
      key: 'apps', feature: 'nodeapps', icon: Package, title: t('Aplikasi Node.js & Python', 'Node.js & Python apps'), to: 'nodeapps',
      text: t('Jalankan aplikasi buatan Anda di domain sendiri.', 'Run your own apps on your domain.'),
      body: data && <div className="grid gap-2"><UsageMeter compact label={t('Aplikasi', 'Applications')} value={data.apps.used} limit={data.apps.limit} unit="count" /><p className="text-xs text-fg-muted">{t(`${data.apps.running} sedang berjalan`, `${data.apps.running} running`)}</p></div>,
    },
    {
      key: 'git', feature: 'git', icon: FolderGit2, title: 'Git', to: 'git',
      text: t('Salin repositori, tarik pembaruan, dan deploy ke situs.', 'Clone repositories, pull updates and deploy to your site.'),
      body: data && <p className="text-sm text-fg-muted">{t(`${data.git.repos} repositori · ${data.git.keys} kunci SSH`, `${data.git.repos} repositories · ${data.git.keys} SSH keys`)}</p>,
    },
    {
      key: 'cron', feature: 'cron', icon: CalendarClock, title: 'Cron Jobs', to: 'cron',
      text: t('Jadwalkan tugas otomatis seperti backup dan pembersihan.', 'Schedule automatic tasks such as backups and cleanup.'),
      body: data && <UsageMeter compact label={t('Jadwal', 'Schedules')} value={data.cron.used} limit={data.cron.limit} unit="count" />,
    },
    {
      key: 'terminal', feature: 'terminal', icon: TerminalSquare, title: 'Terminal', to: 'terminal',
      text: t('Baris perintah di browser, tanpa aplikasi SSH.', 'A command line in your browser, no SSH app needed.'),
      body: data && (termBlocked ? <Badge tone="warning" icon={Lock} size="sm">{t('Butuh izin dari super admin', 'Needs super admin permission')}</Badge> : data.terminal.shell_access ? <Badge tone="success" dot size="sm">{t('Akses shell aktif', 'Shell access on')}</Badge> : <Badge tone="warning" icon={Lock} size="sm">{t('Tidak termasuk paket', 'Not in your package')}</Badge>),
    },
    {
      key: 'redis', feature: 'redis', icon: Database, title: 'Redis', to: 'redis',
      text: t('Cache super cepat khusus akun Anda.', 'A very fast cache just for your account.'),
      body: data && <Badge tone={data.redis.enabled ? 'success' : 'neutral'} dot size="sm">{data.redis.enabled ? t('Aktif', 'On') : t('Belum diaktifkan', 'Not turned on')}</Badge>,
    },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader icon={Code2} title={t('Alat Pengembang', 'Developer tools')} description={t('Semua yang Anda butuhkan untuk menjalankan kode di hosting: aplikasi, Git, jadwal otomatis, terminal, dan Redis.', 'Everything you need to run code on your hosting: apps, Git, scheduled tasks, terminal and Redis.')} />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {tiles.filter((x) => has(x.feature)).map((x) => (
          <Link key={x.key} to={hostingPath(accountId, x.to)} className="rounded-xl focus-visible:outline-2 focus-visible:outline-primary">
            <Card interactive className="h-full">
              <CardContent className="grid gap-3">
                <div className="flex items-center gap-3">
                  <span className="grid size-10 place-items-center rounded-lg bg-primary-soft text-primary-text"><x.icon className="size-5" aria-hidden /></span>
                  <h2 className="text-base font-semibold">{x.title}</h2>
                </div>
                <p className="text-sm text-fg-muted">{x.text}</p>
                {isLoading ? <Skeleton className="h-5 w-32" /> : x.body}
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>
    </div>
  );
}
