import { KeyRound, LockKeyhole, Plus, ShieldBan, Trash2, Unlock } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, Card, CardContent, CardHeader, DataTable, ErrorState, FormDialog, FormField, Input, PageHeader, Select, StatCard, Switch, Tabs, TabsContent, TabsList, TabsTrigger, confirm, type Column } from '@/components/ui';
import { formatDateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation, useListQuery } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { safe, withForce } from '../api';

interface Settings { enabled: boolean; ip_max_failures: number; window_minutes: number; block_minutes: number; notify_staff: boolean }
interface Panel { settings: Settings; builtin: { login_max_attempts: number; lockout_minutes: number }; stats: { blocked_ips: number; locked_users: number; failures_24h: number; successes_24h: number; allow_entries: number; deny_entries: number }; your_ip: string }
interface Block { ip: string; source: 'auto' | 'builtin'; failures: number; usernames: string[]; blocked_at: string; expires_at: string | null }
interface Locked { id: number; username: string; name: string; role: string; locked_until: string | null; failed_logins: number }
interface IpRow { id: number; ip: string; list: 'allow' | 'deny'; note: string | null; expires_at: string | null; created_by: string | number | null; created_at: string }
interface Attempt { id: number; username: string; user_id: number | null; ip: string; success: boolean; reason: string | null; user_agent: string | null; created_at: string }
interface Offender { ip: string; failures: number; users: number; last_at: string; blocked: boolean }

const B = '/api/admin/security/panel';
const ADV = '/api/admin/security/advisor';

export default function PanelProtection() {
  const q = useApi<Panel>(B);
  const blocks = useApi<{ items: Block[] }>(`${B}/blocks`);
  const locked = useApi<{ items: Locked[] }>(`${B}/locked-users`);
  const offenders = useApi<{ items: Offender[] }>(`${B}/offenders`);
  const ips = useListQuery<IpRow>(`${B}/ips`, { perPage: 20 });
  const attempts = useListQuery<Attempt>(`${B}/attempts`, { perPage: 20 });
  const [ipOpen, setIpOpen] = useState<{ ip?: string; list?: 'allow' | 'deny' } | null>(null);
  const d = q.data;

  const unlockIp = useApiMutation<string>({ url: `${B}/unlock-ip`, body: (ip) => ({ ip }), invalidate: [B], success: { id: 'Berhasil membuka blokir IP', en: 'IP unblocked successfully' } });
  const unlockUser = useApiMutation<Locked>({ url: `${B}/unlock-user`, body: (u) => ({ userId: u.id }), invalidate: [B], success: { id: 'Berhasil membuka kunci pengguna', en: 'User unlocked successfully' } });
  const delIp = useApiMutation<IpRow>({ method: 'DELETE', url: (r) => `${B}/ips/${r.id}`, invalidate: [B], success: { id: 'Berhasil menghapus alamat dari daftar', en: 'Address removed from the list' } });

  if (q.error) return <div className="grid gap-6"><PageHeader icon={LockKeyhole} title={t('Perlindungan login panel', 'Panel login protection')} /><ErrorState error={q.error} onRetry={() => void q.refetch()} /></div>;

  const blockCols: Column<Block>[] = [
    { key: 'ip', header: t('Alamat IP', 'IP address'), primary: true, mono: true },
    { key: 'source', header: t('Sumber', 'Source'), hideBelowLg: true, render: (b) => <Badge tone="neutral" outline>{b.source === 'auto' ? t('Otomatis', 'Automatic') : t('Bawaan', 'Built-in')}</Badge> },
    { key: 'failures', header: t('Gagal login', 'Failed logins'), align: 'right', render: (b) => b.failures },
    { key: 'usernames', header: t('Nama pengguna dicoba', 'Usernames tried'), hideBelowLg: true, render: (b) => <span className="text-xs">{b.usernames.slice(0, 4).join(', ') || '-'}</span> },
    { key: 'expires_at', header: t('Berakhir', 'Expires'), render: (b) => (b.expires_at ? formatDateTime(b.expires_at) : '-') },
  ];
  const lockedCols: Column<Locked>[] = [
    { key: 'username', header: t('Pengguna', 'User'), primary: true, render: (u) => <div><div className="font-medium">{u.username}</div><div className="text-xs text-fg-muted">{u.name}</div></div> },
    { key: 'role', header: t('Peran', 'Role'), hideBelowLg: true, render: (u) => <Badge tone="neutral">{u.role}</Badge> },
    { key: 'failed_logins', header: t('Gagal login', 'Failed logins'), align: 'right', render: (u) => u.failed_logins },
    { key: 'locked_until', header: t('Terkunci sampai', 'Locked until'), render: (u) => (u.locked_until ? formatDateTime(u.locked_until) : '-') },
  ];
  const ipCols: Column<IpRow>[] = [
    { key: 'ip', header: t('IP / CIDR', 'IP / CIDR'), primary: true, mono: true },
    { key: 'list', header: t('Daftar', 'List'), render: (r) => <Badge tone={r.list === 'allow' ? 'success' : 'danger'}>{r.list === 'allow' ? t('Selalu boleh', 'Always allow') : t('Selalu tolak', 'Always deny')}</Badge> },
    { key: 'note', header: t('Catatan', 'Note'), hideBelowLg: true, render: (r) => r.note || '-' },
    { key: 'expires_at', header: t('Berakhir', 'Expires'), hideBelowLg: true, render: (r) => (r.expires_at ? formatDateTime(r.expires_at) : t('Tidak pernah', 'Never')) },
  ];
  const attCols: Column<Attempt>[] = [
    { key: 'created_at', header: t('Waktu', 'Time'), primary: true, render: (a) => formatDateTime(a.created_at) },
    { key: 'username', header: t('Pengguna', 'User'), render: (a) => a.username },
    { key: 'ip', header: 'IP', mono: true },
    { key: 'success', header: t('Hasil', 'Result'), render: (a) => <Badge tone={a.success ? 'success' : 'danger'} dot>{a.success ? t('Berhasil', 'Success') : t('Gagal', 'Failed')}</Badge> },
    { key: 'reason', header: t('Alasan', 'Reason'), hideBelowLg: true, render: (a) => a.reason || '-' },
  ];
  const offCols: Column<Offender>[] = [
    { key: 'ip', header: t('Alamat IP', 'IP address'), primary: true, mono: true },
    { key: 'failures', header: t('Gagal login (24 jam)', 'Failed logins (24h)'), align: 'right', render: (o) => o.failures },
    { key: 'users', header: t('Pengguna dicoba', 'Users tried'), align: 'right', hideBelowLg: true, render: (o) => o.users },
    { key: 'last_at', header: t('Terakhir', 'Last'), hideBelowLg: true, render: (o) => formatDateTime(o.last_at) },
    { key: 'blocked', header: t('Status', 'Status'), render: (o) => (o.blocked ? <Badge tone="danger" dot>{t('Diblokir', 'Blocked')}</Badge> : <Badge tone="neutral">{t('Dipantau', 'Watching')}</Badge>) },
  ];
  const ask = (ip: string) => void confirm({ title: t(`Buka blokir ${ip}?`, `Unblock ${ip}?`), description: t('Blokir dicabut dan catatan gagal login terbaru untuk alamat ini dihapus.', 'The block is lifted and the recent failed logins for this address are cleared.'), confirmLabel: t('Buka blokir', 'Unblock'), onConfirm: () => unlockIp.mutateAsync(ip) });

  return (
    <div className="grid gap-6">
      <PageHeader icon={LockKeyhole} title={t('Perlindungan login panel', 'Panel login protection')} description={t('Cegah tebak kata sandi ke halaman login panel: blokir otomatis IP yang berulang kali gagal, plus daftar IP yang selalu boleh atau selalu ditolak.', 'Stop password guessing on the panel login: automatic blocking of IPs that keep failing, plus lists of always-allowed and always-denied IPs.')} />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard loading={!d} label={t('IP diblokir', 'Blocked IPs')} value={d?.stats.blocked_ips ?? 0} icon={ShieldBan} tone="danger" />
        <StatCard loading={!d} label={t('Pengguna terkunci', 'Locked users')} value={d?.stats.locked_users ?? 0} icon={LockKeyhole} tone="warning" />
        <StatCard loading={!d} label={t('Gagal login 24 jam', 'Failed logins 24h')} value={d?.stats.failures_24h ?? 0} icon={KeyRound} tone="info" />
        <StatCard loading={!d} label={t('Berhasil login 24 jam', 'Successful logins 24h')} value={d?.stats.successes_24h ?? 0} icon={KeyRound} tone="success" />
      </div>
      <Tabs className="min-w-0" defaultValue="settings">
        <TabsList>
          <TabsTrigger value="settings">{t('Pengaturan', 'Settings')}</TabsTrigger>
          <TabsTrigger value="blocks" count={d?.stats.blocked_ips || undefined}>{t('IP diblokir', 'Blocked IPs')}</TabsTrigger>
          <TabsTrigger value="users" count={d?.stats.locked_users || undefined}>{t('Pengguna terkunci', 'Locked users')}</TabsTrigger>
          <TabsTrigger value="lists">{t('Daftar IP', 'IP lists')}</TabsTrigger>
          <TabsTrigger value="attempts">{t('Riwayat login', 'Login history')}</TabsTrigger>
          <TabsTrigger value="offenders">{t('Paling sering gagal', 'Top offenders')}</TabsTrigger>
        </TabsList>
        <TabsContent value="settings" className="pt-4">{d ? <SettingsCard d={d} /> : <Card><CardContent><div className="h-40" /></CardContent></Card>}</TabsContent>
        <TabsContent value="blocks" className="pt-4">
          <DataTable rows={blocks.data?.items ?? []} loading={blocks.isLoading} error={blocks.error} onRetry={() => void blocks.refetch()} columns={blockCols} rowKey={(b) => b.ip} searchable searchText={(b) => `${b.ip} ${b.usernames.join(' ')}`}
            rowActions={(b) => [{ label: t('Buka blokir', 'Unblock'), icon: Unlock, onSelect: () => ask(b.ip) }]}
            empty={{ icon: ShieldBan, title: t('Tidak ada IP diblokir', 'No blocked IPs'), description: t('IP yang melewati batas gagal login akan muncul di sini.', 'IPs that pass the failed login limit show up here.') }} />
        </TabsContent>
        <TabsContent value="users" className="pt-4">
          <DataTable rows={locked.data?.items ?? []} loading={locked.isLoading} error={locked.error} onRetry={() => void locked.refetch()} columns={lockedCols}
            rowActions={(u) => [{ label: t('Buka kunci', 'Unlock'), icon: Unlock, onSelect: () => void safe(() => unlockUser.mutateAsync(u)) }]}
            empty={{ icon: LockKeyhole, title: t('Tidak ada pengguna terkunci', 'No locked users'), description: t('Pengguna yang salah kata sandi terlalu sering dikunci sementara dan tampil di sini.', 'Users who mistype the password too often are locked for a while and listed here.') }} />
        </TabsContent>
        <TabsContent value="lists" className="pt-4">
          <DataTable list={ips} columns={ipCols} searchable searchPlaceholder={t('Cari IP atau catatan…', 'Search IP or note…')}
            toolbar={<><Select aria-label={t('Filter daftar', 'Filter list')} className="w-44" value={String(ips.params.status ?? '')} onChange={(e) => ips.setParams({ status: e.target.value })} options={[{ value: '', label: t('Semua daftar', 'All lists') }, { value: 'allow', label: t('Selalu boleh', 'Always allow') }, { value: 'deny', label: t('Selalu tolak', 'Always deny') }]} /><Button icon={Plus} onClick={() => setIpOpen({})}>{t('Tambah IP', 'Add IP')}</Button></>}
            rowActions={(r) => [{ label: t('Hapus', 'Remove'), icon: Trash2, danger: true, onSelect: () => void confirm({ title: t(`Hapus ${r.ip} dari daftar?`, `Remove ${r.ip} from the list?`), description: t('Alamat ini kembali tunduk pada aturan blokir otomatis.', 'This address is subject to automatic blocking again.'), danger: true, confirmLabel: t('Hapus', 'Remove'), onConfirm: () => delIp.mutateAsync(r) }) }]}
            empty={{ icon: ShieldBan, title: t('Daftar masih kosong', 'The lists are empty'), description: t('Masukkan IP kantor ke daftar "selalu boleh" agar tidak pernah terkunci.', 'Put your office IP on the always-allow list so you never get locked out.'), action: <Button icon={Plus} onClick={() => setIpOpen({})}>{t('Tambah IP', 'Add IP')}</Button> }} />
        </TabsContent>
        <TabsContent value="attempts" className="pt-4">
          <DataTable list={attempts} columns={attCols} searchable searchPlaceholder={t('Cari pengguna atau IP…', 'Search user or IP…')}
            toolbar={<Select aria-label={t('Filter hasil', 'Filter result')} className="w-44" value={String(attempts.params.status ?? '')} onChange={(e) => attempts.setParams({ status: e.target.value })} options={[{ value: '', label: t('Semua hasil', 'All results') }, { value: 'failed', label: t('Gagal', 'Failed') }, { value: 'success', label: t('Berhasil', 'Success') }]} />}
            empty={{ icon: KeyRound, title: t('Belum ada riwayat login', 'No login history yet'), description: t('Setiap percobaan login ke panel dicatat di sini.', 'Every panel login attempt is recorded here.') }} />
        </TabsContent>
        <TabsContent value="offenders" className="pt-4">
          <DataTable rows={offenders.data?.items ?? []} loading={offenders.isLoading} error={offenders.error} onRetry={() => void offenders.refetch()} columns={offCols} rowKey={(o) => o.ip}
            rowActions={(o) => [
              { label: t('Tolak selamanya', 'Always deny'), icon: ShieldBan, danger: true, onSelect: () => setIpOpen({ ip: o.ip, list: 'deny' }) },
              { label: t('Buka blokir', 'Unblock'), icon: Unlock, hidden: !o.blocked, onSelect: () => ask(o.ip) },
            ]}
            empty={{ icon: ShieldBan, title: t('Tidak ada pelaku', 'No offenders'), description: t('Dalam 24 jam terakhir tidak ada IP dengan banyak gagal login.', 'No IP had many failed logins in the last 24 hours.') }} />
        </TabsContent>
      </Tabs>
      <IpDialog init={ipOpen} onClose={() => setIpOpen(null)} yourIp={d?.your_ip} />
    </div>
  );
}

function SettingsCard({ d }: { d: Panel }) {
  const s = d.settings;
  const form = useForm({ enabled: s.enabled, ip_max_failures: String(s.ip_max_failures), window_minutes: String(s.window_minutes), block_minutes: String(s.block_minutes), notify_staff: s.notify_staff });
  const save = useApiMutation<Record<string, unknown>>({ method: 'PUT', url: `${B}/settings`, errorToast: false, invalidate: [B, ADV], success: { id: 'Berhasil menyimpan pengaturan perlindungan', en: 'Protection settings saved successfully' } });
  return (
    <Card>
      <CardHeader title={t('Blokir otomatis per IP', 'Automatic per-IP blocking')} description={t(`Selain ini, panel selalu mengunci akun setelah ${d.builtin.login_max_attempts} kali salah kata sandi selama ${d.builtin.lockout_minutes} menit.`, `On top of this, the panel always locks an account for ${d.builtin.lockout_minutes} minutes after ${d.builtin.login_max_attempts} wrong passwords.`)} />
      <CardContent>
        <form noValidate className="grid gap-4" onSubmit={form.handleSubmit(async (v) => {
          const num = (k: 'ip_max_failures' | 'window_minutes' | 'block_minutes', min: number, max: number) => { const n = Number(v[k]); if (!Number.isInteger(n) || n < min || n > max) { form.setError(k, t(`Isi angka ${min} sampai ${max}.`, `Enter a number from ${min} to ${max}.`)); return null; } return n; };
          const a = num('ip_max_failures', 3, 1000); const b = num('window_minutes', 1, 1440); const c = num('block_minutes', 1, 10080);
          if (a === null || b === null || c === null) return;
          await save.mutateAsync({ enabled: v.enabled, ip_max_failures: a, window_minutes: b, block_minutes: c, notify_staff: v.notify_staff });
        })}>
          <Switch checked={form.values.enabled} onCheckedChange={(v) => form.setValue('enabled', v)} label={t('Aktifkan blokir otomatis', 'Turn on automatic blocking')} description={t('Sangat disarankan agar panel tahan terhadap serangan tebak kata sandi.', 'Strongly recommended so the panel resists password guessing.')} />
          <div className="grid items-start gap-4 sm:grid-cols-3">
            <FormField label={t('Batas gagal login', 'Failed login limit')} error={form.errors.ip_max_failures} hint={t('Per IP, dari nama pengguna mana pun.', 'Per IP, any username.')}><Input type="number" min={3} max={1000} {...form.bind('ip_max_failures')} /></FormField>
            <FormField label={t('Dalam jendela (menit)', 'Within window (minutes)')} error={form.errors.window_minutes}><Input type="number" min={1} max={1440} {...form.bind('window_minutes')} /></FormField>
            <FormField label={t('Lama blokir (menit)', 'Block time (minutes)')} error={form.errors.block_minutes}><Input type="number" min={1} max={10080} {...form.bind('block_minutes')} /></FormField>
          </div>
          <Switch checked={form.values.notify_staff} onCheckedChange={(v) => form.setValue('notify_staff', v)} label={t('Beri tahu staf saat IP diblokir', 'Notify staff when an IP is blocked')} />
          <div><Button type="submit" loading={form.submitting}>{t('Simpan pengaturan', 'Save settings')}</Button></div>
        </form>
      </CardContent>
    </Card>
  );
}

function IpDialog({ init, onClose, yourIp }: { init: { ip?: string; list?: 'allow' | 'deny' } | null; onClose: () => void; yourIp?: string }) {
  const form = useForm({ ip: '', list: 'allow', note: '', expires: '' }, { validate: (v) => ({ ip: !v.ip.trim() && { id: 'Isi alamat IP atau CIDR', en: 'Enter an IP or CIDR' } }) });
  const [seed, setSeed] = useState<object | null>(null);
  if (init && seed !== init) { setSeed(init); form.reset({ ip: init.ip ?? '', list: init.list ?? 'allow', note: '', expires: '' }); }
  const add = useApiMutation<Record<string, unknown>>({ url: `${B}/ips`, errorToast: false, invalidate: [B], success: { id: 'Berhasil menambah alamat ke daftar', en: 'Address added to the list' } });
  const close = () => { setSeed(null); onClose(); };
  return (
    <FormDialog open={!!init} onOpenChange={(v) => { if (!v) close(); }} icon={Plus} title={t('Tambah IP ke daftar panel', 'Add an IP to the panel list')}
      description={yourIp ? t(`IP Anda saat ini: ${yourIp}`, `Your current IP: ${yourIp}`) : undefined} submitLabel={t('Tambahkan', 'Add')} submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const mins = v.expires.trim() ? Number(v.expires) : undefined;
        if (mins !== undefined && (!Number.isInteger(mins) || mins < 1)) { form.setError('expires', t('Isi jumlah menit, atau kosongkan.', 'Enter minutes, or leave empty.')); return; }
        const r = await withForce((force) => add.mutateAsync({ ip: v.ip.trim(), list: v.list, ...(v.note.trim() ? { note: v.note.trim() } : {}), ...(mins ? { expires_in_minutes: mins } : {}), ...(force ? { force: true } : {}) }), { title: t('Ini adalah IP Anda sendiri', 'This is your own IP'), confirmLabel: t('Tetap tolak', 'Deny anyway') });
        if (r !== undefined) close();
      })}>
      <div className="grid gap-4">
        <FormField label={t('IP atau CIDR', 'IP or CIDR')} error={form.errors.ip}><Input mono placeholder="203.0.113.7" {...form.bind('ip')} /></FormField>
        <FormField label={t('Daftar', 'List')} error={form.errors.list} hint={t('"Selalu boleh" tidak pernah diblokir dan membuka blokir yang sedang aktif. "Selalu tolak" tidak bisa login sama sekali.', '"Always allow" is never blocked and clears an active block. "Always deny" cannot log in at all.')}>
          <Select value={form.values.list} onChange={(e) => form.setValue('list', e.target.value)} options={[{ value: 'allow', label: t('Selalu boleh', 'Always allow') }, { value: 'deny', label: t('Selalu tolak', 'Always deny') }]} />
        </FormField>
        <FormField label={t('Berlaku (menit)', 'Valid for (minutes)')} optional error={form.errors.expires} hint={t('Kosongkan agar berlaku selamanya.', 'Leave empty for no expiry.')}><Input type="number" min={1} {...form.bind('expires')} /></FormField>
        <FormField label={t('Catatan', 'Note')} optional error={form.errors.note}><Input maxLength={80} {...form.bind('note')} /></FormField>
      </div>
    </FormDialog>
  );
}
