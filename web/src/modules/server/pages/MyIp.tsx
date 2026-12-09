import { Network } from 'lucide-react';
import { Alert, Badge, Card, CardContent, CardHeader, ErrorState, KeyValueList, PageHeader, Skeleton } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useAccountId } from '@/lib/modules';
import { useApi } from '@/lib/query';

interface MyIpData { address: string; dedicated: boolean; shared_with: number; server_ip: string }

export default function MyIp() {
  const accountId = useAccountId();
  const q = useApi<MyIpData>(`/api/accounts/${accountId}/ip`);
  const d = q.data;
  return (
    <div className="grid gap-6">
      <PageHeader icon={Network} title={t('Alamat IP', 'IP address')} description={t('Alamat IP yang dipakai website dan email akun hosting Anda.', 'The IP address used by your hosting account websites and email.')} />
      {q.error ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !d ? (
        <Skeleton className="h-48 w-full" />
      ) : (
        <>
          <Card>
            <CardHeader icon={Network} title={t('IP akun Anda', 'Your account IP')} actions={<Badge tone={d.dedicated ? 'success' : 'info'}>{d.dedicated ? t('IP khusus', 'Dedicated IP') : t('IP bersama', 'Shared IP')}</Badge>} />
            <CardContent>
              <KeyValueList
                items={[
                  { label: t('Alamat IP', 'IP address'), value: d.address, mono: true, copy: d.address },
                  { label: t('Alamat IP server', 'Server IP address'), value: d.server_ip, mono: true, copy: d.server_ip },
                  { label: t('Dipakai bersama', 'Shared with'), value: d.dedicated ? t('Tidak ada, hanya akun Anda', 'No one, only your account') : t(`${d.shared_with} akun`, `${d.shared_with} accounts`) },
                ]}
              />
              <p className="mt-4 text-sm text-fg-muted">{t('Jika DNS domain Anda dikelola di tempat lain, arahkan record A-nya ke alamat IP akun Anda.', 'If your domain DNS is managed elsewhere, point its A record to your account IP address.')}</p>
            </CardContent>
          </Card>
          {!d.dedicated && <Alert tone="info">{t('Butuh IP khusus, misalnya untuk sertifikat SSL tertentu atau toko online? Hubungi penyedia hosting Anda.', 'Need a dedicated IP, for example for a special SSL setup or an online shop? Contact your hosting provider.')}</Alert>}
        </>
      )}
    </div>
  );
}
