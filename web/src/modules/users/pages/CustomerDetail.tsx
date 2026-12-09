import { ExternalLink, History, KeyRound, LogIn, MessageSquareText, PauseCircle, Pencil, PlayCircle, Plus, Server, Trash2, UserRound } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ActionMenu, Button, Card, CardContent, CardHeader, DataTable, ErrorState, PageHeader, PageLoader, StatusBadge, Tabs, TabsContent, TabsList, TabsTrigger, type Column } from '@/components/ui';
import { isSuperAdmin, useMe } from '@/lib/auth';
import { formatDate, formatMB } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath, hostingPath } from '@/lib/modules';
import { useApi } from '@/lib/query';
import { base, personName, type CustomerAccount, type CustomerDetail as Detail } from '../api';
import { ActivityPanel } from '../components/Activity';
import { ContactsPanel, NotesPanel } from '../components/ContactsNotes';
import { ProfileCard, SuspendedNotice } from '../components/DetailParts';
import { useUserActions } from '../components/UserActions';
import { EditUserDialog } from '../components/UserForms';

export default function CustomerDetail() {
  const { id } = useParams();
  const me = useMe();
  const navigate = useNavigate();
  const q = useApi<Detail>(`${base('customers')}/${id}`);
  const [editing, setEditing] = useState(false);
  const actions = useUserActions('customers', { onDeleted: () => navigate(adminPath('customers')) });

  if (q.isLoading) return <PageLoader />;
  const u = q.data;
  if (q.error || !u) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const row = { id: u.id, username: u.username, name: u.name, status: u.status, accounts_count: u.accounts.length };

  const columns: Column<CustomerAccount>[] = [
    {
      key: 'primary_domain', header: 'Domain', primary: true,
      render: (a) => (
        <div className="min-w-0">
          <Link to={adminPath(`accounts/${a.id}`)} className="font-medium text-fg hover:text-primary-text hover:underline">{a.primary_domain}</Link>
          <div className="font-mono text-xs text-fg-muted">{a.username}</div>
        </div>
      ),
    },
    { key: 'package', header: t('Paket', 'Package'), render: (a) => a.package?.name ?? <span className="text-fg-subtle">-</span> },
    { key: 'disk', header: t('Disk', 'Disk'), hideBelowLg: true, render: (a) => formatMB(a.disk_used_mb) },
    { key: 'due', header: t('Jatuh tempo', 'Due'), hideBelowLg: true, render: (a) => (a.next_due_date ? formatDate(a.next_due_date) : '-') },
    {
      key: 'status', header: t('Status', 'Status'),
      render: (a) => (
        <div className="grid justify-items-start gap-0.5">
          <StatusBadge status={a.status} />
          {a.suspend_reason && <span className="max-w-48 truncate text-xs text-fg-muted" title={a.suspend_reason}>{a.suspend_reason}</span>}
        </div>
      ),
    },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        back={{ to: adminPath('customers'), label: t('Semua pelanggan', 'All customers') }}
        title={personName(u)}
        description={u.company ? `${u.company} · ${u.email}` : u.email}
        badge={<StatusBadge status={u.status} />}
        actions={
          <>
            <ActionMenu
              label={t('Tindakan lain', 'More actions')}
              items={[
                { label: t('Atur ulang kata sandi', 'Reset password'), icon: KeyRound, onSelect: () => actions.password(row) },
                u.status === 'suspended'
                  ? { label: t('Aktifkan kembali', 'Reactivate'), icon: PlayCircle, onSelect: () => actions.unsuspend(row) }
                  : { label: t('Tangguhkan', 'Suspend'), icon: PauseCircle, onSelect: () => actions.suspend(row) },
                { label: t('Hapus pelanggan', 'Delete customer'), icon: Trash2, danger: true, separator: true, onSelect: () => void actions.remove(row) },
              ]}
            />
            <Button variant="outline" icon={Pencil} onClick={() => setEditing(true)}>{t('Ubah data', 'Edit')}</Button>
            {u.can.impersonate && u.status === 'active' && <Button icon={LogIn} onClick={() => void actions.loginAs(row)}>{t('Masuk sebagai pelanggan', 'Log in as customer')}</Button>}
          </>
        }
      />
      <SuspendedNotice status={u.status} />
      <Tabs defaultValue="overview" className="min-w-0">
        <TabsList className="max-w-full overflow-x-auto">
          <TabsTrigger value="overview" icon={UserRound}>{t('Ringkasan', 'Overview')}</TabsTrigger>
          <TabsTrigger value="notes" icon={MessageSquareText} count={u.contacts_count + u.notes_count || undefined}>{t('Kontak & catatan', 'Contacts & notes')}</TabsTrigger>
          <TabsTrigger value="activity" icon={History}>{t('Aktivitas', 'Activity')}</TabsTrigger>
        </TabsList>
        <TabsContent value="overview" className="grid gap-6 pt-6">
          <Card>
            <CardHeader
              icon={Server}
              title={t('Akun hosting', 'Hosting accounts')}
              description={t('Semua akun hosting yang dimiliki pelanggan ini.', 'Every hosting account this customer owns.')}
              actions={<Button size="sm" variant="outline" icon={Plus} to={adminPath('accounts/new')}>{t('Buat akun', 'Create account')}</Button>}
            />
            <CardContent>
              <DataTable<CustomerAccount>
                rows={u.accounts}
                columns={columns}
                pageSize={0}
                card={false}
                rowActions={(a) => [
                  { label: t('Lihat detail akun', 'View account'), icon: Server, to: adminPath(`accounts/${a.id}`) },
                  { label: t('Buka panel hosting', 'Open hosting panel'), icon: ExternalLink, to: hostingPath(a.id) },
                ]}
                empty={{
                  icon: Server,
                  title: t('Belum punya akun hosting', 'No hosting accounts yet'),
                  description: t('Buatkan akun hosting agar pelanggan ini bisa mulai memakai website dan emailnya.', 'Create a hosting account so this customer can start using their website and email.'),
                  action: <Button icon={Plus} to={adminPath('accounts/new')}>{t('Buat akun hosting', 'Create hosting account')}</Button>,
                }}
              />
            </CardContent>
          </Card>
          <ProfileCard
            user={u}
            extra={[
              {
                label: 'Reseller',
                value: u.reseller
                  ? (isSuperAdmin(me) ? <Link className="text-primary-text hover:underline" to={adminPath(`resellers/${u.reseller.id}`)}>{personName(u.reseller)}</Link> : personName(u.reseller))
                  : t('Langsung (super admin)', 'Direct (super admin)'),
              },
            ]}
          />
        </TabsContent>
        <TabsContent value="notes" className="grid gap-6 pt-6 lg:grid-cols-2">
          <ContactsPanel userId={u.id} />
          <NotesPanel userId={u.id} />
        </TabsContent>
        <TabsContent value="activity" className="pt-6"><ActivityPanel activity={u.recent_activity} logins={u.recent_logins} /></TabsContent>
      </Tabs>
      <EditUserDialog kind="customers" user={u} open={editing} onOpenChange={setEditing} canMove={u.can.change_reseller} />
      {actions.dialogs}
    </div>
  );
}
