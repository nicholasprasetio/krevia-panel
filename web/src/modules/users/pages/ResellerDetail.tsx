import { Gauge, History, KeyRound, LogIn, MessageSquareText, PauseCircle, PlayCircle, Server, ShieldCheck, SlidersHorizontal, Trash2, UserCog, Users } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ActionMenu, Badge, Button, Card, CardContent, CardHeader, confirm, ErrorState, PageHeader, PageLoader, SaveBar, StatusBadge, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { can } from '@/lib/auth';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { useApi, useApiMutation } from '@/lib/query';
import { base, personName, useResellerMeta, type ResellerDetail as Detail, type ResellerLimits, type ResellerMeta } from '../api';
import { ActivityPanel } from '../components/Activity';
import { ContactsPanel, NotesPanel } from '../components/ContactsNotes';
import { ProfileCard, SuspendedNotice } from '../components/DetailParts';
import { LimitsFields, PermissionEditor } from '../components/ResellerFields';
import { UsageBlock } from '../components/Shared';
import { useUserActions } from '../components/UserActions';
import { editBody, showWarnings, useUserForm, UserFields, userToForm } from '../components/UserForms';

export default function ResellerDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const q = useApi<Detail>(`${base('resellers')}/${id}`);
  const meta = useResellerMeta().data;
  const actions = useUserActions('resellers', { onDeleted: () => navigate(adminPath('resellers')) });

  if (q.isLoading) return <PageLoader />;
  const u = q.data;
  if (q.error || !u) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const row = { id: u.id, username: u.username, name: u.name, status: u.status, accounts_count: u.usage.accounts.total, customers_count: u.usage.customers };

  return (
    <div className="grid gap-6">
      <PageHeader
        back={{ to: adminPath('resellers'), label: t('Semua reseller', 'All resellers') }}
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
                { label: t('Hapus reseller', 'Delete reseller'), icon: Trash2, danger: true, separator: true, onSelect: () => void actions.remove(row) },
              ]}
            />
            {can('accounts.impersonate') && u.status === 'active' && (
              <Button icon={LogIn} onClick={() => void actions.loginAs(row)}>{t('Masuk sebagai reseller', 'Log in as reseller')}</Button>
            )}
          </>
        }
      />
      <SuspendedNotice status={u.status} />
      <Tabs defaultValue="overview" className="min-w-0">
        <TabsList className="max-w-full overflow-x-auto">
          <TabsTrigger value="overview" icon={Gauge}>{t('Ringkasan', 'Overview')}</TabsTrigger>
          <TabsTrigger value="profile" icon={UserCog}>{t('Profil', 'Profile')}</TabsTrigger>
          <TabsTrigger value="limits" icon={SlidersHorizontal}>{t('Batas', 'Limits')}</TabsTrigger>
          <TabsTrigger value="permissions" icon={ShieldCheck} count={u.permissions.length}>{t('Hak akses', 'Permissions')}</TabsTrigger>
          <TabsTrigger value="notes" icon={MessageSquareText}>{t('Kontak & catatan', 'Contacts & notes')}</TabsTrigger>
          <TabsTrigger value="activity" icon={History}>{t('Aktivitas', 'Activity')}</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="grid gap-6 pt-6">
          <Card>
            <CardHeader icon={Gauge} title={t('Pemakaian dan batas', 'Usage and limits')} description={t('Dibandingkan dengan batas yang Anda tetapkan untuk reseller ini.', 'Compared with the limits you set for this reseller.')} />
            <CardContent><UsageBlock usage={u.usage} /></CardContent>
          </Card>
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader icon={Users} title={t('Pelanggan terbaru', 'Latest customers')} actions={<Button size="sm" variant="ghost" to={`${adminPath('customers')}?reseller_id=${u.id}`}>{t('Lihat semua', 'View all')}</Button>} />
              <CardContent>
                {u.recent_customers.length === 0 ? (
                  <p className="py-3 text-center text-sm text-fg-muted">{t('Belum punya pelanggan.', 'No customers yet.')}</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {u.recent_customers.map((c) => (
                      <li key={c.id} className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                        <Link to={adminPath(`customers/${c.id}`)} className="min-w-0 hover:text-primary-text">
                          <div className="truncate font-medium text-fg">{personName(c)}</div>
                          <div className="truncate text-xs text-fg-muted">{c.email}</div>
                        </Link>
                        <StatusBadge status={c.status} />
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader icon={Server} title={t('Akun hosting terbaru', 'Latest hosting accounts')} actions={<Button size="sm" variant="ghost" to={adminPath('accounts')}>{t('Semua akun', 'All accounts')}</Button>} />
              <CardContent>
                {u.recent_accounts.length === 0 ? (
                  <p className="py-3 text-center text-sm text-fg-muted">{t('Belum ada akun hosting.', 'No hosting accounts yet.')}</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {u.recent_accounts.map((a) => (
                      <li key={a.id} className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                        <Link to={adminPath(`accounts/${a.id}`)} className="min-w-0 hover:text-primary-text">
                          <div className="truncate font-medium text-fg">{a.primary_domain}</div>
                          <div className="truncate font-mono text-xs text-fg-muted">{a.username}</div>
                        </Link>
                        <StatusBadge status={a.status} />
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>
          <ProfileCard user={u} extra={u.parent ? [{ label: t('Dibuat oleh', 'Created by'), value: personName(u.parent) }] : undefined} />
        </TabsContent>

        <TabsContent value="profile" className="pt-6"><ProfileTab user={u} /></TabsContent>
        <TabsContent value="limits" className="pt-6"><LimitsTab user={u} meta={meta} /></TabsContent>
        <TabsContent value="permissions" className="pt-6"><PermissionsTab user={u} meta={meta} /></TabsContent>
        <TabsContent value="notes" className="grid gap-6 pt-6 lg:grid-cols-2">
          <ContactsPanel userId={u.id} />
          <NotesPanel userId={u.id} />
        </TabsContent>
        <TabsContent value="activity" className="pt-6"><ActivityPanel activity={u.recent_activity} logins={u.recent_logins} /></TabsContent>
      </Tabs>
      {actions.dialogs}
    </div>
  );
}

// ------------------------------------------------------------------ profile
function ProfileTab({ user }: { user: Detail }) {
  const form = useUserForm(userToForm(user), 'edit');
  const save = useApiMutation<Record<string, unknown>, any>({
    method: 'PATCH',
    url: `${base('resellers')}/${user.id}`,
    invalidate: [base('resellers')],
    errorToast: false,
    success: { id: 'Berhasil menyimpan profil reseller', en: 'Reseller profile saved successfully' },
  });
  return (
    <Card className="max-w-3xl">
      <CardHeader icon={UserCog} title={t('Profil reseller', 'Reseller profile')} description={<span className="font-mono">{user.username}</span>} />
      <CardContent>
        <UserFields form={form} kind="resellers" mode="edit" />
      </CardContent>
      <SaveBar
        dirty={form.dirty}
        saving={form.submitting}
        onReset={() => form.reset()}
        onSave={form.handleSubmit(async (v) => {
          const res = await save.mutateAsync(editBody(v, 'resellers'));
          showWarnings(res);
          form.reset(v);
        })}
      />
    </Card>
  );
}

// ------------------------------------------------------------------ limits
function LimitsTab({ user, meta }: { user: Detail; meta?: ResellerMeta }) {
  const initial = user.limits;
  const [limits, setLimits] = useState<ResellerLimits>(initial);
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<ResellerLimits>(initial);
  const dirty = JSON.stringify(limits) !== JSON.stringify(saved);
  const mutate = useApiMutation<{ force?: boolean }, any>({
    fn: (v) => api.put(`${base('resellers')}/${user.id}/limits`, { ...limits, ...v }),
    invalidate: [base('resellers')],
    success: { id: 'Berhasil menyimpan batas reseller', en: 'Reseller limits saved successfully' },
    errorToast: false,
  });
  const save = async () => {
    setSaving(true);
    setErrors({});
    try {
      await mutate.mutateAsync({});
      setSaved(limits);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setErrors(e.fields as Record<string, string>);
        const ok = await confirm({
          title: t('Batas lebih rendah dari yang sudah dialokasikan', 'Limit is below what is already allocated'),
          description: `${Object.values(e.fields).join(' ') || e.message} ${t('Akun yang sudah ada tetap berjalan, tetapi reseller tidak bisa membuat akun baru sampai pemakaiannya di bawah batas.', 'Existing accounts keep running, but the reseller cannot create new accounts until usage is below the limit.')}`,
          danger: true,
          confirmLabel: t('Tetap simpan', 'Save anyway'),
          onConfirm: async () => { await mutate.mutateAsync({ force: true }); setSaved(limits); setErrors({}); },
        });
        void ok;
      } else if (e instanceof ApiError && Object.keys(e.fields).length) {
        setErrors(e.fields as Record<string, string>);
      } else {
        throw e;
      }
    } finally {
      setSaving(false);
    }
  };
  return (
    <Card>
      <CardHeader icon={SlidersHorizontal} title={t('Batas sumber daya', 'Resource limits')} description={t('Jatah total untuk semua akun hosting yang dibuat reseller ini. Dicek setiap kali reseller membuat atau mengubah akun.', 'The total allowance for every hosting account this reseller creates. Checked whenever they create or change an account.')} />
      <CardContent>
        <LimitsFields value={limits} onChange={(p) => setLimits((l) => ({ ...l, ...p }))} errors={errors} packages={meta?.packages} />
      </CardContent>
      <SaveBar dirty={dirty} saving={saving} onReset={() => { setLimits(saved); setErrors({}); }} onSave={() => void save()} />
    </Card>
  );
}

// ------------------------------------------------------------------ permissions
function PermissionsTab({ user, meta }: { user: Detail; meta?: ResellerMeta }) {
  const [perms, setPerms] = useState<string[]>(user.permissions);
  const [saved, setSaved] = useState<string[]>(user.permissions);
  const dirty = JSON.stringify([...perms].sort()) !== JSON.stringify([...saved].sort());
  const save = useApiMutation<string[], any>({
    fn: (permissions) => api.put(`${base('resellers')}/${user.id}/permissions`, { permissions }),
    invalidate: [base('resellers')],
    success: { id: 'Berhasil menyimpan hak akses', en: 'Permissions saved successfully' },
  });
  return (
    <Card>
      <CardHeader
        icon={ShieldCheck}
        title={t('Hak akses', 'Permissions')}
        description={t('Tentukan apa saja yang boleh dilakukan reseller ini. Menu yang tidak diizinkan tidak akan muncul baginya.', 'Decide what this reseller may do. Menus they are not allowed to use are hidden from them.')}
        actions={user.permissions.length === 0 ? <Badge tone="warning" size="sm">{t('Belum ada hak akses', 'No permissions yet')}</Badge> : undefined}
      />
      <CardContent>
        {meta ? <PermissionEditor value={perms} onChange={setPerms} meta={meta} /> : <p className="text-sm text-fg-muted">{t('Memuat daftar hak akses…', 'Loading permissions…')}</p>}
      </CardContent>
      <SaveBar dirty={dirty} saving={save.isPending} onReset={() => setPerms(saved)} onSave={() => save.mutate(perms, { onSuccess: () => setSaved(perms) })} />
    </Card>
  );
}
