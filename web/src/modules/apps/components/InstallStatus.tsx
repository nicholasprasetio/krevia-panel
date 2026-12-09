import { Badge } from '@/components/ui';
import { tm } from '@/lib/i18n';
import { STATUS_LABELS, type Install } from '../api';

/** Status pill of an installation (with an "update available" hint handled by the caller). */
export function InstallStatus({ install }: { install: Pick<Install, 'status' | 'error'> }) {
  const s = install.status;
  const label = tm(STATUS_LABELS[s] ?? { id: s, en: s });
  if (s === 'ready') return <Badge tone="success" dot>{label}</Badge>;
  if (s === 'failed') return <Badge tone="danger" dot>{label}</Badge>;
  return <Badge tone="info" dot pulse>{label}</Badge>;
}
