import { Gauge, Plus, Users } from 'lucide-react';
import { Button, Card, CardContent, CardHeader, ErrorState, KeyValueList, PageHeader, PageLoader } from '@/components/ui';
import { formatMB } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { useApi } from '@/lib/query';
import { can } from '@/lib/auth';
import type { ResellerUsage } from '../api';
import { UsageBlock } from '../components/Shared';

/** A reseller's own quota: how much of the limits set by the super admin is used. */
export default function MyUsage() {
  const q = useApi<ResellerUsage>('/api/admin/resellers/me/usage');
  if (q.isLoading) return <PageLoader />;
  const u = q.data;
  if (q.error || !u) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const l = u.limits;
  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Gauge}
        title={t('Kuota Saya', 'My Quota')}
        description={t('Seberapa banyak jatah hosting Anda yang sudah terpakai. Jika hampir penuh, hubungi penyedia layanan untuk menaikkan batas.', 'How much of your hosting allowance is used. If it is nearly full, ask your provider to raise the limits.')}
        actions={can('accounts.create') ? <Button icon={Plus} to={adminPath('accounts/new')}>{t('Buat akun hosting', 'Create hosting account')}</Button> : undefined}
      />
      <Card>
        <CardHeader icon={Gauge} title={t('Pemakaian', 'Usage')} actions={<span className="inline-flex items-center gap-1.5 text-sm text-fg-muted"><Users className="size-4" aria-hidden />{u.customers} {t('pelanggan', 'customers')}</span>} />
        <CardContent><UsageBlock usage={u} /></CardContent>
      </Card>
      <Card>
        <CardHeader title={t('Batas Anda', 'Your limits')} />
        <CardContent>
          <KeyValueList
            columns={2}
            items={[
              { label: t('Maksimum akun hosting', 'Max hosting accounts'), value: l.max_accounts > 0 ? l.max_accounts : t('Tak terbatas', 'Unlimited') },
              { label: t('Total disk', 'Total disk'), value: formatMB(l.disk_mb, { zeroIsUnlimited: true }) },
              { label: t('Total bandwidth / bulan', 'Total bandwidth / month'), value: formatMB(l.bandwidth_mb, { zeroIsUnlimited: true }) },
              { label: 'Overselling', value: l.overselling ? t('Diizinkan', 'Allowed') : t('Tidak diizinkan', 'Not allowed') },
              { label: t('Paket yang boleh dipakai', 'Allowed packages'), value: l.allowed_packages.length ? t(`${l.allowed_packages.length} paket tertentu`, `${l.allowed_packages.length} specific package(s)`) : t('Semua paket', 'All packages') },
            ]}
          />
        </CardContent>
      </Card>
    </div>
  );
}
