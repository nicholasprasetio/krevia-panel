import { PauseCircle, PlayCircle, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Alert, Checkbox, confirm, FormDialog, FormField, Input, Switch, Textarea } from '@/components/ui';
import { t } from '@/lib/i18n';
import { api } from '@/lib/api';
import { can, impersonate } from '@/lib/auth';
import { useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { base, invalidateLists, KIND_LABEL, personName, type Kind } from '../api';

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
import { DeleteResellerDialog } from './DeleteResellerDialog';
import { PasswordDialog, showWarnings, useReveal } from './UserForms';

export interface ActionUser {
  id: number;
  username: string;
  name?: string | null;
  status?: string;
  accounts_count?: number;
  customers_count?: number;
}

type Dlg = { type: 'suspend' | 'unsuspend' | 'password' | 'delete'; user: ActionUser } | null;

/**
 * Row/detail actions shared by the three user lists: suspend, unsuspend, reset password, delete, log in as.
 * Render `dialogs` once in the page. `onDeleted` runs after a successful delete (e.g. go back to the list).
 */
export function useUserActions(kind: Kind, opts: { onDeleted?: () => void } = {}) {
  const [dlg, setDlg] = useState<Dlg>(null);
  const reveal = useReveal();
  const close = () => setDlg(null);

  const loginAs = async (u: ActionUser) => {
    const ok = await confirm({
      title: t(`Masuk sebagai ${personName(u)}?`, `Log in as ${personName(u)}?`),
      description: t(
        'Anda akan melihat panel persis seperti yang dilihat pengguna ini. Tindakan Anda tercatat di log audit. Klik "Berhenti menyamar" di bagian atas untuk kembali.',
        'You will see the panel exactly as this user sees it. Your actions are written to the audit log. Click "Stop impersonating" at the top to return.',
      ),
      confirmLabel: t('Masuk sebagai', 'Log in as'),
    });
    if (!ok) return;
    try {
      await impersonate(u.id);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const removeAdmin = useApiMutation<ActionUser, unknown>({
    fn: async (u) => { const r = await api.del(`${base('admins')}/${u.id}`, { confirm: u.username }); void invalidateLists(base('admins')); return r; },
    success: { id: 'Berhasil menghapus administrator', en: 'Administrator deleted successfully' },
  });

  const remove = async (u: ActionUser) => {
    if (kind === 'admins') {
      const ok = await confirm({
        title: t(`Hapus administrator ${personName(u)}?`, `Delete administrator ${personName(u)}?`),
        description: t(
          'Akun ini tidak bisa lagi masuk dan datanya dihapus permanen. Tindakan ini tidak bisa dibatalkan.',
          'This account can no longer sign in and its data is removed permanently. This cannot be undone.',
        ),
        danger: true,
        icon: Trash2,
        confirmLabel: t('Hapus administrator', 'Delete administrator'),
        typeToConfirm: u.username,
        onConfirm: () => removeAdmin.mutateAsync(u),
      });
      if (ok) opts.onDeleted?.();
      return;
    }
    setDlg({ type: 'delete', user: u });
  };

  const dialogs: ReactNode = (
    <>
      {dlg?.type === 'suspend' && <SuspendDialog kind={kind} user={dlg.user} onClose={close} />}
      {dlg?.type === 'unsuspend' && <UnsuspendDialog kind={kind} user={dlg.user} onClose={close} />}
      {dlg?.type === 'password' && <PasswordDialog kind={kind} user={dlg.user} open onOpenChange={(v) => !v && close()} onReveal={reveal.show} />}
      {dlg?.type === 'delete' && kind === 'resellers' && (
        <DeleteResellerDialog user={dlg.user} onClose={close} onDeleted={() => { close(); opts.onDeleted?.(); }} />
      )}
      {dlg?.type === 'delete' && kind === 'customers' && (
        <DeleteCustomerDialog user={dlg.user} onClose={close} onDeleted={() => { close(); opts.onDeleted?.(); }} />
      )}
      {reveal.node}
    </>
  );

  return {
    loginAs,
    remove,
    suspend: (user: ActionUser) => setDlg({ type: 'suspend', user }),
    unsuspend: (user: ActionUser) => setDlg({ type: 'unsuspend', user }),
    password: (user: ActionUser) => setDlg({ type: 'password', user }),
    reveal: reveal.show,
    dialogs,
  };
}

// ------------------------------------------------------------------ suspend
function SuspendDialog({ kind, user, onClose }: { kind: Kind; user: ActionUser; onClose: () => void }) {
  const hasAccounts = kind !== 'admins' && (user.accounts_count ?? 1) > 0 && can('accounts.suspend');
  const form = useForm({ reason: '', suspend_accounts: kind === 'resellers' ? false : hasAccounts, notify_user: true });
  const run = useApiMutation<Record<string, unknown>, any>({ url: `${base(kind)}/${user.id}/suspend`, invalidate: [base(kind)], errorToast: false });
  return (
    <FormDialog
      open
      onOpenChange={(v) => !v && onClose()}
      icon={PauseCircle}
      tone="warning"
      danger
      title={t(`Tangguhkan ${personName(user)}?`, `Suspend ${personName(user)}?`)}
      description={t(
        'Pengguna ini langsung keluar dan tidak bisa masuk lagi sampai Anda mengaktifkannya kembali. Data tidak dihapus.',
        'This user is signed out right away and cannot sign in until you reactivate them. Nothing is deleted.',
      )}
      submitLabel={t('Tangguhkan', 'Suspend')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const body: Record<string, unknown> = { reason: v.reason.trim() || undefined };
        if (kind !== 'admins') {
          body.notify_user = v.notify_user;
          if (hasAccounts) body.suspend_accounts = v.suspend_accounts;
        }
        const res = await run.mutateAsync(body);
        showWarnings(res);
        const n = res?.suspended_accounts;
        const one = KIND_LABEL[kind]().one;
        toast.success(n ? t(`Berhasil menangguhkan ${one} dan ${n} akun hosting`, `${cap(one)} and ${n} hosting accounts suspended successfully`) : t(`Berhasil menangguhkan ${one}`, `${cap(one)} suspended successfully`));
        onClose();
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Alasan', 'Reason')} hint={t('Ditampilkan kepada pengguna dan dicatat di audit.', 'Shown to the user and written to the audit log.')} error={form.errors.reason} optional>
          <Textarea rows={2} autoFocus {...form.bind('reason')} />
        </FormField>
        {hasAccounts && (
          <Switch
            {...form.bindCheck('suspend_accounts')}
            label={kind === 'resellers' ? t('Tangguhkan juga semua akun hosting yang dikelolanya', 'Also suspend every hosting account they manage') : t('Tangguhkan juga akun hosting miliknya', 'Also suspend their hosting accounts')}
            description={t('Website dan email di akun tersebut ikut berhenti.', 'Websites and email on those accounts stop too.')}
          />
        )}
        {kind !== 'admins' && <Switch {...form.bindCheck('notify_user')} label={t('Beri tahu pengguna lewat email', 'Notify the user by email')} />}
      </div>
    </FormDialog>
  );
}

function UnsuspendDialog({ kind, user, onClose }: { kind: Kind; user: ActionUser; onClose: () => void }) {
  const hasAccounts = kind !== 'admins' && (user.accounts_count ?? 1) > 0 && can('accounts.suspend');
  const form = useForm({ unsuspend_accounts: true, notify_user: true });
  const run = useApiMutation<Record<string, unknown>, any>({ url: `${base(kind)}/${user.id}/unsuspend`, invalidate: [base(kind)], errorToast: false });
  return (
    <FormDialog
      open
      onOpenChange={(v) => !v && onClose()}
      icon={PlayCircle}
      title={t(`Aktifkan ${personName(user)} kembali?`, `Reactivate ${personName(user)}?`)}
      description={t('Pengguna ini bisa masuk lagi ke panel.', 'This user can sign in to the panel again.')}
      submitLabel={t('Aktifkan', 'Reactivate')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const body: Record<string, unknown> = {};
        if (kind !== 'admins') {
          body.notify_user = v.notify_user;
          if (hasAccounts) body.unsuspend_accounts = v.unsuspend_accounts;
        }
        const res = await run.mutateAsync(body);
        showWarnings(res);
        const n = res?.unsuspended_accounts;
        const one = KIND_LABEL[kind]().one;
        toast.success(n ? t(`Berhasil mengaktifkan kembali ${one} dan ${n} akun hosting`, `${cap(one)} and ${n} hosting accounts reactivated successfully`) : t(`Berhasil mengaktifkan kembali ${one}`, `${cap(one)} reactivated successfully`));
        onClose();
      })}
    >
      <div className="grid gap-4">
        {hasAccounts && (
          <Switch
            {...form.bindCheck('unsuspend_accounts')}
            label={t('Aktifkan juga akun hosting yang ikut ditangguhkan', 'Also reactivate the hosting accounts that were suspended with them')}
            description={t('Akun yang ditangguhkan karena alasan lain tetap ditangguhkan.', 'Accounts suspended for another reason stay suspended.')}
          />
        )}
        {kind !== 'admins' && <Switch {...form.bindCheck('notify_user')} label={t('Beri tahu pengguna lewat email', 'Notify the user by email')} />}
        {kind === 'admins' && <p className="text-sm text-fg-muted">{t('Tidak ada pengaturan tambahan.', 'No further options.')}</p>}
      </div>
    </FormDialog>
  );
}

// ------------------------------------------------------------------ delete customer
function DeleteCustomerDialog({ user, onClose, onDeleted }: { user: ActionUser; onClose: () => void; onDeleted: () => void }) {
  const n = user.accounts_count ?? 0;
  const form = useForm({ terminate: false, confirm: '' });
  const canTerminate = can('accounts.terminate');
  const del = useApiMutation<Record<string, unknown>, any>({
    fn: async (body) => { const r = await api.del(`${base('customers')}/${user.id}`, body); void invalidateLists(base('customers')); return r; },
    errorToast: false,
  });
  const ready = form.values.confirm === user.username && (n === 0 || form.values.terminate);
  return (
    <FormDialog
      open
      onOpenChange={(v) => !v && onClose()}
      icon={Trash2}
      danger
      title={t(`Hapus pelanggan ${personName(user)}?`, `Delete customer ${personName(user)}?`)}
      description={t('Profil, kontak dan catatan pelanggan ini dihapus permanen. Tindakan ini tidak bisa dibatalkan.', "This customer's profile, contacts and notes are deleted permanently. This cannot be undone.")}
      submitLabel={t('Hapus pelanggan', 'Delete customer')}
      submitDisabled={!ready}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const res = await del.mutateAsync({ terminate_accounts: n > 0 ? v.terminate : undefined, confirm: v.confirm });
        showWarnings(res);
        toast.success(res?.terminated_accounts ? t(`Berhasil menghapus pelanggan dan ${res.terminated_accounts} akun hosting`, `Customer and ${res.terminated_accounts} hosting accounts deleted successfully`) : t('Berhasil menghapus pelanggan', 'Customer deleted successfully'));
        void invalidateLists('/api/admin/accounts');
        onDeleted();
      })}
    >
      <div className="grid gap-4">
        {n > 0 && (
          <Alert tone="danger" title={t(`Pelanggan ini masih memiliki ${n} akun hosting`, `This customer still owns ${n} hosting account(s)`)}>
            {t(
              'Pelanggan tidak bisa dihapus selama masih punya akun hosting. Anda bisa menghapus semuanya sekaligus, termasuk file, email dan database.',
              'A customer cannot be deleted while they own hosting accounts. You can delete everything at once, including files, email and databases.',
            )}
            <div className="mt-3">
              <Checkbox
                checked={form.values.terminate}
                disabled={!canTerminate}
                onCheckedChange={(v) => form.setValue('terminate', v)}
                label={t('Ya, hapus juga semua akun hosting miliknya', 'Yes, also delete all of their hosting accounts')}
                description={canTerminate ? undefined : t('Anda tidak punya izin menghapus akun hosting.', 'You are not allowed to delete hosting accounts.')}
              />
            </div>
          </Alert>
        )}
        <FormField label={t(`Ketik "${user.username}" untuk melanjutkan`, `Type "${user.username}" to continue`)} error={form.errors.confirm}>
          <Input mono autoComplete="off" spellCheck={false} {...form.bind('confirm')} />
        </FormField>
      </div>
    </FormDialog>
  );
}
