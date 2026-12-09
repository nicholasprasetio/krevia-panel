import { History } from 'lucide-react';
import { PageHeader } from '@/components/ui';
import { t } from '@/lib/i18n';
import { hostingPath, useAccountId } from '@/lib/modules';
import { HistoryTable } from '../components/HistoryTable';

export default function SslHistory() {
  const accountId = useAccountId();
  return (
    <div className="grid gap-6">
      <PageHeader
        icon={History}
        title={t('Riwayat SSL', 'SSL history')}
        description={t('Catatan penerbitan, perpanjangan dan pemasangan sertifikat di akun ini. Klik baris untuk melihat detail kegagalan.', 'A log of certificate issues, renewals and installs on this account. Click a row to see failure details.')}
        back={{ to: hostingPath(accountId, 'ssl'), label: t('Status SSL/TLS', 'SSL/TLS Status') }}
      />
      <HistoryTable url={`/api/accounts/${accountId}/ssl/history`} />
    </div>
  );
}
