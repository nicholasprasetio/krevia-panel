import { Send } from 'lucide-react';
import { PageHeader } from '@/components/ui';
import { t } from '@/lib/i18n';
import { invalidate, useApiMutation } from '@/lib/query';
import { DeliveryLog } from '../components/DeliveryLog';

export default function AdminDeliveries() {
  const refresh = useApiMutation<void, { lines: number; parsed: number; stored: number }>({
    url: '/api/admin/mail/log/refresh',
    onSuccess: () => invalidate('/api/admin/mail/deliveries'),
    success: (r) => ({ id: `Berhasil membaca log: ${r.stored} pengiriman baru`, en: `Log read successfully: ${r.stored} new deliveries` }),
  });
  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Send}
        title={t('Lacak pengiriman', 'Track delivery')}
        description={t('Riwayat email dari semua akun hosting yang Anda kelola. Klik satu baris untuk melihat alasan lengkapnya.', 'Email history for every hosting account you manage. Click a row for the full reason.')}
      />
      <DeliveryLog base="/api/admin/mail/deliveries" admin onRefreshLog={() => refresh.mutate()} refreshing={refresh.isPending} />
    </div>
  );
}
