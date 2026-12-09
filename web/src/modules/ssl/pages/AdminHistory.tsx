import { History } from 'lucide-react';
import { PageHeader } from '@/components/ui';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { HistoryTable } from '../components/HistoryTable';

export default function AdminHistory() {
  return (
    <div className="grid gap-6">
      <PageHeader
        icon={History}
        title={t('Riwayat Penerbitan SSL', 'SSL Issuance History')}
        description={t('Catatan semua penerbitan, perpanjangan dan pemasangan sertifikat. Klik baris untuk melihat log acme.sh saat gagal.', 'A log of every issue, renewal and install. Click a row to see the acme.sh log for failures.')}
        back={{ to: adminPath('ssl'), label: 'SSL/TLS' }}
      />
      <HistoryTable url="/api/admin/ssl/history" admin />
    </div>
  );
}
