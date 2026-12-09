import {
  Activity, AlertTriangle, ExternalLink, FileText, Gauge, Globe, KeyRound, LogIn, PackageOpen, PauseCircle, PlayCircle, Save, SlidersHorizontal,
  Terminal, Trash2, Wrench, Pencil, LayoutDashboard, ShieldCheck,
} from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  ActionMenu, Alert, Badge, Button, Card, CardContent, CardHeader, CodeBlock, DataTable, Dialog, ErrorState, KeyValueList, PageHeader, PageLoader,
  StatusBadge, Switch, Tabs, TabsContent, TabsList, TabsTrigger, Textarea, UsageMeter, type Column,
} from '@/components/ui';
import { api } from '@/lib/api';
import { isSuperAdmin, useMe } from '@/lib/auth';
import { formatDate, formatDateTime, formatRelative } from '@/lib/format';
import { t, tm } from '@/lib/i18n';
import { adminPath, hostingPath } from '@/lib/modules';
import { invalidate, useApi, useListQuery } from '@/lib/query';
import { METER_KEYS, personName, showWarnings, useAccountsMeta, useFeaturesMeta, usageKeyOf, type AdminAccount, type DomainRow } from '../api';
import { AccountEditDialog } from '../components/AccountEditDialog';
import { useAccountActions } from '../components/AccountActions';
import { LimitsEditor } from '../components/LimitsEditor';

interface ActivityRow { id: number; username: string | null; impersonator_id: number | null; action: string; target: string | null; details: unknown; ip: string | null; created_at: string }
interface CommandRow { id: number; command: string; args: unknown; exit_code: number | null; output: string | null; simulated: boolean; duration_ms: number | null; created_at: string }

export default function AccountDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const me = useMe();
  const superAdmin = isSuperAdmin(me);
  const url = `/api/admin/accounts/${id}`;
  const q = useApi<AdminAccount>(url, { retry: false }); // 404/403 (not yours, deleted) must show the error at once
  const meta = useAccountsMeta().data;
  const [editing, setEditing] = useState(false);
  const actions = useAccountActions({ meta, onTerminated: () => navigate(adminPath('accounts')), onChanged: () => void invalidate(url) });
  const can = meta?.can;

  if (q.isLoading) return <PageLoader />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const a = q.data;
  const target = { ...a, overrides: a.overrides };

  const shellToggle = async (enabled: boolean) => {
    const { toast } = await import('sonner');
    try {
      await api(`${url}/shell`, { method: 'POST', body: { enabled } });
      toast.success(enabled ? t('Berhasil mengaktifkan akses shell', 'Shell access enabled') : t('Berhasil menonaktifkan akses shell', 'Shell access disabled'));
      await invalidate(url, '/api/admin/accounts', '/api/accounts');
    } catch (e) {
      const { errorMessage } = await import('@/lib/api');
      toast.error(errorMessage(e));
    }
  };
  const rebuild = async () => {
    const { toast } = await import('sonner');
    try {
      const res = await api(`${url}/rebuild`, { method: 'POST' });
      showWarnings(res);
      toast.success(t('Berhasil membangun ulang konfigurasi akun', 'Account configuration rebuilt'));
      await invalidate(url, '/api/admin/accounts');
    } catch (e) {
      const { errorMessage } = await import('@/lib/api');
      toast.error(errorMessage(e));
    }
  };

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Globe}
        title={a.primary_domain}
        description={`${a.username} · ${personName(a.owner)}`}
        badge={<StatusBadge status={a.status} />}
        back={{ to: adminPath('accounts'), label: t('Semua akun', 'All accounts') }}
        actions={
          <>
            <Button variant="outline" icon={ExternalLink} to={a.links?.hosting || hostingPath(a.id)}>{t('Buka panel hosting', 'Open hosting panel')}</Button>
            <ActionMenu
              label={t('Aksi akun', 'Account actions')}
              trigger={<Button icon={Wrench}>{t('Aksi', 'Actions')}</Button>}
              items={[
                { label: t('Masuk sebagai pemilik', 'Log in as owner'), icon: LogIn, hidden: !a.links?.impersonate || !a.owner, onSelect: () => void actions.loginAs(target) },
                { label: t('Ubah akun', 'Edit account'), icon: Pencil, hidden: !can?.edit, onSelect: () => setEditing(true) },
                { label: t('Ganti paket', 'Change package'), icon: PackageOpen, hidden: !can?.package, onSelect: () => actions.changePackage([target]) },
                { label: t('Reset kata sandi', 'Reset password'), icon: KeyRound, hidden: !can?.password, onSelect: () => actions.resetPassword(target) },
                { label: a.shell_access ? t('Nonaktifkan shell', 'Disable shell') : t('Aktifkan shell', 'Enable shell'), icon: Terminal, hidden: !can?.edit, onSelect: () => void shellToggle(!a.shell_access) },
                { label: t('Bangun ulang konfigurasi', 'Rebuild configuration'), icon: Wrench, hidden: !can?.edit, onSelect: () => void rebuild() },
                a.status === 'suspended'
                  ? { label: t('Aktifkan kembali', 'Unsuspend'), icon: PlayCircle, separator: true, hidden: !can?.suspend, onSelect: () => actions.unsuspend([target]) }
                  : { label: t('Tangguhkan', 'Suspend'), icon: PauseCircle, separator: true, hidden: !can?.suspend || a.status === 'provisioning', onSelect: () => actions.suspend([target]) },
                { label: t('Hapus akun', 'Delete account'), icon: Trash2, danger: true, hidden: !can?.terminate, onSelect: () => void actions.terminate(target) },
              ]}
            />
          </>
        }
      />

      {a.status === 'suspended' && (
        <Alert tone="danger" icon={PauseCircle} title={t('Akun ini ditangguhkan', 'This account is suspended')}
          action={can?.suspend ? <Button size="sm" variant="outline" icon={PlayCircle} onClick={() => actions.unsuspend([target])}>{t('Aktifkan kembali', 'Unsuspend')}</Button> : undefined}>
          {a.suspend_reason || t('Tanpa alasan tercatat.', 'No reason recorded.')}
          {a.suspended_at && <span className="text-fg-muted"> · {formatDateTime(a.suspended_at)}</span>}
        </Alert>
      )}
      {a.status === 'error' && (
        <Alert tone="danger" icon={AlertTriangle} title={t('Konfigurasi akun bermasalah', 'Account configuration has a problem')}
          action={can?.edit ? <Button size="sm" variant="outline" icon={Wrench} onClick={() => void rebuild()}>{t('Bangun ulang', 'Rebuild')}</Button> : undefined}>
          {t('Salah satu langkah penyiapan gagal. Membangun ulang biasanya memperbaikinya.', 'One of the setup steps failed. Rebuilding usually fixes it.')}
        </Alert>
      )}

      <Tabs defaultValue="overview" className="min-w-0 w-full">
        <TabsList className="max-w-full overflow-x-auto">
          <TabsTrigger value="overview" icon={LayoutDashboard}>{t('Ringkasan', 'Overview')}</TabsTrigger>
          <TabsTrigger value="usage" icon={Gauge}>{t('Pemakaian', 'Usage')}</TabsTrigger>
          <TabsTrigger value="limits" icon={SlidersHorizontal}>{t('Batas & penyesuaian', 'Limits & overrides')}</TabsTrigger>
          <TabsTrigger value="domains" icon={Globe} count={a.domains?.length}>{t('Domain', 'Domains')}</TabsTrigger>
          <TabsTrigger value="notes" icon={FileText}>{t('Catatan', 'Notes')}</TabsTrigger>
          <TabsTrigger value="activity" icon={Activity}>{t('Aktivitas', 'Activity')}</TabsTrigger>
          {superAdmin && <TabsTrigger value="commands" icon={Terminal}>{t('Perintah sistem', 'System commands')}</TabsTrigger>}
        </TabsList>

        <TabsContent value="overview" className="grid gap-6 pt-6 lg:grid-cols-2">
          <Card>
            <CardHeader title={t('Informasi akun', 'Account information')} />
            <CardContent>
              <KeyValueList
                dense
                items={[
                  { label: 'Domain', value: a.primary_domain, copy: a.primary_domain },
                  { label: t('Nama pengguna', 'Username'), value: a.username, mono: true, copy: a.username },
                  { label: t('Pemilik', 'Owner'), value: a.owner ? <span className="grid text-right"><span>{personName(a.owner)}</span><span className="break-all text-xs text-fg-muted">{a.owner.email ?? a.owner.username}</span></span> : '-' },
                  { label: 'Reseller', value: a.reseller ? personName(a.reseller) : t('Tanpa reseller', 'No reseller') },
                  { label: t('Paket', 'Package'), value: a.package ? <Link className="text-primary-text hover:underline" to={adminPath(`packages/${a.package.id}`)}>{a.package.name}</Link> : '-' },
                  { label: t('Dibuat', 'Created'), value: formatDateTime(a.created_at) },
                  { label: t('Jatuh tempo', 'Next due'), value: a.next_due_date ? `${formatDate(a.next_due_date)}${a.billing_cycle ? ` · ${a.billing_cycle === 'yearly' ? t('tahunan', 'yearly') : t('bulanan', 'monthly')}` : ''}` : '-' },
                ]}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader title={t('Server', 'Server')} />
            <CardContent className="grid gap-4">
              <KeyValueList
                dense
                items={[
                  { label: t('Alamat IP', 'IP address'), value: a.ip_address ?? '-', mono: true, copy: a.ip_address ?? undefined },
                  { label: 'PHP', value: a.php_version ?? '-' },
                  { label: t('Folder rumah', 'Home directory'), value: a.home_dir, mono: true, copy: a.home_dir },
                  { label: 'UID / GID', value: `${a.uid} / ${a.gid}`, mono: true },
                  { label: 'Nameserver', value: [a.server?.ns1, a.server?.ns2].filter(Boolean).join(', ') || '-', mono: true },
                ]}
              />
              <Switch
                checked={a.shell_access}
                disabled={!can?.edit}
                onCheckedChange={(v) => void shellToggle(v)}
                label={t('Akses shell (SSH)', 'Shell access (SSH)')}
                description={t('Pelanggan bisa masuk lewat SSH bila juga diizinkan di pengaturan keamanan server.', 'The customer can log in via SSH when the server security settings allow it too.')}
              />
            </CardContent>
          </Card>
          <Card className="lg:col-span-2">
            <CardHeader title={t('Pemakaian ringkas', 'Usage at a glance')} actions={<Badge tone="neutral" size="sm">{a.usage_updated_at ? t(`Diperbarui ${formatRelative(a.usage_updated_at)}`, `Updated ${formatRelative(a.usage_updated_at)}`) : t('Belum pernah dihitung', 'Not measured yet')}</Badge>} />
            <CardContent className="grid gap-4 sm:grid-cols-3">
              <UsageMeter label="Disk" value={a.usage.disk_mb} limit={a.limits.disk_mb} unit="mb" />
              <UsageMeter label={t('Trafik bulan ini', 'Traffic this month')} value={a.usage.bandwidth_mb} limit={a.limits.bandwidth_mb} unit="mb" />
              <UsageMeter label="Inode" value={a.usage.inodes} limit={a.limits.inodes} />
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="usage" className="pt-6"><UsageTab account={a} /></TabsContent>
        <TabsContent value="limits" className="pt-6"><LimitsEditor account={a} canEdit={!!can?.limits} superAdmin={superAdmin} /></TabsContent>
        <TabsContent value="domains" className="pt-6"><DomainsTab accountId={a.id} fallback={a.domains} /></TabsContent>
        <TabsContent value="notes" className="pt-6"><NotesTab account={a} canEdit={!!can?.edit} /></TabsContent>
        <TabsContent value="activity" className="pt-6"><ActivityTab accountId={a.id} /></TabsContent>
        {superAdmin && <TabsContent value="commands" className="pt-6"><CommandsTab accountId={a.id} /></TabsContent>}
      </Tabs>

      {editing && <AccountEditDialog account={a} meta={meta} superAdmin={superAdmin} onClose={() => setEditing(false)} />}
      {actions.dialogs}
    </div>
  );
}

function UsageTab({ account: a }: { account: AdminAccount }) {
  const meta = useFeaturesMeta().data;
  const label = (k: string) => {
    const l = meta?.limits.find((x) => x.key === k);
    return l ? tm(l.label) : k;
  };
  return (
    <Card>
      <CardHeader
        title={t('Pemakaian dibanding batas', 'Usage versus limits')}
        description={a.usage_updated_at ? t(`Terakhir dihitung ${formatDateTime(a.usage_updated_at)}`, `Last measured ${formatDateTime(a.usage_updated_at)}`) : undefined}
      />
      <CardContent className="grid gap-5 sm:grid-cols-2">
        {METER_KEYS.map((k) => (
          <div key={k} className="grid gap-1">
            <UsageMeter label={<span>{label(k)} {a.limit_sources?.[k] === 'override' && <Badge tone="warning" size="sm">{t('Khusus', 'Custom')}</Badge>}</span>} value={a.usage[usageKeyOf(k)] ?? 0} limit={a.limits[k] ?? 0} unit={k === 'disk_mb' || k === 'bandwidth_mb' ? 'mb' : 'count'} />
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function DomainsTab({ accountId, fallback }: { accountId: number; fallback: DomainRow[] }) {
  const q = useApi<{ items: DomainRow[] }>(`/api/admin/accounts/${accountId}/domains`);
  const rows = q.data?.items ?? fallback ?? [];
  const columns: Column<DomainRow>[] = [
    { key: 'name', header: 'Domain', primary: true, sortable: true, render: (d) => <span className="font-medium">{d.name}</span> },
    { key: 'type', header: t('Jenis', 'Type'), render: (d) => <Badge tone={d.type === 'primary' ? 'primary' : 'neutral'} size="sm" outline>{{ primary: t('Utama', 'Primary'), addon: 'Addon', subdomain: 'Subdomain', alias: 'Alias' }[d.type] ?? d.type}</Badge> },
    { key: 'document_root', header: t('Folder dokumen', 'Document root'), mono: true, hideOnMobile: true },
    { key: 'php_version', header: 'PHP', render: (d) => d.php_version ?? t('Akun', 'Account') },
    { key: 'ssl', header: 'SSL', render: (d) => (d.ssl_enabled ? <Badge tone="success" icon={ShieldCheck} size="sm">HTTPS</Badge> : <Badge tone="neutral" size="sm">HTTP</Badge>) },
    { key: 'status', header: 'Status', render: (d) => <StatusBadge status={d.status} /> },
  ];
  return <DataTable<DomainRow> rows={rows} loading={q.isLoading && !fallback} columns={columns} searchable searchText={(d) => d.name} pageSize={25} empty={{ icon: Globe, title: t('Belum ada domain', 'No domains yet') }} />;
}

function NotesTab({ account, canEdit }: { account: AdminAccount; canEdit: boolean }) {
  const [text, setText] = useState(account.notes ?? '');
  const [saving, setSaving] = useState(false);
  const dirty = text !== (account.notes ?? '');
  const save = async () => {
    setSaving(true);
    const { toast } = await import('sonner');
    try {
      await api(`/api/admin/accounts/${account.id}`, { method: 'PATCH', body: { notes: text.trim() ? text : null } });
      toast.success(t('Berhasil menyimpan catatan', 'Notes saved'));
      await invalidate(`/api/admin/accounts/${account.id}`);
    } catch (e) {
      const { errorMessage } = await import('@/lib/api');
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Card>
      <CardHeader title={t('Catatan internal', 'Internal notes')} description={t('Hanya terlihat oleh staf, tidak pernah oleh pelanggan. Cocok untuk riwayat tiket atau kesepakatan khusus.', 'Visible to staff only, never to the customer. Handy for ticket history or special arrangements.')} />
      <CardContent className="grid gap-3">
        <Textarea rows={8} value={text} disabled={!canEdit} onChange={(e) => setText(e.target.value)} placeholder={t('Tulis catatan tentang akun ini…', 'Write notes about this account…')} aria-label={t('Catatan', 'Notes')} />
        {canEdit && (
          <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={!dirty} onClick={() => setText(account.notes ?? '')}>{t('Batalkan', 'Discard')}</Button>
            <Button icon={Save} disabled={!dirty} loading={saving} onClick={() => void save()}>{t('Simpan catatan', 'Save notes')}</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function detailText(d: unknown): string {
  if (d === null || d === undefined || d === '') return '';
  if (typeof d === 'string') return d;
  try {
    return JSON.stringify(d);
  } catch {
    return '';
  }
}

function ActivityTab({ accountId }: { accountId: number }) {
  const list = useListQuery<ActivityRow>(`/api/admin/accounts/${accountId}/activity`, { perPage: 15 });
  const columns: Column<ActivityRow>[] = [
    { key: 'created_at', header: t('Waktu', 'Time'), width: '150px', render: (r) => <span title={formatDateTime(r.created_at)}>{formatRelative(r.created_at)}</span> },
    { key: 'username', header: t('Pelaku', 'Actor'), render: (r) => <span>{r.username ?? t('Sistem', 'System')}{r.impersonator_id ? <Badge tone="warning" size="sm" className="ml-2">{t('impersonasi', 'impersonated')}</Badge> : null}</span> },
    { key: 'action', header: t('Aksi', 'Action'), primary: true, mono: true },
    { key: 'details', header: t('Rincian', 'Details'), hideOnMobile: true, render: (r) => <span className="line-clamp-1 max-w-sm break-all text-xs text-fg-muted">{detailText(r.details) || r.target || ''}</span> },
    { key: 'ip', header: 'IP', mono: true, hideBelowLg: true },
  ];
  return <DataTable<ActivityRow> list={list} columns={columns} empty={{ icon: Activity, title: t('Belum ada aktivitas', 'No activity yet'), description: t('Setiap perubahan pada akun ini akan tercatat di sini.', 'Every change to this account is recorded here.') }} />;
}

function CommandsTab({ accountId }: { accountId: number }) {
  const list = useListQuery<CommandRow>(`/api/admin/accounts/${accountId}/commands`, { perPage: 15 });
  const [sel, setSel] = useState<CommandRow | null>(null);
  const columns: Column<CommandRow>[] = [
    { key: 'created_at', header: t('Waktu', 'Time'), width: '150px', render: (r) => formatDateTime(r.created_at) },
    { key: 'command', header: t('Perintah', 'Command'), primary: true, mono: true, render: (r) => <span>{r.command} <span className="text-fg-muted">{detailText(r.args)}</span></span> },
    { key: 'exit_code', header: t('Kode keluar', 'Exit code'), render: (r) => <Badge tone={r.exit_code === 0 ? 'success' : 'danger'} size="sm">{r.exit_code ?? '-'}</Badge> },
    { key: 'simulated', header: t('Mode', 'Mode'), hideOnMobile: true, render: (r) => (r.simulated ? <Badge tone="info" size="sm">{t('Simulasi', 'Simulated')}</Badge> : <Badge tone="neutral" size="sm">Live</Badge>) },
    { key: 'duration_ms', header: t('Durasi', 'Duration'), align: 'right', hideBelowLg: true, render: (r) => (r.duration_ms != null ? `${r.duration_ms} ms` : '-') },
  ];
  return (
    <>
      <DataTable<CommandRow> list={list} columns={columns} onRowClick={setSel} empty={{ icon: Terminal, title: t('Belum ada perintah sistem', 'No system commands yet') }} />
      <Dialog open={!!sel} onOpenChange={(v) => !v && setSel(null)} title={sel?.command ?? ''} size="xl" description={sel ? formatDateTime(sel.created_at) : undefined}>
        {sel && <CodeBlock code={`$ ${sel.command} ${detailText(sel.args)}\n\n${sel.output || t('(tanpa keluaran)', '(no output)')}`} />}
      </Dialog>
    </>
  );
}
