import { useId } from 'react';
import { FlaskConical } from 'lucide-react';
import { useMeta } from '@/lib/auth';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { Badge } from './display';
import { Tooltip } from './overlay';

/** The "K" monogram (SVG, primary blue). */
export function BrandMark({ size = 32, className }: { size?: number; className?: string }) {
  // Unique gradient id per instance: a shared id breaks when the first SVG is inside a display:none container.
  const gid = 'kp-mark-' + useId().replace(/[^a-zA-Z0-9_-]/g, '');
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" className={cn('shrink-0', className)} aria-hidden>
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#4d84ff" />
          <stop offset="1" stopColor="#2f6bff" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill={`url(#${gid})`} />
      <path d="M11 8.5v15" stroke="#fff" strokeWidth="3.2" strokeLinecap="round" />
      <path d="M21.5 8.5 13.6 16l8.4 7.5" stroke="#fff" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <circle cx="23.2" cy="16" r="1.9" fill="#bcd0ff" />
    </svg>
  );
}

export interface BrandLogoProps {
  /** Mark size in px (default 32). */
  size?: number;
  /** Show the panel name next to the mark (default true). */
  withText?: boolean;
  /** 'light' = white text (on the navy sidebar), 'default' = normal text colour. */
  tone?: 'default' | 'light';
  /** Second line under the name (e.g. "WHM" / "Hosting"). */
  subtitle?: string;
  className?: string;
}

/** Brand logo: branding.logo_url when set, otherwise the K monogram + panel name. */
export function BrandLogo({ size = 32, withText = true, tone = 'default', subtitle, className }: BrandLogoProps) {
  const branding = useMeta().data?.branding;
  const name = branding?.short_name || branding?.panel_name || 'Krevia Panel';
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-2.5', className)}>
      {branding?.logo_url ? (
        <img src={branding.logo_url} alt={name} style={{ height: size }} className="w-auto max-w-[160px] shrink-0 object-contain" />
      ) : (
        <BrandMark size={size} />
      )}
      {withText && (
        <span className="grid min-w-0 leading-tight">
          <span className={cn('truncate text-[15px] font-bold tracking-tight', tone === 'light' ? 'text-white' : 'text-fg')}>{name}</span>
          {subtitle && <span className={cn('truncate text-[11px] font-medium uppercase tracking-[0.12em]', tone === 'light' ? 'text-nav-fg' : 'text-fg-subtle')}>{subtitle}</span>}
        </span>
      )}
    </span>
  );
}

/** Amber "Mode Simulasi" pill with an explanation tooltip. Render only when mode === 'sim'. */
export function SimModeBadge({ className, compact }: { className?: string; compact?: boolean }) {
  return (
    <Tooltip content={t('Mode Simulasi: perubahan tidak menyentuh server sungguhan', 'Simulation mode: changes do not touch a real server')}>
      <span tabIndex={0} className={cn('kp-focus rounded-full', className)}>
        <Badge tone="warning" icon={FlaskConical} size="sm">
          {compact ? t('Simulasi', 'Sim') : t('Mode Simulasi', 'Simulation')}
        </Badge>
      </span>
    </Tooltip>
  );
}
