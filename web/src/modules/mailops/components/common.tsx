import { Fragment } from 'react';
import { ApiError } from '@/lib/api';
import { formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import { tm, type Msg } from '@/lib/i18n';
import { Badge } from '@/components/ui';
import { deliveryLabel, deliveryTone, healthLabel, healthTone } from '../api';

export function HealthBadge({ status, size }: { status: string; size?: 'sm' | 'md' }) {
  return <Badge tone={healthTone(status)} dot size={size}>{healthLabel(status)}</Badge>;
}

export function DeliveryBadge({ status }: { status: string }) {
  return <Badge tone={deliveryTone(status)} dot>{deliveryLabel(status)}</Badge>;
}

export function msgText(m: Msg | string | null | undefined): string {
  return m ? tm(m) : '';
}

/** Native range slider with a visible value and end labels (keyboard accessible). */
export function RangeField({
  value, onChange, min, max, step = 1, id, leftLabel, rightLabel, disabled, ariaLabel,
}: {
  value: number; onChange: (v: number) => void; min: number; max: number; step?: number; id?: string;
  leftLabel?: string; rightLabel?: string; disabled?: boolean; ariaLabel?: string;
}) {
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <div className={cn('grid gap-1.5', disabled && 'opacity-60')}>
      <div className="flex items-center gap-3">
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          aria-label={ariaLabel}
          onChange={(e) => onChange(Number(e.target.value))}
          className="h-2 w-full cursor-pointer appearance-none rounded-full bg-surface-3 accent-primary focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary"
          style={{ background: `linear-gradient(to right, var(--color-primary) ${pct}%, var(--color-surface-3, #e5e7eb) ${pct}%)` }}
        />
        <span className="w-12 shrink-0 rounded-md border border-line bg-surface px-2 py-1 text-center font-mono text-sm font-semibold tabular-nums text-fg">{value}</span>
      </div>
      {(leftLabel || rightLabel) && (
        <div className="flex justify-between text-xs text-fg-subtle">
          <span>{leftLabel}</span>
          <span>{rightLabel}</span>
        </div>
      )}
    </div>
  );
}

/** Email address that may only wrap right before the "@" (never mid-word like "out / look.com"). */
export function EmailText({ value, className }: { value: string | null | undefined; className?: string }) {
  if (!value) return <span className={cn('text-fg-subtle', className)}>—</span>;
  const at = value.indexOf('@');
  return (
    <span className={cn('[overflow-wrap:anywhere]', className)} title={value}>
      {at > 0 ? <Fragment>{value.slice(0, at)}<wbr />{value.slice(at)}</Fragment> : value}
    </span>
  );
}

export const INLINE_FAILED = Symbol('inline-failed');

/**
 * Runs a mutation; a 4xx API error without per-field details (e.g. "Kotak surat tidak ditemukan") is shown
 * under `field` instead of as a toast. Returns INLINE_FAILED in that case.
 */
export async function inlineError<T>(
  form: { setError: (key: string, message: Msg | string | undefined) => void },
  field: string,
  fn: () => Promise<T>,
): Promise<T | typeof INLINE_FAILED> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ApiError && !Object.keys(e.fields).length && [400, 404, 409].includes(e.status)) {
      form.setError(field, e.message);
      return INLINE_FAILED;
    }
    throw e;
  }
}

/** "1 sampai 100" style range check for numeric form fields. */
export function outOfRange(v: unknown, min: number, max: number, integer = true): Msg | undefined {
  const n = Number(v);
  if (v === '' || v == null || !Number.isFinite(n)) return { id: 'Isi dengan angka', en: 'Enter a number' };
  if (integer && !Number.isInteger(n)) return { id: 'Isi dengan bilangan bulat', en: 'Enter a whole number' };
  if (n < min || n > max) return { id: `Isi antara ${formatNumber(min)} dan ${formatNumber(max)}`, en: `Enter a value between ${min.toLocaleString('en')} and ${max.toLocaleString('en')}` };
  return undefined;
}

export const EMAIL_RE = /^[^@\s]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
export const DOMAIN_RE = /^(?=.{3,253}$)([a-z0-9-]+\.)+[a-z]{2,}$/i;
