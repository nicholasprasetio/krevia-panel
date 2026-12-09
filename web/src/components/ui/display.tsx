import { Tabs as RTabs } from 'radix-ui';
import {
  ArrowDownRight,
  ArrowLeft,
  ArrowUpRight,
  CircleCheck,
  CircleX,
  House,
  Info,
  LoaderCircle,
  TriangleAlert,
  X,
  type LucideIcon,
} from 'lucide-react';
import { forwardRef, useCallback, useEffect, useRef, useState, type HTMLAttributes, type ReactNode, type Ref } from 'react';
import { Link, useInRouterContext } from 'react-router';
import { isPermanentClientError } from '@/lib/api';
import { formatMB, formatNumber, unlimited, usagePercent } from '@/lib/format';
import { t, tm, type Msg, type Text } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { Tooltip } from './overlay';
import { rt, type Content } from './text';

// ------------------------------------------------------------------ Card
export const Card = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement> & { interactive?: boolean }>(function Card({ className, interactive, ...rest }, ref) {
  return (
    <div
      ref={ref}
      className={cn(
        'rounded-xl border border-line bg-surface text-fg shadow-xs',
        interactive && 'transition-[box-shadow,border-color,transform] duration-150 hover:-translate-y-px hover:border-line-strong hover:shadow-md',
        className,
      )}
      {...rest}
    />
  );
});

export interface CardHeaderProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  title?: Content;
  description?: Content;
  icon?: LucideIcon;
  /** Buttons/links at the right of the header. */
  actions?: ReactNode;
}
/** <CardHeader title="Info akun" description="…" actions={<Button size="sm">Ubah</Button>} /> — or use children. */
export function CardHeader({ className, title, description, icon: Icon, actions, children, ...rest }: CardHeaderProps) {
  return (
    <div className={cn('flex items-start gap-3 px-5 pb-0 pt-4.5 sm:px-6', className)} {...rest}>
      {Icon && (
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary-soft text-primary-text">
          <Icon className="size-[18px]" aria-hidden />
        </span>
      )}
      <div className="min-w-0 flex-1">
        {title && <CardTitle>{rt(title)}</CardTitle>}
        {description && <CardDescription>{rt(description)}</CardDescription>}
        {children}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}
export function CardTitle({ className, ...rest }: HTMLAttributes<HTMLHeadingElement>) {
  return <h3 className={cn('text-[15px] font-bold leading-6 tracking-tight text-fg', className)} {...rest} />;
}
export function CardDescription({ className, ...rest }: HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn('mt-0.5 text-sm text-fg-muted', className)} {...rest} />;
}
export function CardContent({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('px-5 py-4.5 sm:px-6', className)} {...rest} />;
}
export function CardFooter({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('flex items-center justify-end gap-2 rounded-b-xl border-t border-line bg-surface-2/60 px-5 py-3 sm:px-6', className)} {...rest} />;
}

// ------------------------------------------------------------------ Badge
export type Tone = 'neutral' | 'primary' | 'success' | 'warning' | 'danger' | 'info';
const badgeTones: Record<Tone, string> = {
  neutral: 'bg-surface-3 text-fg-muted',
  primary: 'bg-primary-soft text-primary-text',
  success: 'bg-success-soft text-success',
  warning: 'bg-warning-soft text-warning',
  danger: 'bg-danger-soft text-danger',
  info: 'bg-info-soft text-info',
};
const dotTones: Record<Tone, string> = {
  neutral: 'bg-fg-subtle',
  primary: 'bg-primary',
  success: 'bg-success-solid',
  warning: 'bg-warning-solid',
  danger: 'bg-danger-solid',
  info: 'bg-info-solid',
};

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: Tone;
  /** Coloured dot before the text. */
  dot?: boolean;
  /** Animated dot (in-progress states). */
  pulse?: boolean;
  icon?: LucideIcon;
  size?: 'sm' | 'md';
  outline?: boolean;
}
/** <Badge tone="success" dot>Aktif</Badge> */
export function Badge({ tone = 'neutral', dot, pulse, icon: Icon, size = 'sm', outline, className, children, ...rest }: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center gap-1.5 whitespace-nowrap rounded-full font-semibold',
        size === 'sm' ? 'h-[22px] px-2 text-xs' : 'h-7 px-2.5 text-[13px]',
        outline ? 'border border-current/25 bg-transparent' : badgeTones[tone],
        outline && badgeTones[tone].split(' ')[1],
        className,
      )}
      {...rest}
    >
      {dot && (
        <span className="relative flex size-1.5">
          {pulse && <span className={cn('absolute inline-flex size-full animate-ping rounded-full opacity-60', dotTones[tone])} />}
          <span className={cn('relative inline-flex size-1.5 rounded-full', dotTones[tone])} />
        </span>
      )}
      {Icon && <Icon className="size-3.5" aria-hidden />}
      <span className="truncate">{children}</span>
    </span>
  );
}

const STATUS: Record<string, { tone: Tone; label: Msg; pulse?: boolean }> = {
  active: { tone: 'success', label: { id: 'Aktif', en: 'Active' } },
  enabled: { tone: 'success', label: { id: 'Aktif', en: 'Enabled' } },
  online: { tone: 'success', label: { id: 'Online', en: 'Online' } },
  running: { tone: 'info', label: { id: 'Berjalan', en: 'Running' }, pulse: true },
  ok: { tone: 'success', label: { id: 'Normal', en: 'OK' } },
  healthy: { tone: 'success', label: { id: 'Sehat', en: 'Healthy' } },
  valid: { tone: 'success', label: { id: 'Valid', en: 'Valid' } },
  issued: { tone: 'success', label: { id: 'Terbit', en: 'Issued' } },
  done: { tone: 'success', label: { id: 'Selesai', en: 'Done' } },
  completed: { tone: 'success', label: { id: 'Selesai', en: 'Completed' } },
  success: { tone: 'success', label: { id: 'Berhasil', en: 'Success' } },
  paid: { tone: 'success', label: { id: 'Lunas', en: 'Paid' } },
  answered: { tone: 'success', label: { id: 'Dijawab', en: 'Answered' } },
  delivered: { tone: 'success', label: { id: 'Terkirim', en: 'Delivered' } },
  suspended: { tone: 'danger', label: { id: 'Ditangguhkan', en: 'Suspended' } },
  error: { tone: 'danger', label: { id: 'Galat', en: 'Error' } },
  failed: { tone: 'danger', label: { id: 'Gagal', en: 'Failed' } },
  offline: { tone: 'danger', label: { id: 'Offline', en: 'Offline' } },
  stopped: { tone: 'danger', label: { id: 'Berhenti', en: 'Stopped' } },
  overdue: { tone: 'danger', label: { id: 'Lewat jatuh tempo', en: 'Overdue' } },
  blocked: { tone: 'danger', label: { id: 'Diblokir', en: 'Blocked' } },
  bounced: { tone: 'danger', label: { id: 'Ditolak', en: 'Bounced' } },
  expired: { tone: 'danger', label: { id: 'Kedaluwarsa', en: 'Expired' } },
  pending: { tone: 'warning', label: { id: 'Menunggu', en: 'Pending' } },
  warning: { tone: 'warning', label: { id: 'Peringatan', en: 'Warning' } },
  expiring: { tone: 'warning', label: { id: 'Segera berakhir', en: 'Expiring' } },
  unpaid: { tone: 'warning', label: { id: 'Belum dibayar', en: 'Unpaid' } },
  deferred: { tone: 'warning', label: { id: 'Ditunda', en: 'Deferred' } },
  queued: { tone: 'neutral', label: { id: 'Dalam antrean', en: 'Queued' } },
  open: { tone: 'info', label: { id: 'Terbuka', en: 'Open' } },
  new: { tone: 'info', label: { id: 'Baru', en: 'New' } },
  draft: { tone: 'neutral', label: { id: 'Draf', en: 'Draft' } },
  inactive: { tone: 'neutral', label: { id: 'Nonaktif', en: 'Inactive' } },
  disabled: { tone: 'neutral', label: { id: 'Nonaktif', en: 'Disabled' } },
  closed: { tone: 'neutral', label: { id: 'Ditutup', en: 'Closed' } },
  cancelled: { tone: 'neutral', label: { id: 'Dibatalkan', en: 'Cancelled' } },
  terminated: { tone: 'neutral', label: { id: 'Dihentikan', en: 'Terminated' } },
  // In progress (pulsing dot)
  creating: { tone: 'info', label: { id: 'Sedang dibuat', en: 'Creating' }, pulse: true },
  provisioning: { tone: 'info', label: { id: 'Sedang disiapkan', en: 'Provisioning' }, pulse: true },
  installing: { tone: 'info', label: { id: 'Sedang dipasang', en: 'Installing' }, pulse: true },
  upgrading: { tone: 'info', label: { id: 'Sedang diperbarui', en: 'Upgrading' }, pulse: true },
  cloning: { tone: 'info', label: { id: 'Sedang disalin', en: 'Cloning' }, pulse: true },
  uploading: { tone: 'info', label: { id: 'Sedang diunggah', en: 'Uploading' }, pulse: true },
  removing: { tone: 'info', label: { id: 'Sedang dihapus', en: 'Removing' }, pulse: true },
  deleting: { tone: 'info', label: { id: 'Sedang dihapus', en: 'Deleting' }, pulse: true },
  processing: { tone: 'info', label: { id: 'Diproses', en: 'Processing' }, pulse: true },
  in_progress: { tone: 'info', label: { id: 'Sedang berjalan', en: 'In progress' }, pulse: true },
  // Positive outcomes
  sent: { tone: 'success', label: { id: 'Terkirim', en: 'Sent' } },
  ready: { tone: 'success', label: { id: 'Siap', en: 'Ready' } },
  installed: { tone: 'success', label: { id: 'Terpasang', en: 'Installed' } },
  confirmed: { tone: 'success', label: { id: 'Dikonfirmasi', en: 'Confirmed' } },
  restored: { tone: 'success', label: { id: 'Dipulihkan', en: 'Restored' } },
  renewed: { tone: 'success', label: { id: 'Diperpanjang', en: 'Renewed' } },
  resolved: { tone: 'success', label: { id: 'Terselesaikan', en: 'Resolved' } },
  // Informational
  simulated: { tone: 'info', label: { id: 'Simulasi', en: 'Simulated' } },
  scheduled: { tone: 'info', label: { id: 'Terjadwal', en: 'Scheduled' } },
  available: { tone: 'info', label: { id: 'Tersedia', en: 'Available' } },
  info: { tone: 'info', label: { id: 'Info', en: 'Info' } },
  // Needs attention
  partial: { tone: 'warning', label: { id: 'Sebagian', en: 'Partial' } },
  warn: { tone: 'warning', label: { id: 'Peringatan', en: 'Warning' } },
  quarantined: { tone: 'warning', label: { id: 'Dikarantina', en: 'Quarantined' } },
  on_hold: { tone: 'warning', label: { id: 'Ditahan', en: 'On hold' } },
  // Negative outcomes
  timeout: { tone: 'danger', label: { id: 'Melewati batas waktu', en: 'Timed out' } },
  fail: { tone: 'danger', label: { id: 'Gagal', en: 'Failed' } },
  rejected: { tone: 'danger', label: { id: 'Ditolak', en: 'Rejected' } },
  // Finished / inert
  skipped: { tone: 'neutral', label: { id: 'Dilewati', en: 'Skipped' } },
  ignored: { tone: 'neutral', label: { id: 'Diabaikan', en: 'Ignored' } },
  retired: { tone: 'neutral', label: { id: 'Dipensiunkan', en: 'Retired' } },
  deleted: { tone: 'neutral', label: { id: 'Dihapus', en: 'Deleted' } },
  refunded: { tone: 'neutral', label: { id: 'Dikembalikan', en: 'Refunded' } },
  unknown: { tone: 'neutral', label: { id: 'Tidak diketahui', en: 'Unknown' } },
};

/** Known status → coloured, translated badge. Unknown statuses render neutral with the raw text. */
export function StatusBadge({ status, label, className, size }: { status: string | null | undefined; label?: Text; className?: string; size?: 'sm' | 'md' }) {
  const key = String(status ?? 'unknown').toLowerCase().replace(/[\s-]+/g, '_');
  const s = STATUS[key];
  return (
    <Badge tone={s?.tone ?? 'neutral'} dot pulse={s?.pulse} className={className} size={size}>
      {label ? tm(label) : s ? tm(s.label) : String(status ?? '')}
    </Badge>
  );
}
/** Tone for a status string (to colour other elements consistently). */
export function statusTone(status: string | null | undefined): Tone {
  return STATUS[String(status ?? '').toLowerCase().replace(/[\s-]+/g, '_')]?.tone ?? 'neutral';
}

// ------------------------------------------------------------------ Spinner / Skeleton / Progress
export function Spinner({ size = 'md', className, label }: { size?: 'sm' | 'md' | 'lg'; className?: string; label?: string }) {
  const s = size === 'sm' ? 'size-4' : size === 'lg' ? 'size-8' : 'size-5';
  return (
    <span role="status" className={cn('inline-flex items-center gap-2 text-fg-subtle', className)}>
      <LoaderCircle className={cn(s, 'animate-spin')} aria-hidden />
      <span className={label ? 'text-sm' : 'sr-only'}>{label ?? t('Memuat…', 'Loading…')}</span>
    </span>
  );
}

/** Centered spinner for page/section loading. */
export function PageLoader({ label, className }: { label?: string; className?: string }) {
  return (
    <div className={cn('grid min-h-[40vh] place-items-center', className)}>
      <Spinner size="lg" label={label} />
    </div>
  );
}

export function Skeleton({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div aria-hidden className={cn('animate-shimmer rounded-md bg-surface-3', className)} {...rest} />;
}

export interface ProgressProps {
  /** 0..100 */
  value?: number;
  tone?: Tone | 'auto';
  size?: 'xs' | 'sm' | 'md';
  indeterminate?: boolean;
  className?: string;
  label?: string;
}
const barTones: Record<Tone, string> = {
  neutral: 'bg-fg-subtle',
  primary: 'bg-primary',
  success: 'bg-success-solid',
  warning: 'bg-warning-solid',
  danger: 'bg-danger-solid',
  info: 'bg-info-solid',
};
/** Usage colour: <70% green, <90% amber, else red. */
export function usageTone(pct: number): Tone {
  return pct < 70 ? 'success' : pct < 90 ? 'warning' : 'danger';
}
export function Progress({ value = 0, tone = 'primary', size = 'sm', indeterminate, className, label }: ProgressProps) {
  const v = Math.max(0, Math.min(100, value));
  const tn = tone === 'auto' ? usageTone(v) : tone;
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminate ? undefined : Math.round(v)}
      className={cn('relative w-full overflow-hidden rounded-full bg-surface-3', size === 'xs' ? 'h-1' : size === 'sm' ? 'h-1.5' : 'h-2.5', className)}
    >
      {indeterminate ? (
        <div className={cn('absolute inset-y-0 w-2/5 animate-indeterminate rounded-full', barTones[tn])} />
      ) : (
        <div className={cn('h-full rounded-full transition-[width] duration-500 ease-out', barTones[tn])} style={{ width: `${v}%` }} />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ UsageMeter
export interface UsageMeterProps {
  label: Content;
  value: number | null | undefined;
  /** 0 = unlimited */
  limit: number | null | undefined;
  /** 'mb' formats MB → GB/TB; 'count' formats numbers. */
  unit?: 'mb' | 'count';
  icon?: LucideIcon;
  /** Single-line layout for dense lists. */
  compact?: boolean;
  to?: string;
  className?: string;
}
/** <UsageMeter label="Disk" value={usage.disk_mb} limit={limits.disk_mb} unit="mb" icon={HardDrive} /> */
export function UsageMeter({ label, value, limit, unit = 'count', icon: Icon, compact, to, className }: UsageMeterProps) {
  const v = Number(value ?? 0);
  const l = Number(limit ?? 0);
  const isUnlimited = !l;
  const pct = usagePercent(v, l);
  const fmt = (n: number) => (unit === 'mb' ? formatMB(n) : formatNumber(n));
  const tone = usageTone(pct);
  const body = (
    <div className={cn('group grid grid-cols-[minmax(0,1fr)] gap-1.5', className)}>
      <div className="flex items-center gap-2 text-sm">
        {Icon && <Icon className="size-4 shrink-0 text-fg-subtle" aria-hidden />}
        <span className={cn('min-w-0 flex-1 truncate font-medium text-fg', to && 'group-hover:text-primary-text')}>{rt(label)}</span>
        <span className="shrink-0 tabular-nums text-fg-muted">
          <span className={cn('font-semibold', !isUnlimited && pct >= 90 ? 'text-danger' : 'text-fg')}>{fmt(v)}</span>
          <span className="text-fg-subtle"> / {isUnlimited ? <span title={unlimited()}>∞</span> : fmt(l)}</span>
        </span>
      </div>
      {!compact && <Progress value={isUnlimited ? Math.min(100, v > 0 ? 6 : 0) : pct} tone={isUnlimited ? 'primary' : tone} size="sm" label={typeof label === 'string' ? label : undefined} />}
      {!compact && (
        <div className="flex justify-between text-xs text-fg-subtle">
          <span>{isUnlimited ? unlimited() : `${formatNumber(pct, { maximumFractionDigits: 0 })}% ${t('terpakai', 'used')}`}</span>
          {!isUnlimited && pct >= 90 && <span className="font-medium text-danger">{t('Hampir penuh', 'Almost full')}</span>}
        </div>
      )}
    </div>
  );
  return to ? (
    <Link to={to} className="kp-focus -m-1.5 block rounded-lg p-1.5 hover:bg-surface-2">
      {body}
    </Link>
  ) : (
    body
  );
}

// ------------------------------------------------------------------ StatCard
export interface StatCardProps {
  label: Content;
  value: ReactNode;
  icon?: LucideIcon;
  tone?: Tone;
  hint?: Content;
  /** Percentage change, e.g. +12.5 (green) or -3 (red). */
  trend?: { value: number; label?: Text; invert?: boolean };
  to?: string;
  loading?: boolean;
  className?: string;
}
const iconTones: Record<Tone, string> = {
  neutral: 'bg-surface-3 text-fg-muted',
  primary: 'bg-primary-soft text-primary-text',
  success: 'bg-success-soft text-success',
  warning: 'bg-warning-soft text-warning',
  danger: 'bg-danger-soft text-danger',
  info: 'bg-info-soft text-info',
};
/** <StatCard label="Akun aktif" value={128} icon={Server} trend={{ value: 4.2, label: 'vs bulan lalu' }} /> */
export function StatCard({ label, value, icon: Icon, tone = 'primary', hint, trend, to, loading, className }: StatCardProps) {
  const up = (trend?.value ?? 0) >= 0;
  const good = trend?.invert ? !up : up;
  const inner = (
    <Card interactive={!!to} className={cn('flex h-full items-start gap-4 p-5', className)}>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium text-fg-muted">{rt(label)}</p>
        {loading ? <Skeleton className="mt-2 h-7 w-20" /> : <p className="mt-1 truncate text-2xl font-bold tracking-tight tabular-nums text-fg">{value}</p>}
        {(trend || hint) && (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-1.5 text-xs text-fg-subtle">
            {trend && (
              <span className={cn('inline-flex items-center font-semibold', good ? 'text-success' : 'text-danger')}>
                {up ? <ArrowUpRight className="size-3.5" aria-hidden /> : <ArrowDownRight className="size-3.5" aria-hidden />}
                {formatNumber(Math.abs(trend.value), { maximumFractionDigits: 1 })}%
              </span>
            )}
            {trend?.label && <span>{tm(trend.label)}</span>}
            {!trend && hint && <span>{rt(hint)}</span>}
          </div>
        )}
      </div>
      {Icon && (
        <span className={cn('grid size-10 shrink-0 place-items-center rounded-xl', iconTones[tone])}>
          <Icon className="size-5" aria-hidden />
        </span>
      )}
    </Card>
  );
  return to ? (
    <Link to={to} className="kp-focus block rounded-xl">
      {inner}
    </Link>
  ) : (
    inner
  );
}

// ------------------------------------------------------------------ EmptyState
export interface EmptyStateProps {
  icon?: LucideIcon;
  title: Content;
  description?: Content;
  /** Primary action (usually a Button). */
  action?: ReactNode;
  /** Secondary link/action below. */
  secondary?: ReactNode;
  compact?: boolean;
  className?: string;
}
/** Empty states should teach: what is this, why is it empty, what to do next. */
export function EmptyState({ icon: Icon, title, description, action, secondary, compact, className }: EmptyStateProps) {
  return (
    <div className={cn('flex flex-col items-center justify-center text-center', compact ? 'gap-2 px-4 py-8' : 'gap-3 px-6 py-14', className)}>
      {Icon && (
        <span className={cn('relative grid place-items-center rounded-2xl bg-primary-soft text-primary-text', compact ? 'size-11' : 'size-14')}>
          <Icon className={compact ? 'size-5' : 'size-6'} aria-hidden />
        </span>
      )}
      <div className="grid max-w-md gap-1">
        <h3 className={cn('font-bold tracking-tight text-fg', compact ? 'text-[15px]' : 'text-base')}>{rt(title)}</h3>
        {description && <p className="text-sm text-fg-muted">{rt(description)}</p>}
      </div>
      {action && <div className="mt-1 flex flex-wrap items-center justify-center gap-2">{action}</div>}
      {secondary && <div className="text-sm text-fg-subtle">{secondary}</div>}
    </div>
  );
}

// ------------------------------------------------------------------ Alert / Callout
export interface AlertProps {
  tone?: 'info' | 'success' | 'warning' | 'danger' | 'neutral';
  title?: Content;
  children?: ReactNode;
  icon?: LucideIcon | false;
  action?: ReactNode;
  onDismiss?: () => void;
  className?: string;
}
const alertTones = {
  info: { cls: 'border-info/25 bg-info-soft', icon: Info, ic: 'text-info' },
  success: { cls: 'border-success/25 bg-success-soft', icon: CircleCheck, ic: 'text-success' },
  warning: { cls: 'border-warning/30 bg-warning-soft', icon: TriangleAlert, ic: 'text-warning' },
  danger: { cls: 'border-danger/25 bg-danger-soft', icon: CircleX, ic: 'text-danger' },
  neutral: { cls: 'border-line bg-surface-2', icon: Info, ic: 'text-fg-subtle' },
};
/** <Alert tone="warning" title="DNS belum mengarah ke server ini">Ubah nameserver di registrar…</Alert> */
export function Alert({ tone = 'info', title, children, icon, action, onDismiss, className }: AlertProps) {
  const cfg = alertTones[tone];
  const Icon = icon === false ? null : (icon ?? cfg.icon);
  return (
    <div role={tone === 'danger' || tone === 'warning' ? 'alert' : 'status'} className={cn('flex gap-3 rounded-lg border px-4 py-3 text-sm', cfg.cls, className)}>
      {Icon && <Icon className={cn('mt-0.5 size-[18px] shrink-0', cfg.ic)} aria-hidden />}
      <div className="min-w-0 flex-1 text-fg">
        {title && <p className="font-semibold">{rt(title)}</p>}
        {children && <div className={cn('text-fg-muted [&_a]:font-semibold [&_a]:text-primary-text [&_a]:underline-offset-2 hover:[&_a]:underline', title && 'mt-0.5')}>{children}</div>}
        {action && <div className="mt-2.5 flex flex-wrap gap-2">{action}</div>}
      </div>
      {onDismiss && (
        <button type="button" onClick={onDismiss} className="kp-focus -mr-1 -mt-0.5 grid size-7 shrink-0 place-items-center rounded text-fg-subtle hover:bg-black/5 hover:text-fg dark:hover:bg-white/5" aria-label={t('Tutup', 'Dismiss')}>
          <X className="size-4" />
        </button>
      )}
    </div>
  );
}
export const Callout = Alert;

const errorBtn = 'kp-focus inline-flex items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3 py-1.5 text-[13px] font-semibold text-fg hover:bg-surface-2';

export interface ErrorStateProps {
  error: unknown;
  /** Shown as "Coba lagi" for transient errors (5xx, network, 408/429). Ignored for permanent 4xx. */
  onRetry?: () => void;
  className?: string;
  title?: Text;
  /** Permanent 4xx: where "Kembali" goes (default: browser history back, else home). */
  backTo?: string;
}

/**
 * Error box for a failed query. Transient errors offer "Coba lagi"; permanent 4xx (403/404/422…,
 * not 408/429) never do — they explain "not found" / "no access" and offer back + home instead.
 */
/** Compare two messages ignoring case, punctuation and spacing ("Data tidak ditemukan." == "data tidak ditemukan"). */
function sameText(a: string, b: string): boolean {
  const norm = (v: string) => v.toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, ' ').trim();
  return norm(a) === norm(b);
}

export function ErrorState({ error, onRetry, className, title, backTo }: ErrorStateProps) {
  const inRouter = useInRouterContext();
  const message = error instanceof Error && error.message ? error.message : t('Terjadi kesalahan.', 'Something went wrong.');
  /** The server message, unless it only repeats the title (in either language) or the hint. */
  const extra = (shownTitle: Text, fallbackTitle: Msg, hint = '') =>
    [tm(shownTitle), fallbackTitle.id, fallbackTitle.en, hint].some((v) => v && sameText(v, message)) ? null : message;
  if (isPermanentClientError(error)) {
    const s = error.status;
    const cfg =
      s === 404 || s === 410
        ? {
            title: { id: 'Data tidak ditemukan', en: 'Not found' },
            hint: t('Data ini mungkin sudah dihapus, atau alamatnya salah.', 'It may have been deleted, or the address is wrong.'),
          }
        : s === 401 || s === 403
          ? {
              title: { id: 'Tidak ada akses', en: 'No access' },
              hint: t('Anda tidak memiliki izin untuk membuka ini. Hubungi administrator jika menurut Anda ini keliru.', 'You do not have permission to open this. Contact your administrator if you think this is a mistake.'),
            }
          : { title: { id: 'Permintaan tidak dapat diproses', en: 'The request could not be processed' }, hint: '' };
    const canGoBack = !backTo && typeof window !== 'undefined' && window.history.length > 1;
    const back = backTo && inRouter ? (
      <Link to={backTo} className={errorBtn}>
        <ArrowLeft className="size-3.5" aria-hidden /> {t('Kembali', 'Go back')}
      </Link>
    ) : canGoBack ? (
      <button type="button" onClick={() => window.history.back()} className={errorBtn}>
        <ArrowLeft className="size-3.5" aria-hidden /> {t('Kembali', 'Go back')}
      </button>
    ) : null;
    const home = inRouter ? (
      <Link to="/" className={errorBtn}>
        <House className="size-3.5" aria-hidden /> {t('Ke beranda', 'Go home')}
      </Link>
    ) : (
      <a href="/" className={errorBtn}>
        <House className="size-3.5" aria-hidden /> {t('Ke beranda', 'Go home')}
      </a>
    );
    const msg = extra(title ?? cfg.title, cfg.title, cfg.hint);
    return (
      <Alert tone="warning" title={title ?? cfg.title} className={className} action={<>{back}{home}</>}>
        {msg}
        {cfg.hint ? <span className={cn('block', msg && 'mt-0.5')}>{cfg.hint}</span> : null}
      </Alert>
    );
  }
  const loadTitle: Msg = { id: 'Data tidak dapat dimuat', en: 'Could not load data' };
  return (
    <Alert
      tone="danger"
      title={title ?? loadTitle}
      className={className}
      action={
        onRetry ? (
          <button type="button" onClick={onRetry} className={errorBtn}>
            {t('Coba lagi', 'Try again')}
          </button>
        ) : undefined
      }
    >
      {extra(title ?? loadTitle, loadTitle)}
    </Alert>
  );
}

// ------------------------------------------------------------------ Tabs
export const Tabs = RTabs.Root;
export interface TabsListProps extends RTabs.TabsListProps {
  variant?: 'underline' | 'pills';
  ref?: Ref<HTMLDivElement>;
}
const TAB_FADE = 32;
/**
 * Tab row. When the tabs do not fit (phones) the row scrolls sideways: the overflowing edge fades out
 * (mask, works on any background) so a cut-off tab reads as "more this way", and the active tab is
 * always scrolled into view (on mount and whenever it changes).
 */
export function TabsList({ className, variant = 'underline', ref, style, ...rest }: TabsListProps) {
  const elRef = useRef<HTMLDivElement | null>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const setRef = useCallback(
    (el: HTMLDivElement | null) => {
      elRef.current = el;
      if (typeof ref === 'function') ref(el);
      else if (ref) (ref as { current: HTMLDivElement | null }).current = el;
    },
    [ref],
  );
  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    const measure = () => {
      const left = el.scrollLeft > 1;
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      setEdges((p) => (p.left === left && p.right === right ? p : { left, right }));
    };
    const reveal = (smooth: boolean) => {
      const tab = el.querySelector<HTMLElement>('[role="tab"][data-state="active"]');
      if (!tab || el.scrollWidth <= el.clientWidth) return;
      const box = el.getBoundingClientRect();
      const r = tab.getBoundingClientRect();
      const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const behavior: ScrollBehavior = smooth && !reduce ? 'smooth' : 'auto';
      if (r.left < box.left + TAB_FADE) el.scrollBy({ left: r.left - box.left - TAB_FADE, behavior });
      else if (r.right > box.right - TAB_FADE) el.scrollBy({ left: r.right - box.right + TAB_FADE, behavior });
    };
    reveal(false);
    measure();
    el.addEventListener('scroll', measure, { passive: true });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => measure()) : null;
    ro?.observe(el);
    const mo = new MutationObserver((records) => {
      if (records.some((m) => m.type === 'attributes' && (m.target as HTMLElement).getAttribute?.('data-state') === 'active')) reveal(true);
      measure();
    });
    mo.observe(el, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['data-state'] });
    return () => {
      el.removeEventListener('scroll', measure);
      ro?.disconnect();
      mo.disconnect();
    };
  }, []);
  const mask =
    edges.left || edges.right
      ? `linear-gradient(to right, ${edges.left ? 'transparent' : '#000'} 0, #000 ${edges.left ? TAB_FADE : 0}px, #000 calc(100% - ${edges.right ? TAB_FADE : 0}px), ${edges.right ? 'transparent' : '#000'} 100%)`
      : undefined;
  return (
    <RTabs.List
      ref={setRef}
      className={cn(
        'flex max-w-full items-center overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
        variant === 'underline' ? 'gap-1 border-b border-line' : 'w-fit gap-1 rounded-lg bg-surface-3 p-1',
        className,
      )}
      data-variant={variant}
      data-overflow-left={edges.left || undefined}
      data-overflow-right={edges.right || undefined}
      style={mask ? { ...style, maskImage: mask, WebkitMaskImage: mask } : style}
      {...rest}
    />
  );
}
export interface TabsTriggerProps extends RTabs.TabsTriggerProps {
  icon?: LucideIcon;
  count?: number;
}
export function TabsTrigger({ className, icon: Icon, count, children, ...rest }: TabsTriggerProps) {
  return (
    <RTabs.Trigger
      className={cn(
        'kp-focus group relative inline-flex shrink-0 items-center gap-2 whitespace-nowrap text-sm font-semibold text-fg-muted transition-colors hover:text-fg disabled:opacity-50',
        // underline variant (default)
        '[[data-variant=underline]_&]:-mb-px [[data-variant=underline]_&]:border-b-2 [[data-variant=underline]_&]:border-transparent [[data-variant=underline]_&]:px-3 [[data-variant=underline]_&]:py-2.5',
        '[[data-variant=underline]_&]:data-[state=active]:border-primary [[data-variant=underline]_&]:data-[state=active]:text-fg',
        // pills variant
        '[[data-variant=pills]_&]:rounded-md [[data-variant=pills]_&]:px-3 [[data-variant=pills]_&]:py-1.5',
        '[[data-variant=pills]_&]:data-[state=active]:bg-surface [[data-variant=pills]_&]:data-[state=active]:text-fg [[data-variant=pills]_&]:data-[state=active]:shadow-xs',
        className,
      )}
      {...rest}
    >
      {Icon && <Icon className="size-4" aria-hidden />}
      {children}
      {count !== undefined && <span className="rounded-full bg-surface-3 px-1.5 py-px text-[11px] font-bold tabular-nums text-fg-muted group-data-[state=active]:bg-primary-soft group-data-[state=active]:text-primary-text">{count}</span>}
    </RTabs.Trigger>
  );
}
export function TabsContent({ className, ...rest }: RTabs.TabsContentProps) {
  return <RTabs.Content className={cn('pt-5 outline-none', className)} {...rest} />;
}

// ------------------------------------------------------------------ Kbd / Avatar
export function Kbd({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <kbd className={cn('inline-flex h-5 min-w-5 items-center justify-center rounded border border-line-strong bg-surface-2 px-1 font-mono text-[11px] font-medium text-fg-muted shadow-[0_1px_0_var(--kp-line-strong)]', className)}>
      {children}
    </kbd>
  );
}

const AVATAR_COLORS = ['bg-[#2f6bff]', 'bg-[#0f766e]', 'bg-[#9333ea]', 'bg-[#c2410c]', 'bg-[#be123c]', 'bg-[#0369a1]', 'bg-[#4d7c0f]', 'bg-[#475569]'];
export function Avatar({ name, src, size = 'md', className }: { name: string; src?: string | null; size?: 'xs' | 'sm' | 'md' | 'lg'; className?: string }) {
  const initials =
    name
      .trim()
      .split(/[\s._@-]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((s) => s[0]!.toUpperCase())
      .join('') || '?';
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const sz = size === 'xs' ? 'size-6 text-[10px]' : size === 'sm' ? 'size-8 text-xs' : size === 'lg' ? 'size-12 text-base' : 'size-9 text-[13px]';
  return src ? (
    <img src={src} alt={name} className={cn('shrink-0 rounded-full object-cover', sz, className)} />
  ) : (
    <span aria-hidden className={cn('grid shrink-0 select-none place-items-center rounded-full font-bold text-white', sz, AVATAR_COLORS[h % AVATAR_COLORS.length], className)}>
      {initials}
    </span>
  );
}

/** Small "i" icon with a tooltip, placed next to labels. */
export function InfoTip({ content, className }: { content: Content; className?: string }) {
  return (
    <Tooltip content={content}>
      <button type="button" className={cn('kp-focus inline-grid size-4 place-items-center rounded-full text-fg-subtle hover:text-fg', className)} aria-label={t('Info', 'Info')}>
        <Info className="size-3.5" />
      </button>
    </Tooltip>
  );
}
