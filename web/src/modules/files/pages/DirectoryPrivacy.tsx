import { ExternalLink, KeyRound, Lock, LockOpen, Plus, ShieldCheck, Trash2, UserPlus, Users } from 'lucide-react';
import { useState } from 'react';
import {
  Alert, Badge, Button, confirm, DataTable, Dialog, FormDialog, FormField, IconButton, Input, PageHeader, PasswordInput, Switch,
  UsageMeter, type Column,
} from '@/components/ui';
import { formatDate } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useAccount, useAccountId } from '@/lib/modules';
import { ApiError } from '@/lib/api';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { accountBase, displayPath, type Priv, type PrivacyUser } from '../api';
import { FolderInput } from '../components/FolderInput';

export default function DirectoryPrivacy() {
  const accountId = useAccountId();
  const { account } = useAccount();
  const base = `${accountBase(accountId)}/privacy`;
  const q = useApi<{ items: Priv[]; total: number }>(base);
  const [create, setCreate] = useState(false);
  const [manageId, setManageId] = useState<number | null>(null);
  const managed = q.data?.items.find((p) => p.id === manageId) ?? null;
  const inv = [{ url: base, exact: true as const }, accountBase(accountId)];

  const toggle = useApiMutation<Priv>({
    method: 'PATCH', url: (p) => `${base}/${p.id}`, body: (p) => ({ enabled: !p.enabled }), invalidate: inv,
    success: (_r, p) => (p.enabled ? { id: 'Berhasil menonaktifkan perlindungan', en: 'Protection turned off' } : { id: 'Berhasil mengaktifkan perlindungan', en: 'Protection turned on' }),
  });
  const del = useApiMutation<Priv>({
    method: 'DELETE', url: (p) => `${base}/${p.id}`, invalidate: inv,
    success: { id: 'Berhasil menghapus perlindungan folder', en: 'Folder protection removed' },
  });
  const askDelete = (p: Priv) => void confirm({
    title: t(`Hapus perlindungan ${displayPath(p.path)}?`, `Remove protection from ${displayPath(p.path)}?`),
    description: t('Folder ini akan bisa dibuka siapa saja tanpa kata sandi, dan semua pengguna yang terdaftar dihapus.', 'Anyone will be able to open this folder without a password, and all its users are removed.'),
    danger: true, confirmLabel: t('Hapus perlindungan', 'Remove protection'), onConfirm: () => del.mutateAsync(p),
  });

  const columns: Column<Priv>[] = [
    {
      key: 'path', header: t('Folder', 'Folder'), primary: true,
      render: (p) => (
        <div className="min-w-0">
          <span className="font-mono text-sm font-medium break-all">{displayPath(p.path)}</span>
          {p.label && <div className="text-xs text-fg-muted">{p.label}</div>}
        </div>
      ),
    },
    {
      key: 'status', header: t('Status', 'Status'),
      render: (p) => p.protected ? <Badge tone="success" dot>{t('Terlindungi', 'Protected')}</Badge>
        : !p.enabled ? <Badge tone="neutral" dot>{t('Dimatikan', 'Turned off')}</Badge>
        : <Badge tone="warning" dot title={t('Tambahkan pengguna agar folder terlindungi.', 'Add a user to protect the folder.')}>{t('Belum ada pengguna', 'No users yet')}</Badge>,
    },
    { key: 'users', header: t('Pengguna', 'Users'), align: 'right', render: (p) => p.users.length },
    {
      key: 'locations', header: t('Alamat', 'Address'), hideBelowLg: true,
      render: (p) => p.locations[0] ? (
        <a className="inline-flex items-center gap-1 text-primary-text hover:underline" href={p.locations[0].url} target="_blank" rel="noreferrer">
          <span className="font-mono text-xs break-all">{p.locations[0].url.replace(/^https?:\/\//, '')}</span><ExternalLink className="size-3" aria-hidden />
        </a>
      ) : '—',
    },
    { key: 'updated_at', header: t('Diubah', 'Updated'), hideBelowLg: true, render: (p) => formatDate(p.updated_at) },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={ShieldCheck}
        title={t('Privasi Folder', 'Directory Privacy')}
        description={t('Kunci folder di website Anda dengan nama pengguna dan kata sandi. Cocok untuk area klien, draf, atau file internal.', 'Lock folders on your website with a username and password. Good for client areas, drafts or internal files.')}
        actions={<Button icon={Plus} onClick={() => setCreate(true)}>{t('Lindungi folder', 'Protect a folder')}</Button>}
      />
      {account?.limits && 'max_privacy_dirs' in account.limits && (
        <UsageMeter compact label={t('Folder terlindungi', 'Protected folders')} value={account.usage?.privacy_dirs ?? q.data?.total ?? 0} limit={account.limits.max_privacy_dirs ?? 0} unit="count" />
      )}
      <DataTable
        rows={q.data?.items ?? []}
        loading={q.isLoading}
        error={q.error && !q.data ? q.error : undefined}
        onRetry={() => void q.refetch()}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari folder…', 'Search folders…')}
        searchText={(p) => `${p.path} ${p.label}`}
        onRowClick={(p) => setManageId(p.id)}
        rowActions={(p) => [
          { label: t('Kelola pengguna', 'Manage users'), icon: Users, onSelect: () => setManageId(p.id) },
          { label: p.enabled ? t('Matikan perlindungan', 'Turn protection off') : t('Aktifkan perlindungan', 'Turn protection on'), icon: p.enabled ? LockOpen : Lock, onSelect: () => toggle.mutate(p) },
          { label: t('Hapus perlindungan', 'Remove protection'), icon: Trash2, danger: true, separator: true, onSelect: () => askDelete(p) },
        ]}
        empty={{
          icon: Lock,
          title: t('Belum ada folder yang dilindungi', 'No protected folders yet'),
          description: t('Pengunjung harus memasukkan nama pengguna dan kata sandi sebelum bisa membuka folder yang dilindungi.', 'Visitors must enter a username and password before they can open a protected folder.'),
          action: <Button icon={Plus} onClick={() => setCreate(true)}>{t('Lindungi folder', 'Protect a folder')}</Button>,
        }}
      />
      <CreateDialog open={create} onOpenChange={setCreate} base={base} inv={inv} onCreated={(p) => setManageId(p.id)} />
      <ManageDialog priv={managed} onClose={() => setManageId(null)} base={base} inv={inv} onDelete={askDelete} onToggle={(p) => toggle.mutate(p)} />
    </div>
  );
}

type Inv = ({ url: string; exact: true } | string)[];

function CreateDialog({ open, onOpenChange, base, inv, onCreated }: { open: boolean; onOpenChange: (v: boolean) => void; base: string; inv: Inv; onCreated: (p: Priv) => void }) {
  const form = useForm({ path: 'public_html/', label: '', username: '', password: '' }, {
    validate: (v) => ({
      path: !v.path.replace(/\/+$/, '').trim() && t('Pilih folder yang ingin dilindungi.', 'Choose the folder to protect.'),
      username: !v.username && !!v.password && t('Isi nama pengguna untuk kata sandi ini.', 'Enter a username for this password.'),
      password: !!v.username && !v.password && t('Isi kata sandi untuk pengguna ini.', 'Enter a password for this user.'),
    }),
  });
  const create = useApiMutation<Record<string, unknown>, Priv>({ url: base, invalidate: inv, errorToast: false, success: { id: 'Berhasil melindungi folder', en: 'Folder protected' } });
  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { onOpenChange(v); if (!v) form.reset(); }}
      icon={Lock}
      title={t('Lindungi folder', 'Protect a folder')}
      description={t('Pilih folder di dalam website Anda (misalnya public_html/area-klien).', 'Choose a folder inside your website (for example public_html/client-area).')}
      submitLabel={t('Lindungi', 'Protect')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const body: Record<string, unknown> = { path: v.path.replace(/\/+$/, ''), label: v.label || undefined };
        if (v.username || v.password) body.users = [{ username: v.username, password: v.password }];
        let p: Priv;
        try {
          p = await create.mutateAsync(body);
        } catch (e) {
          // Folder problems (not inside a site, missing, already protected) belong under the folder field.
          if (e instanceof ApiError && !Object.keys(e.fields).length && [400, 404, 409].includes(e.status)) return form.setError('path', e.message);
          throw e;
        }
        onOpenChange(false);
        form.reset();
        onCreated(p);
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Folder', 'Folder')} error={form.errors.path} hint={t('Hanya folder di dalam situs (public_html atau folder domain tambahan).', 'Only folders inside a site (public_html or an addon domain folder).')} required>
          <FolderInput value={form.values.path} onValueChange={(v) => form.setValue('path', v)} />
        </FormField>
        <FormField label={t('Nama yang tampil saat login', 'Name shown at the login prompt')} optional error={form.errors.label}>
          <Input placeholder={t('Area klien', 'Client area')} {...form.bind('label')} />
        </FormField>
        <fieldset className="grid gap-4 rounded-lg border border-line p-4">
          <legend className="px-1 text-sm font-medium">{t('Pengguna pertama', 'First user')}</legend>
          <p className="text-sm text-fg-muted">{t('Tanpa pengguna, folder belum benar-benar terkunci. Anda juga bisa menambahkannya nanti.', 'Without a user the folder is not actually locked yet. You can also add one later.')}</p>
          <FormField label={t('Nama pengguna', 'Username')} error={form.errors['users.0.username'] ?? form.errors.username} optional>
            <Input autoComplete="off" {...form.bind('username')} />
          </FormField>
          <FormField label={t('Kata sandi', 'Password')} error={form.errors['users.0.password'] ?? form.errors.password} optional>
            <PasswordInput generate showStrength autoComplete="new-password" value={form.values.password} onValueChange={(v) => form.setValue('password', v)} />
          </FormField>
        </fieldset>
      </div>
    </FormDialog>
  );
}

function ManageDialog({ priv, onClose, base, inv, onDelete, onToggle }: { priv: Priv | null; onClose: () => void; base: string; inv: Inv; onDelete: (p: Priv) => void; onToggle: (p: Priv) => void }) {
  const [pwUser, setPwUser] = useState<PrivacyUser | null>(null);
  const form = useForm({ username: '', password: '' });
  const pwForm = useForm({ password: '' });
  const label = useForm({ label: priv?.label ?? '' });
  const [lblFor, setLblFor] = useState<number | null>(null);
  if (priv && lblFor !== priv.id) { setLblFor(priv.id); label.reset({ label: priv.label }); }

  const add = useApiMutation<{ username: string; password: string }, Priv>({
    url: priv ? `${base}/${priv.id}/users` : undefined, invalidate: inv, errorToast: false, success: { id: 'Berhasil menambah pengguna', en: 'User added' },
  });
  const setPw = useApiMutation<{ id: number; password: string }, Priv>({
    method: 'PATCH', url: (v) => `${base}/${priv!.id}/users/${v.id}`, body: (v) => ({ password: v.password }), invalidate: inv, errorToast: false,
    success: { id: 'Berhasil mengganti kata sandi', en: 'Password changed' },
  });
  const delUser = useApiMutation<PrivacyUser, Priv>({
    method: 'DELETE', url: (u) => `${base}/${priv!.id}/users/${u.id}`, invalidate: inv, success: { id: 'Berhasil menghapus pengguna', en: 'User removed' },
  });
  const saveLabel = useApiMutation<{ label: string }, Priv>({
    method: 'PATCH', url: priv ? `${base}/${priv.id}` : undefined, invalidate: inv, errorToast: false, success: { id: 'Berhasil menyimpan nama', en: 'Name saved' },
  });

  return (
    <>
      <Dialog
        open={!!priv}
        onOpenChange={(v) => { if (!v) { onClose(); form.reset(); } }}
        icon={Users}
        size="lg"
        title={priv ? displayPath(priv.path) : ''}
        description={t('Atur siapa yang boleh membuka folder ini.', 'Choose who may open this folder.')}
        footer={priv && (
          <>
            <Button variant="danger-outline" icon={Trash2} onClick={() => { onClose(); onDelete(priv); }}>{t('Hapus perlindungan', 'Remove protection')}</Button>
            <Button variant="outline" onClick={onClose}>{t('Selesai', 'Done')}</Button>
          </>
        )}
      >
        {priv && (
          <div className="grid gap-5">
            <Switch checked={priv.enabled} onCheckedChange={() => onToggle(priv)} label={t('Perlindungan aktif', 'Protection on')} description={t('Matikan sementara tanpa menghapus daftar pengguna.', 'Turn off temporarily without deleting the user list.')} />
            {!priv.protected && priv.enabled && (
              <Alert tone="warning">{t('Folder ini belum terkunci karena belum ada pengguna. Tambahkan satu pengguna di bawah.', 'This folder is not locked yet because it has no users. Add one below.')}</Alert>
            )}
            {priv.locations.length > 0 && (
              <div className="flex flex-wrap gap-2 text-sm">
                {priv.locations.map((l) => (
                  <a key={l.url} href={l.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-md bg-surface-2 px-2 py-1 font-mono text-xs text-primary-text hover:underline">{l.url}<ExternalLink className="size-3" aria-hidden /></a>
                ))}
              </div>
            )}
            <form className="flex items-end gap-2" onSubmit={label.handleSubmit(async (v) => { await saveLabel.mutateAsync({ label: v.label }); })}>
              <FormField className="flex-1" label={t('Nama yang tampil saat login', 'Name shown at the login prompt')} error={label.errors.label}>
                <Input {...label.bind('label')} />
              </FormField>
              <Button type="submit" variant="outline" disabled={!label.dirty} loading={label.submitting}>{t('Simpan', 'Save')}</Button>
            </form>

            <div className="grid gap-2">
              <h3 className="text-sm font-semibold">{t(`Pengguna (${priv.users.length})`, `Users (${priv.users.length})`)}</h3>
              {priv.users.length === 0 ? <p className="text-sm text-fg-muted">{t('Belum ada pengguna.', 'No users yet.')}</p> : (
                <ul className="divide-y divide-line rounded-lg border border-line">
                  {priv.users.map((u) => (
                    <li key={u.id} className="flex items-center justify-between gap-2 px-3 py-2">
                      <div className="min-w-0"><span className="font-medium break-all">{u.username}</span><span className="ms-2 text-xs text-fg-subtle">{formatDate(u.created_at)}</span></div>
                      <div className="flex shrink-0 gap-1">
                        <IconButton icon={KeyRound} label={t(`Ganti kata sandi ${u.username}`, `Change password of ${u.username}`)} variant="ghost" onClick={() => { pwForm.reset({ password: '' }); setPwUser(u); }} />
                        <IconButton icon={Trash2} label={t(`Hapus ${u.username}`, `Remove ${u.username}`)} variant="ghost" onClick={() => void confirm({
                          title: t(`Hapus pengguna ${u.username}?`, `Remove user ${u.username}?`),
                          description: t('Pengguna ini tidak bisa lagi membuka folder.', 'This user can no longer open the folder.'),
                          danger: true, confirmLabel: t('Hapus', 'Remove'), onConfirm: () => delUser.mutateAsync(u),
                        })} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <form
              className="grid gap-3 rounded-lg bg-surface-2 p-4"
              onSubmit={form.handleSubmit(async (v) => { await add.mutateAsync(v); form.reset(); })}
            >
              <h3 className="text-sm font-semibold">{t('Tambah pengguna', 'Add a user')}</h3>
              <div className="grid gap-3 sm:grid-cols-2">
                <FormField label={t('Nama pengguna', 'Username')} error={form.errors.username} hint={t('Huruf, angka, titik, minus, garis bawah.', 'Letters, numbers, dot, dash, underscore.')}>
                  <Input autoComplete="off" maxLength={32} {...form.bind('username')} />
                </FormField>
                <FormField label={t('Kata sandi', 'Password')} error={form.errors.password}>
                  <PasswordInput generate showStrength autoComplete="new-password" value={form.values.password} onValueChange={(v) => form.setValue('password', v)} />
                </FormField>
              </div>
              <div><Button type="submit" icon={UserPlus} loading={form.submitting} disabled={!form.values.username || !form.values.password}>{t('Tambah pengguna', 'Add user')}</Button></div>
            </form>
          </div>
        )}
      </Dialog>

      <FormDialog
        open={!!pwUser}
        onOpenChange={(v) => { if (!v) setPwUser(null); }}
        icon={KeyRound}
        size="sm"
        title={t(`Ganti kata sandi ${pwUser?.username ?? ''}`, `Change password of ${pwUser?.username ?? ''}`)}
        submitLabel={t('Simpan', 'Save')}
        submitting={pwForm.submitting}
        onSubmit={pwForm.handleSubmit(async (v) => { if (pwUser) await setPw.mutateAsync({ id: pwUser.id, password: v.password }); setPwUser(null); })}
      >
        <FormField label={t('Kata sandi baru', 'New password')} error={pwForm.errors.password} required>
          <PasswordInput generate showStrength autoComplete="new-password" value={pwForm.values.password} onValueChange={(v) => pwForm.setValue('password', v)} />
        </FormField>
      </FormDialog>
    </>
  );
}
