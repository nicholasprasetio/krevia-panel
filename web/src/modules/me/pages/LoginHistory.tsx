import { Activity, CheckCircle2, History, XCircle } from 'lucide-react';
import { Badge, DataTable, PageHeader, Select, Tabs, TabsContent, TabsList, TabsTrigger, type Column } from '@/components/ui';
import { formatDateTime } from '@/lib/format';
import { useMe } from '@/lib/auth';
import { t } from '@/lib/i18n';
import { useListQuery } from '@/lib/query';
import type { ActivityRow, LoginAttempt } from '../api';

function actionLabel(a: string): string {
  const map: Record<string, [string, string]> = {
    'me.profile.update': ['Mengubah profil', 'Updated profile'],
    'me.preferences': ['Mengubah bahasa / tema', 'Changed language / theme'],
    'me.password.change': ['Mengganti kata sandi', 'Changed password'],
    'me.2fa.setup': ['Memulai penyiapan 2FA', 'Started 2FA setup'],
    'me.2fa.enable': ['Mengaktifkan 2FA', 'Turned on 2FA'],
    'me.2fa.disable': ['Mematikan 2FA', 'Turned off 2FA'],
    'me.2fa.recovery_regenerate': ['Membuat kode pemulihan baru', 'Generated new recovery codes'],
    'me.sessions.revoke': ['Mengeluarkan satu perangkat', 'Signed out a device'],
    'me.sessions.revoke_others': ['Mengeluarkan perangkat lain', 'Signed out other devices'],
    'me.token.create': ['Membuat token API', 'Created an API token'],
    'me.token.update': ['Mengubah token API', 'Updated an API token'],
    'me.token.revoke': ['Mencabut token API', 'Revoked an API token'],
    'me.notifications.read_all': ['Menandai semua notifikasi dibaca', 'Marked all notifications read'],
    'me.notifications.delete': ['Menghapus notifikasi', 'Deleted a notification'],
    'me.notifications.clear': ['Menghapus notifikasi terbaca', 'Cleared read notifications'],
    'me.notification_prefs': ['Mengubah preferensi notifikasi', 'Changed notification preferences'],
  };
  const m = map[a];
  return m ? t(m[0], m[1]) : a;
}

export default function LoginHistory() {
  return (
    <div className="grid gap-6">
      <PageHeader
        icon={History}
        title={t('Riwayat login & aktivitas', 'Sign-in history & activity')}
        description={t('Pantau siapa yang masuk ke akun Anda dan apa yang dilakukan di dalamnya.', 'See who signed in to your account and what was done in it.')}
      />
      <Tabs defaultValue="logins">
        <TabsList>
          <TabsTrigger value="logins" icon={History}>{t('Riwayat login', 'Sign-ins')}</TabsTrigger>
          <TabsTrigger value="activity" icon={Activity}>{t('Aktivitas akun', 'Account activity')}</TabsTrigger>
        </TabsList>
        <TabsContent value="logins" className="pt-6"><Logins /></TabsContent>
        <TabsContent value="activity" className="pt-6"><ActivityLog /></TabsContent>
      </Tabs>
    </div>
  );
}

function Logins() {
  const list = useListQuery<LoginAttempt>('/api/me/login-history', { perPage: 20, success: '' });
  const columns: Column<LoginAttempt>[] = [
    {
      key: 'success', header: t('Hasil', 'Result'), primary: true,
      render: (r) => (r.success
        ? <Badge tone="success" icon={CheckCircle2}>{t('Berhasil', 'Success')}</Badge>
        : <Badge tone="danger" icon={XCircle}>{t('Gagal', 'Failed')}</Badge>),
    },
    { key: 'reason_label', header: t('Keterangan', 'Details'), render: (r) => r.reason_label || r.reason },
    { key: 'label', header: t('Perangkat', 'Device'), render: (r) => r.label || r.user_agent || '-' },
    { key: 'ip', header: t('Alamat IP', 'IP address'), mono: true, render: (r) => r.ip ?? '-' },
    { key: 'created_at', header: t('Waktu', 'Time'), render: (r) => formatDateTime(r.created_at) },
  ];
  return (
    <DataTable<LoginAttempt>
      list={list}
      columns={columns}
      searchable
      searchPlaceholder={t('Cari IP atau perangkat…', 'Search IP or device…')}
      toolbar={
        <Select
          className="w-44"
          aria-label={t('Filter hasil', 'Filter result')}
          value={String(list.params.success ?? '')}
          onChange={(e) => list.setParams({ success: e.target.value })}
          options={[{ value: '', label: t('Semua hasil', 'All results') }, { value: '1', label: t('Berhasil', 'Successful') }, { value: '0', label: t('Gagal', 'Failed') }]}
        />
      }
      empty={{ icon: History, title: t('Belum ada riwayat login', 'No sign-in history yet') }}
    />
  );
}

function ActivityLog() {
  const me = useMe();
  const list = useListQuery<ActivityRow>('/api/me/activity', { perPage: 20 });
  const columns: Column<ActivityRow>[] = [
    {
      key: 'action', header: t('Aktivitas', 'Activity'), primary: true,
      render: (r) => (
        <div>
          <span className="font-medium">{actionLabel(r.action)}</span>
          {r.impersonated && <Badge tone="warning" className="ml-2">{t('oleh staf', 'by staff')}</Badge>}
          {r.target && r.target !== me.user.username && <p className="text-xs text-fg-subtle">{r.target}</p>}
        </div>
      ),
    },
    { key: 'ip', header: t('Alamat IP', 'IP address'), mono: true, render: (r) => r.ip ?? '-' },
    { key: 'created_at', header: t('Waktu', 'Time'), render: (r) => formatDateTime(r.created_at) },
  ];
  return (
    <DataTable<ActivityRow>
      list={list}
      columns={columns}
      searchable
      searchPlaceholder={t('Cari aktivitas…', 'Search activity…')}
      empty={{ icon: Activity, title: t('Belum ada aktivitas', 'No activity yet'), description: t('Perubahan yang Anda lakukan di akun akan tercatat di sini.', 'Changes you make to your account are recorded here.') }}
    />
  );
}
