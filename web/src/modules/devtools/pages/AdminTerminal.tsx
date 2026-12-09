import { TerminalSquare } from 'lucide-react';
import { PageHeader } from '@/components/ui';
import { t } from '@/lib/i18n';
import { TerminalPanel } from '../components/TerminalPanel';

export default function AdminTerminal() {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <PageHeader
        icon={TerminalSquare}
        title={t('Terminal Root', 'Root terminal')}
        description={t('Shell administrator di server ini. Hanya super admin; setiap sesi dicatat.', 'Administrator shell on this server. Super admin only; every session is logged.')}
      />
      <TerminalPanel base="/api/admin/terminal" admin />
    </div>
  );
}
