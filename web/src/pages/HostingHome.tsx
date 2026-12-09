import {
  Boxes,
  CalendarClock,
  Clock,
  Database,
  ExternalLink,
  FileStack,
  FolderOpen,
  Globe,
  HardDrive,
  Layers,
  LockKeyhole,
  Mail,
  Megaphone,
  Network,
  Search,
  Server,
  Sparkles,
  Upload,
  X,
  type LucideIcon,
} from 'lucide-react';
import { lazy, Suspense, useEffect, useState, type ComponentType } from 'react';
import { Link } from 'react-router';
import { FeatureGrid } from '@/components/shell/FeatureGrid';
import { Badge, Button, Card, CardHeader, EmptyState, IconButton, Input, KeyValueList, Skeleton, StatusBadge, UsageMeter } from '@/components/ui';
import { getBranding, useMe, useServerModule } from '@/lib/auth';
import { formatDate, formatRelative } from '@/lib/format';
import { t, tm } from '@/lib/i18n';
import { hostingPath, useAccount, useAreaPages, type RegisteredPage } from '@/lib/modules';
import { useApi, useApiMutation } from '@/lib/query';

const QUICK: { label: { id: string; en: string }; icon: LucideIcon; paths: string[]; tone: string }[] = [
  { label: { id: 'File Manager', en: 'File Manager' }, icon: FolderOpen, paths: ['files', 'files/manager', 'file-manager'], tone: 'bg-[#e8f0ff] text-[#1d54d4] dark:bg-[#2f6bff]/15 dark:text-[#8db0ff]' },
  { label: { id: 'Email', en: 'Email' }, icon: Mail, paths: ['email', 'email/accounts'], tone: 'bg-[#e6f7f4] text-[#0f766e] dark:bg-teal-400/15 dark:text-teal-300' },
  { label: { id: 'Database', en: 'Databases' }, icon: Database, paths: ['databases', 'databases/mysql', 'mysql'], tone: 'bg-[#fff3e3] text-[#983708] dark:bg-amber-400/15 dark:text-amber-300' },
  { label: { id: 'Pasang WordPress', en: 'Install WordPress' }, icon: Sparkles, paths: ['apps/wordpress', 'wordpress', 'apps'], tone: 'bg-[#f3e8ff] text-[#7e22ce] dark:bg-purple-400/15 dark:text-purple-300' },
  { label: { id: 'SSL/TLS', en: 'SSL/TLS' }, icon: LockKeyhole, paths: ['ssl', 'ssl/status'], tone: 'bg-[#e6f5ec] text-[#11623b] dark:bg-green-400/15 dark:text-green-300' },
];

interface Announcement {
  id: number;
  title: string;
  body?: string;
  pinned?: boolean;
  published_at?: string;
  starts_at?: string | null;
  created_at?: string;
}

// The support module's safe markdown renderer (React text nodes only, http/mailto links), loaded lazily and only
// when that module exists, so the hosting home never hard-depends on a feature module.
const supportMarkdown = import.meta.glob<{ Markdown: ComponentType<{ source: string; className?: string }> }>('../modules/support/components/Markdown.tsx');
const loadMarkdown = Object.values(supportMarkdown)[0];
const LazyMarkdown = loadMarkdown ? lazy(() => loadMarkdown().then((m) => ({ default: m.Markdown }))) : null;

/** Announcement body as markdown (plain text with line breaks while loading / without the support module). */
function AnnouncementBody({ source }: { source: string }) {
  const plain = <p className="whitespace-pre-line [overflow-wrap:anywhere]">{source}</p>;
  if (!LazyMarkdown) return plain;
  return (
    <Suspense fallback={plain}>
      <LazyMarkdown source={source} className="gap-1.5 text-[13px] leading-normal text-fg-muted" />
    </Suspense>
  );
}

/** The hosting home (cPanel "Tools" page, but friendlier). */
export default function HostingHome() {
  const me = useMe();
  const { account, isLoading } = useAccount();
  const { pages, groups } = useAreaPages('hosting', account);
  const [query, setQuery] = useState('');
  const hasSupport = useServerModule('support');
  const announcements = useApi<{ items: Announcement[] }>(hasSupport ? '/api/announcements' : null, { params: { limit: 3 }, retry: false, staleTime: 5 * 60_000 });
  // POST /api/announcements/:id/dismiss (docs/api/support.md) — personal UI state; pinned ones stay visible
  const dismiss = useApiMutation<number>({ url: (aid) => `/api/announcements/${aid}/dismiss`, method: 'POST', body: () => ({}), invalidate: ['/api/announcements'] });

  const docTitle = account ? account.primary_domain || account.username : '';
  useEffect(() => {
    if (docTitle) document.title = `${docTitle} · ${getBranding()?.panel_name ?? 'Krevia Panel'}`;
  }, [docTitle]);

  if (!account) return null;
  const id = account.id;
  const find = (paths: string[]): RegisteredPage | undefined => paths.map((p) => pages.find((x) => x.path === p)).find(Boolean);
  const quick = QUICK.map((q) => ({ ...q, page: find(q.paths) })).filter((q) => q.page);
  const L = account.limits ?? {};
  const U = account.usage ?? {};
  const link = (paths: string[]) => {
    const p = find(paths);
    return p ? hostingPath(id, p.path) : undefined;
  };
  const name = me.user.name?.split(' ')[0] || me.user.username;
  const hasUsage = !!account.usage;

  return (
    <div className="grid gap-6">
      {/* header */}
      <section className="relative overflow-hidden rounded-2xl border border-line bg-surface p-5 shadow-xs sm:p-7">
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(600px_220px_at_100%_0%,var(--kp-primary-soft),transparent_70%)]" />
        <div className="relative flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm text-fg-muted">{t(`Halo, ${name} 👋`, `Hi, ${name} 👋`)}</p>
            <div className="mt-1 flex flex-wrap items-center gap-2.5">
              <h1 className="truncate text-2xl font-bold tracking-tight text-fg sm:text-[28px]">{account.primary_domain || account.username}</h1>
              <StatusBadge status={account.status} size="md" />
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-fg-muted">
              <span className="inline-flex items-center gap-1.5">
                <Server className="size-3.5" aria-hidden /> <span className="font-mono">{account.username}</span>
              </span>
              {account.package?.name && (
                <span className="inline-flex items-center gap-1.5">
                  <Layers className="size-3.5" aria-hidden /> {t('Paket', 'Package')} {account.package.name}
                </span>
              )}
              {account.primary_domain && (
                <a href={`http://${account.primary_domain}`} target="_blank" rel="noreferrer" className="kp-focus inline-flex items-center gap-1.5 rounded font-medium text-primary-text hover:underline">
                  {t('Buka website', 'Visit website')} <ExternalLink className="size-3.5" aria-hidden />
                </a>
              )}
            </div>
          </div>
        </div>
        {quick.length > 0 && (
          <div className="relative mt-6 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
            {quick.map((q) => (
              <Link
                key={q.label.en}
                to={hostingPath(id, q.page!.path)}
                className="kp-focus group flex items-center gap-3 rounded-xl border border-line bg-surface px-3.5 py-3 shadow-xs transition-all hover:-translate-y-0.5 hover:border-primary/30 hover:shadow-md"
              >
                <span className={`grid size-9 shrink-0 place-items-center rounded-lg ${q.tone}`}>
                  <q.icon className="size-[18px]" aria-hidden />
                </span>
                <span className="truncate text-sm font-semibold text-fg">{tm(q.label)}</span>
              </Link>
            ))}
          </div>
        )}
      </section>

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
        {/* features */}
        <div className="grid gap-5">
          {pages.length > 0 && (
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-fg-subtle" aria-hidden />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('Cari fitur… (mis. email, backup, PHP)', 'Find a feature… (e.g. email, backup, PHP)')}
                aria-label={t('Cari fitur', 'Find a feature')}
                className="h-12 rounded-xl pl-12 text-[15px] shadow-sm"
              />
            </div>
          )}
          {pages.length ? (
            <FeatureGrid groups={groups} params={{ accountId: id }} query={query} />
          ) : (
            <EmptyState
              icon={Boxes}
              title={{ id: 'Fitur sedang disiapkan', en: 'Features are on their way' }}
              description={{
                id: 'Belum ada fitur yang aktif untuk akun ini. Setelah modul (email, file, database, dan lainnya) dipasang, semuanya akan muncul di sini.',
                en: 'No features are active for this account yet. Once modules (email, files, databases and more) are installed, they will appear here.',
              }}
              className="rounded-xl border border-dashed border-line bg-surface py-16"
            />
          )}
        </div>

        {/* right column */}
        {/* one minmax(0,1fr) column: a long announcement title (nowrap/truncate) must not widen the 340px rail */}
        <aside className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5">
          <Card>
            <CardHeader title={t('Statistik', 'Statistics')} description={t('Pemakaian sumber daya akun ini', 'Resource usage of this account')} />
            <div className="grid gap-4 px-5 pt-4 pb-5 sm:px-6">
              {isLoading && !hasUsage ? (
                Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-9" />)
              ) : hasUsage ? (
                <>
                  <UsageMeter label={t('Ruang disk', 'Disk space')} icon={HardDrive} value={U.disk_mb} limit={L.disk_mb} unit="mb" to={link(['files', 'files/disk-usage'])} />
                  <UsageMeter label={t('Bandwidth bulan ini', 'Bandwidth this month')} icon={Upload} value={U.bandwidth_mb} limit={L.bandwidth_mb} unit="mb" />
                  <UsageMeter label="Inode" icon={FileStack} value={U.inodes} limit={L.inodes} compact />
                  <UsageMeter label={t('Domain tambahan', 'Addon domains')} icon={Globe} value={U.domains} limit={L.max_domains} compact to={link(['domains'])} />
                  <UsageMeter label={t('Subdomain', 'Subdomains')} icon={Network} value={U.subdomains} limit={L.max_subdomains} compact />
                  <UsageMeter label={t('Akun email', 'Email accounts')} icon={Mail} value={U.email_accounts} limit={L.max_email_accounts} compact to={link(['email'])} />
                  <UsageMeter label={t('Database', 'Databases')} icon={Database} value={U.databases} limit={L.max_databases} compact to={link(['databases'])} />
                  <UsageMeter label={t('Akun FTP', 'FTP accounts')} icon={FolderOpen} value={U.ftp_accounts} limit={L.max_ftp_accounts} compact />
                  <UsageMeter label={t('Cron job', 'Cron jobs')} icon={Clock} value={U.cron_jobs} limit={L.max_cron_jobs} compact />
                  <UsageMeter label={t('Aplikasi', 'Applications')} icon={Boxes} value={U.apps} limit={L.max_apps} compact />
                </>
              ) : (
                <p className="text-sm text-fg-muted">{t('Data pemakaian belum tersedia.', 'Usage data is not available yet.')}</p>
              )}
            </div>
          </Card>

          <Card>
            <CardHeader title={t('Info akun', 'Account info')} />
            <div className="px-5 pt-3 pb-5 sm:px-6">
              <KeyValueList
                dense
                items={[
                  { label: t('Alamat IP', 'IP address'), value: account.ip_address ?? '—', copy: account.ip_address, mono: true, hidden: !account.ip_address },
                  { label: t('Direktori home', 'Home directory'), value: account.home_dir ?? '—', copy: account.home_dir, mono: true, hidden: !account.home_dir },
                  { label: t('Versi PHP', 'PHP version'), value: account.php_version ? `PHP ${account.php_version}` : '—', hidden: !account.php_version },
                  { label: t('Paket', 'Package'), value: account.package?.name ?? '—', hidden: !account.package },
                  {
                    label: 'Nameserver',
                    value: (
                      <span className="grid font-mono text-[13px]">
                        <span>{account.server?.ns1}</span>
                        <span>{account.server?.ns2}</span>
                      </span>
                    ),
                    hidden: !account.server?.ns1,
                  },
                  { label: t('Akses shell', 'Shell access'), value: account.shell_access ? <Badge tone="success">{t('Aktif', 'Enabled')}</Badge> : <Badge>{t('Nonaktif', 'Disabled')}</Badge>, hidden: account.shell_access === undefined },
                  { label: t('Dibuat', 'Created'), value: account.created_at ? formatDate(account.created_at) : '—', hidden: !account.created_at },
                  { label: t('Jatuh tempo', 'Next due date'), value: account.next_due_date ? formatDate(account.next_due_date) : '—', hidden: !account.next_due_date },
                  { label: t('Pengguna', 'User'), value: account.username, mono: true, hidden: !account.partial },
                ]}
              />
            </div>
          </Card>

          {announcements.data && announcements.data.items.length > 0 && (
            <Card>
              <CardHeader
                title={t('Pengumuman', 'Announcements')}
                icon={Megaphone}
                actions={
                  <Button variant="ghost" size="sm" to={hostingPath(id, 'support/announcements')}>
                    {t('Lihat semua', 'View all')}
                  </Button>
                }
              />
              <ul className="grid grid-cols-[minmax(0,1fr)] gap-3 px-5 pt-4 pb-5 sm:px-6">
                {announcements.data.items.slice(0, 3).map((a) => (
                  <li key={a.id} className="relative rounded-lg border border-line bg-surface-2 p-3">
                    <div className="flex items-center gap-2 pr-7 text-sm font-semibold text-fg">
                      {a.pinned && <Badge tone="primary">{t('Penting', 'Pinned')}</Badge>}
                      <Link to={hostingPath(id, 'support/announcements')} className="kp-focus min-w-0 truncate rounded hover:text-primary-text hover:underline">
                        {a.title}
                      </Link>
                    </div>
                    {!a.pinned && (
                      <IconButton
                        icon={X}
                        size="xs"
                        variant="ghost"
                        label={t(`Sembunyikan pengumuman "${a.title}"`, `Dismiss announcement "${a.title}"`)}
                        className="absolute top-2 right-2"
                        loading={dismiss.isPending && dismiss.variables === a.id}
                        onClick={() => dismiss.mutate(a.id)}
                      />
                    )}
                    {a.body && (
                      <div className="mt-1 line-clamp-3 text-[13px] text-fg-muted">
                        <AnnouncementBody source={a.body} />
                      </div>
                    )}
                    <p className="mt-1.5 inline-flex items-center gap-1 text-xs text-fg-subtle">
                      <CalendarClock className="size-3" aria-hidden /> {formatRelative(a.published_at ?? a.starts_at ?? a.created_at)}
                    </p>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </aside>
      </div>
    </div>
  );
}
