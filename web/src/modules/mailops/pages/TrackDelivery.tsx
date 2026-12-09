import { Send } from 'lucide-react';
import { PageHeader } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useAccountId } from '@/lib/modules';
import { DeliveryLog } from '../components/DeliveryLog';

export default function TrackDelivery() {
  const accountId = useAccountId();
  const base = `/api/accounts/${accountId}/track-delivery`;
  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Send}
        title={t('Lacak pengiriman', 'Track delivery')}
        description={t('Cek apakah email Anda sampai ke tujuan, tertunda, atau ditolak, lengkap dengan alasannya.', 'Check whether your email arrived, was delayed or was rejected, with the reason why.')}
      />
      <DeliveryLog base={base} detailBase={base} accountId={accountId} />
    </div>
  );
}
