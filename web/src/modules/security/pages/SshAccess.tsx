import { Download, Eye, FileKey, KeyRound, Plus, ShieldCheck, ShieldOff, TerminalSquare, Trash2, Upload } from 'lucide-react';
import { useState } from 'react';
import { Alert, Badge, Button, Card, CardContent, CardHeader, CodeBlock, CopyButton, DataTable, Dialog, EmptyState, ErrorState, FormDialog, FormField, Input, KeyValueList, PageHeader, RadioGroup, Select, Skeleton, Switch, Textarea, UsageMeter, confirm, type Column } from '@/components/ui';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useAccountId } from '@/lib/modules';
import { invalidate, useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { safe } from '../api';

interface SshInfo {
  enabled: boolean; host: string; ip_address: string; port: number; username: string; password_login: boolean;
  authorized_keys_path: string; authorized_count: number; key_count: number; max_keys: number; command: string;
}
interface SshKey {
  id: number; name: string; type: string; bits: number | null; fingerprint: string; public_key: string;
  origin: 'generated' | 'imported'; authorized: boolean; private_available: boolean; created_at: string;
}
interface External { fingerprint: string; type: string; bits: number | null; comment: string | null; has_options: boolean }
interface KeysRes { items: SshKey[]; external: External[]; limit: number }
interface Revealed { name: string; filename: string; private_key: string; warning?: string }

function download(filename: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/plain' }));
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

export default function SshAccess() {
  const accountId = useAccountId();
  const base = `/api/accounts/${accountId}/security/ssh`;
  const info = useApi<SshInfo>(base);
  const keys = useApi<KeysRes>(`${base}/keys`, { enabled: info.data?.enabled !== false });
  const [dlg, setDlg] = useState<'generate' | 'import' | null>(null);
  const [pub, setPub] = useState<{ name: string; filename: string; fingerprint: string; public_key: string } | null>(null);
  const [priv, setPriv] = useState<SshKey | null>(null);
  const refresh = () => invalidate(base, `/api/accounts/${accountId}/security/overview`, `/api/accounts/${accountId}`);

  const toggle = useApiMutation<{ k: SshKey; on: boolean }>({
    url: (v) => `${base}/keys/${v.k.id}/${v.on ? 'authorize' : 'deauthorize'}`, body: () => ({}),
    invalidate: [base], success: (_r, v) => (v.on ? { id: 'Berhasil mengizinkan kunci', en: 'Key authorized successfully' } : { id: 'Berhasil mencabut izin kunci', en: 'Key access revoked successfully' }),
  });
  const del = useApiMutation<SshKey>({ method: 'DELETE', url: (k) => `${base}/keys/${k.id}`, invalidate: [base, `/api/accounts/${accountId}/security/overview`], success: { id: 'Berhasil menghapus kunci SSH', en: 'SSH key deleted successfully' } });
  const delExt = useApiMutation<External>({ url: `${base}/external/remove`, body: (e) => ({ fingerprint: e.fingerprint }), invalidate: [base], success: { id: 'Berhasil menghapus kunci', en: 'Key removed successfully' } });

  const showPublic = async (k: SshKey) => {
    const r = await safe(() => api<{ name: string; filename: string; fingerprint: string; public_key: string }>(`${base}/keys/${k.id}/public`));
    if (r) setPub(r);
  };

  const columns: Column<SshKey>[] = [
    { key: 'name', header: t('Nama', 'Name'), primary: true, render: (k) => <span className="font-medium">{k.name}</span> },
    { key: 'type', header: t('Jenis', 'Type'), render: (k) => `${k.type.replace('ssh-', '').toUpperCase()}${k.bits ? ` ${k.bits}` : ''}` },
    { key: 'fingerprint', header: 'Fingerprint', mono: true, hideBelowLg: true, render: (k) => <span className="break-all text-xs">{k.fingerprint}</span> },
    { key: 'authorized', header: t('Akses', 'Access'), render: (k) => <Badge tone={k.authorized ? 'success' : 'neutral'} dot>{k.authorized ? t('Diizinkan', 'Authorized') : t('Tidak diizinkan', 'Not authorized')}</Badge> },
    { key: 'created_at', header: t('Dibuat', 'Created'), hideBelowLg: true, render: (k) => formatDateTime(k.created_at) },
  ];
  const extCols: Column<External>[] = [
    { key: 'comment', header: t('Komentar', 'Comment'), primary: true, render: (e) => e.comment || '-' },
    { key: 'type', header: t('Jenis', 'Type'), render: (e) => `${e.type.replace('ssh-', '').toUpperCase()}${e.bits ? ` ${e.bits}` : ''}` },
    { key: 'fingerprint', header: 'Fingerprint', mono: true, render: (e) => <span className="break-all text-xs">{e.fingerprint}</span> },
    { key: 'has_options', header: t('Opsi', 'Options'), render: (e) => (e.has_options ? <Badge tone="warning">{t('Ada opsi khusus', 'Has options')}</Badge> : '-') },
  ];

  if (info.error) return <div className="grid gap-6"><PageHeader icon={TerminalSquare} title={t('Akses SSH', 'SSH access')} /><ErrorState error={info.error} onRetry={() => void info.refetch()} /></div>;
  const i = info.data;
  const atLimit = !!i && !!keys.data && keys.data.items.length >= keys.data.limit;

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={TerminalSquare}
        title={t('Akses SSH', 'SSH access')}
        description={t('Masuk ke terminal akun Anda dengan aman memakai kunci SSH, tanpa kata sandi.', 'Log in to your account terminal securely with SSH keys instead of a password.')}
        actions={i?.enabled ? (
          <>
            <Button variant="outline" icon={Upload} disabled={atLimit} onClick={() => setDlg('import')}>{t('Impor kunci', 'Import key')}</Button>
            <Button icon={Plus} disabled={atLimit} onClick={() => setDlg('generate')}>{t('Buat kunci', 'Generate key')}</Button>
          </>
        ) : undefined}
      />
      {info.isLoading || !i ? (
        <Card><CardContent className="grid gap-3"><Skeleton className="h-6 w-1/3" /><Skeleton className="h-24 w-full" /></CardContent></Card>
      ) : !i.enabled ? (
        <EmptyState icon={ShieldOff} title={t('Akses SSH belum aktif', 'SSH access is not enabled')} description={t('Paket hosting Anda belum menyertakan akses shell. Hubungi penyedia hosting untuk mengaktifkannya.', 'Your hosting package does not include shell access yet. Contact your host to enable it.')} />
      ) : (
        <>
          <Card>
            <CardHeader title={t('Cara terhubung', 'How to connect')} description={t('Salin perintah ini ke terminal (macOS, Linux atau Windows PowerShell).', 'Paste this command into a terminal (macOS, Linux or Windows PowerShell).')} icon={TerminalSquare} />
            <CardContent className="grid gap-4">
              <CodeBlock code={i.command} />
              <KeyValueList columns={2} items={[
                { label: 'Host', value: i.host, mono: true, copy: i.host },
                { label: 'IP', value: i.ip_address, mono: true, copy: i.ip_address },
                { label: 'Port', value: String(i.port), mono: true },
                { label: t('Pengguna', 'Username'), value: i.username, mono: true, copy: i.username },
                { label: t('Login kata sandi', 'Password login'), value: i.password_login ? t('Aktif', 'On') : t('Mati (hanya kunci SSH)', 'Off (SSH keys only)') },
                { label: t('Kunci diizinkan', 'Authorized keys'), value: `${i.authorized_count}`, hint: i.authorized_keys_path },
              ]} />
            </CardContent>
          </Card>
          <UsageMeter compact label={t('Kunci SSH', 'SSH keys')} value={keys.data?.items.length ?? i.key_count} limit={keys.data?.limit ?? i.max_keys} icon={KeyRound} />
          <DataTable
            rows={keys.data?.items ?? []}
            loading={keys.isLoading}
            error={keys.error}
            onRetry={() => void keys.refetch()}
            columns={columns}
            caption={t('Kunci SSH', 'SSH keys')}
            rowActions={(k) => [
              { label: t('Lihat kunci publik', 'View public key'), icon: Eye, onSelect: () => void showPublic(k) },
              { label: t('Unduh kunci privat', 'Download private key'), icon: Download, hidden: !k.private_available, onSelect: () => setPriv(k) },
              { label: k.authorized ? t('Cabut izin', 'Revoke access') : t('Izinkan masuk', 'Authorize'), icon: k.authorized ? ShieldOff : ShieldCheck, onSelect: () => void safe(() => toggle.mutateAsync({ k, on: !k.authorized })) },
              {
                label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true,
                onSelect: () => void confirm({
                  title: t(`Hapus kunci ${k.name}?`, `Delete key ${k.name}?`),
                  description: t('Kunci dihapus dari panel dan dari authorized_keys. Perangkat yang memakainya tidak bisa masuk lagi.', 'The key is removed from the panel and authorized_keys. Devices using it can no longer log in.'),
                  danger: true, confirmLabel: t('Hapus', 'Delete'), onConfirm: () => del.mutateAsync(k),
                }),
              },
            ]}
            empty={{
              icon: FileKey,
              title: t('Belum ada kunci SSH', 'No SSH keys yet'),
              description: t('Buat pasangan kunci baru (disarankan) atau impor kunci publik yang sudah Anda miliki.', 'Generate a new key pair (recommended) or import a public key you already have.'),
              action: <Button icon={Plus} onClick={() => setDlg('generate')}>{t('Buat kunci', 'Generate key')}</Button>,
              secondary: <Button variant="outline" icon={Upload} onClick={() => setDlg('import')}>{t('Impor kunci', 'Import key')}</Button>,
            }}
          />
          {!!keys.data?.external.length && (
            <div className="grid gap-3">
              <Alert tone="warning" title={t('Kunci di luar panel', 'Keys added outside the panel')}>
                {t('Kunci ini ada di authorized_keys tetapi tidak dibuat lewat panel. Hapus yang tidak Anda kenali.', 'These keys are in authorized_keys but were not created in the panel. Remove any you do not recognise.')}
              </Alert>
              <DataTable rows={keys.data.external} rowKey={(e) => e.fingerprint} columns={extCols} caption={t('Kunci eksternal', 'External keys')}
                rowActions={(e) => [{
                  label: t('Hapus dari authorized_keys', 'Remove from authorized_keys'), icon: Trash2, danger: true,
                  onSelect: () => void confirm({ title: t('Hapus kunci ini?', 'Remove this key?'), description: e.fingerprint, danger: true, confirmLabel: t('Hapus', 'Delete'), onConfirm: () => delExt.mutateAsync(e) }),
                }]} />
            </div>
          )}
        </>
      )}

      <GenerateDialog open={dlg === 'generate'} onOpenChange={(v) => !v && setDlg(null)} base={base} onCreated={(k) => { void refresh(); if (k.private_available) setPriv(k); }} />
      <ImportDialog open={dlg === 'import'} onOpenChange={(v) => !v && setDlg(null)} base={base} onCreated={() => void refresh()} />
      <Dialog open={!!pub} onOpenChange={(v) => !v && setPub(null)} icon={KeyRound} size="lg" title={t(`Kunci publik ${pub?.name ?? ''}`, `Public key ${pub?.name ?? ''}`)} description={pub?.fingerprint}
        footer={<><CopyButton value={pub?.public_key ?? ''} label={t('Salin', 'Copy')} /><Button variant="outline" icon={Download} onClick={() => pub && download(pub.filename, pub.public_key + '\n')}>{t('Unduh .pub', 'Download .pub')}</Button></>}>
        <CodeBlock code={pub?.public_key ?? ''} wrap copy={false} />
      </Dialog>
      <PrivateDialog base={base} k={priv} onClose={() => { setPriv(null); void refresh(); }} />
    </div>
  );
}

function PrivateDialog({ base, k, onClose }: { base: string; k: SshKey | null; onClose: () => void }) {
  const [res, setRes] = useState<Revealed | null>(null);
  const [busy, setBusy] = useState(false);
  const close = () => { setRes(null); onClose(); };
  const reveal = async () => {
    if (!k) return;
    setBusy(true);
    const r = await safe(() => api<Revealed>(`${base}/keys/${k.id}/private`, { method: 'POST', body: {} }));
    setBusy(false);
    if (r) setRes(r);
  };
  return (
    <Dialog open={!!k} onOpenChange={(v) => !v && close()} icon={FileKey} tone="warning" size="lg" dismissable={!busy}
      title={t(`Kunci privat ${k?.name ?? ''}`, `Private key ${k?.name ?? ''}`)}
      footer={res ? (
        <>
          <CopyButton value={res.private_key} label={t('Salin', 'Copy')} />
          <Button icon={Download} onClick={() => download(res.filename, res.private_key)}>{t('Unduh file', 'Download file')}</Button>
          <Button variant="outline" onClick={close}>{t('Selesai', 'Done')}</Button>
        </>
      ) : (
        <>
          <Button variant="outline" onClick={close}>{t('Nanti', 'Later')}</Button>
          <Button icon={Eye} loading={busy} onClick={() => void reveal()}>{t('Tampilkan kunci privat', 'Show private key')}</Button>
        </>
      )}>
      {res ? (
        <div className="grid gap-3">
          <Alert tone="danger" title={t('Simpan sekarang', 'Save it now')}>{t('Kunci privat sudah dihapus dari server dan tidak akan ditampilkan lagi. Simpan di tempat aman, jangan dibagikan.', 'The private key has been removed from the server and will not be shown again. Keep it safe and never share it.')}</Alert>
          <CodeBlock code={res.private_key} maxHeight="260px" copy={false} />
        </div>
      ) : (
        <Alert tone="warning" title={t('Hanya bisa diunduh sekali', 'Can only be downloaded once')}>
          {t('Setelah ditampilkan, salinan di server langsung dihapus. Jika hilang, Anda perlu membuat kunci baru. Salinan sementara otomatis dihapus dalam 24 jam.', 'Once shown, the copy on the server is deleted right away. If you lose it you must generate a new key. The temporary copy is purged after 24 hours.')}
        </Alert>
      )}
    </Dialog>
  );
}

function GenerateDialog({ open, onOpenChange, base, onCreated }: { open: boolean; onOpenChange: (v: boolean) => void; base: string; onCreated: (k: SshKey) => void }) {
  const form = useForm({ name: '', type: 'ed25519', bits: '3072', passphrase: '', authorize: true }, {
    validate: (v) => ({
      name: (!v.name && { id: 'Wajib diisi', en: 'Required' }) || (!/^[A-Za-z0-9._-]{1,40}$/.test(v.name) && { id: 'Hanya huruf, angka, titik, garis bawah dan strip (maks. 40)', en: 'Letters, digits, dot, underscore and dash only (max 40)' }) || undefined,
      passphrase: v.passphrase && v.passphrase.length < 5 ? { id: 'Minimal 5 karakter', en: 'At least 5 characters' } : undefined,
    }),
  });
  const gen = useApiMutation<Record<string, unknown>, SshKey>({ url: `${base}/keys/generate`, errorToast: false, success: { id: 'Berhasil membuat kunci SSH', en: 'SSH key generated successfully' } });
  return (
    <FormDialog open={open} onOpenChange={(v) => { onOpenChange(v); if (!v) form.reset(); }} icon={KeyRound}
      title={t('Buat kunci SSH', 'Generate SSH key')} description={t('Kami membuat pasangan kunci untuk Anda. Kunci privat bisa diunduh satu kali.', 'We create a key pair for you. The private key can be downloaded once.')}
      submitLabel={t('Buat kunci', 'Generate key')} submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const k = await gen.mutateAsync({ name: v.name, type: v.type, ...(v.type === 'rsa' ? { bits: Number(v.bits) } : {}), ...(v.passphrase ? { passphrase: v.passphrase } : {}), authorize: v.authorize });
        onOpenChange(false); form.reset(); onCreated(k);
      })}>
      <div className="grid gap-4">
        <FormField label={t('Nama kunci', 'Key name')} error={form.errors.name} required hint={t('Mis. laptop-kantor', 'e.g. work-laptop')}>
          <Input autoFocus maxLength={40} {...form.bind('name')} />
        </FormField>
        <FormField label={t('Jenis kunci', 'Key type')} error={form.errors.type}>
          <RadioGroup variant="cards" columns={2} value={form.values.type} onValueChange={(v) => form.setValue('type', v)} options={[
            { value: 'ed25519', label: 'Ed25519', description: t('Disarankan: cepat dan aman', 'Recommended: fast and secure') },
            { value: 'rsa', label: 'RSA', description: t('Untuk perangkat lama', 'For older devices') },
          ]} />
        </FormField>
        {form.values.type === 'rsa' && (
          <FormField label={t('Panjang kunci', 'Key length')}>
            <Select value={form.values.bits} onChange={(e) => form.setValue('bits', e.target.value)} options={[{ value: '2048', label: '2048 bit' }, { value: '3072', label: t('3072 bit (disarankan)', '3072 bit (recommended)') }, { value: '4096', label: '4096 bit' }]} />
          </FormField>
        )}
        <FormField label={t('Frasa sandi', 'Passphrase')} error={form.errors.passphrase} optional hint={t('Mengunci kunci privat; minimal 5 karakter.', 'Locks the private key; at least 5 characters.')}>
          <Input type="password" autoComplete="new-password" {...form.bind('passphrase')} />
        </FormField>
        <Switch {...form.bindCheck('authorize')} label={t('Izinkan kunci ini untuk masuk', 'Allow this key to log in')} description={t('Menambahkannya ke authorized_keys sekarang.', 'Adds it to authorized_keys now.')} />
      </div>
    </FormDialog>
  );
}

function ImportDialog({ open, onOpenChange, base, onCreated }: { open: boolean; onOpenChange: (v: boolean) => void; base: string; onCreated: () => void }) {
  const form = useForm({ name: '', public_key: '', authorize: true }, {
    validate: (v) => ({
      name: (!v.name && { id: 'Wajib diisi', en: 'Required' }) || (!/^[A-Za-z0-9._-]{1,40}$/.test(v.name) && { id: 'Hanya huruf, angka, titik, garis bawah dan strip (maks. 40)', en: 'Letters, digits, dot, underscore and dash only (max 40)' }) || undefined,
      public_key: (!v.public_key.trim() && { id: 'Wajib diisi', en: 'Required' })
        || (!/^(ssh-(ed25519|rsa|dss)|ecdsa-sha2-\S+|sk-\S+)\s+[A-Za-z0-9+/=]{20,}/.test(v.public_key.trim()) && { id: 'Tempel satu baris kunci publik yang diawali ssh-ed25519, ssh-rsa atau ecdsa-…, diikuti isi kuncinya.', en: 'Paste one public key line that starts with ssh-ed25519, ssh-rsa or ecdsa-…, followed by the key data.' })
        || undefined,
    }),
  });
  const imp = useApiMutation<Record<string, unknown>, SshKey>({ url: `${base}/keys/import`, errorToast: false, success: { id: 'Berhasil mengimpor kunci SSH', en: 'SSH key imported successfully' } });
  return (
    <FormDialog open={open} onOpenChange={(v) => { onOpenChange(v); if (!v) form.reset(); }} icon={Upload} size="lg"
      title={t('Impor kunci publik', 'Import a public key')} description={t('Tempel isi file .pub Anda (satu baris, mis. ssh-ed25519 AAAA…).', 'Paste the contents of your .pub file (one line, e.g. ssh-ed25519 AAAA…).')}
      submitLabel={t('Impor', 'Import')} submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => { await imp.mutateAsync({ name: v.name, public_key: v.public_key.trim(), authorize: v.authorize }); onOpenChange(false); form.reset(); onCreated(); })}>
      <div className="grid gap-4">
        <FormField label={t('Nama kunci', 'Key name')} error={form.errors.name} required><Input autoFocus maxLength={40} {...form.bind('name')} /></FormField>
        <FormField label={t('Kunci publik', 'Public key')} error={form.errors.public_key} required hint={t('Kunci dengan opsi (command=…) dan RSA di bawah 2048 bit ditolak.', 'Keys with options (command=…) and RSA under 2048 bits are rejected.')}>
          <Textarea mono rows={4} placeholder="ssh-ed25519 AAAAC3Nza… user@laptop" {...form.bind('public_key')} />
        </FormField>
        <Switch {...form.bindCheck('authorize')} label={t('Izinkan kunci ini untuk masuk', 'Allow this key to log in')} />
      </div>
    </FormDialog>
  );
}
