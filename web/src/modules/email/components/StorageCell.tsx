import { Progress } from '@/components/ui';
import { formatMB } from '@/lib/format';

/** Compact "used / quota (n%)" text with a small meter, shared by the mailbox tables. */
export function StorageCell({ used, quota, percent }: { used: number; quota: number; percent: number }) {
  return (
    <div className="grid min-w-[10rem] gap-1">
      <div className="text-xs tabular-nums text-fg-muted">
        {formatMB(used)} / {formatMB(quota, { zeroIsUnlimited: true })}
        {quota > 0 && <span> ({Math.round(percent)}%)</span>}
      </div>
      {quota > 0 && <Progress value={percent} tone="auto" size="sm" />}
    </div>
  );
}
