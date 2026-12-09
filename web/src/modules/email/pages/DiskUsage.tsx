import { HardDrive, Inbox, Mail, RefreshCw } from 'lucide-react';
import { Button, Card, CardContent, CardHeader, DataTable, BarChart, PageHeader, StatCard, type Column } from '@/components/ui';
import { StorageCell } from '../components/StorageCell';
import { formatMB, formatNumber, formatRelative } from '@/lib/format';
import { t } from '@/lib/i18n';
import { hostingPath } from '@/lib/modules';
import { useApi, useApiMutation } from '@/lib/query';
import { useEmailBase, type UsageResponse, type UsageRow } from '../api';

export default function DiskUsage() {
  const { base, accountId } = useEmailBase();
  const q = useApi<UsageResponse>(`${base}/usage`);
  const refresh = useApiMutation({ url: `${base}/usage/refresh`, invalidate: [base], success: { id: 'Berhasil memperbarui pemakaian', en: 'Usage refreshed' } });
  const rows = q.data?.items ?? [];
  const top = rows.slice(0, 8).map((r) => ({ name: r.address.split('@')[0], usage: Math.round(r.usage_mb * 10) / 10 }));
  const columns: Column<UsageRow>[] = [
    { key: 'address', header: t('Alamat email', 'Email address'), primary: true, sortable: true, render: (r) => <span className="font-medium">{r.address}</span> },
    { key: 'usage_mb', header: t('Penyimpanan', 'Storage'), sortable: true, sortValue: (r) => r.usage_mb, render: (r) => <StorageCell used={r.usage_mb} quota={r.quota_mb} percent={r.usage_percent} /> },
    { key: 'message_count', header: t('Pesan', 'Messages'), align: 'right', sortable: true, sortValue: (r) => r.message_count, hideOnMobile: true, render: (r) => formatNumber(r.message_count) },
    { key: 'updated_at', header: t('Diperbarui', 'Updated'), hideBelowLg: true, render: (r) => (r.updated_at ? formatRelative(r.updated_at) : '—') },
  ];
  return (
    <div className="grid gap-6">
      <PageHeader
        icon={HardDrive}
        title={t('Pemakaian Ruang Email', 'Email Disk Usage')}
        description={t('Lihat akun email mana yang paling banyak memakai ruang penyimpanan.', 'See which mailboxes use the most storage.')}
        actions={<Button variant="outline" icon={RefreshCw} loading={refresh.isPending} onClick={() => refresh.mutate({})}>{t('Perbarui sekarang', 'Refresh now')}</Button>}
      />
      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard icon={HardDrive} label={t('Total terpakai', 'Total used')} value={formatMB(q.data?.total_mb ?? 0)} loading={q.isLoading} hint={q.data && q.data.quota_total_mb > 0 ? t(`dari ${formatMB(q.data.quota_total_mb)} kuota`, `of ${formatMB(q.data.quota_total_mb)} quota`) : undefined} />
        <StatCard icon={Mail} label={t('Akun email', 'Mailboxes')} value={formatNumber(rows.length)} loading={q.isLoading} to={hostingPath(accountId, 'email')} />
        <StatCard icon={Inbox} label={t('Pesan tersimpan', 'Stored messages')} value={formatNumber(rows.reduce((a, r) => a + r.message_count, 0))} loading={q.isLoading} />
      </div>
      {top.length > 1 && (
        <Card>
          <CardHeader title={t('Pemakaian terbesar', 'Biggest mailboxes')} description={t('Dalam MB', 'In MB')} />
          <CardContent><BarChart data={top} xKey="name" horizontal hideLegend height={Math.max(180, top.length * 34)} series={[{ key: 'usage', label: t('Terpakai (MB)', 'Used (MB)') }]} /></CardContent>
        </Card>
      )}
      <DataTable rows={rows} loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} columns={columns} searchable searchText={(r) => r.address} searchPlaceholder={t('Cari alamat email…', 'Search email addresses…')} pageSize={15}
        caption={t('Pemakaian per akun email', 'Usage per mailbox')}
        empty={{ icon: Mail, title: t('Belum ada akun email', 'No email accounts yet'), description: t('Pemakaian akan tampil setelah Anda membuat akun email.', 'Usage appears once you create an email account.'), action: <Button to={hostingPath(accountId, 'email')}>{t('Ke akun email', 'Go to email accounts')}</Button> }} />
    </div>
  );
}
