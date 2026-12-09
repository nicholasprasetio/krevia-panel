import { CheckCircle2, CloudUpload, Hourglass, TriangleAlert, XCircle } from 'lucide-react';
import { Badge } from '@/components/ui';
import { t } from '@/lib/i18n';
import { kindLabel, typeLabel, type Backup } from '../api';

export function BackupStatusBadge({ status }: { status: string }) {
  if (status === 'ready') return <Badge tone="success" dot>{t('Siap', 'Ready')}</Badge>;
  if (status === 'creating') return <Badge tone="info" dot pulse>{t('Sedang dibuat', 'Creating')}</Badge>;
  if (status === 'failed') return <Badge tone="danger" dot>{t('Gagal', 'Failed')}</Badge>;
  return <Badge>{status}</Badge>;
}

export function RunStatusBadge({ status }: { status: string | null | undefined }) {
  switch (status) {
    case 'done': return <Badge tone="success" dot>{t('Selesai', 'Done')}</Badge>;
    case 'partial': return <Badge tone="warning" dot>{t('Sebagian', 'Partial')}</Badge>;
    case 'failed': return <Badge tone="danger" dot>{t('Gagal', 'Failed')}</Badge>;
    case 'running': return <Badge tone="info" dot pulse>{t('Berjalan', 'Running')}</Badge>;
    case 'queued': return <Badge tone="neutral" dot>{t('Antre', 'Queued')}</Badge>;
    default: return <Badge tone="neutral">{status ?? '—'}</Badge>;
  }
}

export const TypeBadge = ({ type }: { type: string }) => <Badge tone="primary" outline>{typeLabel(type)}</Badge>;
export const KindBadge = ({ kind }: { kind: string }) => <Badge tone={kind === 'scheduled' ? 'info' : 'neutral'}>{kindLabel(kind)}</Badge>;

/** Where the archive lives: server, remote destination, or both. */
export function StorageBadges({ b }: { b: Pick<Backup, 'has_local' | 'has_remote' | 'remote_state' | 'destination'> }) {
  return (
    <div className="flex flex-wrap gap-1">
      {b.has_local && <Badge icon={CheckCircle2}>{t('Server', 'Server')}</Badge>}
      {b.remote_state === 'uploaded' && <Badge tone="success" icon={CloudUpload} title={b.destination?.name}>{b.destination?.name ?? t('Tujuan luar', 'Remote')}</Badge>}
      {b.remote_state === 'failed' && <Badge tone="warning" icon={TriangleAlert}>{t('Gagal kirim', 'Upload failed')}</Badge>}
      {!b.has_local && b.remote_state !== 'uploaded' && <Badge tone="danger" icon={XCircle}>{t('Tidak tersedia', 'Unavailable')}</Badge>}
    </div>
  );
}

export const PendingIcon = Hourglass;
