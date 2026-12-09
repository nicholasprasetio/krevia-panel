import { Badge } from '@/components/ui';
import { tm } from '@/lib/i18n';
import { stateLabel, stateTone, TYPE_META, type DomainType } from '../api';

export function TypeBadge({ type }: { type: DomainType }) {
  const m = TYPE_META[type];
  return <Badge tone={m.tone} icon={m.icon} outline>{tm(m.label)}</Badge>;
}

export function StateBadge({ state }: { state: string }) {
  return <Badge tone={stateTone(state)} dot pulse={state === 'maintenance'}>{stateLabel(state)}</Badge>;
}
