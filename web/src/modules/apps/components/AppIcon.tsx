import { cn } from '@/lib/utils';
import { appIcon } from '../api';

const TONES = ['bg-primary-soft text-primary-text', 'bg-success-soft text-success', 'bg-info-soft text-info', 'bg-warning-soft text-warning'];
const CAT_TONE: Record<string, number> = { blog: 0, cms: 0, ecommerce: 1, forum: 2, wiki: 2, analytics: 3, framework: 3, lms: 1 };

/** Soft coloured tile with the icon of an app. */
export function AppIcon({ app, category, size = 'md', className }: { app: string; category?: string; size?: 'sm' | 'md' | 'lg'; className?: string }) {
  const Icon = appIcon(app);
  const tone = TONES[(category ? CAT_TONE[category] : undefined) ?? app.length % TONES.length] ?? TONES[0];
  const dim = size === 'lg' ? 'size-14 rounded-2xl' : size === 'sm' ? 'size-8 rounded-lg' : 'size-11 rounded-xl';
  const ic = size === 'lg' ? 'size-7' : size === 'sm' ? 'size-4' : 'size-5';
  return (
    <span aria-hidden className={cn('inline-flex shrink-0 items-center justify-center', dim, tone, className)}>
      <Icon className={ic} />
    </span>
  );
}
