import { Ban, Gavel, Pencil, Plus, ShieldOff, Trash2, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { Alert, Badge, Button, DataTable, ErrorState, FormDialog, FormField, Input, PageHeader, Select, StatCard, StatusBadge, Switch, Tabs, TabsContent, TabsList, TabsTrigger, confirm, type Column } from '@/components/ui';
import { formatDateTime, formatDuration } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation, useListQuery } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { safe, txt, withForce, type Msg } from '../api';

interface Jail { name: string; label: Msg | string; description: Msg | string; enabled: boolean; running: boolean; maxretry: number; findtime: number; bantime: number; currently_failed: number; currently_banned: number; total_banned: number }
interface F2b { installed: boolean; active: boolean; config_file: string; your_ip: string; jails: Jail[]; totals: { banned: number; whitelist: number } }
interface Ban { jail: string; ip: string; banned_at: string; expires_at: string | null }
interface White { id: number; ip: string; note: string | null; created_by: string | number | null; created_at: string }

const B = '/api/admin/security/fail2ban';
const ADV = '/api/admin/security/advisor';
const BAN_PRESETS: { v: number; l: string; e: string }[] = [
  { v: 600, l: '10 menit', e: '10 minutes' }, { v: 3600, l: '1 jam', e: '1 hour' }, { v: 86400, l: '1 hari', e: '1 day' },
  { v: 604800, l: '1 minggu', e: '1 week' }, { v: -1, l: 'Permanen', e: 'Permanent' },
];

export default function Fail2ban() {
  const q = useApi<F2b>(B);
  const [edit, setEdit] = useState<Jail | null>(null);
  const [banOpen, setBanOpen] = useState(false);
  const [whiteOpen, setWhiteOpen] = useState(false);
  const bans = useListQuery<Ban>(`${B}/bans`, { perPage: 20 });
  const white = useListQuery<White>(`${B}/whitelist`, { perPage: 20 });
  const d = q.data;

  const toggle = useApiMutation<{ j: Jail; on: boolean }>({ method: 'PUT', url: (v) => `${B}/jails/${v.j.name}`, body: (v) => ({ enabled: v.on }), invalidate: [B, ADV], success: (_r, v) => (v.on ? { id: 'Berhasil mengaktifkan jail', en: 'Jail turned on successfully' } : { id: 'Berhasil mematikan jail', en: 'Jail turned off successfully' }) });
  const unban = useApiMutation<Ban>({ url: `${B}/unban`, body: (b) => ({ ip: b.ip, jail: b.jail }), invalidate: [B], success: { id: 'Berhasil membuka blokir IP', en: 'IP unbanned successfully' } });
  const delWhite = useApiMutation<White>({ method: 'DELETE', url: (w) => `${B}/whitelist/${w.id}`, invalidate: [B], success: { id: 'Berhasil menghapus dari daftar putih', en: 'Removed from the allow list' } });

  if (q.error) return <div className="grid gap-6"><PageHeader icon={Gavel} title="Fail2ban" /><ErrorState error={q.error} onRetry={() => void q.refetch()} /></div>;

  const jailColumns: Column<Jail>[] = [
    { key: 'label', header: 'Jail', primary: true, render: (j) => <div><div className="font-medium text-fg">{txt(j.label) || j.name}</div><div className="text-xs text-fg-muted">{txt(j.description)}</div></div> },
    { key: 'enabled', header: t('Status', 'Status'), render: (j) => (
      <Switch size="sm" aria-label={t(`Aktifkan jail ${j.name}`, `Turn on jail ${j.name}`)} checked={j.enabled} disabled={!d?.installed || toggle.isPending}
        onCheckedChange={(on) => void safe(() => toggle.mutateAsync({ j, on }))} label={j.enabled ? (j.running ? t('Berjalan', 'Running') : t('Aktif', 'On')) : t('Mati', 'Off')} />
    ) },
    { key: 'maxretry', header: t('Batas gagal', 'Max failures'), align: 'right', hideBelowLg: true, render: (j) => j.maxretry },
    { key: 'bantime', header: t('Lama blokir', 'Ban time'), hideBelowLg: true, render: (j) => (j.bantime < 0 ? t('Permanen', 'Permanent') : formatDuration(j.bantime)) },
    { key: 'currently_banned', header: t('Terblokir', 'Banned'), align: 'right', render: (j) => <span className={j.currently_banned ? 'font-semibold text-danger' : ''}>{j.currently_banned}</span> },
    { key: 'total_banned', header: t('Total', 'Total'), align: 'right', hideBelowLg: true, render: (j) => j.total_banned },
  ];
  const banColumns: Column<Ban>[] = [
    { key: 'ip', header: t('Alamat IP', 'IP address'), primary: true, mono: true },
    { key: 'jail', header: 'Jail', render: (b) => <Badge tone="neutral" outline>{b.jail}</Badge> },
    { key: 'banned_at', header: t('Diblokir', 'Banned'), hideBelowLg: true, render: (b) => formatDateTime(b.banned_at) },
    { key: 'expires_at', header: t('Berakhir', 'Expires'), render: (b) => (b.expires_at ? formatDateTime(b.expires_at) : t('Permanen', 'Permanent')) },
  ];
  const whiteColumns: Column<White>[] = [
    { key: 'ip', header: t('IP / CIDR', 'IP / CIDR'), primary: true, mono: true },
    { key: 'note', header: t('Catatan', 'Note'), render: (w) => w.note || '-' },
    { key: 'created_at', header: t('Ditambahkan', 'Added'), hideBelowLg: true, render: (w) => formatDateTime(w.created_at) },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader icon={Gavel} title="Fail2ban" description={t('Memblokir otomatis alamat IP yang berulang kali gagal login atau mengirim permintaan jahat ke SSH, web, email dan layanan lain.', 'Automatically blocks IP addresses that repeatedly fail logins or send malicious requests to SSH, web, mail and other services.')}
        badge={d ? <StatusBadge status={d.installed && d.active ? 'active' : 'disabled'} label={!d.installed ? t('Belum terpasang', 'Not installed') : d.active ? t('Aktif', 'Active') : t('Tidak berjalan', 'Not running')} /> : undefined}
        actions={<Button icon={Ban} disabled={!d?.installed} onClick={() => setBanOpen(true)}>{t('Blokir IP', 'Ban an IP')}</Button>} />
      {d && !d.installed && <Alert tone="warning" title={t('Fail2ban belum terpasang', 'Fail2ban is not installed')}>{t('Pasang dengan perintah: apt install fail2ban', 'Install it with: apt install fail2ban')}</Alert>}
      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard loading={!d} label={t('IP terblokir saat ini', 'Currently banned')} value={d?.totals.banned ?? 0} icon={Ban} tone="danger" />
        <StatCard loading={!d} label={t('Jail aktif', 'Active jails')} value={d ? `${d.jails.filter((j) => j.enabled).length} / ${d.jails.length}` : '-'} icon={Gavel} tone="primary" />
        <StatCard loading={!d} label={t('Daftar putih', 'Allow list')} value={d?.totals.whitelist ?? 0} icon={ShieldOff} tone="success" hint={d ? t(`IP Anda: ${d.your_ip}`, `Your IP: ${d.your_ip}`) : undefined} />
      </div>
      <Tabs className="min-w-0" defaultValue="jails">
        <TabsList>
          <TabsTrigger value="jails">Jail</TabsTrigger>
          <TabsTrigger value="bans" count={d?.totals.banned || undefined}>{t('IP terblokir', 'Banned IPs')}</TabsTrigger>
          <TabsTrigger value="white">{t('Daftar putih', 'Allow list')}</TabsTrigger>
        </TabsList>
        <TabsContent value="jails" className="pt-4">
          <DataTable rows={d?.jails ?? []} loading={!d} columns={jailColumns} pageSize={0} caption="Jail"
            rowActions={(j) => [{ label: t('Ubah aturan jail', 'Edit jail rules'), icon: Pencil, disabled: !d?.installed, onSelect: () => setEdit(j) }]} />
        </TabsContent>
        <TabsContent value="bans" className="pt-4">
          <DataTable list={bans} columns={banColumns} searchable searchPlaceholder={t('Cari IP…', 'Search IP…')} rowKey={(b) => `${b.jail}:${b.ip}`}
            toolbar={<Select aria-label={t('Filter jail', 'Filter jail')} className="w-48" value={String(bans.params.jail ?? '')} onChange={(e) => bans.setParams({ jail: e.target.value })}
              options={[{ value: '', label: t('Semua jail', 'All jails') }, ...(d?.jails ?? []).map((j) => ({ value: j.name, label: j.name }))]} />}
            rowActions={(b) => [{
              label: t('Buka blokir', 'Unban'), icon: Undo2,
              onSelect: () => void confirm({ title: t(`Buka blokir ${b.ip}?`, `Unban ${b.ip}?`), description: t(`Alamat ini bisa mencoba mengakses layanan ${b.jail} lagi. Jika terus gagal, akan diblokir lagi.`, `This address can try ${b.jail} again. If it keeps failing it will be banned again.`), confirmLabel: t('Buka blokir', 'Unban'), onConfirm: () => unban.mutateAsync(b) }),
            }]}
            empty={{ icon: ShieldOff, title: t('Tidak ada IP terblokir', 'No banned IPs'), description: t('Semuanya tenang. Alamat yang diblokir otomatis akan muncul di sini.', 'All quiet. Automatically banned addresses will show up here.') }} />
        </TabsContent>
        <TabsContent value="white" className="pt-4">
          <DataTable list={white} columns={whiteColumns} searchable searchPlaceholder={t('Cari IP atau catatan…', 'Search IP or note…')}
            toolbar={<Button icon={Plus} disabled={!d?.installed} onClick={() => setWhiteOpen(true)}>{t('Tambah IP tepercaya', 'Add trusted IP')}</Button>}
            rowActions={(w) => [{ label: t('Hapus', 'Remove'), icon: Trash2, danger: true, onSelect: () => void confirm({ title: t(`Hapus ${w.ip} dari daftar putih?`, `Remove ${w.ip} from the allow list?`), description: t('Alamat ini bisa diblokir Fail2ban lagi jika gagal login berulang kali.', 'Fail2ban can ban this address again if it fails repeatedly.'), danger: true, confirmLabel: t('Hapus', 'Remove'), onConfirm: () => delWhite.mutateAsync(w) }) }]}
            empty={{ icon: ShieldOff, title: t('Daftar putih kosong', 'The allow list is empty'), description: t('IP kantor atau server monitoring Anda bisa ditambahkan agar tidak pernah diblokir.', 'Add your office or monitoring IPs so they are never banned.'), action: <Button icon={Plus} disabled={!d?.installed} onClick={() => setWhiteOpen(true)}>{t('Tambah IP tepercaya', 'Add trusted IP')}</Button> }} />
        </TabsContent>
      </Tabs>
      <JailDialog jail={edit} onClose={() => setEdit(null)} />
      <BanDialog open={banOpen} onOpenChange={setBanOpen} jails={d?.jails ?? []} yourIp={d?.your_ip} />
      <WhiteDialog open={whiteOpen} onOpenChange={setWhiteOpen} />
    </div>
  );
}

function JailDialog({ jail, onClose }: { jail: Jail | null; onClose: () => void }) {
  const form = useForm({ maxretry: '5', findtime: '10', bantime: '3600' });
  const [last, setLast] = useState<string | null>(null);
  if (jail && last !== jail.name) { setLast(jail.name); form.reset({ maxretry: String(jail.maxretry), findtime: String(Math.max(1, Math.round(jail.findtime / 60))), bantime: String(jail.bantime) }); }
  const save = useApiMutation<Record<string, unknown>>({ method: 'PUT', url: () => `${B}/jails/${jail?.name}`, errorToast: false, invalidate: [B, ADV], success: { id: 'Berhasil menyimpan aturan jail', en: 'Jail rules saved successfully' } });
  const options = BAN_PRESETS.map((p) => ({ value: String(p.v), label: t(p.l, p.e) }));
  if (jail && !BAN_PRESETS.some((p) => p.v === jail.bantime)) options.unshift({ value: String(jail.bantime), label: formatDuration(jail.bantime) });
  return (
    <FormDialog open={!!jail} onOpenChange={(v) => { if (!v) { setLast(null); onClose(); } }} icon={Pencil} title={t(`Aturan jail ${jail?.name ?? ''}`, `Jail rules: ${jail?.name ?? ''}`)}
      description={t('Perubahan divalidasi dengan fail2ban-client lalu dimuat ulang. Jika gagal, berkas lama dipulihkan.', 'Changes are validated with fail2ban-client and reloaded. If that fails the old file is restored.')}
      submitLabel={t('Simpan', 'Save')} submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const maxretry = Number(v.maxretry); const findMin = Number(v.findtime);
        if (!Number.isInteger(maxretry) || maxretry < 1 || maxretry > 100) { form.setError('maxretry', t('Isi angka 1 sampai 100.', 'Enter a number from 1 to 100.')); return; }
        if (!Number.isInteger(findMin) || findMin < 1) { form.setError('findtime', t('Isi jumlah menit minimal 1.', 'Enter at least 1 minute.')); return; }
        await save.mutateAsync({ maxretry, findtime: findMin * 60, bantime: Number(v.bantime) });
        setLast(null); onClose();
      })}>
      <div className="grid gap-4">
        <FormField label={t('Batas gagal', 'Max failures')} error={form.errors.maxretry} hint={t('Berapa kali gagal sebelum IP diblokir.', 'How many failures before the IP is banned.')}><Input type="number" min={1} max={100} {...form.bind('maxretry')} /></FormField>
        <FormField label={t('Jendela waktu (menit)', 'Time window (minutes)')} error={form.errors.findtime} hint={t('Kegagalan dihitung dalam rentang waktu ini.', 'Failures are counted within this window.')}><Input type="number" min={1} {...form.bind('findtime')} /></FormField>
        <FormField label={t('Lama blokir', 'Ban time')} error={form.errors.bantime}><Select value={form.values.bantime} onChange={(e) => form.setValue('bantime', e.target.value)} options={options} /></FormField>
      </div>
    </FormDialog>
  );
}

function BanDialog({ open, onOpenChange, jails, yourIp }: { open: boolean; onOpenChange: (v: boolean) => void; jails: Jail[]; yourIp?: string }) {
  const form = useForm({ ip: '', jail: 'sshd', reason: '' }, { validate: (v) => ({ ip: !v.ip.trim() && { id: 'Isi alamat IP', en: 'Enter an IP address' } }) });
  const ban = useApiMutation<Record<string, unknown>>({ url: `${B}/bans`, errorToast: false, invalidate: [B], success: { id: 'Berhasil memblokir IP', en: 'IP banned successfully' } });
  const enabled = jails.filter((j) => j.enabled);
  return (
    <FormDialog open={open} onOpenChange={(v) => { onOpenChange(v); if (!v) form.reset(); }} icon={Ban} title={t('Blokir IP secara manual', 'Ban an IP manually')}
      description={yourIp ? t(`IP Anda saat ini: ${yourIp}. Hati-hati agar tidak memblokir diri sendiri.`, `Your current IP: ${yourIp}. Be careful not to ban yourself.`) : undefined}
      submitLabel={t('Blokir', 'Ban')} submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const r = await withForce((force) => ban.mutateAsync({ ip: v.ip.trim(), jail: v.jail, ...(v.reason.trim() ? { reason: v.reason.trim() } : {}), ...(force ? { force: true } : {}) }), { title: t('Ini adalah IP Anda sendiri', 'This is your own IP'), confirmLabel: t('Tetap blokir', 'Ban anyway') });
        if (r !== undefined) { onOpenChange(false); form.reset(); }
      })}>
      <div className="grid gap-4">
        <FormField label={t('Alamat IP', 'IP address')} error={form.errors.ip} hint={t('Satu alamat IP, bukan rentang CIDR.', 'A single IP address, not a CIDR range.')}><Input mono placeholder="203.0.113.7" {...form.bind('ip')} /></FormField>
        <FormField label="Jail" error={form.errors.jail}><Select value={form.values.jail} onChange={(e) => form.setValue('jail', e.target.value)} options={(enabled.length ? enabled : [{ name: 'sshd' } as Jail]).map((j) => ({ value: j.name, label: j.name }))} /></FormField>
        <FormField label={t('Alasan', 'Reason')} optional error={form.errors.reason}><Input maxLength={120} {...form.bind('reason')} /></FormField>
      </div>
    </FormDialog>
  );
}

function WhiteDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const form = useForm({ ip: '', note: '' }, { validate: (v) => ({ ip: !v.ip.trim() && { id: 'Isi alamat IP atau CIDR', en: 'Enter an IP or CIDR' } }) });
  const add = useApiMutation<Record<string, unknown>>({ url: `${B}/whitelist`, errorToast: false, invalidate: [B], success: { id: 'Berhasil menambah IP tepercaya', en: 'Trusted IP added successfully' } });
  return (
    <FormDialog open={open} onOpenChange={(v) => { onOpenChange(v); if (!v) form.reset(); }} icon={Plus} title={t('Tambah IP tepercaya', 'Add a trusted IP')}
      description={t('Alamat di daftar ini tidak pernah diblokir Fail2ban, dan blokir yang sedang berjalan dicabut.', 'Addresses on this list are never banned by Fail2ban, and current bans are lifted.')}
      submitLabel={t('Tambahkan', 'Add')} submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => { await add.mutateAsync({ ip: v.ip.trim(), ...(v.note.trim() ? { note: v.note.trim() } : {}) }); onOpenChange(false); form.reset(); })}>
      <div className="grid gap-4">
        <FormField label={t('IP atau CIDR', 'IP or CIDR')} error={form.errors.ip}><Input mono placeholder="203.0.113.0/24" {...form.bind('ip')} /></FormField>
        <FormField label={t('Catatan', 'Note')} optional error={form.errors.note}><Input maxLength={80} {...form.bind('note')} /></FormField>
      </div>
    </FormDialog>
  );
}

