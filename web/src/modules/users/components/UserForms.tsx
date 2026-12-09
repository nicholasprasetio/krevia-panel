import { KeyRound, Mail, UserPlus, UserCog } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Alert, Button, Dialog, FormDialog, FormField, Input, PasswordInput, RadioGroup, ReadonlyField, Select, Switch, Textarea } from '@/components/ui';
import { t } from '@/lib/i18n';
import { useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { isSuperAdmin, useMe } from '@/lib/auth';
import { base, KIND_LABEL, useCustomerMeta, type Kind, type UserRow } from '../api';

// ------------------------------------------------------------------ reveal a generated password (shown only once)
export interface RevealInfo {
  username: string;
  password: string;
  emailed?: boolean;
}

export function useReveal() {
  const [info, setInfo] = useState<RevealInfo | null>(null);
  return { show: setInfo, node: <RevealPasswordDialog info={info} onClose={() => setInfo(null)} /> };
}

export function RevealPasswordDialog({ info, onClose }: { info: RevealInfo | null; onClose: () => void }) {
  return (
    <Dialog
      open={!!info}
      onOpenChange={(v) => !v && onClose()}
      icon={KeyRound}
      size="md"
      title={t('Kata sandi baru', 'New password')}
      description={t('Salin dan simpan sekarang. Kata sandi ini hanya ditampilkan satu kali.', 'Copy and save it now. This password is only shown once.')}
      footer={<Button onClick={onClose}>{t('Sudah saya salin', 'I have copied it')}</Button>}
    >
      {info && (
        <div className="grid gap-4">
          <FormField label={t('Nama pengguna', 'Username')}>
            <ReadonlyField value={info.username} />
          </FormField>
          <FormField label={t('Kata sandi', 'Password')}>
            <ReadonlyField value={info.password} />
          </FormField>
          {info.emailed && <Alert tone="info">{t('Kata sandi ini juga sudah dikirim ke email pengguna.', 'This password was also emailed to the user.')}</Alert>}
        </div>
      )}
    </Dialog>
  );
}

/** API calls never fail because of mail/registry trouble; they return `warnings` instead. Show them. */
export function showWarnings(res: { warnings?: string[] } | null | undefined) {
  for (const w of res?.warnings ?? []) toast.warning(w);
}

// ------------------------------------------------------------------ profile form
export interface UserFormValues {
  name: string;
  username: string;
  email: string;
  passwordMode: 'generate' | 'set';
  password: string;
  welcome_email: 'credentials' | 'reset_link' | 'none';
  phone: string;
  company: string;
  address: string;
  locale: string;
  notes: string;
  reseller_id: string;
  move_accounts: boolean;
}

const USERNAME_RE = /^[a-z][a-z0-9._-]{2,31}$/;

export function useUserForm(initial: Partial<UserFormValues> = {}, mode: 'create' | 'edit' = 'create') {
  return useForm<UserFormValues>(
    {
      name: '', username: '', email: '', passwordMode: 'generate', password: '', welcome_email: 'credentials',
      phone: '', company: '', address: '', locale: 'id', notes: '', reseller_id: '', move_accounts: true,
      ...initial,
    },
    {
      validate: (v) => ({
        name: v.name.trim().length < 2 && { id: 'Isi nama lengkap (minimal 2 huruf).', en: 'Enter the full name (at least 2 characters).' },
        email: !/^\S+@\S+\.\S+$/.test(v.email.trim()) && { id: 'Isi alamat email yang valid.', en: 'Enter a valid email address.' },
        username: mode === 'create' && !USERNAME_RE.test(v.username.trim().toLowerCase()) && {
          id: '3-32 karakter: huruf kecil di awal, lalu huruf kecil, angka, titik, strip atau garis bawah.',
          en: '3-32 characters: starts with a lowercase letter, then lowercase letters, digits, dots, dashes or underscores.',
        },
        password: mode === 'create' && v.passwordMode === 'set' && v.password.length < 8 && { id: 'Minimal 8 karakter.', en: 'At least 8 characters.' },
      }),
    },
  );
}
export type UserForm = ReturnType<typeof useUserForm>;

/** Body for POST create (all three kinds). Empty optional text is left out. */
export function createBody(v: UserFormValues, kind: Kind, extra: Record<string, unknown> = {}) {
  const body: Record<string, unknown> = {
    name: v.name.trim(),
    username: v.username.trim().toLowerCase(),
    email: v.email.trim(),
    locale: v.locale,
    welcome_email: v.welcome_email,
    ...extra,
  };
  if (v.passwordMode === 'generate') body.generate_password = true;
  else body.password = v.password;
  for (const k of ['phone', 'company', 'notes'] as const) if (v[k].trim()) body[k] = v[k].trim();
  if (kind !== 'admins' && v.address.trim()) body.address = v.address.trim();
  if (kind === 'customers' && v.reseller_id) body.reseller_id = Number(v.reseller_id);
  return body;
}

export function editBody(v: UserFormValues, kind: Kind) {
  const body: Record<string, unknown> = {
    name: v.name.trim(),
    email: v.email.trim(),
    phone: v.phone.trim() || null,
    company: v.company.trim() || null,
    locale: v.locale,
    notes: v.notes.trim() || null,
  };
  if (kind !== 'admins') body.address = v.address.trim() || null;
  return body;
}

export function userToForm(u: Partial<UserRow> & { notes?: string | null; reseller?: { id: number } | null }): Partial<UserFormValues> {
  return {
    name: u.name ?? '', username: u.username ?? '', email: u.email ?? '', phone: u.phone ?? '', company: u.company ?? '',
    address: u.address ?? '', locale: u.locale ?? 'id', notes: u.notes ?? '', reseller_id: u.reseller ? String(u.reseller.id) : '',
  };
}

function Grid2({ children }: { children: ReactNode }) {
  return <div className="grid items-start gap-4 sm:grid-cols-2">{children}</div>;
}

/** The shared fields. `account` = username/password/welcome (create only). */
export function UserFields({ form, kind, mode, resellers }: { form: UserForm; kind: Kind; mode: 'create' | 'edit'; resellers?: { value: string; label: string }[] }) {
  const set = form.values.passwordMode === 'set';
  return (
    <div className="grid gap-4">
      <Grid2>
        <FormField label={t('Nama lengkap', 'Full name')} error={form.errors.name} required>
          <Input autoFocus autoComplete="off" {...form.bind('name')} />
        </FormField>
        <FormField label={t('Alamat email', 'Email address')} error={form.errors.email} required>
          <Input type="email" autoComplete="off" {...form.bind('email')} />
        </FormField>
      </Grid2>
      {mode === 'create' && (
        <>
          <FormField label={t('Nama pengguna', 'Username')} hint={t('Dipakai untuk masuk. Tidak bisa diubah setelah dibuat.', 'Used to sign in. Cannot be changed later.')} error={form.errors.username} required>
            <Input mono autoComplete="off" spellCheck={false} {...form.bind('username')} />
          </FormField>
          <FormField label={t('Kata sandi', 'Password')} error={form.errors.password}>
            <RadioGroup
              value={form.values.passwordMode}
              onValueChange={(v) => {
                form.setValue('passwordMode', v as 'generate' | 'set');
                form.setValue('welcome_email', v === 'generate' ? 'credentials' : 'none');
              }}
              options={[
                { value: 'generate', label: t('Buatkan otomatis', 'Generate for me'), description: t('Kata sandi kuat dibuat dan ditampilkan sekali setelah disimpan.', 'A strong password is created and shown once after saving.') },
                { value: 'set', label: t('Saya isi sendiri', 'I will type it'), description: t('Minimal 8 karakter.', 'At least 8 characters.') },
              ]}
            />
            {set && (
              <div className="mt-3">
                <PasswordInput generate showStrength autoComplete="new-password" value={form.values.password} onValueChange={(v) => form.setValue('password', v)} />
              </div>
            )}
          </FormField>
          <FormField label={t('Email selamat datang', 'Welcome email')}>
            <Select
              value={form.values.welcome_email}
              onChange={(e) => form.setValue('welcome_email', e.target.value as UserFormValues['welcome_email'])}
              options={[
                { value: 'credentials', label: t('Kirim nama pengguna dan kata sandi', 'Send username and password') },
                { value: 'reset_link', label: t('Kirim tautan untuk membuat kata sandi sendiri', 'Send a link to choose their own password') },
                { value: 'none', label: t('Jangan kirim email', 'Do not send an email') },
              ]}
            />
          </FormField>
        </>
      )}
      <Grid2>
        <FormField label={t('Telepon', 'Phone')} hint="+62 812-3456-7890" error={form.errors.phone} optional>
          <Input type="tel" {...form.bind('phone')} />
        </FormField>
        <FormField label={t('Perusahaan', 'Company')} error={form.errors.company} optional>
          <Input {...form.bind('company')} />
        </FormField>
      </Grid2>
      {kind !== 'admins' && (
        <FormField label={t('Alamat', 'Address')} error={form.errors.address} optional>
          <Textarea rows={2} {...form.bind('address')} />
        </FormField>
      )}
      <Grid2>
        <FormField label={t('Bahasa panel', 'Panel language')} error={form.errors.locale}>
          <Select
            value={form.values.locale}
            onChange={(e) => form.setValue('locale', e.target.value)}
            options={[{ value: 'id', label: 'Bahasa Indonesia' }, { value: 'en', label: 'English' }]}
          />
        </FormField>
        {resellers && (
          <FormField label="Reseller" hint={t('Siapa yang mengelola pelanggan ini.', 'Who manages this customer.')} error={form.errors.reseller_id}>
            <Select value={form.values.reseller_id} onChange={(e) => form.setValue('reseller_id', e.target.value)} options={resellers} />
          </FormField>
        )}
      </Grid2>
      <FormField label={t('Catatan internal', 'Internal notes')} hint={t('Hanya terlihat oleh staf.', 'Only visible to staff.')} error={form.errors.notes} optional>
        <Textarea rows={2} {...form.bind('notes')} />
      </FormField>
    </div>
  );
}

export function useResellerOptions(kind: Kind): { value: string; label: string }[] | undefined {
  const me = useMe();
  const meta = useCustomerMeta(kind === 'customers' && isSuperAdmin(me)).data;
  if (kind !== 'customers' || !meta?.can_assign_reseller) return undefined;
  return [
    { value: '', label: t('Saya sendiri (tanpa reseller)', 'Me (no reseller)') },
    ...meta.resellers.map((r) => ({ value: String(r.id), label: `${r.name || r.username}${r.company ? ` - ${r.company}` : ''}` })),
  ];
}

// ------------------------------------------------------------------ create dialog (admins, customers)
export function CreateUserDialog({ kind, open, onOpenChange, onCreated, defaultResellerId }: {
  kind: 'admins' | 'customers';
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onCreated?: (u: { id: number }) => void;
  defaultResellerId?: string;
}) {
  const form = useUserForm({ reseller_id: defaultResellerId ?? '' });
  const reveal = useReveal();
  const resellers = useResellerOptions(kind);
  const label = KIND_LABEL[kind]();
  const create = useApiMutation<Record<string, unknown>, any>({
    url: base(kind),
    invalidate: [base(kind)],
    errorToast: false,
    success: (res) => (res?.generated_password ? null : { id: `Berhasil membuat ${label.one}`, en: `Successfully created ${label.one}` }),
  });
  return (
    <>
      <FormDialog
        open={open}
        onOpenChange={(v) => { onOpenChange(v); if (!v) form.reset(); }}
        icon={UserPlus}
        size="lg"
        title={kind === 'admins' ? t('Tambah administrator', 'Add administrator') : t('Tambah pelanggan', 'Add customer')}
        description={kind === 'admins'
          ? t('Administrator punya akses penuh ke seluruh server.', 'Administrators have full access to the whole server.')
          : t('Pelanggan bisa memiliki satu atau lebih akun hosting.', 'A customer can own one or more hosting accounts.')}
        submitLabel={t('Buat', 'Create')}
        submitting={form.submitting}
        onSubmit={form.handleSubmit(async (v) => {
          const res = await create.mutateAsync(createBody(v, kind));
          showWarnings(res);
          onOpenChange(false);
          form.reset();
          if (res?.generated_password) {
            reveal.show({ username: res.username ?? v.username, password: res.generated_password, emailed: v.welcome_email === 'credentials' });
            toast.success(t(`Berhasil membuat ${label.one}`, `Successfully created ${label.one}`));
          }
          onCreated?.(res);
        })}
      >
        <UserFields form={form} kind={kind} mode="create" resellers={resellers} />
      </FormDialog>
      {reveal.node}
    </>
  );
}

// ------------------------------------------------------------------ edit dialog (admins, customers)
export function EditUserDialog({ kind, user, open, onOpenChange, canMove }: {
  kind: 'admins' | 'customers';
  user: Partial<UserRow> & { id: number; notes?: string | null; reseller?: { id: number } | null };
  open: boolean;
  onOpenChange: (v: boolean) => void;
  /** Super admin may move a customer to another reseller. */
  canMove?: boolean;
}) {
  const form = useUserForm(userToForm(user), 'edit');
  const resellers = useResellerOptions(kind);
  const save = useApiMutation<Record<string, unknown>, any>({
    method: 'PATCH',
    url: `${base(kind)}/${user.id}`,
    invalidate: [base(kind)],
    errorToast: false,
    success: { id: 'Berhasil menyimpan perubahan', en: 'Changes saved successfully' },
  });
  const originalReseller = user.reseller ? String(user.reseller.id) : '';
  const moving = !!canMove && !!resellers && form.values.reseller_id !== originalReseller;
  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { onOpenChange(v); if (!v) form.reset({ ...form.values, ...userToForm(user) }); }}
      icon={UserCog}
      size="lg"
      title={t('Ubah data pengguna', 'Edit user')}
      description={<span className="font-mono">{user.username}</span>}
      submitLabel={t('Simpan', 'Save')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const body = editBody(v, kind);
        if (moving) {
          body.reseller_id = v.reseller_id ? Number(v.reseller_id) : null;
          body.move_accounts = v.move_accounts;
        }
        const res = await save.mutateAsync(body);
        showWarnings(res);
        onOpenChange(false);
        form.reset({ ...v, ...userToForm({ ...user, ...res }) });
      })}
    >
      <div className="grid gap-4">
        <UserFields form={form} kind={kind} mode="edit" resellers={canMove ? resellers : undefined} />
        {moving && (
          <Switch
            {...form.bindCheck('move_accounts')}
            label={t('Pindahkan juga akun hosting miliknya', 'Also move their hosting accounts')}
            description={t('Jika dimatikan, akun hosting tetap di bawah reseller lama.', 'When off, the hosting accounts stay with the old reseller.')}
          />
        )}
      </div>
    </FormDialog>
  );
}

// ------------------------------------------------------------------ password dialog
export function PasswordDialog({ kind, user, open, onOpenChange, onReveal }: {
  kind: Kind;
  user: { id: number; username: string; name?: string | null };
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onReveal: (info: RevealInfo) => void;
}) {
  const form = useForm({ mode: 'generate' as 'generate' | 'set' | 'link', password: '', send_email: true });
  const save = useApiMutation<Record<string, unknown>, any>({ url: `${base(kind)}/${user.id}/password`, errorToast: false });
  const { mode } = form.values;
  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { onOpenChange(v); if (!v) form.reset(); }}
      icon={KeyRound}
      title={t('Atur ulang kata sandi', 'Reset password')}
      description={t(`Untuk ${user.name || user.username}. Semua sesi login pengguna ini akan diakhiri.`, `For ${user.name || user.username}. All of this user's sessions will be ended.`)}
      submitLabel={mode === 'link' ? t('Kirim tautan', 'Send link') : t('Ganti kata sandi', 'Change password')}
      submitting={form.submitting}
      submitDisabled={mode === 'set' && form.values.password.length < 8}
      onSubmit={form.handleSubmit(async (v) => {
        const body: Record<string, unknown> = v.mode === 'link' ? { send_reset_link: true } : v.mode === 'set' ? { password: v.password } : { generate_password: true };
        if (v.mode !== 'link') body.send_email = v.send_email;
        const res = await save.mutateAsync(body);
        showWarnings(res);
        onOpenChange(false);
        form.reset();
        if (res?.generated_password) onReveal({ username: user.username, password: res.generated_password, emailed: v.send_email });
        else toast.success(res?.reset_link_sent ? t('Berhasil mengirim tautan atur ulang', 'Reset link sent successfully') : t('Berhasil mengganti kata sandi', 'Password changed successfully'));
      })}
    >
      <div className="grid gap-4">
        <RadioGroup
          value={mode}
          onValueChange={(v) => form.setValue('mode', v as 'generate' | 'set' | 'link')}
          options={[
            { value: 'generate', label: t('Buatkan kata sandi baru', 'Generate a new password'), description: t('Ditampilkan sekali setelah disimpan.', 'Shown once after saving.') },
            { value: 'set', label: t('Isi sendiri', 'Type one myself') },
            { value: 'link', label: t('Kirim tautan atur ulang ke email', 'Email a reset link'), description: t('Pengguna memilih kata sandi barunya sendiri.', 'The user picks their own new password.') },
          ]}
        />
        {mode === 'set' && (
          <FormField label={t('Kata sandi baru', 'New password')} error={form.errors.password} required>
            <PasswordInput generate showStrength autoComplete="new-password" value={form.values.password} onValueChange={(v) => form.setValue('password', v)} />
          </FormField>
        )}
        {mode !== 'link' && <Switch {...form.bindCheck('send_email')} label={t('Kirim kata sandi baru ke email pengguna', 'Email the new password to the user')} />}
        {mode !== 'link' && !form.values.send_email && (
          <Alert tone="warning" icon={Mail}>{t('Pastikan Anda menyampaikan kata sandi ini sendiri kepada pengguna.', 'Make sure you pass this password on to the user yourself.')}</Alert>
        )}
      </div>
    </FormDialog>
  );
}

