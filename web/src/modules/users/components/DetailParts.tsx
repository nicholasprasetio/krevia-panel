import { Alert, Card, CardContent, CardHeader, KeyValueList, StatusBadge } from '@/components/ui';
import { UserRound } from 'lucide-react';
import { formatDateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { Badge } from '@/components/ui';
import type { UserDetail } from '../api';

export function ProfileCard({ user, extra }: { user: UserDetail; extra?: { label: string; value: React.ReactNode }[] }) {
  const empty = <span className="text-fg-subtle">-</span>;
  return (
    <Card>
      <CardHeader icon={UserRound} title={t('Profil', 'Profile')} actions={<StatusBadge status={user.status} />} />
      <CardContent>
        <KeyValueList
          columns={2}
          items={[
            { label: t('Nama pengguna', 'Username'), value: user.username, mono: true, copy: user.username },
            { label: 'Email', value: user.email, copy: user.email },
            { label: t('Telepon', 'Phone'), value: user.phone || empty },
            { label: t('Perusahaan', 'Company'), value: user.company || empty },
            { label: t('Alamat', 'Address'), value: user.address || empty, hidden: user.address === undefined || user.role === 'super_admin' },
            { label: t('Bahasa panel', 'Panel language'), value: user.locale === 'en' ? 'English' : 'Bahasa Indonesia' },
            {
              label: t('Verifikasi 2 langkah', '2-step login'),
              value: user.totp_enabled ? <Badge tone="success" size="sm">{t('Aktif', 'On')}</Badge> : <Badge tone="neutral" size="sm">{t('Belum aktif', 'Off')}</Badge>,
            },
            { label: t('Sesi login aktif', 'Active sessions'), value: user.active_sessions },
            { label: t('Terakhir masuk', 'Last sign-in'), value: user.last_login_at ? `${formatDateTime(user.last_login_at)}${user.last_login_ip ? ` (${user.last_login_ip})` : ''}` : t('Belum pernah', 'Never') },
            { label: t('Kata sandi diganti', 'Password changed'), value: user.password_changed_at ? formatDateTime(user.password_changed_at) : empty },
            { label: t('Dibuat', 'Created'), value: user.created_at ? formatDateTime(user.created_at) : empty },
            ...(extra ?? []).map((e) => ({ label: e.label, value: e.value })),
          ]}
        />
        {user.notes && (
          <div className="mt-4 rounded-md border border-line bg-surface-2 p-3 text-sm">
            <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-fg-subtle">{t('Catatan pada profil', 'Profile note')}</div>
            <p className="whitespace-pre-wrap break-words text-fg-muted">{user.notes}</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function SuspendedNotice({ status }: { status: string }) {
  if (status !== 'suspended') return null;
  return (
    <Alert tone="danger" title={t('Pengguna ini sedang ditangguhkan', 'This user is suspended')}>
      {t('Tidak bisa masuk ke panel sampai diaktifkan kembali.', 'They cannot sign in to the panel until reactivated.')}
    </Alert>
  );
}
