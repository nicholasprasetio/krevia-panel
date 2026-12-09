import { useEffect, useRef } from 'react';
import { Skeleton } from '@/components/ui';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';

function lineTone(line: string) {
  if (/\b(error|err|fail(ed|ure)?|fatal|crit(ical)?|denied|refused|panic)\b/i.test(line)) return 'text-danger';
  if (/\b(warn(ing)?|timeout|deprecated)\b/i.test(line)) return 'text-warning';
  return 'text-fg';
}

/** Scrollable monospace log. Newest line is last; sticks to the bottom when the content changes. */
export function LogView({ lines, loading, empty, className, label }: { lines: string[] | undefined; loading?: boolean; empty?: string; className?: string; label?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines]);
  if (loading && !lines) {
    return (
      <div className="grid gap-2 rounded-lg border border-line bg-surface-2 p-3">
        {Array.from({ length: 8 }).map((_, i) => (
          <Skeleton key={i} className="h-4 w-full" />
        ))}
      </div>
    );
  }
  return (
    <div
      ref={ref}
      role="log"
      tabIndex={0}
      aria-label={label ?? t('Isi log', 'Log content')}
      className={cn('max-h-[60vh] min-h-40 overflow-auto rounded-lg border border-line bg-surface-2 p-3 font-mono text-xs leading-5 focus-visible:outline-2 focus-visible:outline-primary', className)}
    >
      {lines && lines.length > 0 ? (
        lines.map((l, i) => (
          <div key={i} className={cn('whitespace-pre-wrap break-all', lineTone(l))}>
            {l || ' '}
          </div>
        ))
      ) : (
        <p className="py-6 text-center font-sans text-sm text-fg-muted">{empty ?? t('Tidak ada baris untuk ditampilkan.', 'No lines to show.')}</p>
      )}
    </div>
  );
}
