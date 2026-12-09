import { Eye, KeyRound, PauseCircle, PlayCircle, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Badge, Button, DataTable, PageHeader, StatusBadge, type Column } from '@/components/ui';
import { formatRelative, formatDateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { useListQuery } from '@/lib/query';
import { base, type UserRow } from '../api';
import { useUserActions } from '../components/UserActions';
import { CreateUserDialog } from '../components/UserForms';
import { FilterBar, UserCell } from '../components/Shared';

export default function AdminsList() {
  const navigate = useNavigate();
  const list = useListQuery<UserRow>(base('admins'), { perPage: 20, sort: 'name', order: 'asc', status: '' });
  const [creating, setCreating] = useState(false);
  const actions = useUserActions('admins');

  const columns: Column<UserRow>[] = [
    { key: 'name', header: t('Administrator', 'Administrator'), sortable: true, primary: true, render: (u) => <UserCell user={u} to={adminPath(`admins/${u.id}`)} you={u.is_self} /> },
    { key: 'company', header: t('Perusahaan', 'Company'), hideBelowLg: true, render: (u) => u.company || <span className="text-fg-subtle">-</span> },
    {
      key: 'totp_enabled', header: t('Verifikasi 2 langkah', '2-step login'), hideBelowLg: true,
      render: (u) => (u.totp_enabled ? <Badge tone="success" icon={ShieldCheck} size="sm">{t('Aktif', 'On')}</Badge> : <Badge tone="neutral" size="sm">{t('Belum aktif', 'Off')}</Badge>),
    },
    {
      key: 'last_login_at', header: t('Terakhir masuk', 'Last sign-in'), sortable: true,
      render: (u) => (u.last_login_at ? <span title={formatDateTime(u.last_login_at)} className="whitespace-nowrap">{formatRelative(u.last_login_at)}</span> : <span className="text-fg-subtle">{t('Belum pernah', 'Never')}</span>),
    },
    { key: 'status', header: t('Status', 'Status'), sortable: true, render: (u) => <StatusBadge status={u.status} /> },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={ShieldCheck}
        title={t('Administrator', 'Administrators')}
        description={t('Super admin yang punya akses penuh ke server. Berikan hanya kepada orang yang sangat Anda percaya.', 'Super admins with full access to the server. Only give this to people you fully trust.')}
        actions={<Button icon={Plus} onClick={() => setCreating(true)}>{t('Tambah administrator', 'Add administrator')}</Button>}
      />
      <DataTable<UserRow>
        list={list}
        columns={columns}
        rowHref={(u) => adminPath(`admins/${u.id}`)}
        toolbar={<FilterBar list={list} placeholder={t('Cari nama, username, atau email…', 'Search name, username or email…')} />}
        rowActions={(u) => [
          { label: t('Lihat detail', 'View details'), icon: Eye, onSelect: () => navigate(adminPath(`admins/${u.id}`)) },
          { label: t('Atur ulang kata sandi', 'Reset password'), icon: KeyRound, hidden: u.is_self, onSelect: () => actions.password(u) },
          u.status === 'suspended'
            ? { label: t('Aktifkan kembali', 'Reactivate'), icon: PlayCircle, hidden: u.is_self, onSelect: () => actions.unsuspend(u) }
            : { label: t('Tangguhkan', 'Suspend'), icon: PauseCircle, hidden: u.is_self, onSelect: () => actions.suspend(u) },
          { label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true, hidden: u.is_self, onSelect: () => void actions.remove(u) },
        ]}
        empty={{
          icon: ShieldCheck,
          title: t('Belum ada administrator', 'No administrators yet'),
          description: t('Tambahkan rekan kerja yang akan membantu mengelola server.', 'Add the colleagues who will help manage the server.'),
          action: <Button icon={Plus} onClick={() => setCreating(true)}>{t('Tambah administrator', 'Add administrator')}</Button>,
        }}
      />
      <CreateUserDialog kind="admins" open={creating} onOpenChange={setCreating} />
      {actions.dialogs}
    </div>
  );
}
