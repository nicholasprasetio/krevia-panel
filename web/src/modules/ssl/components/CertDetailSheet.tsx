import { Download, Trash2 } from 'lucide-react';
import { Alert, Button, CodeBlock, KeyValueList, PageLoader, Sheet, ErrorState, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui';
import { formatDateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi } from '@/lib/query';
import { PROVIDER_LABEL, type CertDetail } from '../api';
import { CertStatusBadge, ExpiryCell, KindBadge, NamesList } from './common';

function downloadText(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/x-pem-file' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/** Certificate detail (facts + PEM texts). Never shows the private key. */
export function CertDetailSheet({ accountId, certId, onClose, onDelete }: { accountId: number; certId: number | null; onClose: () => void; onDelete?: (c: CertDetail) => void }) {
  const q = useApi<CertDetail>(certId ? `/api/accounts/${accountId}/ssl/certificates/${certId}` : null);
  const c = q.data;
  return (
    <Sheet
      open={certId !== null}
      onOpenChange={(v) => !v && onClose()}
      title={c?.domain ?? t('Detail sertifikat', 'Certificate details')}
      description={c ? <CertStatusBadge status={c.status} /> : undefined}
      size="lg"
      footer={
        c && onDelete ? (
          <Button variant="danger-outline" icon={Trash2} onClick={() => onDelete(c)}>{t('Hapus sertifikat', 'Delete certificate')}</Button>
        ) : undefined
      }
    >
      {q.isLoading && <PageLoader />}
      {q.error && <ErrorState error={q.error} onRetry={() => q.refetch()} />}
      {c && (
        <div className="grid gap-5">
          {c.simulated && (
            <Alert tone="info" title={t('Sertifikat simulasi', 'Simulated certificate')}>
              {t('Dibuat oleh CA contoh (Krevia Simulated CA) untuk mode demo, jadi browser tidak akan mempercayainya.', 'Issued by a sample CA (Krevia Simulated CA) in demo mode, so browsers will not trust it.')}
            </Alert>
          )}
          {c.last_error && <Alert tone="danger" title={t('Kesalahan terakhir', 'Last error')}>{c.last_error}</Alert>}
          {!c.chain_complete && (
            <Alert tone="warning" title={t('Rantai sertifikat belum lengkap', 'Certificate chain incomplete')}>
              {t('Sebagian browser atau aplikasi bisa menolak koneksi. Pasang ulang dengan CA bundle dari penerbit.', 'Some browsers or apps may reject the connection. Reinstall with the CA bundle from the issuer.')}
            </Alert>
          )}
          <KeyValueList
            columns={1}
            dense
            items={[
              { label: t('Domain tercakup', 'Covered names'), value: <NamesList names={c.names} max={20} /> },
              { label: t('Jenis', 'Type'), value: <KindBadge cert={c} /> },
              { label: t('Berlaku sampai', 'Valid until'), value: <ExpiryCell cert={c} /> },
              { label: t('Berlaku sejak', 'Valid from'), value: formatDateTime(c.not_before) },
              { label: t('Penerbit', 'Issuer'), value: [c.issuer_org, c.issuer_cn].filter(Boolean).join(' / ') || '-' },
              { label: t('Penyedia', 'Provider'), value: PROVIDER_LABEL[c.provider] ?? c.provider },
              { label: t('Kunci', 'Key'), value: `${c.key_type.toUpperCase()} ${c.key_bits}` },
              { label: t('Perpanjang otomatis', 'Auto-renew'), value: c.auto_renew ? t('Ya', 'Yes') : t('Tidak', 'No') },
              { label: t('Terakhir diperbarui', 'Last renewed'), value: c.last_renewed_at ? formatDateTime(c.last_renewed_at) : '-' },
              { label: t('Nomor seri', 'Serial'), value: c.serial ?? '-', mono: true, copy: c.serial ?? undefined },
              { label: 'SHA-256', value: c.fingerprint_sha256 ?? '-', mono: true, copy: c.fingerprint_sha256 ?? undefined },
              { label: t('Lokasi file', 'File paths'), value: c.files ? `${c.files.fullchain}\n${c.files.privkey}` : '', mono: true, hidden: !c.files },
            ]}
          />
          <Tabs defaultValue="cert">
            <TabsList variant="pills">
              <TabsTrigger value="cert">{t('Sertifikat', 'Certificate')}</TabsTrigger>
              <TabsTrigger value="chain">{t('Rantai CA', 'CA chain')}</TabsTrigger>
              <TabsTrigger value="full">Fullchain</TabsTrigger>
            </TabsList>
            {([['cert', c.certificate_pem, 'certificate.pem'], ['chain', c.chain_pem, 'chain.pem'], ['full', c.fullchain_pem, 'fullchain.pem']] as const).map(([k, pem, file]) => (
              <TabsContent key={k} value={k} className="grid gap-3 pt-4">
                <CodeBlock code={pem || '-'} maxHeight="260px" />
                {pem && <div><Button size="sm" variant="outline" icon={Download} onClick={() => downloadText(`${c.domain ?? 'cert'}-${file}`, pem)}>{t('Unduh .pem', 'Download .pem')}</Button></div>}
              </TabsContent>
            ))}
          </Tabs>
          <p className="text-xs text-fg-subtle">{t('Kunci pribadi tidak pernah ditampilkan di panel.', 'The private key is never shown in the panel.')}</p>
        </div>
      )}
    </Sheet>
  );
}
