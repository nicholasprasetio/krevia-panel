import { Eye, FileBadge, KeyRound, RefreshCw, ShieldAlert, ShieldPlus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Button, confirm, DataTable, PageHeader, Switch, type Column } from '@/components/ui';
import { t } from '@/lib/i18n';
import { hostingPath, useAccountId } from '@/lib/modules';
import { useApiMutation, useListQuery } from '@/lib/query';
import type { Certificate } from '../api';
import { CertDetailSheet } from '../components/CertDetailSheet';
import { CertStatusBadge, ExpiryCell, IssuerCell, KindBadge, NamesList } from '../components/common';
import InstallCertDialog from '../components/InstallCertDialog';
import { useSslJob } from '../components/JobRunner';
import SelfSignedDialog from '../components/SelfSignedDialog';

export default function Certificates() {
  const accountId = useAccountId();
  const base = `/api/accounts/${accountId}/ssl`;
  const list = useListQuery<Certificate>(`${base}/certificates`, { perPage: 20, sort: 'domain', order: 'asc' });
  const [params, setSearch] = useSearchParams();
  const [detailId, setDetailId] = useState<number | null>(null);
  const [install, setInstall] = useState<{ open: boolean; domainId?: number | null }>({ open: false });
  const [selfSigned, setSelfSigned] = useState(false);

  useEffect(() => {
    if (params.get('install') !== null) { setInstall({ open: true }); setSearch({}, { replace: true }); }
  }, [params, setSearch]);

  const run = useSslJob<{ domain_ids: number[]; force: boolean; replace_custom?: boolean }>({
    url: `${base}/autossl`,
    title: t('Memperbarui sertifikat', 'Renewing certificate'),
    successMessage: t('Sertifikat diperbarui', 'Certificate renewed'),
    refresh: [base],
  });
  const toggle = useApiMutation<{ c: Certificate; value: boolean }>({
    method: 'PATCH',
    url: (v) => `${base}/certificates/${v.c.id}`,
    body: (v) => ({ auto_renew: v.value }),
    invalidate: [base],
    success: { id: 'Berhasil menyimpan perpanjangan otomatis', en: 'Auto-renew saved' },
  });
  const del = useApiMutation<number>({
    method: 'DELETE',
    url: (id) => `${base}/certificates/${id}`,
    invalidate: [base, `/api/accounts/${accountId}`],
    success: { id: 'Berhasil menghapus sertifikat', en: 'Certificate deleted' },
  });

  const confirmDelete = (c: Pick<Certificate, 'id' | 'domain'>) =>
    void confirm({
      title: t(`Hapus sertifikat ${c.domain}?`, `Delete the certificate for ${c.domain}?`),
      description: t('Situs kembali hanya bisa diakses lewat HTTP (tanpa gembok) sampai Anda memasang sertifikat baru. Tindakan ini tidak bisa dibatalkan.', 'The site will only be reachable over HTTP (no padlock) until you install a new certificate. This cannot be undone.'),
      danger: true,
      confirmLabel: t('Hapus sertifikat', 'Delete certificate'),
      typeToConfirm: c.domain ?? undefined,
      onConfirm: () => del.mutateAsync(c.id),
    });

  const columns: Column<Certificate>[] = [
    { key: 'domain', header: 'Domain', sortable: true, primary: true, render: (c) => <span className="font-medium">{c.domain}</span> },
    { key: 'status', header: 'Status', render: (c) => <CertStatusBadge status={c.status} /> },
    { key: 'names', header: t('Mencakup', 'Covers'), hideBelowLg: true, render: (c) => <NamesList names={c.names} /> },
    { key: 'kind', header: t('Jenis', 'Type'), sortable: true, hideBelowLg: true, render: (c) => <KindBadge cert={c} /> },
    { key: 'issuer', header: t('Penerbit', 'Issuer'), hideBelowLg: true, render: (c) => <IssuerCell cert={c} /> },
    { key: 'not_after', header: t('Berlaku sampai', 'Valid until'), sortable: true, render: (c) => <ExpiryCell cert={c} /> },
    {
      key: 'auto_renew',
      header: t('Perpanjang otomatis', 'Auto-renew'),
      render: (c) =>
        c.kind === 'autossl' ? (
          <span onClick={(e) => e.stopPropagation()}><Switch size="sm" aria-label={t(`Perpanjang otomatis ${c.domain}`, `Auto-renew ${c.domain}`)} checked={c.auto_renew} onCheckedChange={(v) => toggle.mutate({ c, value: v })} /></span>
        ) : (
          <span className="text-fg-subtle">-</span>
        ),
    },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={FileBadge}
        title={t('Sertifikat', 'Certificates')}
        description={t('Semua sertifikat yang terpasang di domain Anda. Pasang sertifikat dari penerbit lain atau buat self-signed untuk uji coba.', 'All certificates installed on your domains. Install one from another issuer or create a self-signed one for testing.')}
        back={{ to: hostingPath(accountId, 'ssl'), label: t('Status SSL/TLS', 'SSL/TLS Status') }}
        actions={
          <>
            <Button variant="outline" icon={ShieldAlert} onClick={() => setSelfSigned(true)}>{t('Buat self-signed', 'Create self-signed')}</Button>
            <Button icon={ShieldPlus} onClick={() => setInstall({ open: true })}>{t('Pasang sertifikat', 'Install certificate')}</Button>
          </>
        }
      />
      <DataTable
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari domain…', 'Search domains…')}
        onRowClick={(c) => setDetailId(c.id)}
        rowActions={(c) => [
          { label: t('Lihat detail', 'View details'), icon: Eye, onSelect: () => setDetailId(c.id) },
          { label: t('Perbarui sekarang', 'Renew now'), icon: RefreshCw, hidden: c.kind !== 'autossl', onSelect: () => run.start.mutate({ domain_ids: [c.domain_id!], force: true }) },
          { label: t('Ganti dengan sertifikat sendiri', 'Replace with own certificate'), icon: KeyRound, hidden: c.kind === 'autossl', onSelect: () => setInstall({ open: true, domainId: c.domain_id }) },
          { label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true, onSelect: () => confirmDelete(c) },
        ]}
        empty={{
          icon: FileBadge,
          title: t('Belum ada sertifikat', 'No certificates yet'),
          description: t('Mulai dari AutoSSL untuk SSL gratis dengan satu klik, atau pasang sertifikat yang Anda beli.', 'Start with AutoSSL for free SSL in one click, or install a certificate you bought.'),
          action: <Button to={hostingPath(accountId, 'ssl')}>{t('Buka Status SSL/TLS', 'Open SSL/TLS Status')}</Button>,
          secondary: <Button variant="outline" icon={ShieldPlus} onClick={() => setInstall({ open: true })}>{t('Pasang sertifikat', 'Install certificate')}</Button>,
        }}
      />
      <CertDetailSheet accountId={accountId} certId={detailId} onClose={() => setDetailId(null)} onDelete={(c) => { setDetailId(null); confirmDelete(c); }} />
      <InstallCertDialog accountId={accountId} open={install.open} initialDomainId={install.domainId} onOpenChange={(o) => setInstall({ open: o })} />
      <SelfSignedDialog accountId={accountId} open={selfSigned} onOpenChange={setSelfSigned} />
      {run.node}
    </div>
  );
}
