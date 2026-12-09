import { History, KeyRound, MessageSquareText, PauseCircle, Pencil, PlayCircle, Trash2, UserRound } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { ActionMenu, Alert, Button, ErrorState, PageHeader, PageLoader, StatusBadge, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui';
import { useMe } from '@/lib/auth';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { useApi } from '@/lib/query';
import { base, personName, type UserDetail } from '../api';
import { ActivityPanel } from '../components/Activity';
import { ContactsPanel, NotesPanel } from '../components/ContactsNotes';
import { ProfileCard, SuspendedNotice } from '../components/DetailParts';
import { useUserActions } from '../components/UserActions';
import { EditUserDialog } from '../components/UserForms';

export default function AdminDetail() {
  const { id } = useParams();
  const me = useMe();
  const navigate = useNavigate();
  const q = useApi<UserDetail>(`${base('admins')}/${id}`);
  const [editing, setEditing] = useState(false);
  const actions = useUserActions('admins', { onDeleted: () => navigate(adminPath('admins')) });

  if (q.isLoading) return <PageLoader />;
  const u = q.data;
  if (q.error || !u) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const self = u.id === me.user.id;

  return (
    <div className="grid gap-6">
      <PageHeader
        back={{ to: adminPath('admins'), label: t('Semua administrator', 'All administrators') }}
        title={personName(u)}
        description={u.email}
        badge={<StatusBadge status={u.status} />}
        actions={
          <>
            <ActionMenu
              label={t('Tindakan lain', 'More actions')}
              items={[
                { label: t('Atur ulang kata sandi', 'Reset password'), icon: KeyRound, hidden: self, onSelect: () => actions.password(u) },
                u.status === 'suspended'
                  ? { label: t('Aktifkan kembali', 'Reactivate'), icon: PlayCircle, hidden: self, onSelect: () => actions.unsuspend(u) }
                  : { label: t('Tangguhkan', 'Suspend'), icon: PauseCircle, hidden: self, onSelect: () => actions.suspend(u) },
                { label: t('Hapus administrator', 'Delete administrator'), icon: Trash2, danger: true, separator: true, hidden: self, onSelect: () => void actions.remove(u) },
              ]}
            />
            <Button icon={Pencil} onClick={() => setEditing(true)}>{t('Ubah data', 'Edit')}</Button>
          </>
        }
      />
      {self && (
        <Alert tone="info" title={t('Ini akun Anda sendiri', 'This is your own account')}>
          {t('Untuk keamanan, Anda tidak bisa menangguhkan atau menghapus akun sendiri. Ganti kata sandi dan atur verifikasi 2 langkah lewat menu Profil.', 'For safety you cannot suspend or delete your own account. Change your password and set up 2-step login from your Profile.')}
        </Alert>
      )}
      <SuspendedNotice status={u.status} />
      <Tabs defaultValue="overview" className="min-w-0">
        <TabsList className="max-w-full overflow-x-auto">
          <TabsTrigger value="overview" icon={UserRound}>{t('Ringkasan', 'Overview')}</TabsTrigger>
          <TabsTrigger value="notes" icon={MessageSquareText}>{t('Kontak & catatan', 'Contacts & notes')}</TabsTrigger>
          <TabsTrigger value="activity" icon={History}>{t('Aktivitas', 'Activity')}</TabsTrigger>
        </TabsList>
        <TabsContent value="overview" className="pt-6"><ProfileCard user={u} /></TabsContent>
        <TabsContent value="notes" className="grid gap-6 pt-6 lg:grid-cols-2">
          <ContactsPanel userId={u.id} />
          <NotesPanel userId={u.id} />
        </TabsContent>
        <TabsContent value="activity" className="pt-6"><ActivityPanel activity={u.recent_activity} logins={u.recent_logins} /></TabsContent>
      </Tabs>
      <EditUserDialog kind="admins" user={u} open={editing} onOpenChange={setEditing} />
      {actions.dialogs}
    </div>
  );
}
