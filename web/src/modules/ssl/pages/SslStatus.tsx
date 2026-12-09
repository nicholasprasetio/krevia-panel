import { Eye, Globe, KeyRound, LockKeyhole, Network, RefreshCw, ShieldCheck, ShieldOff, ShieldPlus, Trash2, Zap } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Alert, Badge, Button, confirm, DataTable, PageHeader, Switch, Tabs, TabsList, TabsTrigger, Tooltip, type Column } from '@/components/ui';
import { t } from '@/lib/i18n';
import { hasPage, hostingPath, useAccount, useAccountId } from '@/lib/modules';
import { isJobFinished, useApiMutation, useListQuery } from '@/lib/query';
import type { StatusItem, StatusResponse } from '../api';
import { CertDetailSheet } from '../components/CertDetailSheet';
import { CertStatusBadge, ExpiryCell, KindBadge } from '../components/common';
import { DnsCheckDialog } from '../components/DnsCheckDialog';
import InstallCertDialog from '../components/InstallCertDialog';
import { useSslJob } from '../components/JobRunner';
import SelfSignedDialog from '../components/SelfSignedDialog';

const TYPE_LABEL: Record<string, () => string> = {
  primary: () => t('Utama', 'Primary'),
  addon: () => 'Addon',
  subdomain: () => 'Subdomain',
  alias: () => 'Alias',
};

export default function SslStatus() {
  const accountId = useAccountId();
  const { account } = useAccount();
  const base = `/api/accounts/${accountId}/ssl`;
  const list = useListQuery<StatusItem>(`${base}/status`, { perPage: 20, status: '' });
  const meta = list.data as unknown as StatusResponse | undefined;
  const auto = meta?.autossl;
  const summary = meta?.summary;
  const suspended = account?.status === 'suspended';

  const [detailId, setDetailId] = useState<number | null>(null);
  const [dnsId, setDnsId] = useState<number | null>(null);
  const [install, setInstall] = useState<{ open: boolean; domainId?: number | null }>({ open: false });
  const [selfSigned, setSelfSigned] = useState<{ open: boolean; domainId?: number | null }>({ open: false });

  const run = useSslJob<{ domain_ids?: number[]; force?: boolean; replace_custom?: boolean }>({
    url: `${base}/autossl`,
    title: t('Menjalankan AutoSSL', 'Running AutoSSL'),
    successMessage: t('AutoSSL selesai', 'AutoSSL finished'),
    refresh: [base],
  });

  // Attach to an AutoSSL run that is already in progress (e.g. started by the daily timer).
  const runningJob = auto?.job && !isJobFinished(auto.job) ? auto.job : null;
  useEffect(() => {
    if (runningJob && !run.running) run.attach(runningJob.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runningJob?.id]);

  const canAuto = !!auto?.feature_enabled && !auto?.blocked_reason && !suspended;

  const toggleHttps = useApiMutation<{ item: StatusItem; value: boolean }>({
    method: 'PATCH',
    url: (v) => `/api/accounts/${accountId}/domains/${v.item.domain_id}`,
    body: (v) => ({ force_https: v.value }),
    invalidate: [base],
    success: { id: 'Berhasil menyimpan pengaturan HTTPS', en: 'HTTPS setting saved' },
  });
  const exclude = useApiMutation<{ item: StatusItem; enabled: boolean }>({
    method: 'PUT',
    url: (v) => `${base}/domains/${v.item.domain_id}/autossl`,
    body: (v) => ({ enabled: v.enabled }),
    invalidate: [base],
    success: { id: 'Berhasil menyimpan pengaturan AutoSSL', en: 'AutoSSL setting saved' },
  });
  const del = useApiMutation<number>({
    method: 'DELETE',
    url: (id) => `${base}/certificates/${id}`,
    invalidate: [base, `/api/accounts/${accountId}`],
    success: { id: 'Berhasil menghapus sertifikat', en: 'Certificate deleted' },
  });

  const issue = async (item: StatusItem) => {
    const custom = item.certificate?.kind === 'custom' && item.status !== 'expired';
    if (custom && !(await confirm({
      title: t(`Ganti sertifikat kustom ${item.domain}?`, `Replace custom certificate for ${item.domain}?`),
      description: t('Sertifikat kustom Anda yang masih berlaku akan diganti sertifikat gratis dari AutoSSL.', 'Your still-valid custom certificate will be replaced by a free AutoSSL certificate.'),
      confirmLabel: t('Ganti dengan AutoSSL', 'Replace with AutoSSL'),
    }))) return;
    run.start.mutate({ domain_ids: [item.domain_id], force: true, replace_custom: custom });
  };

  const confirmDelete = (item: StatusItem) =>
    void confirm({
      title: t(`Hapus sertifikat ${item.domain}?`, `Delete the certificate for ${item.domain}?`),
      description: t('Situs kembali hanya bisa diakses lewat HTTP (tanpa gembok) sampai Anda memasang sertifikat baru. Tindakan ini tidak bisa dibatalkan.', 'The site will only be reachable over HTTP (no padlock) until you install a new certificate. This cannot be undone.'),
      danger: true,
      confirmLabel: t('Hapus sertifikat', 'Delete certificate'),
      typeToConfirm: item.domain,
      onConfirm: () => del.mutateAsync(item.certificate!.id),
    });

  const columns: Column<StatusItem>[] = [
    {
      key: 'domain',
      header: 'Domain',
      primary: true,
      sortable: false,
      render: (d) => (
        <div className="grid min-w-0 gap-0.5 whitespace-normal">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{d.domain}</span>
            <Badge size="sm" outline tone="neutral">{(TYPE_LABEL[d.type] ?? (() => d.type))()}</Badge>
          </span>
          {d.covered_by && <span className="text-xs font-normal text-fg-subtle">{t(`Memakai sertifikat ${d.covered_by}`, `Uses the certificate of ${d.covered_by}`)}</span>}
        </div>
      ),
    },
    { key: 'status', header: 'Status', render: (d) => <CertStatusBadge status={d.status} /> },
    {
      key: 'certificate',
      header: t('Penerbit', 'Issuer'),
      hideBelowLg: true,
      render: (d) =>
        d.certificate ? (
          <div className="grid gap-1">
            <span className="text-sm">{d.certificate.issuer_org || d.certificate.issuer_cn || '-'}</span>
            <KindBadge cert={d.certificate} />
          </div>
        ) : (
          <span className="text-fg-subtle">-</span>
        ),
    },
    { key: 'not_after', header: t('Berlaku sampai', 'Valid until'), render: (d) => (d.certificate ? <ExpiryCell cert={d.certificate} /> : <span className="text-fg-subtle">-</span>) },
    {
      key: 'force_https',
      header: (
        <span className="inline-flex items-center gap-1">
          {t('Wajib HTTPS', 'Force HTTPS')}
        </span>
      ),
      hideOnMobile: false,
      render: (d) =>
        d.covered_by ? (
          <span className="text-fg-subtle">-</span>
        ) : (
          <Tooltip content={d.ssl_enabled ? t('Alihkan semua pengunjung HTTP ke HTTPS', 'Redirect all HTTP visitors to HTTPS') : t('Pasang sertifikat dulu', 'Install a certificate first')}>
            <span className="inline-flex" onClick={(e) => e.stopPropagation()}>
              <Switch
                size="sm"
                aria-label={t(`Wajib HTTPS untuk ${d.domain}`, `Force HTTPS for ${d.domain}`)}
                checked={d.force_https}
                disabled={!d.ssl_enabled || suspended || toggleHttps.isPending}
                onCheckedChange={(v) => toggleHttps.mutate({ item: d, value: v })}
              />
            </span>
          </Tooltip>
        ),
    },
    {
      key: 'actions',
      header: '',
      align: 'right',
      render: (d) => {
        if (d.covered_by) return null;
        const needs = d.status === 'none' || d.status === 'expired' || d.status === 'selfsigned' || d.status === 'expiring';
        const label = d.status === 'none' ? t('Pasang SSL', 'Get SSL') : t('Perbarui', 'Renew');
        return needs && canAuto && !d.autossl.excluded ? (
          <Button size="sm" variant={d.status === 'none' || d.status === 'expired' ? 'primary' : 'outline'} icon={d.status === 'none' ? ShieldPlus : RefreshCw} loading={run.running} onClick={(e) => { e.stopPropagation(); void issue(d); }}>
            {label}
          </Button>
        ) : null;
      },
    },
  ];

  const hasDomains = (meta?.summary?.total ?? list.total) > 0;
  const filters: [string, string, number | undefined][] = [
    ['', t('Semua', 'All'), summary?.total],
    ['valid', t('Aktif', 'Valid'), summary?.valid],
    ['expiring', t('Segera berakhir', 'Expiring'), summary?.expiring],
    ['expired', t('Kedaluwarsa', 'Expired'), summary?.expired],
    ['selfsigned', 'Self-signed', summary?.selfsigned],
    ['none', t('Tanpa SSL', 'No SSL'), summary?.none],
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={LockKeyhole}
        title={t('Status SSL/TLS', 'SSL/TLS Status')}
        description={t('Gembok hijau membuat situs Anda aman dan lebih dipercaya pengunjung serta Google. Sertifikat gratis dipasang dan diperpanjang otomatis.', 'The padlock keeps your site secure and trusted by visitors and Google. Free certificates are installed and renewed automatically.')}
        actions={
          <>
            <Button variant="outline" icon={KeyRound} to={hostingPath(accountId, 'ssl/keys')}>{t('Kunci & CSR', 'Keys & CSR')}</Button>
            <Button variant="outline" icon={ShieldPlus} to={hostingPath(accountId, 'ssl/certificates')}>{t('Sertifikat', 'Certificates')}</Button>
            {auto?.feature_enabled && (
              <Button icon={Zap} loading={run.running} disabled={!canAuto} onClick={() => run.start.mutate({})}>
                {t('Jalankan AutoSSL', 'Run AutoSSL')}
              </Button>
            )}
          </>
        }
      />

      {meta && auto && !auto.feature_enabled && (
        <Alert tone="info" title={t('AutoSSL tidak termasuk di paket Anda', 'AutoSSL is not included in your package')}>
          {t('Anda tetap bisa memasang sertifikat sendiri atau membuat self-signed. Hubungi penyedia hosting untuk upgrade paket.', 'You can still install your own certificate or create a self-signed one. Contact your host to upgrade your package.')}
        </Alert>
      )}
      {meta && auto?.feature_enabled && auto.blocked_reason && (
        <Alert tone="warning" title={t('AutoSSL sedang tidak bisa dijalankan', 'AutoSSL cannot run right now')}>{auto.blocked_reason}</Alert>
      )}
      {meta && auto?.feature_enabled && !auto.blocked_reason && auto.provider_trusted === false && (
        <Alert tone="warning" title={t('Penyedia uji coba aktif', 'Test provider active')}>
          {t(`Server memakai ${auto.provider_label}; sertifikatnya tidak dipercaya browser. Hubungi administrator.`, `The server uses ${auto.provider_label}; its certificates are not trusted by browsers. Contact your administrator.`)}
        </Alert>
      )}
      {summary && summary.expired > 0 && (
        <Alert tone="danger" title={t(`${summary.expired} sertifikat sudah kedaluwarsa`, `${summary.expired} certificate(s) expired`)}>
          {t('Pengunjung melihat peringatan keamanan di browser. Klik Perbarui pada domain terkait.', 'Visitors see a browser security warning. Click Renew on the affected domain.')}
        </Alert>
      )}

      <Tabs value={String(list.params.status ?? '')} onValueChange={(v) => list.setParams({ status: v })}>
        <TabsList variant="pills" className="flex-wrap">
          {filters.map(([v, label, n]) => (
            <TabsTrigger key={v || 'all'} value={v} count={n}>{label}</TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      <DataTable
        list={list}
        columns={columns}
        rowKey={(d) => d.domain_id}
        searchable
        searchPlaceholder={t('Cari domain…', 'Search domains…')}
        onRowClick={(d) => d.certificate && setDetailId(d.certificate.id)}
        rowActions={(d) => [
          { label: t('Lihat sertifikat', 'View certificate'), icon: Eye, hidden: !d.certificate, onSelect: () => setDetailId(d.certificate!.id) },
          { label: t('Cek DNS', 'Check DNS'), icon: Network, hidden: !!d.covered_by, onSelect: () => setDnsId(d.domain_id) },
          { label: t('Jalankan AutoSSL', 'Run AutoSSL'), icon: Zap, hidden: !!d.covered_by || !canAuto || d.autossl.excluded, onSelect: () => void issue(d), separator: true },
          { label: t('Pasang sertifikat sendiri', 'Install own certificate'), icon: KeyRound, hidden: !!d.covered_by, onSelect: () => setInstall({ open: true, domainId: d.domain_id }) },
          { label: t('Buat self-signed', 'Create self-signed'), icon: ShieldCheck, hidden: !!d.covered_by, onSelect: () => setSelfSigned({ open: true, domainId: d.domain_id }) },
          {
            label: d.autossl.excluded ? t('Sertakan di AutoSSL', 'Include in AutoSSL') : t('Kecualikan dari AutoSSL', 'Exclude from AutoSSL'),
            icon: ShieldOff,
            hidden: !!d.covered_by || !auto?.feature_enabled,
            onSelect: () => exclude.mutate({ item: d, enabled: d.autossl.excluded }),
          },
          { label: t('Pengaturan domain', 'Domain settings'), icon: Globe, hidden: !hasPage('hosting', 'domains'), to: hostingPath(accountId, 'domains') },
          { label: t('Hapus sertifikat', 'Delete certificate'), icon: Trash2, danger: true, separator: true, hidden: !d.certificate || !!d.covered_by, onSelect: () => confirmDelete(d) },
        ]}
        empty={
          hasDomains
            ? undefined
            : {
                icon: LockKeyhole,
                title: t('Belum ada domain', 'No domains yet'),
                description: t('Tambahkan domain lebih dulu, lalu SSL gratis bisa dipasang dengan satu klik.', 'Add a domain first, then free SSL can be installed in one click.'),
                action: hasPage('hosting', 'domains') ? <Button to={hostingPath(accountId, 'domains')}>{t('Kelola domain', 'Manage domains')}</Button> : undefined,
              }
        }
      />

      {auto && (
        <p className="text-sm text-fg-muted">
          {t(`Penyedia: ${auto.provider_label}. Sertifikat diperpanjang otomatis ${auto.renew_days_before} hari sebelum berakhir.`, `Provider: ${auto.provider_label}. Certificates renew automatically ${auto.renew_days_before} days before they expire.`)}{' '}
          <Link className="font-medium text-primary-text hover:underline" to={hostingPath(accountId, 'ssl/history')}>{t('Lihat riwayat', 'View history')}</Link>
        </p>
      )}

      <CertDetailSheet accountId={accountId} certId={detailId} onClose={() => setDetailId(null)} onDelete={(c) => { setDetailId(null); const item = list.items.find((i) => i.certificate?.id === c.id); if (item) confirmDelete(item); }} />
      <DnsCheckDialog accountId={accountId} domainId={dnsId} onClose={() => setDnsId(null)} dnsLink={hasPage('hosting', 'dns') ? hostingPath(accountId, 'dns') : undefined} />
      <InstallCertDialog accountId={accountId} open={install.open} initialDomainId={install.domainId} onOpenChange={(o) => setInstall({ open: o })} />
      <SelfSignedDialog accountId={accountId} open={selfSigned.open} initialDomainId={selfSigned.domainId} onOpenChange={(o) => setSelfSigned({ open: o })} />
      {run.node}
    </div>
  );
}
