import { Activity, CircleAlert, CircleCheck, CircleX, Cpu, Lock, RefreshCw, Server, Settings2, TriangleAlert } from 'lucide-react';
import { Alert, Badge, Button, Card, CardContent, CardHeader, ErrorState, PageHeader, Skeleton } from '@/components/ui';
import { formatDateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi } from '@/lib/query';
import { API, type Health as HealthData, type HealthCheck } from '../api';

const GROUPS: { key: HealthCheck['group']; id: string; en: string; icon: typeof Server }[] = [
  { key: 'panel', id: 'Panel', en: 'Panel', icon: Activity },
  { key: 'system', id: 'Sistem', en: 'System', icon: Cpu },
  { key: 'services', id: 'Layanan', en: 'Services', icon: Server },
  { key: 'security', id: 'Keamanan', en: 'Security', icon: Lock },
  { key: 'config', id: 'Konfigurasi', en: 'Configuration', icon: Settings2 },
];
const ICON = { ok: CircleCheck, warn: TriangleAlert, fail: CircleX } as const;
const COLOR = { ok: 'text-success', warn: 'text-warning', fail: 'text-danger' } as const;

export default function Health() {
  const q = useApi<HealthData>(`${API}/health`, { staleTime: 0 });
  const h = q.data;
  const overall = h?.status ?? 'ok';
  return (
    <div className="grid gap-6">
      <PageHeader icon={Activity} title={t('Cek kesehatan panel', 'Panel health check')} description={t('Pemeriksaan otomatis database, disk, layanan, dan pengaturan keamanan.', 'Automatic checks of the database, disk, services and security settings.')}
        actions={<Button variant="outline" icon={RefreshCw} loading={q.isFetching} onClick={() => void q.refetch()}>{t('Periksa ulang', 'Check again')}</Button>} />
      {q.error && !h && <ErrorState error={q.error} onRetry={() => void q.refetch()} />}
      {!h && !q.error && <div className="grid gap-4"><Skeleton className="h-24" /><Skeleton className="h-48" /></div>}
      {h && (
        <>
          <Alert tone={overall === 'ok' ? 'success' : overall === 'warn' ? 'warning' : 'danger'} icon={ICON[overall]}
            title={overall === 'ok' ? t('Semua sehat', 'Everything is healthy') : overall === 'warn' ? t('Ada hal yang perlu diperhatikan', 'Some things need attention') : t('Ada masalah serius', 'There are serious problems')}>
            <p>{t(`${h.summary.ok} baik, ${h.summary.warn} peringatan, ${h.summary.fail} gagal.`, `${h.summary.ok} OK, ${h.summary.warn} warnings, ${h.summary.fail} failed.`)} <span className="text-fg-muted">{t('Diperiksa', 'Checked')} {formatDateTime(h.generated_at)}</span></p>
          </Alert>
          {GROUPS.map((g) => {
            const rows = h.checks.filter((c) => c.group === g.key);
            if (!rows.length) return null;
            const bad = rows.filter((c) => c.status !== 'ok').length;
            return (
              <Card key={g.key}>
                <CardHeader icon={g.icon} title={t(g.id, g.en)} actions={bad > 0 ? <Badge tone="warning" size="sm">{t(`${bad} perlu dicek`, `${bad} to review`)}</Badge> : <Badge tone="success" size="sm">OK</Badge>} />
                <CardContent className="p-0">
                  <ul className="divide-y divide-line">
                    {rows.map((c) => {
                      const Icon = ICON[c.status] ?? CircleAlert;
                      return (
                        <li key={c.key} className="flex items-start gap-3 px-4 py-3 sm:px-5">
                          <Icon className={`mt-0.5 size-5 shrink-0 ${COLOR[c.status]}`} aria-hidden />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{c.title}</span><span className="sr-only">{c.status === 'ok' ? t('baik', 'OK') : c.status === 'warn' ? t('peringatan', 'warning') : t('gagal', 'failed')}</span></div>
                            <p className="text-sm text-fg-muted">{c.detail}</p>
                            {c.hint && c.status !== 'ok' && <p className="mt-1 text-sm text-fg">{t('Saran:', 'Suggestion:')} {c.hint}</p>}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </CardContent>
              </Card>
            );
          })}
        </>
      )}
    </div>
  );
}
