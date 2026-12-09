import { Server, Unplug, Users } from 'lucide-react';
import { Alert, Badge, Button, confirm, DataTable, ErrorState, FormField, Input, PageHeader, Progress, Section, SectionStack, SaveBar, Select, StatCard, StatusBadge, Switch, Tabs, TabsContent, TabsList, TabsTrigger, PageLoader, type Column } from '@/components/ui';
import { isSuperAdmin, useMe } from '@/lib/auth';
import { formatBytes, formatDate, formatDuration, formatMB } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { useApi, useApiMutation, useListQuery } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { type Ftp, type FtpSession } from '../api';

type AdminFtpRow = Ftp & { account_id: number; account_username: string };
type AdminSession = FtpSession & { account_id: number };
interface FtpSettings { tls: 'disabled' | 'optional' | 'required'; passive_min: number; passive_max: number; max_clients: number; max_per_ip: number; max_idle_minutes: number; force_passive_ip: string }
interface SettingsRes { settings: FtpSettings; status: { active: boolean; tls_certificate_present: boolean; total_accounts: number } }

export default function AdminFtp() {
  const me = useMe();
  const sa = isSuperAdmin(me);
  return (
    <div className="grid gap-6">
      <PageHeader title="FTP" description={t('Akun FTP pelanggan, sesi yang sedang terhubung, dan pengaturan server FTP.', 'Customer FTP accounts, live connections and FTP server settings.')} icon={Server} />
      <Tabs defaultValue="accounts">
        <TabsList>
          <TabsTrigger value="accounts" icon={Users}>{t('Akun FTP', 'FTP accounts')}</TabsTrigger>
          <TabsTrigger value="sessions" icon={Unplug}>{t('Sesi aktif', 'Active sessions')}</TabsTrigger>
          {sa && <TabsTrigger value="settings" icon={Server}>{t('Pengaturan', 'Settings')}</TabsTrigger>}
        </TabsList>
        <TabsContent value="accounts"><Accounts /></TabsContent>
        <TabsContent value="sessions"><Sessions /></TabsContent>
        {sa && <TabsContent value="settings"><Settings /></TabsContent>}
      </Tabs>
    </div>
  );
}

function Accounts() {
  const list = useListQuery<AdminFtpRow>('/api/admin/ftp/accounts', { perPage: 20 });
  const columns: Column<AdminFtpRow>[] = [
    { key: 'login', header: t('Login FTP', 'FTP login'), primary: true, render: (f) => <span className="font-medium break-all">{f.login}</span> },
    { key: 'account', header: t('Akun hosting', 'Hosting account'), render: (f) => <span className="font-mono text-sm">{f.account_username}</span> },
    { key: 'directory', header: t('Folder', 'Folder'), hideBelowLg: true, mono: true, render: (f) => `~/${f.directory}` },
    { key: 'quota', header: t('Kuota', 'Quota'), align: 'right', render: (f) => (f.quota_mb ? formatMB(f.quota_mb) : t('Tanpa batas', 'Unlimited')) },
    { key: 'status', header: t('Status', 'Status'), render: (f) => <StatusBadge status={f.status} /> },
    { key: 'created', header: t('Dibuat', 'Created'), hideOnMobile: true, render: (f) => formatDate(f.created_at) },
  ];
  if (list.error && !list.data) return <ErrorState error={list.error} onRetry={() => void list.refetch()} />;
  return (
    <DataTable
      list={list}
      columns={columns}
      searchable
      searchPlaceholder={t('Cari login FTP…', 'Search FTP logins…')}
      rowHref={(f) => adminPath(`accounts/${f.account_id}`)}
      empty={{ icon: Users, title: t('Belum ada akun FTP', 'No FTP accounts yet'), description: t('Akun FTP dibuat oleh pelanggan dari panel hosting mereka.', 'Customers create FTP accounts from their hosting panel.') }}
    />
  );
}

function Sessions() {
  const q = useApi<{ items: AdminSession[]; total: number }>('/api/admin/ftp/sessions', { refetchInterval: 5000, staleTime: 0 });
  const kill = useApiMutation<AdminSession>({
    method: 'DELETE', url: (s) => `/api/admin/ftp/sessions/${s.pid}`, invalidate: ['/api/admin/ftp/sessions'],
    success: { id: 'Berhasil memutus sesi FTP', en: 'FTP session disconnected' },
  });
  const columns: Column<AdminSession>[] = [
    { key: 'login', header: t('Pengguna', 'User'), primary: true, render: (s) => <span className="font-medium break-all">{s.login}</span> },
    { key: 'peer', header: t('Dari', 'From'), mono: true, render: (s) => s.peer },
    {
      key: 'state', header: t('Aktivitas', 'Activity'),
      render: (s) => (
        <div className="grid gap-1">
          <span className="flex items-center gap-2"><Badge tone={s.file ? 'info' : 'neutral'} dot size="sm">{s.state}</Badge>{s.file && <span className="truncate font-mono text-xs" title={s.file}>{s.file}</span>}</span>
          {s.file && s.total_bytes > 0 && <span className="flex items-center gap-2"><Progress value={s.percent} size="sm" className="w-32" /><span className="text-xs text-fg-muted tabular-nums">{formatBytes(s.current_bytes)} / {formatBytes(s.total_bytes)}</span></span>}
        </div>
      ),
    },
    { key: 'elapsed', header: t('Durasi', 'Duration'), hideOnMobile: true, render: (s) => formatDuration(s.elapsed_seconds) },
    {
      key: 'kill', header: '', label: t('Putuskan', 'Disconnect'),
      render: (s) => (
        <Button size="xs" variant="danger-outline" icon={Unplug} onClick={() => void confirm({
          title: t(`Putuskan sesi ${s.login}?`, `Disconnect ${s.login}?`),
          description: t('Transfer yang sedang berjalan akan terhenti. Pengguna bisa langsung terhubung lagi.', 'Any running transfer stops. The user can reconnect right away.'),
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
      rowKey={(s) => `${s.account_id}-${s.pid}`}
      pageSize={0}
      empty={{ icon: Unplug, title: t('Tidak ada yang sedang terhubung', 'Nobody is connected'), description: t('Daftar ini diperbarui otomatis tiap beberapa detik.', 'This list refreshes automatically every few seconds.') }}
    />
  );
}

function Settings() {
  const q = useApi<SettingsRes>('/api/admin/ftp/settings');
  if (q.error && !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return q.data ? <SettingsForm data={q.data} /> : <PageLoader />;
}

function SettingsForm({ data }: { data: SettingsRes }) {
  const form = useForm(data.settings);
  const save = useApiMutation<FtpSettings, { settings: FtpSettings }>({
    method: 'PUT', url: '/api/admin/ftp/settings', invalidate: ['/api/admin/ftp/settings'], errorToast: false,
    success: { id: 'Berhasil menyimpan pengaturan FTP', en: 'FTP settings saved' },
  });
  const n = (k: keyof FtpSettings) => ({ ...form.bind(k), type: 'number' as const, min: 0 });
  return (
    <div className="grid gap-6 pb-24">
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label={t('Layanan FTP', 'FTP service')} value={data.status.active ? t('Berjalan', 'Running') : t('Berhenti', 'Stopped')} tone={data.status.active ? 'success' : 'danger'} />
        <StatCard label={t('Sertifikat TLS', 'TLS certificate')} value={data.status.tls_certificate_present ? t('Tersedia', 'Present') : t('Belum ada', 'Missing')} tone={data.status.tls_certificate_present ? 'success' : 'warning'} />
        <StatCard label={t('Total akun FTP', 'Total FTP accounts')} value={data.status.total_accounts} />
      </div>
      {!data.status.tls_certificate_present && <Alert tone="warning">{t('Sertifikat TLS FTP belum ada, jadi enkripsi tidak bisa diaktifkan sampai sertifikat dipasang di server.', 'The FTP TLS certificate is missing, so encryption cannot be enabled until it is installed on the server.')}</Alert>}
      <SectionStack>
        <Section title={t('Enkripsi', 'Encryption')} description={t('FTP biasa mengirim kata sandi tanpa dienkripsi. Sebaiknya wajibkan TLS (FTPES).', 'Plain FTP sends passwords unencrypted. Requiring TLS (FTPES) is recommended.')}>
          <FormField label="TLS" error={form.errors.tls}>
            <Select value={form.values.tls} onChange={(e) => form.setValue('tls', e.target.value as FtpSettings['tls'])} options={[
              { value: 'required', label: t('Wajib (disarankan)', 'Required (recommended)') },
              { value: 'optional', label: t('Opsional', 'Optional') },
              { value: 'disabled', label: t('Nonaktif', 'Disabled') },
            ]} />
          </FormField>
        </Section>
        <Section title={t('Port pasif', 'Passive ports')} description={t('Rentang port untuk transfer data. Buka rentang yang sama di firewall.', 'Port range for data transfers. Open the same range in the firewall.')}>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label={t('Port awal', 'First port')} error={form.errors.passive_min}><Input {...n('passive_min')} /></FormField>
            <FormField label={t('Port akhir', 'Last port')} error={form.errors.passive_max}><Input {...n('passive_max')} /></FormField>
          </div>
          <div className="mt-4">
            <FormField label={t('IP publik pasif', 'Passive public IP')} optional hint={t('Isi hanya jika server berada di belakang NAT.', 'Only fill in when the server is behind NAT.')} error={form.errors.force_passive_ip}>
              <Input mono {...form.bind('force_passive_ip')} placeholder="203.0.113.10" />
            </FormField>
          </div>
        </Section>
        <Section title={t('Batas koneksi', 'Connection limits')}>
          <div className="grid gap-4 sm:grid-cols-3">
            <FormField label={t('Maks. koneksi total', 'Max total connections')} error={form.errors.max_clients}><Input {...n('max_clients')} /></FormField>
            <FormField label={t('Maks. per alamat IP', 'Max per IP address')} error={form.errors.max_per_ip}><Input {...n('max_per_ip')} /></FormField>
            <FormField label={t('Putus bila diam (menit)', 'Disconnect when idle (min)')} error={form.errors.max_idle_minutes}><Input {...n('max_idle_minutes')} /></FormField>
          </div>
          <div className="mt-4"><Switch checked disabled label={t('FTP anonim selalu dimatikan', 'Anonymous FTP is always off')} /></div>
        </Section>
      </SectionStack>
      <SaveBar dirty={form.dirty} saving={form.submitting} onReset={() => form.reset()}
        message={t('Menyimpan akan memulai ulang layanan FTP; sesi yang berjalan terputus sebentar.', 'Saving restarts the FTP service; running sessions drop briefly.')}
        onSave={form.handleSubmit(async (v) => { const res = await save.mutateAsync({ ...v, force_passive_ip: v.force_passive_ip.trim() }); form.reset(res.settings); })} />
    </div>
  );
}
