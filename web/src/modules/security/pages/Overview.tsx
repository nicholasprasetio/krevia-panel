import { Ban, Bot, FileWarning, KeyRound, ShieldCheck, ShieldHalf } from 'lucide-react';
import { Card, CardContent, CardHeader, ErrorState, PageHeader, Skeleton, StatCard } from '@/components/ui';
import { t } from '@/lib/i18n';
import { hostingPath, useAccountId } from '@/lib/modules';
import { useApi } from '@/lib/query';
import { CheckList, ScoreRing } from '../components/Checks';
import type { Check } from '../api';

interface Overview {
  score: number;
  grade: string;
  checks: Check[];
  counts: { blocked_ips: number; ssh_keys: number; ai_sites: number; modsec_sites: number; open_threats: number };
  ssh: { enabled: boolean; port: number };
  modsecurity_available: boolean;
  malware_schedule: string;
}

export default function Overview() {
  const accountId = useAccountId();
  const { data, isLoading, error, refetch } = useApi<Overview>(`/api/accounts/${accountId}/security/overview`);
  const issues = data?.checks.filter((c) => c.status === 'warn' || c.status === 'fail').length ?? 0;

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={ShieldCheck}
        title={t('Ringkasan keamanan', 'Security overview')}
        description={t('Lihat seberapa aman situs Anda dan apa yang perlu diperbaiki.', 'See how safe your sites are and what needs fixing.')}
      />
      {error ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : (
        <>
          <Card>
            <CardContent className="flex flex-wrap items-center gap-6">
              {isLoading || !data ? (
                <Skeleton className="h-28 w-28 rounded-full" />
              ) : (
                <ScoreRing score={data.score} grade={data.grade} />
              )}
              <div className="min-w-0 flex-1 basis-60">
                <h2 className="text-lg font-semibold text-fg">
                  {!data ? <Skeleton className="h-6 w-56" /> : issues === 0 ? t('Semua aman, kerja bagus!', 'All good, nice work!') : t(`${issues} hal perlu diperhatikan`, `${issues} thing${issues === 1 ? '' : 's'} need attention`)}
                </h2>
                <p className="mt-1 max-w-xl text-sm text-fg-muted">
                  {t(
                    'Skor dihitung dari 2FA, SSL, HTTPS, perlindungan situs dan pemindaian malware. Selesaikan butir bertanda kuning atau merah untuk menaikkannya.',
                    'The score comes from 2FA, SSL, HTTPS, site protection and malware scans. Fix the yellow or red items to raise it.',
                  )}
                </p>
              </div>
            </CardContent>
          </Card>

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
            <StatCard loading={isLoading} label={t('IP diblokir', 'Blocked IPs')} value={data?.counts.blocked_ips ?? 0} icon={Ban} tone="primary" to={hostingPath(accountId, 'security/ip-blocker')} />
            <StatCard loading={isLoading} label={t('Kunci SSH', 'SSH keys')} value={data?.counts.ssh_keys ?? 0} icon={KeyRound} tone="info" hint={data?.ssh.enabled ? `SSH port ${data.ssh.port}` : t('SSH belum aktif di paket', 'SSH is not in your package')} to={hostingPath(accountId, 'security/ssh')} />
            <StatCard loading={isLoading} label={t('Situs blokir bot AI', 'Sites blocking AI bots')} value={data?.counts.ai_sites ?? 0} icon={Bot} tone="primary" to={hostingPath(accountId, 'security/ai-bots')} />
            <StatCard loading={isLoading} label={t('Situs ModSecurity', 'ModSecurity sites')} value={data?.counts.modsec_sites ?? 0} icon={ShieldHalf} tone="success" hint={data && !data.modsecurity_available ? t('Belum diaktifkan penyedia', 'Not enabled by your host') : undefined} to={hostingPath(accountId, 'security/modsecurity')} />
            <StatCard loading={isLoading} label={t('Ancaman terbuka', 'Open threats')} value={data?.counts.open_threats ?? 0} icon={FileWarning} tone={data && data.counts.open_threats > 0 ? 'danger' : 'success'} to={hostingPath(accountId, 'security/malware')} />
          </div>

          <Card>
            <CardHeader title={t('Pemeriksaan keamanan', 'Security checks')} description={t('Hijau berarti aman. Kuning dan merah punya tautan untuk memperbaikinya.', 'Green is fine. Yellow and red items link to the fix.')} icon={ShieldCheck} />
            {isLoading || !data ? (
              <CardContent className="grid gap-3">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</CardContent>
            ) : (
              <CheckList checks={data.checks} />
            )}
          </Card>
        </>
      )}
    </div>
  );
}
