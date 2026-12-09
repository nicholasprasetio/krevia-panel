import { Activity, AlertTriangle, ArrowRight, CircleCheck, Cpu, Database, DatabaseBackup, Globe, HardDrive, LayoutDashboard, Layers, ListChecks, Lock, Mail, MemoryStick, Package, Plus, RefreshCw, Server, ServerCog, ShieldCheck, UserRound, Users } from 'lucide-react';
import { Link } from 'react-router';
import { Alert, AreaChart, Avatar, Badge, Button, Card, CardContent, CardHeader, DonutChart, EmptyState, ErrorState, KeyValueList, PageHeader, Skeleton, StatCard, StatusBadge, UsageMeter } from '@/components/ui';
import { useMe } from '@/lib/auth';
import { formatDate, formatDuration, formatMB, formatNumber, formatRelative } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { useApi } from '@/lib/query';
import { actionGroupLabel, API, canOpen, canOpenUrl, type Dashboard as DashboardData, type DashboardAlert } from '../api';

const toneOf = { danger: 'danger', warning: 'warning', info: 'info' } as const;

function AlertRow({ a }: { a: DashboardAlert }) {
  const items = (a.items ?? []).slice(0, 4);
  return (
    <Alert
      tone={toneOf[a.level]}
      title={a.title}
      action={a.link && canOpenUrl(a.link) ? <Button size="xs" variant="outline" to={a.link} iconRight={ArrowRight}>{t('Lihat', 'View')}</Button> : undefined}
    >
      <p>{a.detail}</p>
      {items.length > 0 && (
        <ul className="mt-1.5 grid gap-0.5 text-xs">
          {items.map((i) => (
            <li key={i.id} className="truncate"><span className="font-medium">{i.label}</span>{i.extra ? <span className="text-fg-muted"> · {i.extra}</span> : null}</li>
          ))}
          {(a.items?.length ?? 0) > items.length && <li className="text-fg-muted">{t(`dan ${a.items!.length - items.length} lainnya`, `and ${a.items!.length - items.length} more`)}</li>}
        </ul>
      )}
    </Alert>
  );
}

const QUICK = [
  { path: 'accounts/new', icon: Plus, id: 'Buat akun hosting', en: 'Create hosting account', sub: ['Pelanggan baru', 'New customer'] },
  { path: 'accounts', icon: Layers, id: 'Akun hosting', en: 'Hosting accounts', sub: ['Kelola semua akun', 'Manage all accounts'] },
  { path: 'packages', icon: Package, id: 'Paket', en: 'Packages', sub: ['Kuota dan fitur', 'Quotas and features'] },
  { path: 'customers', icon: Users, id: 'Pelanggan', en: 'Customers', sub: ['Daftar pelanggan', 'Customer list'] },
  { path: 'domains', icon: Globe, id: 'Domain', en: 'Domains', sub: ['Semua domain di server', 'Every domain on the server'] },
  { path: 'ssl', icon: ShieldCheck, id: 'SSL', en: 'SSL', sub: ['Sertifikat dan HTTPS', 'Certificates and HTTPS'] },
  { path: 'backups', icon: DatabaseBackup, id: 'Backup', en: 'Backups', sub: ['Cadangan dan pemulihan', 'Backup and restore'] },
  { path: 'server/services', icon: ServerCog, id: 'Layanan server', en: 'Server services', sub: ['Nginx, MariaDB, Postfix…', 'Nginx, MariaDB, Postfix…'] },
  { path: 'mail/queue', icon: Mail, id: 'Antrean email', en: 'Mail queue', sub: ['Pantau pengiriman', 'Watch deliveries'] },
  { path: 'health', icon: Activity, id: 'Cek kesehatan', en: 'Health check', sub: ['Periksa panel', 'Check the panel'] },
] as const;

function JobStat({ label, n, danger }: { label: string; n: number; danger?: boolean }) {
  return (
    <div>
      <div className={`text-xl font-semibold tabular-nums ${danger && n > 0 ? 'text-danger' : ''}`}>{formatNumber(n)}</div>
      <div className="text-xs text-fg-muted">{label}</div>
    </div>
  );
}

const iconLabel = (Icon: typeof Mail, text: string) => (
  <span className="inline-flex items-center gap-2"><Icon className="size-4 text-fg-subtle" aria-hidden />{text}</span>
);
const dash = (n: number | null | undefined) => (n == null ? null : formatNumber(n));

export default function Dashboard() {
  const me = useMe();
  const q = useApi<DashboardData>(`${API}/dashboard`, { refetchInterval: 30_000 });
  const d = q.data;
  const name = me.user.name || me.user.username;
  const hour = new Date().getHours();
  const greet = hour < 11 ? t('Selamat pagi', 'Good morning') : hour < 15 ? t('Selamat siang', 'Good afternoon') : hour < 18 ? t('Selamat sore', 'Good afternoon') : t('Selamat malam', 'Good evening');
  const quick = QUICK.filter((x) => canOpen(x.path, me)).slice(0, 8);
  const can = (path: string) => canOpen(path, me);
  const newTotal = d ? d.new_accounts_30d.reduce((s, x) => s + x.count, 0) : 0;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <PageHeader
        icon={LayoutDashboard}
        title={`${greet}, ${name}`}
        description={d?.scope === 'reseller' ? t('Ringkasan akun dan pelanggan Anda.', 'A summary of your accounts and customers.') : t('Ringkasan server hosting Anda hari ini.', 'A summary of your hosting server today.')}
        actions={
          <>
            <Button variant="outline" icon={RefreshCw} loading={q.isFetching && !q.isLoading} onClick={() => void q.refetch()}>{t('Segarkan', 'Refresh')}</Button>
            {can('accounts/new') && <Button icon={Plus} to={adminPath('accounts/new')}>{t('Buat akun', 'Create account')}</Button>}
          </>
        }
      />

      {q.error && !d ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}

      {d && (
        <section aria-label={t('Peringatan', 'Alerts')} className="grid grid-cols-[minmax(0,1fr)] gap-3">
          {d.alerts.length === 0 ? (
            <Alert tone="success" icon={CircleCheck} title={t('Semua beres', 'All clear')}>{t('Tidak ada yang perlu ditangani saat ini. Server berjalan normal.', 'Nothing needs your attention right now. Everything is running normally.')}</Alert>
          ) : (
            d.alerts.map((a) => <AlertRow key={a.key} a={a} />)
          )}
        </section>
      )}

      <section aria-label={t('Statistik', 'Statistics')} className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <StatCard loading={!d} label={t('Akun', 'Accounts')} icon={Layers} tone="primary" value={d ? formatNumber(d.counts.accounts.total) : ''}
          hint={d ? t(`${d.counts.accounts.active} aktif · ${d.counts.accounts.suspended} ditangguhkan`, `${d.counts.accounts.active} active · ${d.counts.accounts.suspended} suspended`) : undefined}
          to={can('accounts') ? adminPath('accounts') : undefined} />
        <StatCard loading={!d} label={t('Domain', 'Domains')} icon={Globe} tone="info" value={d ? formatNumber(d.counts.domains) : ''}
          hint={t('Terdaftar di panel', 'Hosted on the panel')} to={can('domains') ? adminPath('domains') : undefined} />
        <StatCard loading={!d} label={t('Pelanggan', 'Customers')} icon={UserRound} tone="success" value={d ? formatNumber(d.counts.customers) : ''}
          hint={d && d.counts.resellers != null ? t(`${d.counts.resellers} reseller`, `${d.counts.resellers} resellers`) : undefined}
          to={can('customers') ? adminPath('customers') : undefined} />
        <StatCard loading={!d} label={t('Paket', 'Packages')} icon={Package} tone="warning" value={d ? formatNumber(d.counts.packages) : ''}
          hint={t('Paket hosting tersedia', 'Hosting plans available')} to={can('packages') ? adminPath('packages') : undefined} />
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title={t('Akun baru, 30 hari terakhir', 'New accounts, last 30 days')} description={d ? t(`${newTotal} akun baru`, `${newTotal} new accounts`) : undefined} />
          <CardContent>
            {!d ? <Skeleton className="h-60 w-full" /> : (
              <AreaChart height={240} data={d.new_accounts_30d} xKey="date" hideLegend series={[{ key: 'count', label: t('Akun baru', 'New accounts') }]}
                xFormatter={(v: any) => formatDate(String(v), { day: 'numeric', month: 'short' })} />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader title={t('Pemakaian sumber daya', 'Resource usage')} description={d?.usage.truncated ? t('Dihitung dari sebagian akun', 'Calculated from part of the accounts') : undefined} />
          <CardContent className="grid gap-4">
            {!d ? <Skeleton className="h-32 w-full" /> : (
              <>
                <UsageMeter label={t('Disk terpakai', 'Disk used')} icon={HardDrive} unit="mb" value={d.usage.disk_used_mb} limit={d.usage.disk_quota_mb} />
                <UsageMeter label={t('Bandwidth bulan ini', 'Bandwidth this month')} icon={Activity} unit="mb" value={d.usage.bandwidth_used_mb} limit={d.usage.bandwidth_quota_mb} />
                {d.usage.accounts_with_unlimited_disk > 0 && <p className="text-xs text-fg-muted">{t(`${d.usage.accounts_with_unlimited_disk} akun punya disk tak terbatas.`, `${d.usage.accounts_with_unlimited_disk} accounts have unlimited disk.`)}</p>}
                <div className="grid grid-cols-3 gap-2 border-t border-line pt-3 text-center">
                  <JobStat label={t('Antre', 'Queued')} n={d.jobs.queued} />
                  <JobStat label={t('Berjalan', 'Running')} n={d.jobs.running} />
                  <JobStat label={t('Gagal 24 jam', 'Failed 24h')} n={d.jobs.failed_24h} danger />
                </div>
                {can('jobs') && <Button variant="ghost" size="sm" to={adminPath('jobs')} iconRight={ArrowRight}>{t('Buka tugas latar belakang', 'Open background jobs')}</Button>}
              </>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title={t('Akun terbaru', 'Recent accounts')} actions={can('accounts') ? <Button variant="ghost" size="xs" to={adminPath('accounts')}>{t('Semua', 'All')}</Button> : undefined} />
          <CardContent className="p-0">
            {!d ? <div className="grid gap-2 p-4"><Skeleton className="h-10" /><Skeleton className="h-10" /><Skeleton className="h-10" /></div>
              : d.recent_accounts.length === 0 ? (
                <EmptyState compact icon={Layers} title={t('Belum ada akun hosting', 'No hosting accounts yet')} description={t('Buat akun pertama untuk pelanggan Anda.', 'Create the first account for your customer.')}
                  action={can('accounts/new') ? <Button icon={Plus} to={adminPath('accounts/new')}>{t('Buat akun', 'Create account')}</Button> : undefined} />
              ) : (
                <ul className="divide-y divide-line">
                  {d.recent_accounts.map((a) => {
                    const row = (
                      <>
                        <Avatar name={a.username} size="sm" />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium">{a.primary_domain || a.username}</div>
                          <div className="truncate text-xs text-fg-muted">{a.username}{a.package_name ? ` · ${a.package_name}` : ''} · {formatRelative(a.created_at)}</div>
                        </div>
                        <StatusBadge status={a.status} />
                      </>
                    );
                    const cls = 'flex items-center gap-3 px-4 py-3';
                    return <li key={a.id}>{can('accounts/:id') ? <Link to={adminPath(`accounts/${a.id}`)} className={`${cls} hover:bg-surface-2`}>{row}</Link> : <div className={cls}>{row}</div>}</li>;
                  })}
                </ul>
              )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader title={t('Aktivitas terbaru', 'Recent activity')} actions={can('audit') ? <Button variant="ghost" size="xs" to={adminPath('audit')}>{t('Semua log', 'Full log')}</Button> : undefined} />
          <CardContent className="p-0">
            {!d ? <div className="grid gap-2 p-4"><Skeleton className="h-10" /><Skeleton className="h-10" /><Skeleton className="h-10" /></div>
              : d.recent_activity.length === 0 ? (
                <EmptyState compact icon={Activity} title={t('Belum ada aktivitas', 'No activity yet')} description={t('Perubahan penting akan tercatat di sini.', 'Important changes will be recorded here.')} />
              ) : (
                <ul className="divide-y divide-line">
                  {d.recent_activity.map((a) => (
                    <li key={a.id} className="flex items-start gap-3 px-4 py-3">
                      <Badge tone="neutral" size="sm" className="mt-0.5 shrink-0">{actionGroupLabel(a.action)}</Badge>
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-mono text-xs">{a.action}{a.target ? <span className="text-fg-muted"> · {a.target}</span> : null}</div>
                        <div className="truncate text-xs text-fg-muted">{a.username ?? t('sistem', 'system')}{a.account_username ? ` → ${a.account_username}` : ''} · {formatRelative(a.created_at)}</div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
          </CardContent>
        </Card>
      </div>

      <div className={`grid grid-cols-1 gap-6 ${d && !d.system ? 'lg:grid-cols-2' : 'lg:grid-cols-3'}`}>
        <Card>
          <CardHeader title={t('Akun per paket', 'Accounts per package')} />
          <CardContent>
            {!d ? <Skeleton className="h-52 w-full" /> : d.accounts_by_package.length === 0 ? (
              <p className="py-8 text-center text-sm text-fg-muted">{t('Belum ada data.', 'No data yet.')}</p>
            ) : (
              <DonutChart height={210} data={d.accounts_by_package.map((p) => ({ label: p.package, value: p.count }))} centerValue={d.counts.accounts.total} centerLabel={t('Akun', 'Accounts')} />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader title={t('Layanan di server', 'Services on the server')} />
          <CardContent>
            {!d ? <Skeleton className="h-40 w-full" /> : (
              <KeyValueList dense items={[
                { label: iconLabel(Mail, t('Akun email', 'Email accounts')), value: dash(d.counts.email_accounts) },
                { label: iconLabel(Database, 'Database'), value: dash(d.counts.databases) },
                { label: iconLabel(Server, 'FTP'), value: dash(d.counts.ftp_accounts) },
                { label: iconLabel(Lock, t('Sertifikat SSL', 'SSL certificates')), value: dash(d.counts.ssl_certificates) },
                { label: iconLabel(AlertTriangle, t('Akun bermasalah', 'Accounts with errors')), value: formatNumber(d.counts.accounts.error) },
                { label: iconLabel(ListChecks, t('Sedang disiapkan', 'Provisioning')), value: formatNumber(d.counts.accounts.provisioning) },
              ]} />
            )}
          </CardContent>
        </Card>

        {(!d || d.system) && <Card>
          <CardHeader title="Server" actions={can('health') ? <Button variant="ghost" size="xs" to={adminPath('health')}>{t('Cek kesehatan', 'Health check')}</Button> : undefined} />
          <CardContent className="grid gap-4">
            {!d || !d.system ? <Skeleton className="h-40 w-full" /> : (
              <>
                <KeyValueList dense items={[
                  { label: 'Hostname', value: d.system.hostname, mono: true },
                  { label: 'IP', value: d.system.ip_address, mono: true, copy: d.system.ip_address },
                  { label: t('Aktif sejak', 'Uptime'), value: formatDuration(d.system.uptime_seconds) },
                  { label: t('Beban 1/5/15 menit', 'Load 1/5/15 min'), value: d.system.load.map((l) => l.toFixed(2)).join(' / '), mono: true },
                  { label: 'Mode', value: d.system.mode === 'sim' ? <Badge tone="warning" size="sm">{t('Simulasi', 'Simulation')}</Badge> : <Badge tone="success" size="sm">Linux</Badge> },
                  { label: t('Versi', 'Version'), value: `K-Panel ${d.system.version}`, hint: `${d.system.os} · Node ${d.system.node}` },
                ]} />
                <UsageMeter compact icon={MemoryStick} label="RAM" unit="mb" value={d.system.memory.used_mb} limit={d.system.memory.total_mb} />
                <UsageMeter compact icon={HardDrive} label={t('Disk server', 'Server disk')} unit="mb" value={Math.round(d.system.disk.used_gb * 1024)} limit={Math.round(d.system.disk.total_gb * 1024)} />
                <p className="flex items-center gap-1.5 text-xs text-fg-muted"><Cpu className="size-3.5" aria-hidden />{d.system.cpus} CPU · {formatMB(d.system.memory.total_mb)} RAM</p>
              </>
            )}
          </CardContent>
        </Card>}
      </div>

      {quick.length > 0 && (
        <section aria-label={t('Pintasan', 'Shortcuts')} className="grid gap-3">
          <h2 className="text-sm font-semibold text-fg-muted">{t('Pintasan', 'Shortcuts')}</h2>
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            {quick.map((x) => (
              <Link key={x.path} to={adminPath(x.path)} className="group flex min-w-0 items-center gap-3 rounded-xl border border-line bg-surface p-3 transition sm:p-3.5 hover:border-primary/40 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
                <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary-soft text-primary-text sm:size-10"><x.icon className="size-5" aria-hidden /></span>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold leading-snug sm:truncate">{t(x.id, x.en)}</span>
                  <span className="hidden truncate text-xs text-fg-muted sm:block">{t(x.sub[0], x.sub[1])}</span>
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
