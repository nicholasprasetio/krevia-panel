import { TerminalSquare } from 'lucide-react';
import { PageHeader } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useAccountId } from '@/lib/modules';
import { TerminalPanel } from '../components/TerminalPanel';

export default function TerminalPage() {
  const accountId = useAccountId();
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <PageHeader
        icon={TerminalSquare}
        title={t('Terminal', 'Terminal')}
        description={t('Jalankan perintah langsung di akun hosting Anda dari browser, tanpa perlu aplikasi SSH.', 'Run commands on your hosting account straight from the browser, no SSH app needed.')}
      />
      <TerminalPanel base={`/api/accounts/${accountId}/terminal`} />
    </div>
  );
}
