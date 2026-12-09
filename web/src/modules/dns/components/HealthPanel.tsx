import { AlertTriangle, CheckCircle2, MinusCircle, RefreshCw, XCircle } from 'lucide-react';
import { useState } from 'react';
import { Alert, Badge, Button, Card, CardContent, CardHeader, ErrorState, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { formatRelative } from '@/lib/format';
import { t } from '@/lib/i18n';
import { invalidate, useApi } from '@/lib/query';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { healthLabel, healthTone, type DnsZone, type HealthReport } from '../api';

const ICON = { ok: CheckCircle2, warn: AlertTriangle, fail: XCircle, skip: MinusCircle } as const;
const COLOR = { ok: 'text-success', warn: 'text-warning', fail: 'text-danger', skip: 'text-fg-subtle' } as const;

/** DNS health report: delegation, A record, MX, SPF, DMARC ... with plain-language results. */
export default function HealthPanel({ zone, base }: { zone: DnsZone; base: string }) {
  const url = `${base}/zones/${zone.id}/health`;
  const { data, isLoading, error, refetch } = useApi<HealthReport>(url);
  const [busy, setBusy] = useState(false);

  async function recheck() {
    setBusy(true);
    try {
      const r = await api<HealthReport>(url, { query: { refresh: 1 } });
      invalidate(`${base}/zones`);
      await refetch();
      toast.success(r.status === 'ok' ? t('Semua pengecekan lolos', 'All checks passed') : t('Pengecekan selesai', 'Check finished'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (isLoading) {
    return (
      <Card>
        <CardContent className="grid gap-3">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </CardContent>
      </Card>
    );
  }
  if (error || !data) return <ErrorState error={error} onRetry={refetch} />;

  const problems = data.checks.filter((c) => c.status === 'fail' || c.status === 'warn').length;

  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader
          title={
            <span className="flex flex-wrap items-center gap-2">
              {t('Kesehatan DNS', 'DNS health')}
              <Badge tone={healthTone(data.status)} dot>
                {healthLabel(data.status)}
              </Badge>
            </span>
          }
          description={
            data.status === 'ok'
              ? t('Semua beres. Website dan email domain ini seharusnya berjalan normal.', 'All good. Website and email for this domain should work normally.')
              : t(`${problems} hal perlu diperhatikan. Lihat penjelasan di tiap baris di bawah.`, `${problems} things need attention. Each row below explains what to do.`)
          }
          actions={
            <Button variant="outline" icon={RefreshCw} loading={busy} onClick={recheck}>
              {t('Cek ulang', 'Check again')}
            </Button>
          }
        />
        <CardContent className="grid gap-1">
          {data.simulated && (
            <Alert tone="info" className="mb-2">
              {t('Mode simulasi: hasil dibaca dari data panel, bukan dari internet.', 'Simulation mode: results come from panel data, not the internet.')}
            </Alert>
          )}
          <ul className="divide-y divide-line">
            {data.checks.map((c) => {
              const Icon = ICON[c.status] ?? MinusCircle;
              return (
                <li key={c.key} className="flex gap-3 py-3">
                  <Icon className={cn('mt-0.5 size-5 shrink-0', COLOR[c.status])} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-fg">{c.title}</span>
                      <span className="sr-only">{healthLabel(c.status)}</span>
                    </div>
                    <p className="text-sm text-fg-muted">{c.message}</p>
                    {c.details?.error && <p className="mt-1 break-words font-mono text-xs text-fg-subtle">{String(c.details.error)}</p>}
                  </div>
                </li>
              );
            })}
          </ul>
          <p className="pt-2 text-xs text-fg-subtle">
            {t('Terakhir dicek', 'Last checked')} {formatRelative(data.checked_at)}
            {data.cached ? ` · ${t('dari cache 15 menit', 'from 15-minute cache')}` : ''}
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
