import { CheckCircle2, CircleAlert } from 'lucide-react';
import { Alert, Button, Dialog, ErrorState, Skeleton } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useApi } from '@/lib/query';

interface DnsCheck {
  domain: string;
  ready: boolean;
  items: { name: string; ok: boolean; reason: string; addresses: string[]; expected: string[]; message: string | null; assumed?: boolean }[];
}

const REASON: Record<string, () => string> = {
  ok: () => t('Mengarah ke server ini', 'Points to this server'),
  no_record: () => t('Belum ada record DNS', 'No DNS record yet'),
  wrong_ip: () => t('Mengarah ke server lain', 'Points to another server'),
  lookup_failed: () => t('Pencarian DNS gagal', 'DNS lookup failed'),
};

/** DNS readiness check before AutoSSL (HTTP-01 needs the names to point here). */
export function DnsCheckDialog({ accountId, domainId, onClose, dnsLink }: { accountId: number; domainId: number | null; onClose: () => void; dnsLink?: string }) {
  const q = useApi<DnsCheck>(domainId ? `/api/accounts/${accountId}/ssl/domains/${domainId}/dns-check` : null, { staleTime: 0 });
  const d = q.data;
  return (
    <Dialog
      open={domainId !== null}
      onOpenChange={(o) => !o && onClose()}
      title={t('Cek kesiapan DNS', 'DNS readiness check')}
      description={d?.domain}
      size="lg"
      footer={
        <>
          {dnsLink && <Button variant="outline" to={dnsLink}>{t('Buka pengaturan DNS', 'Open DNS settings')}</Button>}
          <Button variant="outline" onClick={() => q.refetch()} loading={q.isFetching}>{t('Cek ulang', 'Check again')}</Button>
          <Button onClick={onClose}>{t('Tutup', 'Close')}</Button>
        </>
      }
    >
      {q.isLoading && <div className="grid gap-2"><Skeleton className="h-12" /><Skeleton className="h-12" /></div>}
      {q.error && <ErrorState error={q.error} onRetry={() => q.refetch()} />}
      {d && (
        <div className="grid gap-4">
          {d.ready ? (
            <Alert tone="success" title={t('DNS sudah siap', 'DNS is ready')}>{t('Semua nama mengarah ke server ini. AutoSSL bisa dijalankan.', 'All names point to this server. AutoSSL can run.')}</Alert>
          ) : (
            <Alert tone="warning" title={t('DNS belum siap', 'DNS is not ready')}>
              {t('Nama yang belum mengarah ke server ini tidak akan masuk ke sertifikat. Perubahan DNS bisa butuh beberapa menit hingga jam.', 'Names that do not point to this server are left out of the certificate. DNS changes can take minutes to hours.')}
            </Alert>
          )}
          <ul className="grid gap-2">
            {d.items.map((i) => (
              <li key={i.name} className="flex gap-3 rounded-lg border border-line p-3">
                {i.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden /> : <CircleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />}
                <div className="min-w-0 text-sm">
                  <div className="font-mono font-medium">{i.name}</div>
                  <div className="text-fg-muted">{i.message ?? (REASON[i.reason] ?? (() => i.reason))()}{i.assumed ? ` (${t('diasumsikan', 'assumed')})` : ''}</div>
                  {!i.ok && (i.addresses.length > 0 || i.expected.length > 0) && (
                    <div className="mt-1 font-mono text-xs text-fg-subtle">
                      {t('Saat ini', 'Now')}: {i.addresses.join(', ') || '-'} · {t('Seharusnya', 'Expected')}: {i.expected.join(', ') || '-'}
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Dialog>
  );
}
