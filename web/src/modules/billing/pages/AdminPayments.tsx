import { Check, Landmark, X } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Badge, DataTable, PageHeader, Select, type Column } from '@/components/ui';
import { formatDate } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { useListQuery } from '@/lib/query';
import { methodLabel, type Payment } from '../api';
import { ApprovePaymentDialog, RejectPaymentDialog } from '../components/AdminDialogs';
import { Money, PaymentStatusBadge, ProofLink } from '../components/common';

export default function AdminPayments() {
  const list = useListQuery<Payment>('/api/admin/billing/payments', { perPage: 20, status: 'pending', kind: '' });
  const [approve, setApprove] = useState<Payment | null>(null);
  const [reject, setReject] = useState<Payment | null>(null);
  const columns: Column<Payment>[] = [
    {
      key: 'invoice_number', header: t('Tagihan', 'Invoice'), primary: true,
      render: (p) => (<div><Link className="font-medium text-primary-text hover:underline" to={adminPath(`billing/${p.invoice_id}`)}>{p.invoice_number}</Link><span className="block text-xs text-fg-muted">{p.customer_name}</span></div>),
    },
    { key: 'amount', header: t('Jumlah', 'Amount'), align: 'right', render: (p) => <span>{p.kind === 'refund' && <Badge tone="warning" className="mr-1.5">{t('Refund', 'Refund')}</Badge>}<Money value={p.amount} className="font-medium" /></span> },
    { key: 'method', header: t('Metode', 'Method'), render: (p) => <span>{methodLabel(p.method)}{p.bank ? ` · ${p.bank}` : ''}<span className="block text-xs text-fg-muted">{[p.sender_name, p.reference].filter(Boolean).join(' · ')}</span></span> },
    { key: 'paid_date', header: t('Tanggal', 'Date'), hideBelowLg: true, render: (p) => formatDate(p.paid_date || p.created_at) },
    { key: 'status', header: t('Status', 'Status'), render: (p) => <PaymentStatusBadge payment={p} /> },
    { key: 'proof', header: '', label: t('Bukti', 'Proof'), render: (p) => <ProofLink payment={p} /> },
  ];
  return (
    <div className="grid gap-6">
      <PageHeader icon={Landmark} title={t('Pembayaran', 'Payments')} description={t('Periksa bukti transfer pelanggan, lalu setujui atau tolak.', 'Check customers\' transfer proofs, then approve or reject them.')} />
      <DataTable
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari tagihan, pelanggan, referensi…', 'Search invoice, customer, reference…')}
        toolbar={
          <>
            <Select aria-label={t('Saring status', 'Filter by status')} className="sm:w-52" value={String(list.params.status ?? '')} onChange={(e) => list.setParams({ status: e.target.value })}
              options={[{ value: '', label: t('Semua status', 'All statuses') }, { value: 'pending', label: t('Menunggu verifikasi', 'Awaiting verification') }, { value: 'confirmed', label: t('Diterima', 'Confirmed') }, { value: 'rejected', label: t('Ditolak', 'Rejected') }, { value: 'cancelled', label: t('Dibatalkan', 'Cancelled') }]} />
            <Select aria-label={t('Saring jenis', 'Filter by type')} className="sm:w-44" value={String(list.params.kind ?? '')} onChange={(e) => list.setParams({ kind: e.target.value })}
              options={[{ value: '', label: t('Semua jenis', 'All types') }, { value: 'payment', label: t('Pembayaran', 'Payments') }, { value: 'refund', label: t('Pengembalian', 'Refunds') }]} />
          </>
        }
        rowActions={(p) => [
          { label: t('Setujui', 'Approve'), icon: Check, hidden: p.status !== 'pending', onSelect: () => setApprove(p) },
          { label: t('Tolak', 'Reject'), icon: X, danger: true, hidden: p.status !== 'pending', onSelect: () => setReject(p) },
          { label: t('Buka tagihan', 'Open invoice'), to: adminPath(`billing/${p.invoice_id}`) },
        ]}
        empty={{ icon: Landmark, title: list.params.status === 'pending' ? t('Tidak ada bukti yang menunggu', 'No proofs waiting') : t('Belum ada pembayaran', 'No payments yet'), description: t('Bukti transfer yang diunggah pelanggan muncul di sini dan Anda mendapat pemberitahuan.', 'Transfer proofs uploaded by customers show up here and you get a notification.') }}
      />
      {approve && <ApprovePaymentDialog payment={approve} onClose={() => setApprove(null)} />}
      {reject && <RejectPaymentDialog payment={reject} onClose={() => setReject(null)} />}
    </div>
  );
}
