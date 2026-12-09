import { Banknote, Trash2 } from 'lucide-react';
import { Link } from 'react-router';
import { confirm, DataTable, PageHeader, Select, type Column } from '@/components/ui';
import { isStaff, useMe } from '@/lib/auth';
import { formatDate } from '@/lib/format';
import { t } from '@/lib/i18n';
import { accountPath } from '@/lib/modules';
import { useApiMutation, useListQuery } from '@/lib/query';
import { methodLabel, type Payment } from '../api';
import { Money, PaymentStatusBadge, ProofLink, StaffBillingNotice } from '../components/common';

export default function MyPayments() {
  const me = useMe();
  const list = useListQuery<Payment>(isStaff(me) ? null : '/api/me/billing/payments', { perPage: 15, status: '' });
  const withdraw = useApiMutation<Payment>({
    method: 'DELETE', url: (p) => `/api/me/billing/payments/${p.id}`, invalidate: ['/api/me/billing', '/api/accounts'],
    success: { id: 'Berhasil menarik bukti pembayaran', en: 'Payment proof withdrawn' },
  });
  const columns: Column<Payment>[] = [
    { key: 'invoice_number', header: t('Tagihan', 'Invoice'), primary: true, render: (p) => <Link className="font-medium text-primary-text hover:underline" to={accountPath(`billing/${p.invoice_id}`)}>{p.invoice_number}</Link> },
    { key: 'amount', header: t('Jumlah', 'Amount'), align: 'right', render: (p) => <Money value={p.amount} className="font-medium" /> },
    { key: 'method', header: t('Metode', 'Method'), render: (p) => <span>{methodLabel(p.method)}{p.bank ? ` · ${p.bank}` : ''}</span> },
    { key: 'paid_date', header: t('Tanggal', 'Date'), render: (p) => formatDate(p.paid_date || p.created_at) },
    { key: 'status', header: t('Status', 'Status'), render: (p) => <PaymentStatusBadge payment={p} /> },
    { key: 'proof', header: '', label: t('Bukti', 'Proof'), render: (p) => <ProofLink payment={p} /> },
  ];
  return (
    <div className="grid gap-6">
      <PageHeader icon={Banknote} title={t('Riwayat pembayaran', 'Payment history')} description={t('Bukti pembayaran yang pernah Anda kirim dan statusnya.', 'The payment proofs you sent and their status.')} />
      {isStaff(me) ? <StaffBillingNotice /> : <DataTable
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari nomor tagihan…', 'Search invoice number…')}
        toolbar={
          <Select aria-label={t('Saring status', 'Filter by status')} className="sm:w-52" value={String(list.params.status ?? '')} onChange={(e) => list.setParams({ status: e.target.value })}
            options={[{ value: '', label: t('Semua status', 'All statuses') }, { value: 'pending', label: t('Menunggu verifikasi', 'Awaiting verification') }, { value: 'confirmed', label: t('Diterima', 'Confirmed') }, { value: 'rejected', label: t('Ditolak', 'Rejected') }]} />
        }
        rowActions={(p) => [{
          label: t('Tarik bukti', 'Withdraw proof'), icon: Trash2, danger: true, hidden: p.status !== 'pending',
          onSelect: () => void confirm({ title: t('Tarik bukti pembayaran ini?', 'Withdraw this payment proof?'), description: t('Berkas bukti akan dihapus. Anda bisa mengunggah lagi kapan saja.', 'The proof file is deleted. You can upload again at any time.'), danger: true, confirmLabel: t('Tarik bukti', 'Withdraw'), onConfirm: () => withdraw.mutateAsync(p) }),
        }]}
        empty={{ icon: Banknote, title: t('Belum ada pembayaran', 'No payments yet'), description: t('Setelah Anda mengunggah bukti transfer di sebuah tagihan, statusnya terlihat di sini.', 'Once you upload a transfer proof on an invoice, its status shows here.') }}
      />}
    </div>
  );
}
