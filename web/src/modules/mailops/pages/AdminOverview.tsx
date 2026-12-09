import { CheckCircle2, ExternalLink, Gauge, Inbox, KeyRound, RefreshCw, ScrollText, ServerCog, Settings2, ShieldCheck, XCircle } from 'lucide-react';
import {
  Alert, Badge, Button, Card, CardContent, CardHeader, ErrorState, PageHeader, Skeleton, StatCard, UsageMeter, confirm,
} from '@/components/ui';
import { formatDateTime, formatNumber } from '@/lib/format';
import { t, tm, type Msg } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { useApi, useApiMutation } from '@/lib/query';
import { deliveryLabel, DELIVERY_STATUSES } from '../api';

interface Overview {
  mode: string;
  checks: { key: string; ok: boolean; label: Msg | string; detail: string | null }[];
  queue: { total: number; incoming: number; active: number; deferred: number; hold: number; maildrop: number; corrupt: number };
  deliveries_24h: Record<string, number>;
  dkim: { domains: number; with_dkim: number };
  applied: { at: string | null; error: string | null; changed: string[] } | null;
  rspamd_url: string | null;
}

export default function AdminOverview() {
  const q = useApi<Overview>('/api/admin/mail/overview', { refetchInterval: 15_000, staleTime: 0 });
  const apply = useApiMutation<{ force: boolean }, { ok: boolean; changed: string[] }>({
    url: '/api/admin/mail/apply',
    invalidate: ['/api/admin/mail'],
    success: (r) => ({ id: `Berhasil menerapkan konfigurasi (${r.changed.length} berkas berubah)`, en: `Configuration applied successfully (${r.changed.length} file(s) changed)` }),
  });

  const o = q.data;
  const failing = o?.checks.filter((c) => !c.ok) ?? [];
  const sent = o?.deliveries_24h.sent ?? 0;
  const bad = (o?.deliveries_24h.bounced ?? 0) + (o?.deliveries_24h.rejected ?? 0);

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={ServerCog}
        title={t('Kesehatan email', 'Mail health')}
        description={t('Kesehatan layanan email, antrean dan pengiriman 24 jam terakhir dalam satu layar.', 'Health of the mail services, the queue and the last 24 hours of delivery at a glance.')}
        actions={
          <>
            <Button variant="outline" icon={RefreshCw} loading={q.isFetching && !q.isLoading} onClick={() => void q.refetch()}>{t('Segarkan', 'Refresh')}</Button>
            <Button
              icon={ShieldCheck}
              loading={apply.isPending}
              onClick={() => void confirm({
                title: t('Terapkan ulang konfigurasi email?', 'Re-apply the mail configuration?'),
                description: t('Konfigurasi Rspamd, Postfix dan Dovecot dibuat ulang, diperiksa, lalu dimuat ulang. Jika ada yang gagal, konfigurasi sebelumnya dipulihkan otomatis.', 'The Rspamd, Postfix and Dovecot configuration is rebuilt, validated and reloaded. If anything fails the previous configuration is restored automatically.'),
                confirmLabel: t('Terapkan', 'Apply'),
                onConfirm: () => apply.mutateAsync({ force: true }),
              })}
            >
              {t('Terapkan konfigurasi', 'Apply configuration')}
            </Button>
          </>
        }
      />

      {q.isLoading ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28 rounded-xl" />)}</div>
      ) : q.error || !o ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <>
          {failing.length > 0 && (
            <Alert tone="danger" title={t(`${failing.length} layanan bermasalah`, `${failing.length} service(s) need attention`)}>
              {failing.map((c) => tm(c.label)).join(', ')}
            </Alert>
          )}
          {o.applied?.error && (
            <Alert tone="warning" title={t('Penerapan konfigurasi terakhir gagal', 'The last configuration apply failed')}>{o.applied.error}</Alert>
          )}

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard label={t('Email dalam antrean', 'Queued messages')} value={formatNumber(o.queue.total)} icon={Inbox} tone={o.queue.total > 50 ? 'warning' : 'neutral'} hint={t(`${o.queue.deferred} tertunda, ${o.queue.hold} ditahan`, `${o.queue.deferred} deferred, ${o.queue.hold} on hold`)} to={adminPath('mail/queue')} />
            <StatCard label={t('Terkirim 24 jam', 'Delivered, 24 h')} value={formatNumber(sent)} icon={CheckCircle2} tone="success" to={adminPath('mail/deliveries')} />
            <StatCard label={t('Gagal / ditolak 24 jam', 'Failed / rejected, 24 h')} value={formatNumber(bad)} icon={XCircle} tone={bad > 0 ? 'danger' : 'neutral'} to={adminPath('mail/deliveries')} />
            <StatCard label={t('Domain dengan DKIM', 'Domains with DKIM')} value={`${o.dkim.with_dkim}/${o.dkim.domains}`} icon={KeyRound} tone={o.dkim.with_dkim < o.dkim.domains ? 'warning' : 'success'} to={adminPath('mail/deliverability')} />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader title={t('Pemeriksaan layanan', 'Service checks')} description={t('Semua komponen yang harus aktif agar email berjalan.', 'Every component that must run for mail to work.')} />
              <CardContent>
                <ul className="divide-y divide-line">
                  {o.checks.map((c) => (
                    <li key={c.key} className="flex items-start justify-between gap-3 py-2">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-fg">{tm(c.label)}</div>
                        {c.detail && <div className="break-words text-xs text-fg-subtle">{c.detail}</div>}
                      </div>
                      <Badge tone={c.ok ? 'success' : 'danger'} dot>{c.ok ? t('Aktif', 'OK') : t('Bermasalah', 'Problem')}</Badge>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>

            <div className="grid content-start gap-4">
              <Card>
                <CardHeader title={t('Pengiriman 24 jam terakhir', 'Delivery, last 24 hours')} />
                <CardContent className="grid gap-3">
                  {DELIVERY_STATUSES.map((s) => {
                    const total = DELIVERY_STATUSES.reduce((a, k) => a + (o.deliveries_24h[k] ?? 0), 0);
                    return <UsageMeter key={s} compact label={deliveryLabel(s)} value={o.deliveries_24h[s] ?? 0} limit={total || 1} unit="count" />;
                  })}
                </CardContent>
              </Card>
              <Card>
                <CardHeader title={t('Pintasan', 'Shortcuts')} />
                <CardContent className="flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" icon={Inbox} to={adminPath('mail/queue')}>{t('Antrean', 'Queue')}</Button>
                  <Button variant="outline" size="sm" icon={Settings2} to={adminPath('mail/settings')}>{t('Pengaturan', 'Settings')}</Button>
                  <Button variant="outline" size="sm" icon={Gauge} to={adminPath('mail/limits')}>{t('Batas kirim', 'Send limits')}</Button>
                  <Button variant="outline" size="sm" icon={ScrollText} to={adminPath('mail/log')}>{t('Log email', 'Mail log')}</Button>
                  {o.rspamd_url && <Button variant="outline" size="sm" icon={ExternalLink} href={o.rspamd_url}>Rspamd</Button>}
                </CardContent>
              </Card>
              <p className="text-xs text-fg-subtle">
                {o.applied?.at ? t(`Konfigurasi terakhir diterapkan ${formatDateTime(o.applied.at)}.`, `Configuration last applied ${formatDateTime(o.applied.at)}.`) : t('Konfigurasi belum pernah diterapkan sejak panel dijalankan.', 'The configuration has not been applied since the panel started.')}
              </p>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
