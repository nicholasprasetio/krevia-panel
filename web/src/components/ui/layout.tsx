import { ArrowLeft, Check, ChevronRight, Copy, type LucideIcon } from 'lucide-react';
import { useEffect, useState, type HTMLAttributes, type ReactNode } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { getBranding } from '@/lib/auth';
import { t, tm, useLocale, type Text } from '@/lib/i18n';
import { cn, copyText } from '@/lib/utils';
import { Button } from './button';
import { Tooltip } from './overlay';
import { rs, rt, type Content } from './text';

// ------------------------------------------------------------------ PageHeader
export interface Crumb {
  label: Text;
  to?: string;
}
export interface PageHeaderProps {
  title: Content;
  description?: Content;
  /** Breadcrumb trail above the title (the shell topbar already shows area › group › page). */
  breadcrumbs?: Crumb[];
  /** Buttons at the right (primary action last). */
  actions?: ReactNode;
  /** "← Kembali" link above the title (detail pages). */
  back?: { to: string; label?: Text };
  icon?: LucideIcon;
  /** Element right after the title (e.g. <StatusBadge/>). */
  badge?: ReactNode;
  /** Sets document.title (default true). */
  setTitle?: boolean;
  className?: string;
  children?: ReactNode;
}

/**
 * Top of every page.
 * <PageHeader title={t('Akun Email', 'Email Accounts')} description="…" actions={<Button icon={Plus}>Buat</Button>} />
 */
export function PageHeader({ title, description, breadcrumbs, actions, back, icon: Icon, badge, setTitle = true, className, children }: PageHeaderProps) {
  const locale = useLocale();
  const titleText = rs(title);
  useEffect(() => {
    if (!setTitle || !titleText) return;
    const panel = getBranding()?.panel_name ?? 'Krevia Panel';
    document.title = `${titleText} · ${panel}`;
  }, [titleText, setTitle, locale]);
  return (
    // Pages wrap the header in a `grid gap-6` / `flex gap-6` column: on phones the parent's gap already spaces it, so the
    // own margin is dropped there (otherwise 48px of blank space before the first row); desktop keeps margin + gap.
    <header className={cn('mb-6 grid grid-cols-[minmax(0,1fr)] gap-3 max-sm:[:is(.grid,.flex)>&]:mb-0 sm:mb-7', className)}>
      {back && (
        <Link to={back.to} className="kp-focus inline-flex w-fit items-center gap-1.5 rounded text-sm font-medium text-fg-muted hover:text-fg">
          <ArrowLeft className="size-4" aria-hidden />
          {tm(back.label ?? { id: 'Kembali', en: 'Back' })}
        </Link>
      )}
      {breadcrumbs && breadcrumbs.length > 0 && (
        <nav aria-label={t('Jejak navigasi', 'Breadcrumb')} className="flex flex-wrap items-center gap-1 text-[13px] text-fg-subtle">
          {breadcrumbs.map((c, i) => (
            <span key={i} className="inline-flex items-center gap-1">
              {i > 0 && <ChevronRight className="size-3.5" aria-hidden />}
              {c.to ? (
                <Link to={c.to} className="hover:text-fg hover:underline">
                  {tm(c.label)}
                </Link>
              ) : (
                <span className="text-fg-muted">{tm(c.label)}</span>
              )}
            </span>
          ))}
        </nav>
      )}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-start gap-3.5">
          {Icon && (
            <span className="mt-0.5 hidden size-11 shrink-0 place-items-center rounded-xl bg-primary-soft text-primary-text sm:grid">
              <Icon className="size-[22px]" aria-hidden />
            </span>
          )}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h1 className="text-[22px] font-bold leading-tight tracking-tight text-fg sm:text-2xl">{rt(title)}</h1>
              {badge}
            </div>
            {description && <p className="mt-1.5 max-w-3xl text-[15px] text-fg-muted">{rt(description)}</p>}
          </div>
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </header>
  );
}

// ------------------------------------------------------------------ Section (settings blocks)
export interface SectionProps {
  title: Content;
  description?: Content;
  children: ReactNode;
  /** Buttons at the right of the title. */
  actions?: ReactNode;
  /** Card footer (e.g. a save button for this section). */
  footer?: ReactNode;
  /** 'split' = title left, card right (settings pages); 'stacked' = title above the card. */
  layout?: 'split' | 'stacked';
  /** Do not wrap children in a card. */
  plain?: boolean;
  className?: string;
  id?: string;
}

/** Titled block for settings pages. */
export function Section({ title, description, children, actions, footer, layout = 'split', plain, className, id }: SectionProps) {
  const head = (
    <div className={cn('min-w-0', layout === 'split' ? 'lg:pt-1' : 'flex items-end justify-between gap-4')}>
      <div className="min-w-0">
        <h2 className="text-base font-bold tracking-tight text-fg">{rt(title)}</h2>
        {description && <p className="mt-1 text-sm text-fg-muted">{rt(description)}</p>}
      </div>
      {actions && <div className={cn('flex shrink-0 gap-2', layout === 'split' && 'mt-3')}>{actions}</div>}
    </div>
  );
  const body = plain ? (
    children
  ) : (
    <div className="rounded-xl border border-line bg-surface shadow-xs">
      <div className="grid grid-cols-[minmax(0,1fr)] gap-5 px-5 py-5 sm:px-6">{children}</div>
      {footer && <div className="flex items-center justify-end gap-2 rounded-b-xl border-t border-line bg-surface-2/60 px-5 py-3 sm:px-6">{footer}</div>}
    </div>
  );
  return (
    <section id={id} className={cn(layout === 'split' ? 'grid gap-4 lg:grid-cols-[minmax(0,18rem)_minmax(0,1fr)] lg:gap-10' : 'grid gap-3', className)}>
      {head}
      {body}
    </section>
  );
}

/** Vertical stack of Sections with dividers. */
export function SectionStack({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('grid grid-cols-[minmax(0,1fr)] gap-8 [&>section+section]:border-t [&>section+section]:border-line [&>section+section]:pt-8', className)}>{children}</div>;
}

// ------------------------------------------------------------------ SaveBar
export interface SaveBarProps {
  /** Show the bar (usually form.dirty). */
  dirty: boolean;
  saving?: boolean;
  onSave: () => void;
  onReset?: () => void;
  message?: Text;
  saveLabel?: Text;
}
/** Sticky bar at the bottom of settings pages when there are unsaved changes. */
export function SaveBar({ dirty, saving, onSave, onReset, message, saveLabel }: SaveBarProps) {
  if (!dirty && !saving) return null;
  return (
    <div className="pointer-events-none sticky bottom-4 z-30 mt-8 flex justify-center px-2">
      <div role="region" aria-label={t('Perubahan belum disimpan', 'Unsaved changes')} className="pointer-events-auto flex w-full max-w-2xl animate-scale-in items-center gap-3 rounded-xl border border-line bg-surface/95 py-2.5 pl-4 pr-2.5 shadow-lg backdrop-blur">
        <span className="size-2 shrink-0 rounded-full bg-warning-solid" aria-hidden />
        <p className="min-w-0 flex-1 truncate text-sm font-medium text-fg">{tm(message ?? { id: 'Ada perubahan yang belum disimpan.', en: 'You have unsaved changes.' })}</p>
        {onReset && (
          <Button variant="ghost" size="sm" onClick={onReset} disabled={saving}>
            {t('Batalkan', 'Discard')}
          </Button>
        )}
        <Button size="sm" onClick={onSave} loading={saving}>
          {tm(saveLabel ?? { id: 'Simpan perubahan', en: 'Save changes' })}
        </Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Toolbar
/** Row above tables: search + filters on the left, actions on the right. Wraps on mobile. */
export function Toolbar({ className, children, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center', className)} {...rest}>
      {children}
    </div>
  );
}
export function ToolbarSpacer() {
  return <div className="hidden flex-1 sm:block" />;
}

// ------------------------------------------------------------------ KeyValueList
export interface KeyValueItem {
  label: Content;
  value: ReactNode;
  /** Adds a copy button for this text. */
  copy?: string;
  mono?: boolean;
  hint?: Content;
  hidden?: boolean;
}
/** Definition list for details: <KeyValueList items={[{ label: 'IP', value: '103.150.10.20', copy: '103.150.10.20', mono: true }]} /> */
export function KeyValueList({ items, columns = 1, className, dense }: { items: KeyValueItem[]; columns?: 1 | 2; className?: string; dense?: boolean }) {
  return (
    <dl className={cn('grid', columns === 2 ? 'gap-x-8 sm:grid-cols-2' : '', className)}>
      {items
        .filter((i) => !i.hidden)
        .map((it, i) => (
          // Label column: its natural width, capped at 55% so a long hint wraps instead of squeezing the value (390px phones).
          <div key={i} className={cn('grid grid-cols-[fit-content(55%)_minmax(0,1fr)] items-start gap-4 border-b border-line last:border-b-0', dense ? 'py-2' : 'py-2.5', columns === 2 && 'sm:[&:nth-last-child(2):nth-child(odd)]:border-b-0')}>
            <dt className="min-w-0 text-sm text-fg-muted">
              {rt(it.label)}
              {it.hint && <span className="block text-xs text-fg-subtle">{rt(it.hint)}</span>}
            </dt>
            <dd className={cn('flex min-w-0 items-center justify-end gap-1 text-right text-sm font-medium text-fg [overflow-wrap:anywhere]', it.mono && 'font-mono text-[13px]')}>
              {/* break-all only for mono values (hashes, keys, paths); prose wraps at word boundaries and relies on the dd's overflow-wrap:anywhere. */}
              <span className={cn('min-w-0', it.mono && 'break-all')}>{it.value ?? '—'}</span>
              {it.copy && <CopyButton value={it.copy} size="xs" />}
            </dd>
          </div>
        ))}
    </dl>
  );
}

// ------------------------------------------------------------------ CopyButton / CodeBlock
export interface CopyButtonProps {
  value: string;
  /** Text label (renders a small outline button instead of an icon). */
  label?: Text;
  size?: 'xs' | 'sm' | 'md';
  className?: string;
  /** Toast text after copying. */
  toastText?: Text;
}
export function CopyButton({ value, label, size = 'sm', className, toastText }: CopyButtonProps) {
  const [done, setDone] = useState(false);
  const onClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (await copyText(value)) {
      setDone(true);
      toast.success(tm(toastText ?? { id: 'Disalin ke clipboard.', en: 'Copied to clipboard.' }));
      setTimeout(() => setDone(false), 1500);
    } else toast.error(t('Gagal menyalin. Salin secara manual.', 'Copy failed. Please copy manually.'));
  };
  const Icon = done ? Check : Copy;
  if (label) {
    return (
      <Button variant="outline" size={size === 'md' ? 'md' : size === 'xs' ? 'xs' : 'sm'} icon={Icon} onClick={onClick} className={className}>
        {tm(label)}
      </Button>
    );
  }
  const s = size === 'xs' ? 'size-6 [&_svg]:size-3.5' : size === 'sm' ? 'size-7 [&_svg]:size-4' : 'size-8 [&_svg]:size-4';
  return (
    <Tooltip content={done ? t('Disalin', 'Copied') : t('Salin', 'Copy')}>
      <button type="button" onClick={onClick} aria-label={t('Salin', 'Copy')} className={cn('kp-focus inline-grid shrink-0 place-items-center rounded-md text-fg-subtle transition-colors hover:bg-surface-3 hover:text-fg', done && 'text-success', s, className)}>
        <Icon aria-hidden />
      </button>
    </Tooltip>
  );
}

export interface CodeBlockProps {
  code: string;
  /** Label shown in the header (e.g. "nginx.conf", "bash"). */
  title?: Text;
  language?: string;
  copy?: boolean;
  /** Max height before scrolling (CSS value). */
  maxHeight?: string;
  wrap?: boolean;
  className?: string;
}
/** Read-only code/log/command display with copy. For editing use <CodeEditor/>. */
export function CodeBlock({ code, title, language, copy = true, maxHeight = '24rem', wrap, className }: CodeBlockProps) {
  return (
    <div className={cn('group relative overflow-hidden rounded-lg border border-line bg-[#0d1626] text-[#dbe4f0] dark:bg-[#070d18]', className)}>
      {(title || language) && (
        <div className="flex items-center justify-between border-b border-white/10 px-3.5 py-2 text-xs text-[#9fb0c7]">
          <span className="font-mono">{tm(title) || language}</span>
          {copy && <CopyButton value={code} size="xs" className="text-[#9fb0c7] hover:bg-white/10 hover:text-white" />}
        </div>
      )}
      {copy && !title && !language && (
        <div className="absolute right-2 top-2 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
          <CopyButton value={code} size="sm" className="bg-[#0d1626]/80 text-[#9fb0c7] hover:bg-white/10 hover:text-white" />
        </div>
      )}
      <pre className={cn('overflow-auto px-4 py-3 font-mono text-[12.5px] leading-relaxed', wrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre')} style={{ maxHeight }}>
        <code>{code}</code>
      </pre>
    </div>
  );
}

// ------------------------------------------------------------------ Steps (wizard stepper)
export interface StepDef {
  title: Text;
  description?: Text;
}
export interface StepsProps {
  steps: StepDef[];
  /** 0-based index of the current step. */
  current: number;
  orientation?: 'horizontal' | 'vertical';
  /** Allow clicking completed steps. */
  onStepClick?: (index: number) => void;
  className?: string;
}
export function Steps({ steps, current, orientation = 'horizontal', onStepClick, className }: StepsProps) {
  return (
    <ol className={cn(orientation === 'horizontal' ? 'flex items-start gap-2' : 'grid gap-0', className)} aria-label={t('Langkah', 'Steps')}>
      {steps.map((s, i) => {
        const state = i < current ? 'done' : i === current ? 'current' : 'todo';
        const clickable = !!onStepClick && i < current;
        const dot = (
          <span
            className={cn(
              'grid size-8 shrink-0 place-items-center rounded-full text-[13px] font-bold transition-colors',
              state === 'done' && 'bg-primary text-primary-fg',
              state === 'current' && 'bg-primary-soft text-primary-text ring-2 ring-primary',
              state === 'todo' && 'bg-surface-3 text-fg-subtle',
            )}
          >
            {state === 'done' ? <Check className="size-4" strokeWidth={3} aria-hidden /> : i + 1}
          </span>
        );
        const text = (
          <span className="grid min-w-0 gap-0.5 text-left">
            <span className={cn('text-sm font-semibold', state === 'todo' ? 'text-fg-subtle' : 'text-fg')}>{tm(s.title)}</span>
            {s.description && <span className="hidden text-xs text-fg-subtle sm:block">{tm(s.description)}</span>}
          </span>
        );
        const content = (
          <span className={cn('flex gap-3', orientation === 'horizontal' ? 'flex-col items-start sm:flex-row sm:items-center' : 'items-start')}>
            {dot}
            <span className={cn(orientation === 'horizontal' && 'hidden sm:block', state === 'current' && 'block!')}>{text}</span>
          </span>
        );
        return (
          <li key={i} aria-current={state === 'current' ? 'step' : undefined} className={cn(orientation === 'horizontal' ? 'flex min-w-0 flex-1 items-center gap-2' : 'relative pb-6 last:pb-0')}>
            {clickable ? (
              <button type="button" onClick={() => onStepClick!(i)} className="kp-focus rounded-lg">
                {content}
              </button>
            ) : (
              content
            )}
            {i < steps.length - 1 &&
              (orientation === 'horizontal' ? (
                <span className={cn('h-px min-w-4 flex-1', i < current ? 'bg-primary' : 'bg-line')} aria-hidden />
              ) : (
                <span className={cn('absolute left-4 top-9 -ml-px h-[calc(100%-2.5rem)] w-px', i < current ? 'bg-primary' : 'bg-line')} aria-hidden />
              ))}
          </li>
        );
      })}
    </ol>
  );
}
