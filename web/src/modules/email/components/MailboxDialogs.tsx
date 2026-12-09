import { KeyRound, Mail, Smartphone, Trash2, Download, Gauge } from 'lucide-react';
import { Alert, Button, CopyButton, Dialog, FormDialog, FormField, Input, KeyValueList, PasswordInput, Switch, Tabs, TabsContent, TabsList, TabsTrigger, Skeleton, ErrorState } from '@/components/ui';
import { formatMB } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { Select } from '@/components/ui';
import { apiErrorToField, useEmailBase, type ClientConfig, type Mailbox, type Overview, type ServerInfo } from '../api';

/** Quota helper text, shared by the create and edit dialogs. */
function quotaHint(cap: number) {
  return cap > 0
    ? t(`Paket Anda membatasi kuota maksimal ${formatMB(cap)} per kotak surat.`, `Your package caps each mailbox at ${formatMB(cap)}.`)
    : t('Isi 0 untuk tanpa batas.', 'Enter 0 for unlimited.');
}

function validQuota(q: number, cap: number) {
  if (!Number.isFinite(q) || q < 0) return { id: 'Kuota tidak valid', en: 'Invalid quota' };
  if (cap > 0 && (q === 0 || q > cap)) return { id: `Kuota harus antara 1 dan ${cap} MB`, en: `Quota must be between 1 and ${cap} MB` };
  return false as const;
}

export function CreateMailboxDialog({ open, onOpenChange, overview, onCreated }: {
  open: boolean; onOpenChange: (v: boolean) => void; overview?: Overview; onCreated?: () => void;
}) {
  const { base, accountId } = useEmailBase();
  const domains = overview?.domains ?? [];
  const cap = overview?.quota_per_mailbox_max_mb ?? 0;
  const form = useForm(
    { local: '', domain: '', password: '', quota_mb: overview?.default_quota_mb ?? 1024 },
    {
      validate: (v) => ({
        local: !v.local.trim() && { id: 'Isi nama alamat email', en: 'Enter the address name' },
        password: v.password.length < 8 && { id: 'Kata sandi minimal 8 karakter', en: 'Password must be at least 8 characters' },
        quota_mb: validQuota(Number(v.quota_mb), cap),
      }),
    },
  );
  const create = useApiMutation({
    url: `${base}/mailboxes`,
    invalidate: [base, `/api/accounts/${accountId}`],
    errorToast: false,
    success: { id: 'Berhasil membuat akun email', en: 'Email account created' },
  });
  const domain = form.values.domain || domains[0]?.domain || '';
  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { onOpenChange(v); if (!v) form.reset({ local: '', domain: '', password: '', quota_mb: overview?.default_quota_mb ?? 1024 }); }}
      icon={Mail}
      title={t('Buat akun email', 'Create email account')}
      description={t('Kotak surat baru langsung bisa dipakai di webmail dan aplikasi email.', 'The new mailbox works right away in webmail and mail apps.')}
      submitLabel={t('Buat akun email', 'Create email account')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        try {
          await create.mutateAsync({ local: v.local.trim().toLowerCase(), domain, password: v.password, quota_mb: Number(v.quota_mb) });
        } catch (e) {
          if (apiErrorToField(e, [409], (m) => form.setError('local', m))) return;
          throw e;
        }
        onOpenChange(false);
        form.reset({ local: '', domain: '', password: '', quota_mb: overview?.default_quota_mb ?? 1024 });
        onCreated?.();
      })}
    >
      <div className="grid gap-4">
        <div className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
          <FormField label={t('Alamat email', 'Email address')} error={form.errors.local} hint={t('Huruf kecil, angka, titik, minus atau garis bawah.', 'Lowercase letters, numbers, dot, dash or underscore.')} required>
            <Input autoFocus placeholder="info" suffix="@" autoCapitalize="none" spellCheck={false} {...form.bind('local')} />
          </FormField>
          <FormField label={t('Domain', 'Domain')} error={form.errors.domain}>
            <Select value={domain} onChange={(e) => form.setValue('domain', e.target.value)} options={domains.map((d) => ({ value: d.domain, label: d.domain }))} />
          </FormField>
        </div>
        <FormField label={t('Kata sandi', 'Password')} error={form.errors.password} required>
          <PasswordInput generate showStrength autoComplete="new-password" value={form.values.password} onValueChange={(v) => form.setValue('password', v)} />
        </FormField>
        <FormField label={t('Kuota penyimpanan', 'Storage quota')} error={form.errors.quota_mb} hint={quotaHint(cap)}>
          <Input type="number" min={0} suffix="MB" {...form.bind('quota_mb')} />
        </FormField>
      </div>
    </FormDialog>
  );
}

export function PasswordDialog({ mailbox, onClose }: { mailbox: Mailbox | null; onClose: () => void }) {
  const { base } = useEmailBase();
  const form = useForm({ password: '' }, { validate: (v) => ({ password: v.password.length < 8 && { id: 'Kata sandi minimal 8 karakter', en: 'Password must be at least 8 characters' } }) });
  const save = useApiMutation({
    url: (m: { id: number; password: string }) => `${base}/mailboxes/${m.id}/password`,
    body: (m) => ({ password: m.password }),
    errorToast: false,
    success: { id: 'Berhasil mengganti kata sandi', en: 'Password changed' },
  });
  return (
    <FormDialog
      open={!!mailbox}
      onOpenChange={(v) => { if (!v) { onClose(); form.reset(); } }}
      icon={KeyRound}
      title={t('Ganti kata sandi', 'Change password')}
      description={mailbox?.address}
      submitLabel={t('Simpan kata sandi', 'Save password')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        await save.mutateAsync({ id: mailbox!.id, password: v.password });
        onClose();
        form.reset();
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Kata sandi baru', 'New password')} error={form.errors.password} required hint={t('Perangkat yang sudah terhubung perlu memasukkan kata sandi baru ini.', 'Connected devices will need the new password.')}>
          <PasswordInput autoFocus generate showStrength autoComplete="new-password" value={form.values.password} onValueChange={(v) => form.setValue('password', v)} />
        </FormField>
      </div>
    </FormDialog>
  );
}

export function AccessDialog({ mailbox, onClose, cap }: { mailbox: Mailbox | null; onClose: () => void; cap: number }) {
  const { base, accountId } = useEmailBase();
  if (!mailbox) return null;
  return <AccessForm key={mailbox.id} mailbox={mailbox} onClose={onClose} cap={cap} base={base} accountId={accountId} />;
}

function AccessForm({ mailbox, onClose, cap, base, accountId }: { mailbox: Mailbox; onClose: () => void; cap: number; base: string; accountId: number }) {
  const form = useForm(
    { quota_mb: mailbox.quota_mb, login_enabled: mailbox.login_enabled, incoming_enabled: mailbox.incoming_enabled, outgoing_enabled: mailbox.outgoing_enabled },
    { validate: (v) => ({ quota_mb: validQuota(Number(v.quota_mb), cap) }) },
  );
  const save = useApiMutation({
    method: 'PATCH',
    url: `${base}/mailboxes/${mailbox.id}`,
    invalidate: [base, `/api/accounts/${accountId}`],
    errorToast: false,
    success: { id: 'Berhasil menyimpan pengaturan kotak surat', en: 'Mailbox settings saved' },
  });
  return (
    <FormDialog
      open
      onOpenChange={(v) => { if (!v) onClose(); }}
      icon={Gauge}
      title={t('Kuota & akses', 'Quota & access')}
      description={mailbox.address}
      submitLabel={t('Simpan', 'Save')}
      submitting={form.submitting}
      submitDisabled={!form.dirty}
      onSubmit={form.handleSubmit(async (v) => {
        await save.mutateAsync({ quota_mb: Number(v.quota_mb), login_enabled: v.login_enabled, incoming_enabled: v.incoming_enabled, outgoing_enabled: v.outgoing_enabled });
        onClose();
      })}
    >
      <div className="grid gap-5">
        <FormField label={t('Kuota penyimpanan', 'Storage quota')} error={form.errors.quota_mb} hint={quotaHint(cap)}>
          <Input type="number" min={0} suffix="MB" {...form.bind('quota_mb')} />
        </FormField>
        <div className="grid gap-3 rounded-lg border border-line p-4">
          <Switch {...form.bindCheck('login_enabled')} label={t('Boleh login', 'Allow login')} description={t('Mati = tidak bisa masuk lewat webmail, IMAP, POP3 atau SMTP. Email baru tetap diterima.', 'Off = no sign-in via webmail, IMAP, POP3 or SMTP. New mail is still received.')} />
          <Switch {...form.bindCheck('incoming_enabled')} label={t('Boleh menerima email', 'Allow receiving')} description={t('Mati = email yang masuk ke alamat ini ditolak.', 'Off = mail sent to this address is rejected.')} />
          <Switch {...form.bindCheck('outgoing_enabled')} label={t('Boleh mengirim email', 'Allow sending')} description={t('Mati = alamat ini tidak bisa mengirim email.', 'Off = this address cannot send mail.')} />
        </div>
        {!form.values.login_enabled && (
          <Alert tone="warning">{t('Dengan login dimatikan, pemilik tidak bisa membaca email sampai Anda mengaktifkannya lagi.', 'With login off, the owner cannot read mail until you turn it back on.')}</Alert>
        )}
      </div>
    </FormDialog>
  );
}

export function DeleteMailboxDialog({ mailbox, onClose }: { mailbox: Mailbox | null; onClose: () => void }) {
  const { base, accountId } = useEmailBase();
  const form = useForm({ confirm: '', delete_data: true }, { validate: (v) => ({ confirm: v.confirm !== mailbox?.address && { id: 'Ketik alamat email persis seperti di atas', en: 'Type the address exactly as shown above' } }) });
  const del = useApiMutation<{ id: number; delete_data: boolean }>({
    method: 'DELETE',
    url: (v) => `${base}/mailboxes/${v.id}?delete_data=${v.delete_data ? 'true' : 'false'}`,
    invalidate: [base, `/api/accounts/${accountId}`],
    success: { id: 'Berhasil menghapus akun email', en: 'Email account deleted' },
  });
  return (
    <FormDialog
      open={!!mailbox}
      onOpenChange={(v) => { if (!v) { onClose(); form.reset(); } }}
      icon={Trash2}
      danger
      tone="danger"
      title={t(`Hapus ${mailbox?.address ?? ''}?`, `Delete ${mailbox?.address ?? ''}?`)}
      description={t('Filter dan balasan otomatis alamat ini ikut dihapus.', 'Filters and the autoresponder of this address are removed too.')}
      submitLabel={t('Hapus akun email', 'Delete email account')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        await del.mutateAsync({ id: mailbox!.id, delete_data: v.delete_data });
        onClose();
        form.reset();
      })}
    >
      <div className="grid gap-4">
        <Switch {...form.bindCheck('delete_data')} label={t('Hapus juga semua email di dalamnya', 'Also delete all mail inside')} description={form.values.delete_data ? t('Semua pesan terhapus permanen dan tidak bisa dikembalikan.', 'All messages are permanently deleted and cannot be recovered.') : t('Pesan tetap tersimpan di server, hanya akun yang dihapus.', 'Messages stay on the server; only the account is removed.')} />
        <FormField label={t(`Ketik ${mailbox?.address ?? ''} untuk melanjutkan`, `Type ${mailbox?.address ?? ''} to continue`)} error={form.errors.confirm}>
          <Input autoComplete="off" spellCheck={false} {...form.bind('confirm')} />
        </FormField>
      </div>
    </FormDialog>
  );
}

function ServerBlock({ title, info, protocol }: { title: string; info: ServerInfo; protocol: string }) {
  return (
    <div className="rounded-lg border border-line p-4">
      <div className="mb-2 text-sm font-semibold">{title}</div>
      <KeyValueList
        dense
        items={[
          { label: t('Server', 'Server'), value: info.host, copy: info.host, mono: true },
          { label: t('Port (SSL/TLS)', 'Port (SSL/TLS)'), value: String(info.port), copy: String(info.port), mono: true, hint: info.security },
          { label: t('Port (STARTTLS)', 'Port (STARTTLS)'), value: String(info.starttls_port), mono: true, hidden: !info.starttls_port },
          { label: protocol, value: t('Kata sandi biasa', 'Normal password') },
        ]}
      />
    </div>
  );
}

const DL_LABEL: Record<string, { id: string; en: string }> = {
  thunderbird: { id: 'Thunderbird (autoconfig XML)', en: 'Thunderbird (autoconfig XML)' },
  outlook: { id: 'Outlook (autodiscover)', en: 'Outlook (autodiscover)' },
  apple: { id: 'iPhone / Mac (.mobileconfig)', en: 'iPhone / Mac (.mobileconfig)' },
};

export function ConnectDialog({ mailbox, onClose }: { mailbox: Mailbox | null; onClose: () => void }) {
  const { base } = useEmailBase();
  const q = useApi<ClientConfig>(mailbox ? `${base}/mailboxes/${mailbox.id}/client-config` : null);
  const cfg = q.data;
  return (
    <Dialog
      open={!!mailbox}
      onOpenChange={(v) => { if (!v) onClose(); }}
      icon={Smartphone}
      size="2xl"
      title={t('Hubungkan perangkat', 'Connect devices')}
      description={t('Pakai pengaturan ini di aplikasi email di HP atau komputer Anda.', 'Use these settings in the mail app on your phone or computer.')}
      footer={<Button variant="outline" onClick={onClose}>{t('Tutup', 'Close')}</Button>}
    >
      {q.isLoading ? (
        <div className="grid gap-3"><Skeleton className="h-10 w-full" /><Skeleton className="h-40 w-full" /></div>
      ) : q.error || !cfg ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <div className="grid gap-5">
          <div className="grid gap-1 rounded-lg bg-surface-2 p-4">
            <div className="text-xs text-fg-muted">{t('Nama pengguna (login)', 'Username (login)')}</div>
            <div className="flex items-center gap-2"><code className="font-mono text-sm break-all">{cfg.username}</code><CopyButton value={cfg.username} /></div>
            <div className="text-xs text-fg-muted">{t('Kata sandi: sama dengan kata sandi akun email ini.', 'Password: the same as this email account password.')}</div>
          </div>
          <Tabs defaultValue="recommended">
            <TabsList variant="pills">
              <TabsTrigger value="recommended">{t('Disarankan (IMAP)', 'Recommended (IMAP)')}</TabsTrigger>
              <TabsTrigger value="pop3">POP3</TabsTrigger>
              <TabsTrigger value="auto">{t('Otomatis', 'Automatic')}</TabsTrigger>
            </TabsList>
            <TabsContent value="recommended" className="grid gap-3 pt-4 sm:grid-cols-2">
              <ServerBlock title={t('Email masuk (IMAP)', 'Incoming mail (IMAP)')} info={cfg.imap} protocol={t('Autentikasi', 'Authentication')} />
              <ServerBlock title={t('Email keluar (SMTP)', 'Outgoing mail (SMTP)')} info={cfg.smtp} protocol={t('Autentikasi', 'Authentication')} />
              <p className="text-xs text-fg-muted sm:col-span-2">{t('IMAP menyimpan email di server sehingga sama di semua perangkat.', 'IMAP keeps mail on the server so every device sees the same inbox.')}</p>
            </TabsContent>
            <TabsContent value="pop3" className="grid gap-3 pt-4 sm:grid-cols-2">
              <ServerBlock title={t('Email masuk (POP3)', 'Incoming mail (POP3)')} info={cfg.pop3} protocol={t('Autentikasi', 'Authentication')} />
              <ServerBlock title={t('Email keluar (SMTP)', 'Outgoing mail (SMTP)')} info={cfg.smtp} protocol={t('Autentikasi', 'Authentication')} />
              <p className="text-xs text-fg-muted sm:col-span-2">{t('POP3 mengunduh email ke satu perangkat. Pilih IMAP bila Anda memakai lebih dari satu perangkat.', 'POP3 downloads mail to one device. Choose IMAP if you use more than one device.')}</p>
            </TabsContent>
            <TabsContent value="auto" className="grid gap-3 pt-4">
              <p className="text-sm text-fg-muted">{t('Unduh berkas pengaturan agar aplikasi email terisi sendiri.', 'Download a settings file so your mail app configures itself.')}</p>
              <div className="flex flex-wrap gap-2">
                {cfg.downloads.map((d) => (
                  <Button key={d.kind} variant="outline" icon={Download} href={d.url}>{DL_LABEL[d.kind] ? t(DL_LABEL[d.kind].id, DL_LABEL[d.kind].en) : d.kind}</Button>
                ))}
              </div>
            </TabsContent>
          </Tabs>
          {cfg.note && <Alert tone="info">{t(cfg.note.id, cfg.note.en)}</Alert>}
        </div>
      )}
    </Dialog>
  );
}
