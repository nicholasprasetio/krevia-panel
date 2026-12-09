import { ChevronRight, File as FileIcon, Folder, FolderOpen, HardDrive, House, RefreshCw } from 'lucide-react';
import { Fragment, useState } from 'react';
import { Link } from 'react-router';
import { Alert, Button, Card, CardContent, CardHeader, DataTable, EmptyState, ErrorState, PageHeader, Progress, Skeleton, StatCard, Tabs, TabsContent, TabsList, TabsTrigger, UsageMeter, type Column } from '@/components/ui';
import { formatBytes, formatDateTime, formatNumber, formatPercent } from '@/lib/format';
import { t } from '@/lib/i18n';
import { hostingPath, useAccountId } from '@/lib/modules';
import { useApi } from '@/lib/query';
import { filesBase, parentOf } from '../api';

interface DuItem { name: string; path: string; type: 'dir' | 'file' | 'link'; bytes: number; files: number; percent: number }
interface Du {
  path: string; total_bytes: number; total_files: number; items: DuItem[]; truncated: boolean;
  account: { limit_mb: number; used_mb: number; inodes_limit: number; inodes_used: number; updated_at: string | null };
}
interface Largest { total_bytes: number; files: { path: string; bytes: number }[]; dirs: { path: string; bytes: number }[]; truncated: boolean }

export default function DiskUsage() {
  const accountId = useAccountId();
  const base = filesBase(accountId);
  const [path, setPath] = useState('');
  const du = useApi<Du>(`${base}/disk-usage`, { params: { path }, keepPrevious: true });
  const largest = useApi<Largest>(`${base}/disk-usage/largest`, { params: { limit: 20 } });
  const fm = (p: string) => `${hostingPath(accountId, 'files')}${p ? `?path=${encodeURIComponent(p)}` : ''}`;

  const crumbs = path.split('/').filter(Boolean).map((name, i, arr) => ({ name, path: arr.slice(0, i + 1).join('/') }));

  const columns: Column<DuItem>[] = [
    {
      key: 'name', header: t('Nama', 'Name'), primary: true,
      render: (r) => r.type === 'dir' ? (
        <button type="button" className="inline-flex max-w-full items-center gap-2 rounded font-medium hover:text-primary-text focus-visible:outline-2 focus-visible:outline-offset-2" onClick={() => setPath(r.path)}>
          <Folder className="size-4 shrink-0 text-primary-text" aria-hidden /><span className="truncate">{r.name}</span>
        </button>
      ) : (
        <span className="inline-flex max-w-full items-center gap-2"><FileIcon className="size-4 shrink-0 text-fg-muted" aria-hidden /><span className="truncate">{r.name}</span></span>
      ),
    },
    { key: 'bytes', header: t('Ukuran', 'Size'), align: 'right', render: (r) => <span className="tabular-nums">{formatBytes(r.bytes)}</span> },
    {
      key: 'percent', header: t('Porsi', 'Share'), hideOnMobile: true, width: '200px',
      render: (r) => (
        <div className="flex items-center gap-2">
          <Progress value={Math.min(100, r.percent)} size="sm" className="w-28" />
          <span className="w-12 text-right text-xs text-fg-muted tabular-nums">{formatPercent(r.percent, 1)}</span>
        </div>
      ),
    },
    { key: 'files', header: t('Jumlah file', 'Files'), align: 'right', hideBelowLg: true, render: (r) => (r.type === 'dir' ? formatNumber(r.files) : '—') },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={HardDrive}
        title={t('Penggunaan Disk', 'Disk Usage')}
        description={t('Lihat folder dan file mana yang paling banyak memakai ruang penyimpanan Anda.', 'See which folders and files use the most of your storage.')}
        actions={<Button variant="outline" icon={RefreshCw} loading={du.isFetching} onClick={() => { void du.refetch(); void largest.refetch(); }}>{t('Segarkan', 'Refresh')}</Button>}
      />

      {du.data?.account && (
        <div className="grid gap-4 md:grid-cols-2">
          <Card><CardContent><UsageMeter label={t('Ruang disk', 'Disk space')} icon={HardDrive} value={du.data.account.used_mb} limit={du.data.account.limit_mb} unit="mb" /></CardContent></Card>
          <Card><CardContent><UsageMeter label={t('Jumlah file & folder (inode)', 'Files & folders (inodes)')} value={du.data.account.inodes_used} limit={du.data.account.inodes_limit} unit="count" /></CardContent></Card>
        </div>
      )}

      <Tabs defaultValue="folders">
        <TabsList>
          <TabsTrigger value="folders" icon={FolderOpen}>{t('Per folder', 'By folder')}</TabsTrigger>
          <TabsTrigger value="largest" icon={FileIcon}>{t('Terbesar', 'Largest')}</TabsTrigger>
        </TabsList>

        <TabsContent value="folders" className="grid gap-4">
          <nav aria-label={t('Lokasi', 'Location')} className="flex flex-wrap items-center gap-1 text-sm">
            <button type="button" className="inline-flex items-center gap-1 rounded px-1.5 py-1 font-medium hover:bg-surface-2" onClick={() => setPath('')}>
              <House className="size-4" aria-hidden />{t('Beranda', 'Home')}
            </button>
            {crumbs.map((c, i) => (
              <Fragment key={c.path}>
                <ChevronRight className="size-4 text-fg-subtle" aria-hidden />
                {i === crumbs.length - 1 ? <span className="px-1.5 font-semibold">{c.name}</span> : (
                  <button type="button" className="rounded px-1.5 py-1 hover:bg-surface-2" onClick={() => setPath(c.path)}>{c.name}</button>
                )}
              </Fragment>
            ))}
            <span className="ms-auto" />
            <Button size="xs" variant="outline" to={fm(path)}>{t('Buka di File Manager', 'Open in File Manager')}</Button>
          </nav>

          {du.error && !du.data ? <ErrorState error={du.error} onRetry={() => void du.refetch()} /> : (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <StatCard label={t('Ukuran folder ini', 'This folder')} value={du.data ? formatBytes(du.data.total_bytes) : '—'} icon={Folder} loading={!du.data} />
                <StatCard label={t('Jumlah file', 'Files')} value={du.data ? formatNumber(du.data.total_files) : '—'} icon={FileIcon} loading={!du.data} />
              </div>
              {du.data?.truncated && (
                <Alert tone="info">{t('Folder ini sangat besar, jadi hanya item terbesar yang ditampilkan.', 'This folder is very large, so only the biggest items are shown.')}</Alert>
              )}
              <DataTable
                rows={du.data?.items ?? []}
                loading={!du.data}
                columns={columns}
                rowKey={(r) => r.path}
                pageSize={25}
                rowActions={(r) => [
                  r.type === 'dir' ? { label: t('Telusuri isi', 'Explore'), icon: FolderOpen, onSelect: () => setPath(r.path) } : null,
                  { label: t('Buka di File Manager', 'Open in File Manager'), icon: Folder, to: fm(r.type === 'dir' ? r.path : parentOf(r.path)) },
                ].filter(Boolean) as never}
                empty={{ icon: Folder, title: t('Folder ini kosong', 'This folder is empty'), description: t('Tidak ada file yang memakai ruang di sini.', 'No files use space here.') }}
              />
              {du.data?.account.updated_at && (
                <p className="text-xs text-fg-subtle">{t('Total penggunaan akun diperbarui', 'Account total updated')} {formatDateTime(du.data.account.updated_at)}</p>
              )}
            </>
          )}
        </TabsContent>

        <TabsContent value="largest" className="grid gap-4 lg:grid-cols-2">
          {largest.error && !largest.data ? <div className="lg:col-span-2"><ErrorState error={largest.error} onRetry={() => void largest.refetch()} /></div> : (
            <>
              <LargestCard title={t('File terbesar', 'Largest files')} icon={FileIcon} loading={!largest.data} rows={largest.data?.files ?? []} href={(p) => fm(parentOf(p))} />
              <LargestCard title={t('Folder terbesar', 'Largest folders')} icon={Folder} loading={!largest.data} rows={largest.data?.dirs ?? []} href={(p) => fm(p)} />
              {largest.data?.truncated && <div className="lg:col-span-2"><Alert tone="info">{t('Hanya sebagian yang dipindai karena jumlah file sangat banyak.', 'Only part was scanned because there are very many files.')}</Alert></div>}
            </>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}

function LargestCard({ title, icon: Icon, rows, loading, href }: { title: string; icon: typeof Folder; rows: { path: string; bytes: number }[]; loading: boolean; href: (p: string) => string }) {
  const max = rows[0]?.bytes || 1;
  return (
    <Card>
      <CardHeader title={title} icon={Icon} />
      <CardContent className="grid gap-1">
        {loading ? Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-9 w-full" />) : rows.length === 0 ? (
          <EmptyState compact title={t('Belum ada data', 'No data yet')} />
        ) : rows.map((r) => (
          <Link key={r.path} to={href(r.path)} className="group grid gap-1 rounded-lg px-2 py-1.5 hover:bg-surface-2 focus-visible:outline-2">
            <div className="flex items-baseline justify-between gap-3">
              <span className="truncate font-mono text-sm" title={r.path}>{r.path}</span>
              <span className="shrink-0 text-sm font-medium tabular-nums">{formatBytes(r.bytes)}</span>
            </div>
            <Progress value={(r.bytes / max) * 100} size="sm" />
          </Link>
        ))}
      </CardContent>
    </Card>
  );
}
