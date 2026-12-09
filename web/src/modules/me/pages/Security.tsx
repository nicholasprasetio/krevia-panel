import { Globe, KeyRound, ShieldCheck, Smartphone } from 'lucide-react';
import { Alert, Button, ErrorState, PageHeader, SectionStack, Skeleton, StatCard } from '@/components/ui';
import { useSearchParams } from 'react-router';
import { formatDate, formatDateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { accountPath } from '@/lib/modules';
import { useApi } from '@/lib/query';
import type { SecurityOverview } from '../api';
import { useSessionOnly } from '../api';
import { PasswordCard } from '../components/PasswordCard';
import { SessionOnlyNotice } from '../components/SessionOnlyNotice';
import { TwoFactorCard } from '../components/TwoFactorCard';

export default function Security() {
  const q = useApi<SecurityOverview>('/api/me/security');
  const { blocked } = useSessionOnly();
  const [params] = useSearchParams();
  const s = q.data;
  return (
    <div className="grid gap-6">
      <PageHeader
        icon={ShieldCheck}
        title={t('Keamanan akun', 'Account security')}
        description={t('Kata sandi, verifikasi dua langkah, dan ringkasan keamanan akun Anda.', 'Your password, two-factor authentication and a summary of your account security.')}
        actions={<Button variant="outline" to={accountPath('sessions')} icon={Smartphone}>{t('Perangkat & sesi', 'Devices & sessions')}</Button>}
      />
      <SessionOnlyNotice />
      {params.get('required') === '1' && !s?.two_factor.enabled ? (
        <Alert tone="warning" title={t('Verifikasi dua langkah wajib diaktifkan', 'Two-factor authentication is required')}>
          {t('Kebijakan keamanan panel mewajibkan 2FA untuk akun Anda. Aktifkan verifikasi dua langkah di bawah ini, lalu lanjutkan bekerja.', 'The panel security policy requires 2FA for your account. Turn on two-factor authentication below, then carry on.')}
        </Alert>
      ) : null}
      {q.error ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <>
          {s?.warnings.length ? (
            <div className="grid gap-2">
              {s.warnings.map((w) => (
                <Alert key={w.code} tone={w.level === 'danger' ? 'danger' : w.level === 'warning' ? 'warning' : 'info'}>{w.message}</Alert>
              ))}
            </div>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard
              label={t('Verifikasi dua langkah', 'Two-factor')}
              icon={ShieldCheck}
              loading={!s}
              value={s?.two_factor.enabled ? t('Aktif', 'On') : t('Belum aktif', 'Off')}
              tone={s?.two_factor.enabled ? 'success' : 'warning'}
            />
            <StatCard
              label={t('Kata sandi diganti', 'Password changed')}
              icon={KeyRound}
              loading={!s}
              value={s?.password.changed_at ? formatDate(s.password.changed_at) : t('Belum pernah', 'Never')}
              hint={s?.password.age_days != null ? (s.password.age_days < 1 ? t('Hari ini', 'Today') : t(`${s.password.age_days} hari lalu`, s.password.age_days === 1 ? '1 day ago' : `${s.password.age_days} days ago`)) : undefined}
            />
            <StatCard label={t('Sesi aktif', 'Active sessions')} icon={Smartphone} loading={!s} value={s?.active_sessions ?? 0} to={accountPath('sessions')} />
            <StatCard
              label={t('Login gagal (30 hari)', 'Failed sign-ins (30 days)')}
              icon={Globe}
              loading={!s}
              value={s?.failed_logins_30d ?? 0}
              tone={s && s.failed_logins_30d > 0 ? 'warning' : 'neutral'}
              to={accountPath('login-history')}
            />
          </div>
          {s?.last_successful_login?.at && (
            <p className="text-sm text-fg-muted">
              {t('Login berhasil terakhir', 'Last successful sign-in')}: <span className="text-fg">{formatDateTime(s.last_successful_login.at)}</span>
              {s.last_successful_login.ip ? <> · <span className="font-mono">{s.last_successful_login.ip}</span></> : null}
              {s.last_successful_login.label ? <> · {s.last_successful_login.label}</> : null}
            </p>
          )}
          <SectionStack>
            {!s && !blocked ? <Skeleton className="h-64 w-full" /> : <PasswordCard changedAt={s?.password.changed_at} />}
            <TwoFactorCard />
          </SectionStack>
        </>
      )}
    </div>
  );
}
