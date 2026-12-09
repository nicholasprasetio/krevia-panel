import { Flame } from 'lucide-react';
import { Badge } from '@/components/ui';
import { tm } from '@/lib/i18n';
import { PRIORITY_LABEL, STATUS_LABEL, type TicketPriority, type TicketStatus } from '../api';

const STATUS_TONE: Record<TicketStatus, 'info' | 'success' | 'warning' | 'neutral'> = {
  open: 'info',
  answered: 'success',
  'customer-reply': 'warning',
  'on-hold': 'neutral',
  closed: 'neutral',
};

export function TicketStatusBadge({ status, viewer = 'staff' }: { status: TicketStatus; viewer?: 'customer' | 'staff' }) {
  const label =
    viewer === 'customer' && status === 'customer-reply'
      ? { id: 'Menunggu staf', en: 'Waiting for staff' }
      : viewer === 'customer' && status === 'answered'
        ? { id: 'Sudah dijawab', en: 'Answered' }
        : STATUS_LABEL[status] ?? { id: status, en: status };
  return <Badge tone={STATUS_TONE[status] ?? 'neutral'} dot outline={status === 'closed'}>{tm(label)}</Badge>;
}

export function PriorityBadge({ priority }: { priority: TicketPriority }) {
  const tone = priority === 'urgent' ? 'danger' : priority === 'high' ? 'warning' : 'neutral';
  return (
    <Badge tone={tone} outline={priority === 'low' || priority === 'normal'} icon={priority === 'urgent' ? Flame : undefined}>
      {tm(PRIORITY_LABEL[priority] ?? { id: priority, en: priority })}
    </Badge>
  );
}
