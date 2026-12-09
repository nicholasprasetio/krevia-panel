import { useEffect, useRef } from 'react';
import { cn } from '@/lib/utils';
import { t } from '@/lib/i18n';

/** Monospace log box that sticks to the bottom while new lines arrive. */
export function LogViewer({ lines, empty, height = '360px', className }: { lines: string[]; empty?: string; height?: string; className?: string }) {
  const ref = useRef<HTMLPreElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [lines]);
  return (
    <pre
      ref={ref}
      tabIndex={0}
      role="log"
      aria-label={t('Log', 'Log')}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
      style={{ height }}
      className={cn('overflow-auto whitespace-pre-wrap break-words rounded-lg border border-line bg-surface-2 p-3 font-mono text-xs leading-relaxed text-fg focus-visible:outline-2 focus-visible:outline-primary', className)}
    >
      {lines.length ? lines.join('\n') : <span className="text-fg-muted">{empty ?? t('Belum ada log.', 'No log yet.')}</span>}
    </pre>
  );
}
