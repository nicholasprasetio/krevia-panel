import { Banknote, Clock, Landmark, Plus, Receipt, TrendingUp } from 'lucide-react';
import { Badge, Button, DataTable, PageHeader, Select, StatCard, type Column } from '@/components/ui';
import { formatDate, formatIDR } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { useApi, useListQuery } from '@/lib/query';
import { statusFilterOptions, type Invoice, type MonthRow, type Summary, pl } from '../api';
import { DueDate, InvoiceStatusBadge, Money } from '../components/common';
import { useInvoiceActions } from '../components/AdminDialogs';

interface Stats extends Summary { draft_count: number; suspended_for_billing: number; this_month: MonthRow; last_month: MonthRow | null; growth_pct: number | null }

export default function AdminInvoices() {
  const stats = useApi<Stats>('/api/admin/billing/stats');
  const list = useListQuery<Invoice>('/api/admin/billing/invoices', { perPage: 20, status: '', kind: '', sort: 'created_at', order: 'desc' });
  const { actions, dialogs } = useInvoiceActions();
  const s = stats.data;

  const columns: Column<Invoice>[] = [
    {
      key: 'number', header: t('Nomor', 'Number'), sortable: true, primary: true,
      render: (i) => (
        <div>
          <span className="font-medium">{i.number}</span>
          <span className="block text-xs text-fg-muted">{i.kind === 'renewal' ? t('Perpanjangan', 'Renewal') : t('Manual', 'Manual')} · {formatDate(i.issue_date)}</span>
        </div>
      ),
    },
    {
      key: 'customer', header: t('Pelanggan', 'Customer'),
      render: (i) => (<div className="min-w-0"><span className="block truncate">{i.customer?.name}</span>{i.account && <span className="block truncate text-xs text-fg-muted">{i.account.primary_domain}</span>}</div>),
    },
    { key: 'due_date', header: t('Jatuh tempo', 'Due'), sortable: true, hideBelowLg: true, render: (i) => <DueDate invoice={i} /> },
    { key: 'total', header: t('Total', 'Total'), sortable: true, align: 'right', render: (i) => <Money value={i.total} className="font-medium" /> },
    {
      key: 'status', header: t('Status', 'Status'), sortable: true,
      render: (i) => (<div className="flex flex-wrap items-center gap-1.5"><InvoiceStatusBadge status={i.display_status} />{i.pending_proofs > 0 && <Badge tone="warning" outline>{t('Ada bukti', 'Proof sent')}</Badge>}</div>),
    },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Receipt}
        title={t('Tagihan', 'Invoices')}
        description={t('Buat tagihan, catat pembayaran, dan pantau yang belum dibayar.', 'Create invoices, record payments and watch what is still unpaid.')}
        actions={<Button icon={Plus} to={adminPath('billing/new')}>{t('Buat tagihan', 'Create invoice')}</Button>}
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard loading={stats.isLoading} icon={Banknote} tone="info" label={t('Belum dibayar', 'Outstanding')} value={formatIDR(s?.outstanding_total ?? 0)} hint={t(`${s?.unpaid_count ?? 0} tagihan`, `${pl(s?.unpaid_count ?? 0, 'invoice', 'invoices')}`)} />
        <StatCard loading={stats.isLoading} icon={Clock} tone={s && s.overdue_count > 0 ? 'danger' : 'neutral'} label={t('Lewat jatuh tempo', 'Overdue')} value={formatIDR(s?.overdue_total ?? 0)}
          hint={t(`${s?.overdue_count ?? 0} tagihan · ${s?.suspended_for_billing ?? 0} akun ditangguhkan`, `${pl(s?.overdue_count ?? 0, 'invoice', 'invoices')} · ${pl(s?.suspended_for_billing ?? 0, 'account', 'accounts')} suspended`)} to={adminPath('billing/renewals')} />
        <StatCard loading={stats.isLoading} icon={Landmark} tone={s && s.pending_proofs > 0 ? 'warning' : 'neutral'} label={t('Bukti menunggu diperiksa', 'Proofs to review')} value={s?.pending_proofs ?? 0} hint={t('Periksa dan setujui', 'Check and approve')} to={adminPath('billing/payments')} />
        <StatCard loading={stats.isLoading} icon={TrendingUp} tone="success" label={t('Pembayaran bulan ini', 'Paid this month')} value={formatIDR(s?.this_month?.paid_total ?? 0)}
          trend={s?.growth_pct != null ? { value: s.growth_pct, label: t('dari bulan lalu', 'vs last month') } : undefined} to={adminPath('billing/reports')} />
      </div>
      <DataTable
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari nomor, pelanggan, domain…', 'Search number, customer, domain…')}
        toolbar={
          <>
            <Select aria-label={t('Saring status', 'Filter by status')} className="sm:w-52" options={statusFilterOptions(true)} value={String(list.params.status ?? '')} onChange={(e) => list.setParams({ status: e.target.value })} />
            <Select aria-label={t('Saring jenis', 'Filter by type')} className="sm:w-44" value={String(list.params.kind ?? '')} onChange={(e) => list.setParams({ kind: e.target.value })}
              options={[{ value: '', label: t('Semua jenis', 'All types') }, { value: 'renewal', label: t('Perpanjangan', 'Renewal') }, { value: 'manual', label: t('Manual', 'Manual') }]} />
          </>
        }
        rowHref={(i) => adminPath(`billing/${i.id}`)}
        rowActions={(i) => actions(i)}
        empty={{
          icon: Receipt, title: t('Belum ada tagihan', 'No invoices yet'),
          description: t('Tagihan perpanjangan dibuat otomatis menjelang jatuh tempo. Anda juga bisa membuat tagihan manual untuk biaya setup atau layanan tambahan.', 'Renewal invoices are created automatically before they are due. You can also create manual invoices for setup fees or extra services.'),
          action: <Button icon={Plus} to={adminPath('billing/new')}>{t('Buat tagihan', 'Create invoice')}</Button>,
        }}
      />
      {dialogs}
    </div>
  );
}
