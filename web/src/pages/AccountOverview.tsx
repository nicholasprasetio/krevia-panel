import { Mail, Phone, ShieldCheck, UserRound, Building2, Clock } from 'lucide-react';
import { Avatar, Badge, Card, CardHeader, KeyValueList, PageHeader } from '@/components/ui';
import { roleLabel, useMe } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import { t, tm } from '@/lib/i18n';

/** Read-only profile, used until the `me` module provides /account/profile. */
export default function AccountOverview() {
  const { user } = useMe();
  const name = user.name || user.username;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title={t('Profil', 'Profile')} description={t('Informasi akun Anda di panel ini.', 'Your account information on this panel.')} icon={UserRound} />
      <Card>
        <div className="flex flex-wrap items-center gap-4 border-b border-line p-5">
          <Avatar name={name} size="lg" />
          <div className="min-w-0 flex-1">
            <div className="text-lg font-semibold text-fg">{name}</div>
            <div className="text-sm text-fg-muted">@{user.username}</div>
          </div>
          <Badge tone="primary" size="md">
            {tm(roleLabel(user.role))}
          </Badge>
        </div>
        <CardHeader title={t('Detail', 'Details')} />
        <div className="px-5 pb-5">
          <KeyValueList
            columns={2}
            items={[
              { label: t('Email', 'Email'), value: <span className="inline-flex items-center gap-1.5"><Mail className="size-3.5 text-fg-subtle" />{user.email}</span> },
              { label: t('Telepon', 'Phone'), value: <span className="inline-flex items-center gap-1.5"><Phone className="size-3.5 text-fg-subtle" />{user.phone || '—'}</span> },
              { label: t('Perusahaan', 'Company'), value: <span className="inline-flex items-center gap-1.5"><Building2 className="size-3.5 text-fg-subtle" />{user.company || '—'}</span> },
              {
                label: t('Verifikasi dua langkah', 'Two-step verification'),
                value: user.totp_enabled ? (
                  <Badge tone="success" icon={ShieldCheck}>
                    {t('Aktif', 'On')}
                  </Badge>
                ) : (
                  <Badge tone="warning">{t('Belum aktif', 'Off')}</Badge>
                ),
              },
              { label: t('Login terakhir', 'Last sign-in'), value: <span className="inline-flex items-center gap-1.5"><Clock className="size-3.5 text-fg-subtle" />{user.last_login_at ? formatDateTime(user.last_login_at) : '—'}</span>, hint: user.last_login_ip ?? undefined },
              { label: t('Terdaftar sejak', 'Member since'), value: formatDateTime(user.created_at) },
            ]}
          />
        </div>
      </Card>
    </div>
  );
}
