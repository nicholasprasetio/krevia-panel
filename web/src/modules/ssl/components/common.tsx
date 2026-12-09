import { FlaskConical } from 'lucide-react';
import { Badge, Tooltip } from '@/components/ui';
import { formatDate } from '@/lib/format';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { describeDays, KIND_LABEL, STATUS_LABEL, type CertStatus, type Certificate } from '../api';

const TONE: Record<CertStatus, 'success' | 'warning' | 'danger' | 'info' | 'neutral'> = {
  valid: 'success',
  expiring: 'warning',
  expired: 'danger',
  selfsigned: 'info',
  none: 'neutral',
};

export function CertStatusBadge({ status, className }: { status: CertStatus; className?: string }) {
  return (
    <Badge tone={TONE[status] ?? 'neutral'} dot className={className}>
      {(STATUS_LABEL[status] ?? (() => status))()}
    </Badge>
  );
}

export function SimBadge() {
  return (
    <Tooltip content={t('Sertifikat simulasi dari CA contoh, tidak dipercaya browser.', 'Simulated certificate from a sample CA, not trusted by browsers.')}>
      <span>
        <Badge tone="neutral" outline icon={FlaskConical} size="sm">{t('Simulasi', 'Simulated')}</Badge>
      </span>
    </Tooltip>
  );
}

export function KindBadge({ cert }: { cert: Pick<Certificate, 'kind' | 'simulated'> }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Badge tone={cert.kind === 'autossl' ? 'primary' : 'neutral'} outline size="sm">{(KIND_LABEL[cert.kind] ?? (() => cert.kind))()}</Badge>
      {cert.simulated && <SimBadge />}
    </span>
  );
}

/** Expiry date + countdown, coloured by urgency. */
export function ExpiryCell({ cert }: { cert: Pick<Certificate, 'not_after' | 'days_left' | 'status'> }) {
  const tone = cert.status === 'expired' ? 'text-danger' : cert.status === 'expiring' ? 'text-warning' : 'text-fg-muted';
  return (
    <div className="grid leading-tight">
      <span className="text-sm">{formatDate(cert.not_after)}</span>
      <span className={cn('text-xs', tone)}>{describeDays(cert.days_left)}</span>
    </div>
  );
}

export function IssuerCell({ cert }: { cert: Pick<Certificate, 'issuer_org' | 'issuer_cn' | 'provider'> }) {
  return (
    <div className="grid whitespace-normal leading-tight [overflow-wrap:anywhere]">
      <span className="text-sm">{cert.issuer_org || cert.issuer_cn || '-'}</span>
      {cert.issuer_cn && cert.issuer_org && <span className="text-xs text-fg-subtle">{cert.issuer_cn}</span>}
    </div>
  );
}

export function NamesList({ names, max = 3 }: { names: string[]; max?: number }) {
  const shown = names.slice(0, max);
  const rest = names.length - shown.length;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {shown.map((n) => (
        <span key={n} className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-xs">{n}</span>
      ))}
      {rest > 0 && <span className="text-xs text-fg-subtle">+{rest}</span>}
    </span>
  );
}
