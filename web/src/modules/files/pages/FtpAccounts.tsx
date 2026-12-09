import { Download, KeyRound, Pencil, Plug, Plus, Server, Trash2, Unplug, UserRound, Users } from 'lucide-react';
import { useState } from 'react';
import {
  Alert, Badge, Button, Card, CardContent, CardHeader, confirm, CopyButton, DataTable, ErrorState, FormDialog, FormField, Input,
  KeyValueList, PageHeader, PasswordInput, Progress, Select, Skeleton, StatusBadge, Tabs, TabsContent, TabsList, TabsTrigger, UsageMeter,
  type Column,
} from '@/components/ui';
import { formatBytes, formatDate, formatDuration, formatMB } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useAccount, useAccountId } from '@/lib/modules';
import { ApiError } from '@/lib/api';
import { useApi, useApiMutation, useListQuery } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { accountBase, startDownload, type Ftp, type FtpSession } from '../api';
import { FolderInput } from '../components/FolderInput';

interface FtpList { items: Ftp[]; total: number; main?: { login: string; directory: string; quota_mb: number; status: string } }
interface Connection {
  host: string; host_alt?: string; ip: string; port: number; protocol: string; protocol_label: string; tls: boolean;
  passive_ports: string; main_login: string; home: string; max_per_ip: number;
}

export default function FtpAccounts() {
  const accountId = useAccountId();
  const { account } = useAccount();
  const base = `${accountBase(accountId)}/ftp`;
  const list = useListQuery<Ftp>(`${base}/accounts`, { perPage: 20 });
  const [create, setCreate] = useState(false);
  const [edit, setEdit] = useState<Ftp | null>(null);
  const limit = account?.limits?.max_ftp_accounts;
  const atLimit = !!limit && (list.data?.total ?? 0) >= limit;
  const main = (list.data as FtpList | undefined)?.main;

  const del = useApiMutation<Ftp>({
    method: 'DELETE',
    url: (f) => `${base}/accounts/${f.id}`,
    invalidate: [{ url: `${base}/accounts`, exact: true }, accountBase(accountId)],
    success: { id: 'Berhasil menghapus akun FTP', en: 'FTP account deleted' },
  });

  const columns: Column<Ftp>[] = [
    {
      key: 'login', header: t('Login FTP', 'FTP login'), sortable: true, primary: true,
      render: (f) => (
        <span className="inline-flex items-center gap-2">
          <UserRound className="size-4 text-fg-muted" aria-hidden />
          <span className="font-medium break-all">{f.login}</span>
          <CopyButton value={f.login} />
        </span>
      ),
    },
    { key: 'directory', header: t('Folder', 'Folder'), sortable: true, mono: true, render: (f) => `~/${f.directory}` },
    { key: 'quota_mb', header: t('Kuota', 'Quota'), sortable: true, align: 'right', render: (f) => formatMB(f.quota_mb, { zeroIsUnlimited: true }) },
    { key: 'status', header: t('Status', 'Status'), hideOnMobile: true, render: (f) => <StatusBadge status={f.status} /> },
    { key: 'created_at', header: t('Dibuat', 'Created'), sortable: true, hideBelowLg: true, render: (f) => formatDate(f.created_at) },
  ];

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <PageHeader
        icon={Server}
        title={t('Akun FTP', 'FTP Accounts')}
        description={t('Beri akses unggah file lewat FileZilla atau aplikasi FTP lain, terbatas ke folder tertentu.', 'Give upload access through FileZilla or any FTP app, limited to a specific folder.')}
        actions={<Button icon={Plus} disabled={atLimit} onClick={() => setCreate(true)}>{t('Buat akun FTP', 'Create FTP account')}</Button>}
      />
      {account?.limits && <UsageMeter compact label={t('Akun FTP', 'FTP accounts')} value={account.usage?.ftp_accounts ?? list.data?.total ?? 0} limit={account.limits.max_ftp_accounts ?? 0} unit="count" />}
      {atLimit && <Alert tone="warning">{t('Anda sudah mencapai batas akun FTP di paket ini. Hapus akun yang tidak dipakai atau upgrade paket.', 'You reached the FTP account limit of your package. Delete unused accounts or upgrade your plan.')}</Alert>}

      <Tabs defaultValue="accounts">
        <TabsList>
          <TabsTrigger value="accounts" icon={Users} count={list.data?.total}>{t('Akun', 'Accounts')}</TabsTrigger>
          <TabsTrigger value="connect" icon={Plug}>{t('Cara terhubung', 'Connect')}</TabsTrigger>
          <TabsTrigger value="sessions" icon={Unplug}>{t('Sesi aktif', 'Active sessions')}</TabsTrigger>
        </TabsList>

        <TabsContent value="accounts" className="grid gap-4">
          {main && (
            <Card>
              <CardContent className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold break-all">{main.login}</span>
                    <CopyButton value={main.login} />
                    <Badge tone="primary" size="sm">{t('Akun utama', 'Main account')}</Badge>
                  </div>
                  <p className="mt-1 text-sm text-fg-muted">{t('Memakai kata sandi hosting Anda dan membuka seluruh folder rumah. Untuk orang lain, buat akun FTP terpisah.', 'Uses your hosting password and opens your whole home folder. For other people, create a separate FTP account.')}</p>
                </div>
                <Button variant="outline" size="sm" icon={Download} onClick={() => startDownload(`${base}/main/filezilla`)}>{t('Unduh konfigurasi FileZilla', 'Download FileZilla config')}</Button>
              </CardContent>
            </Card>
          )}
          <DataTable
            list={list}
            columns={columns}
            searchable
            searchPlaceholder={t('Cari login atau folder…', 'Search login or folder…')}
            rowActions={(f) => [
              { label: t('Ubah', 'Edit'), icon: Pencil, onSelect: () => setEdit(f) },
              { label: t('Ganti kata sandi', 'Change password'), icon: KeyRound, onSelect: () => setEdit(f) },
              { label: t('Unduh konfigurasi FileZilla', 'Download FileZilla config'), icon: Download, onSelect: () => startDownload(`${base}/accounts/${f.id}/filezilla`) },
              {
                label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true,
                onSelect: () => void confirm({
                  title: t(`Hapus akun FTP ${f.login}?`, `Delete FTP account ${f.login}?`),
                  description: t('Akun ini tidak bisa lagi login lewat FTP. File di foldernya tetap aman dan tidak ikut terhapus.', 'This account can no longer log in over FTP. The files in its folder stay safe and are not deleted.'),
                  danger: true, confirmLabel: t('Hapus akun', 'Delete account'),
                  onConfirm: () => del.mutateAsync(f),
                }),
              },
            ]}
            empty={{
              icon: Server,
              title: t('Belum ada akun FTP tambahan', 'No extra FTP accounts yet'),
              description: t('Buat akun FTP untuk developer atau desainer Anda agar mereka hanya bisa mengakses folder yang diperlukan.', 'Create FTP accounts for your developer or designer so they can only reach the folder they need.'),
              action: <Button icon={Plus} disabled={atLimit} onClick={() => setCreate(true)}>{t('Buat akun FTP', 'Create FTP account')}</Button>,
            }}
          />
        </TabsContent>

        <TabsContent value="connect"><ConnectionInfo base={base} /></TabsContent>
        <TabsContent value="sessions"><Sessions base={base} /></TabsContent>
      </Tabs>

      <CreateDialog open={create} onOpenChange={setCreate} base={base} accountId={accountId} />
      <EditDialog ftp={edit} onClose={() => setEdit(null)} base={base} />
    </div>
  );
}

function CreateDialog({ open, onOpenChange, base, accountId }: { open: boolean; onOpenChange: (v: boolean) => void; base: string; accountId: number }) {
  const { account } = useAccount();
  const domains = useApi<{ items: { id: number; name: string; type: string }[] }>(`${accountBase(accountId)}/domains`, { params: { perPage: 100 }, enabled: open });
  const options = (domains.data?.items ?? []).filter((d) => d.type !== 'alias').map((d) => ({ value: d.name, label: d.name }));
  const form = useForm({ name: '', domain: '', password: '', directory: 'public_html', quota_mb: 0 }, {
    validate: (v) => ({
      name: !v.name.trim() && t('Isi nama pengguna, misalnya "desainer".', 'Enter a username, for example "designer".'),
      password: !v.password && t('Isi kata sandi atau klik tombol buat otomatis.', 'Enter a password or use the generate button.'),
    }),
  });
  const domain = form.values.domain || account?.primary_domain || options[0]?.value || '';
  const create = useApiMutation({ url: `${base}/accounts`, invalidate: [base, accountBase(accountId)], errorToast: false, success: { id: 'Berhasil membuat akun FTP', en: 'FTP account created' } });
  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { onOpenChange(v); if (!v) form.reset(); }}
      icon={Server}
      title={t('Buat akun FTP', 'Create FTP account')}
      description={t('Akun ini hanya bisa mengakses folder yang Anda pilih.', 'This account can only reach the folder you choose.')}
      submitLabel={t('Buat akun', 'Create account')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        try {
          await create.mutateAsync({ ...v, name: v.name.trim(), domain });
        } catch (e) {
          // Errors without a field: duplicate login → name, bad folder → directory.
          if (e instanceof ApiError && !Object.keys(e.fields).length) {
            if (e.status === 409) return form.setError('name', e.message);
            if (e.status === 400 || e.status === 404) return form.setError('directory', e.message);
          }
          throw e;
        }
        onOpenChange(false);
        form.reset();
      })}
    >
      <div className="grid gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label={t('Nama pengguna', 'Username')} error={form.errors.name} required>
            <Input autoFocus autoComplete="off" suffix="@" {...form.bind('name')} />
          </FormField>
          <FormField label={t('Domain', 'Domain')} error={form.errors.domain}>
            <Select options={options} value={domain} onChange={(e) => form.setValue('domain', e.target.value)} />
          </FormField>
        </div>
        <p className="-mt-2 text-sm text-fg-muted">{t('Login FTP:', 'FTP login:')} <span className="font-mono text-fg">{(form.values.name || 'nama').toLowerCase()}@{domain}</span></p>
        <FormField label={t('Kata sandi', 'Password')} error={form.errors.password} required>
          <PasswordInput generate showStrength autoComplete="new-password" value={form.values.password} onValueChange={(v) => form.setValue('password', v)} />
        </FormField>
        <FormField label={t('Folder yang boleh diakses', 'Folder they can access')} hint={t('Akun ini tidak bisa keluar dari folder ini. Folder dibuat jika belum ada.', 'This account cannot leave this folder. It is created if missing.')} error={form.errors.directory}>
          <FolderInput value={form.values.directory} onValueChange={(v) => form.setValue('directory', v)} />
        </FormField>
        <FormField label={t('Kuota', 'Quota')} hint={t('0 = tak terbatas', '0 = unlimited')} error={form.errors.quota_mb}>
          <Input type="number" min={0} suffix="MB" {...form.bind('quota_mb')} />
        </FormField>
      </div>
    </FormDialog>
  );
}

function EditDialog({ ftp, onClose, base }: { ftp: Ftp | null; onClose: () => void; base: string }) {
  const accountId = useAccountId();
  const form = useForm({ password: '', directory: ftp?.directory ?? '', quota_mb: ftp?.quota_mb ?? 0 });
  const [key, setKey] = useState<number | null>(null);
  if (ftp && key !== ftp.id) { setKey(ftp.id); form.reset({ password: '', directory: ftp.directory, quota_mb: ftp.quota_mb }); }
  if (!ftp && key !== null) setKey(null);
  const save = useApiMutation<{ id: number; body: Record<string, unknown> }>({
    method: 'PATCH', url: (v) => `${base}/accounts/${v.id}`, body: (v) => v.body, invalidate: [base, accountBase(accountId)], errorToast: false,
    success: { id: 'Berhasil menyimpan akun FTP', en: 'FTP account saved' },
  });
  return (
    <FormDialog
      open={!!ftp}
      onOpenChange={(v) => { if (!v) onClose(); }}
      icon={Pencil}
      title={t(`Ubah ${ftp?.login ?? ''}`, `Edit ${ftp?.login ?? ''}`)}
      submitLabel={t('Simpan', 'Save')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        if (!ftp) return;
        const body: Record<string, unknown> = { directory: v.directory, quota_mb: v.quota_mb };
        if (v.password) body.password = v.password;
        try {
          await save.mutateAsync({ id: ftp.id, body });
        } catch (e) {
          if (e instanceof ApiError && !Object.keys(e.fields).length && (e.status === 400 || e.status === 404)) return form.setError('directory', e.message);
          throw e;
        }
        onClose();
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Kata sandi baru', 'New password')} hint={t('Kosongkan jika tidak ingin mengubahnya.', 'Leave empty to keep the current one.')} error={form.errors.password}>
          <PasswordInput generate showStrength autoComplete="new-password" value={form.values.password} onValueChange={(v) => form.setValue('password', v)} />
        </FormField>
        <FormField label={t('Folder yang boleh diakses', 'Folder they can access')} error={form.errors.directory}>
          <FolderInput value={form.values.directory} onValueChange={(v) => form.setValue('directory', v)} />
        </FormField>
        <FormField label={t('Kuota', 'Quota')} hint={t('0 = tak terbatas', '0 = unlimited')} error={form.errors.quota_mb}>
          <Input type="number" min={0} suffix="MB" {...form.bind('quota_mb')} />
        </FormField>
      </div>
    </FormDialog>
  );
}

function ConnectionInfo({ base }: { base: string }) {
  const q = useApi<Connection>(`${base}/connection`);
  if (q.isLoading) return <Skeleton className="h-64 w-full" />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const c = q.data;
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <Card>
        <CardHeader title={t('Data koneksi', 'Connection details')} description={t('Masukkan data ini ke FileZilla, WinSCP, atau aplikasi FTP Anda.', 'Enter these in FileZilla, WinSCP or your FTP app.')} icon={Plug} />
        <CardContent>
          <KeyValueList
            columns={2}
            items={[
              { label: t('Host', 'Host'), value: c.host, copy: c.host, mono: true },
              { label: t('Alamat IP', 'IP address'), value: c.ip, copy: c.ip, mono: true },
              { label: t('Port', 'Port'), value: String(c.port), copy: String(c.port), mono: true },
              { label: t('Protokol', 'Protocol'), value: c.protocol_label },
              { label: t('Akun utama', 'Main account'), value: c.main_login, copy: c.main_login, mono: true },
              { label: t('Folder utama', 'Home folder'), value: c.home, mono: true },
              { label: t('Port pasif', 'Passive ports'), value: c.passive_ports, mono: true, hint: t('Buka rentang ini jika Anda memakai firewall sendiri.', 'Open this range if you run your own firewall.') },
              { label: t('Maks. koneksi per IP', 'Max connections per IP'), value: String(c.max_per_ip) },
              { label: t('Host alternatif', 'Alternative host'), value: c.host_alt, copy: c.host_alt, mono: true, hidden: !c.host_alt },
            ]}
          />
        </CardContent>
      </Card>
      <div className="grid content-start gap-4">
        {c.tls ? (
          <Alert tone="success" title={t('Koneksi terenkripsi', 'Encrypted connection')}>{t('Pilih "FTP eksplisit melalui TLS" (FTPES) di aplikasi Anda agar kata sandi tidak terkirim polos.', 'Choose "explicit FTP over TLS" (FTPES) in your app so passwords are not sent in plain text.')}</Alert>
        ) : (
          <Alert tone="warning" title={t('Koneksi tidak terenkripsi', 'Connection is not encrypted')}>{t('Server ini belum mengaktifkan TLS untuk FTP. Gunakan SFTP/SSH bila tersedia.', 'This server has not enabled TLS for FTP. Use SFTP/SSH if available.')}</Alert>
        )}
        <Alert tone="info" title={t('Lebih mudah dengan FileZilla', 'Easier with FileZilla')}>{t('Unduh konfigurasi FileZilla dari menu "⋯" di tiap akun, lalu impor lewat Site Manager. Kata sandi tidak ikut diunduh.', 'Download the FileZilla config from the "⋯" menu of each account and import it in Site Manager. The password is not included.')}</Alert>
      </div>
    </div>
  );
}

function Sessions({ base }: { base: string }) {
  const q = useApi<{ items: FtpSession[]; total: number }>(`${base}/sessions`, { refetchInterval: 5000, staleTime: 0 });
  const kill = useApiMutation<FtpSession>({
    method: 'DELETE', url: (s) => `${base}/sessions/${s.pid}`, invalidate: [`${base}/sessions`],
    success: { id: 'Berhasil memutus sesi FTP', en: 'FTP session disconnected' },
  });
  const columns: Column<FtpSession>[] = [
    { key: 'login', header: t('Pengguna', 'User'), primary: true, render: (s) => <span className="font-medium break-all">{s.login}</span> },
    { key: 'peer', header: t('Dari', 'From'), mono: true, render: (s) => s.peer },
    {
      key: 'state', header: t('Aktivitas', 'Activity'),
      render: (s) => (
        <div className="grid gap-1">
          <span className="flex items-center gap-2"><Badge tone={s.file ? 'info' : 'neutral'} dot size="sm">{s.state}</Badge>{s.file && <span className="truncate font-mono text-xs" title={s.file}>{s.file}</span>}</span>
          {s.file && s.total_bytes > 0 && (
            <span className="flex items-center gap-2"><Progress value={s.percent} size="sm" className="w-32" /><span className="text-xs text-fg-muted tabular-nums">{formatBytes(s.current_bytes)} / {formatBytes(s.total_bytes)}</span></span>
          )}
        </div>
      ),
    },
    { key: 'elapsed', header: t('Durasi', 'Duration'), hideOnMobile: true, render: (s) => formatDuration(s.elapsed_seconds) },
    {
      key: 'kill', header: '', label: t('Putuskan', 'Disconnect'),
      render: (s) => (
        <Button size="xs" variant="danger-outline" icon={Unplug} onClick={() => void confirm({
          title: t(`Putuskan sesi ${s.login}?`, `Disconnect ${s.login}?`),
          description: t('Unggahan yang sedang berjalan akan terhenti. Pengguna bisa langsung terhubung lagi.', 'Any running transfer stops. The user can reconnect right away.'),
          danger: true, confirmLabel: t('Putuskan', 'Disconnect'), onConfirm: () => kill.mutateAsync(s),
        })}>{t('Putuskan', 'Disconnect')}</Button>
      ),
    },
  ];
  if (q.error && !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <DataTable
      rows={q.data?.items ?? []}
      loading={q.isLoading}
      columns={columns}
      rowKey={(s) => s.pid}
      pageSize={0}
      empty={{ icon: Unplug, title: t('Tidak ada yang sedang terhubung', 'Nobody is connected'), description: t('Daftar ini diperbarui otomatis tiap beberapa detik.', 'This list refreshes automatically every few seconds.') }}
    />
  );
}
