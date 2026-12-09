import { Eye, FileBadge, RefreshCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button, confirm, DataTable, PageHeader, Select, type Column } from '@/components/ui';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { useApiMutation, useListQuery } from '@/lib/query';
import type { Certificate } from '../api';
import { CertDetailSheet } from '../components/CertDetailSheet';
import { CertStatusBadge, ExpiryCell, IssuerCell, KindBadge, NamesList } from '../components/common';
import { useSslJob } from '../components/JobRunner';

const BASE = '/api/admin/ssl';

export default function AdminCertificates() {
  const list = useListQuery<Certificate>(`${BASE}/certificates`, { perPage: 20, sort: 'not_after', order: 'asc', status: '', kind: '', expires_within: '' });
  const [detail, setDetail] = useState<Certificate | null>(null);
  const run = useSslJob<number>({
    url: (id) => `${BASE}/certificates/${id}/renew`,
    title: t('Memperbarui sertifikat', 'Renewing certificate'),
    successMessage: t('Sertifikat diperbarui', 'Certificate renewed'),
    refresh: [BASE],
  });
  const del = useApiMutation<number>({
    method: 'DELETE',
    url: (id) => `${BASE}/certificates/${id}`,
    invalidate: [BASE],
    success: { id: 'Berhasil menghapus sertifikat', en: 'Certificate deleted' },
  });
  const confirmDelete = (c: Certificate) =>
    void confirm({
      title: t(`Hapus sertifikat ${c.domain}?`, `Delete the certificate for ${c.domain}?`),
      description: t('Situs pelanggan kembali hanya lewat HTTP sampai sertifikat baru terpasang. Tindakan ini tidak bisa dibatalkan.', "The customer's site goes back to HTTP only until a new certificate is installed. This cannot be undone."),
      danger: true,
      confirmLabel: t('Hapus sertifikat', 'Delete certificate'),
      typeToConfirm: c.domain ?? undefined,
      onConfirm: () => del.mutateAsync(c.id),
    });

  const columns: Column<Certificate>[] = [
    { key: 'domain', header: 'Domain', sortable: true, primary: true, render: (c) => <span className="font-medium">{c.domain}</span> },
    {
      key: 'account',
      header: t('Akun', 'Account'),
      sortable: true,
      render: (c) => (c.account ? (
        <div className="grid leading-tight">
          <span className="text-sm">{c.account.username}</span>
          {c.account.owner?.username && <span className="text-xs text-fg-subtle">{c.account.owner.username}</span>}
        </div>
      ) : '-'),
    },
    { key: 'status', header: 'Status', render: (c) => <CertStatusBadge status={c.status} /> },
    { key: 'names', header: t('Mencakup', 'Covers'), hideBelowLg: true, hideOnMobile: true, render: (c) => <NamesList names={c.names} max={2} /> },
    { key: 'kind', header: t('Jenis', 'Type'), sortable: true, hideBelowLg: true, render: (c) => <KindBadge cert={c} /> },
    { key: 'issuer', header: t('Penerbit', 'Issuer'), hideBelowLg: true, hideOnMobile: true, render: (c) => <IssuerCell cert={c} /> },
    { key: 'not_after', header: t('Berlaku sampai', 'Valid until'), sortable: true, render: (c) => <ExpiryCell cert={c} /> },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={FileBadge}
        title={t('Semua Sertifikat', 'All Certificates')}
        description={t('Sertifikat seluruh pelanggan Anda. Urutan awal: yang paling cepat berakhir.', 'Certificates of all your customers. Sorted by the soonest to expire first.')}
        back={{ to: adminPath('ssl'), label: 'SSL/TLS' }}
      />
      <DataTable
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari domain, akun, atau pemilik…', 'Search domain, account or owner…')}
        onRowClick={(c) => setDetail(c)}
        toolbar={
          <>
            <Select aria-label="Status" selectSize="sm" value={String(list.params.status ?? '')} onChange={(e) => list.setParams({ status: e.target.value })}
              options={[
                { value: '', label: t('Semua status', 'All statuses') },
                { value: 'valid', label: t('Aktif', 'Valid') },
                { value: 'expiring', label: t('Segera berakhir', 'Expiring soon') },
                { value: 'expired', label: t('Kedaluwarsa', 'Expired') },
                { value: 'selfsigned', label: 'Self-signed' },
              ]} />
            <Select aria-label={t('Jenis', 'Type')} selectSize="sm" value={String(list.params.kind ?? '')} onChange={(e) => list.setParams({ kind: e.target.value })}
              options={[
                { value: '', label: t('Semua jenis', 'All types') },
                { value: 'autossl', label: 'AutoSSL' },
                { value: 'custom', label: t('Kustom', 'Custom') },
                { value: 'selfsigned', label: 'Self-signed' },
              ]} />
            <Select aria-label={t('Berakhir dalam', 'Expires within')} selectSize="sm" value={String(list.params.expires_within ?? '')} onChange={(e) => list.setParams({ expires_within: e.target.value })}
              options={[
                { value: '', label: t('Kapan saja', 'Any time') },
                { value: '7', label: t('7 hari', '7 days') },
                { value: '14', label: t('14 hari', '14 days') },
                { value: '30', label: t('30 hari', '30 days') },
                { value: '60', label: t('60 hari', '60 days') },
              ]} />
          </>
        }
        rowActions={(c) => [
          { label: t('Lihat detail', 'View details'), icon: Eye, onSelect: () => setDetail(c) },
          { label: t('Perbarui sekarang', 'Renew now'), icon: RefreshCw, hidden: c.kind === 'custom', onSelect: () => run.start.mutate(c.id) },
          { label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true, onSelect: () => confirmDelete(c) },
        ]}
        empty={{
          icon: FileBadge,
          title: t('Belum ada sertifikat', 'No certificates yet'),
          description: t('Sertifikat muncul di sini setelah AutoSSL berjalan atau pelanggan memasangnya.', 'Certificates appear here after AutoSSL runs or customers install them.'),
          action: <Button to={adminPath('ssl')}>{t('Kembali ke ringkasan', 'Back to overview')}</Button>,
        }}
      />
      {detail?.account_id && (
        <CertDetailSheet accountId={detail.account_id} certId={detail.id} onClose={() => setDetail(null)} onDelete={(c) => { setDetail(null); confirmDelete(c); }} />
      )}
      {run.node}
    </div>
  );
}
