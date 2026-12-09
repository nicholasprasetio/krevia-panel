import { Eye, FileText, Receipt, Upload } from 'lucide-react';
import { useState } from 'react';
import { Badge, DataTable, Select, type Column } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useListQuery } from '@/lib/query';
import { isStaff, useMe } from '@/lib/auth';
import { statusFilterOptions, type Invoice } from '../api';
import { DueDate, InvoiceStatusBadge, Money } from './common';
import { ProofDialog } from './ProofDialog';

/** Invoice table for customers (own invoices, or one hosting account). */
export function CustomerInvoiceList({ url, linkFor, showAccount }: { url: string; linkFor: (inv: Invoice) => string; showAccount?: boolean }) {
  const list = useListQuery<Invoice>(url, { perPage: 15, status: '', sort: 'issue_date', order: 'desc' });
  const [proofFor, setProofFor] = useState<Invoice | null>(null);
  const staff = isStaff(useMe());

  const columns: Column<Invoice>[] = [
    {
      key: 'number', header: t('Nomor', 'Number'), sortable: true, primary: true,
      render: (i) => (
        <div>
          <span className="font-medium">{i.number}</span>
          <span className="block text-xs text-fg-muted">
            {i.kind === 'renewal' ? t('Perpanjangan', 'Renewal') : t('Tagihan', 'Invoice')}
            {showAccount && i.account ? ` · ${i.account.primary_domain}` : ''}
          </span>
        </div>
      ),
    },
    { key: 'due_date', header: t('Jatuh tempo', 'Due'), sortable: true, render: (i) => <DueDate invoice={i} /> },
    { key: 'total', header: t('Total', 'Total'), sortable: true, align: 'right', render: (i) => <Money value={i.total} className="font-medium" /> },
    {
      key: 'status', header: t('Status', 'Status'), sortable: true,
      render: (i) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <InvoiceStatusBadge status={i.display_status} />
          {i.pending_proofs > 0 && <Badge tone="warning" outline>{t('Bukti diperiksa', 'Proof in review')}</Badge>}
        </div>
      ),
    },
  ];

  const filter = (
    <Select
      aria-label={t('Saring status', 'Filter by status')}
      className="sm:w-52"
      options={statusFilterOptions(false)}
      value={String(list.params.status ?? '')}
      onChange={(e) => list.setParams({ status: e.target.value })}
    />
  );

  return (
    <>
      <DataTable
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari nomor tagihan…', 'Search invoice number…')}
        toolbar={filter}
        rowHref={linkFor}
        rowActions={(i) => [
          { label: t('Lihat tagihan', 'View invoice'), icon: Eye, to: linkFor(i) },
          { label: t('Unggah bukti bayar', 'Upload payment proof'), icon: Upload, hidden: staff || !(i.status === 'unpaid' && i.balance > 0), onSelect: () => setProofFor(i) },
          { label: t('Cetak / unduh', 'Print / download'), icon: FileText, onSelect: () => window.open(`/api/billing/invoices/${i.id}/print?print=1`, '_blank', 'noopener') },
        ]}
        empty={{
          icon: Receipt,
          title: t('Belum ada tagihan', 'No invoices yet'),
          description: t('Tagihan perpanjangan layanan Anda akan muncul di sini, lengkap dengan cara pembayarannya.', 'Invoices for your service renewals appear here, with how to pay them.'),
        }}
      />
      <ProofDialog open={!!proofFor} onOpenChange={(v) => !v && setProofFor(null)} invoice={proofFor} />
    </>
  );
}
