import { Flame, Plus, Power, PowerOff, RefreshCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Alert, Badge, Button, Card, CardContent, CardHeader, DataTable, ErrorState, FormDialog, FormField, Input, PageHeader, Select, Skeleton, StatCard, StatusBadge, Tabs, TabsContent, TabsList, TabsTrigger, confirm, type Column } from '@/components/ui';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { t, tm } from '@/lib/i18n';
import { useApi, useApiMutation, useListQuery } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { safe, withForce, type Msg } from '../api';

interface Status { enabled: boolean; default_incoming: string; default_outgoing: string; logging: string; installed: boolean }
interface Preset { key: string; label: Msg; rules: { proto: string; port: string | number }[]; applied: boolean }
interface Fw extends Status { rule_count: number; protected: { ssh_port: number; panel_port: number }; presets: Preset[]; your_ip: string }
interface Rule { id: number; action: string; proto: string; port: string | null; source: string; comment: string | null; preset: string | null; origin: 'panel' | 'system'; created_by: string | number | null; created_at: string }

const B = '/api/admin/security/firewall';
const ACTION_TONE: Record<string, 'success' | 'danger' | 'warning' | 'info'> = { allow: 'success', deny: 'danger', reject: 'danger', limit: 'warning' };
const ACTION_LABEL: Record<string, Msg> = {
  allow: { id: 'Izinkan', en: 'Allow' }, deny: { id: 'Tolak', en: 'Deny' }, reject: { id: 'Tolak (kirim balasan)', en: 'Reject' }, limit: { id: 'Batasi laju', en: 'Rate limit' },
};
const policy = () => [{ value: 'deny', label: t('Tolak', 'Deny') }, { value: 'reject', label: t('Tolak dengan balasan', 'Reject') }, { value: 'allow', label: t('Izinkan', 'Allow') }];

export default function Firewall() {
  const fw = useApi<Fw>(B);
  const rules = useListQuery<Rule>(`${B}/rules`, { perPage: 20 });
  const [open, setOpen] = useState(false);
  const d = fw.data;

  const enable = useApiMutation<void>({ url: `${B}/enable`, body: () => ({}), invalidate: [B, '/api/admin/security/advisor'], success: { id: 'Berhasil mengaktifkan firewall', en: 'Firewall enabled successfully' } });
  const disable = useApiMutation<void>({ url: `${B}/disable`, body: () => ({ confirm: true }), invalidate: [B, '/api/admin/security/advisor'], success: { id: 'Berhasil mematikan firewall', en: 'Firewall turned off successfully' } });
  const reload = useApiMutation<void>({ url: `${B}/reload`, body: () => ({}), success: { id: 'Berhasil memuat ulang firewall', en: 'Firewall reloaded successfully' } });
  const defaults = useApiMutation<{ incoming?: string; outgoing?: string }>({ method: 'PUT', url: `${B}/defaults`, invalidate: [B], success: { id: 'Berhasil menyimpan kebijakan dasar', en: 'Default policy saved successfully' } });
  const logging = useApiMutation<{ level: string }>({ method: 'PUT', url: `${B}/logging`, invalidate: [B], success: { id: 'Berhasil menyimpan level log', en: 'Log level saved successfully' } });
  const delRule = useApiMutation<Rule>({ method: 'DELETE', url: (r) => `${B}/rules/${r.id}`, invalidate: [B], success: { id: 'Berhasil menghapus aturan', en: 'Rule deleted successfully' } });
  const preset = useApiMutation<{ p: Preset; on: boolean }>({ fn: (v) => api(`${B}/presets/${v.p.key}`, v.on ? { method: 'POST', body: {} } : { method: 'DELETE' }), invalidate: [B, `${B}/rules`, '/api/admin/security/advisor'],
    success: (_r, v) => (v.on ? { id: `Berhasil membuka port ${tm(v.p.label)}`, en: `${tm(v.p.label)} ports opened successfully` } : { id: `Berhasil menutup port ${tm(v.p.label)}`, en: `${tm(v.p.label)} ports closed successfully` }) });

  const columns: Column<Rule>[] = [
    { key: 'action', header: t('Tindakan', 'Action'), primary: true, render: (r) => <Badge tone={ACTION_TONE[r.action] ?? 'neutral'}>{ACTION_LABEL[r.action] ? tm(ACTION_LABEL[r.action]) : r.action}</Badge> },
    { key: 'port', header: 'Port', mono: true, render: (r) => (r.port ? `${r.port}${r.proto !== 'any' ? `/${r.proto}` : ''}` : <span className="font-sans">{t('Semua port', 'All ports')}</span>) },
    { key: 'source', header: t('Dari', 'From'), mono: true, render: (r) => (r.source === 'any' ? <span className="font-sans">{t('Mana saja', 'Anywhere')}</span> : r.source) },
    { key: 'comment', header: t('Catatan', 'Comment'), hideBelowLg: true, render: (r) => r.comment || '-' },
    { key: 'origin', header: t('Asal', 'Origin'), hideBelowLg: true, render: (r) => (r.origin === 'system' ? <Badge tone="info" outline>{t('Dari luar panel', 'Outside panel')}</Badge> : r.preset ? <Badge tone="neutral" outline>{r.preset}</Badge> : <Badge tone="neutral" outline>Panel</Badge>) },
    { key: 'created_at', header: t('Dibuat', 'Created'), hideBelowLg: true, render: (r) => (r.created_at ? formatDateTime(r.created_at) : '-') },
  ];

  const turnOn = () => void confirm({
    title: t('Aktifkan firewall?', 'Turn on the firewall?'),
    description: t(`Panel membuka dulu port SSH (${d?.protected.ssh_port ?? 22}), web (80/443) dan panel (${d?.protected.panel_port ?? 2087}), lalu menolak koneksi masuk lainnya. Koneksi Anda saat ini tidak terputus.`, `The panel first opens SSH (${d?.protected.ssh_port ?? 22}), web (80/443) and panel (${d?.protected.panel_port ?? 2087}) ports, then denies other incoming connections. Your current connection stays up.`),
    confirmLabel: t('Aktifkan', 'Turn on'), onConfirm: () => enable.mutateAsync(),
  });
  const turnOff = () => void confirm({
    title: t('Matikan firewall?', 'Turn off the firewall?'),
    description: t('Semua port server terbuka ke internet sampai firewall diaktifkan lagi. Aturan Anda tetap tersimpan.', 'Every server port is exposed to the internet until you turn it back on. Your rules are kept.'),
    danger: true, confirmLabel: t('Matikan firewall', 'Turn off'), typeToConfirm: t('MATIKAN', 'TURN OFF'), onConfirm: () => disable.mutateAsync(),
  });

  if (fw.error) return <div className="grid gap-6"><PageHeader icon={Flame} title="Firewall" /><ErrorState error={fw.error} onRetry={() => void fw.refetch()} /></div>;

  return (
    <div className="grid gap-6">
      <PageHeader icon={Flame} title="Firewall (UFW)" description={t('Atur port mana yang boleh diakses dari internet. Port SSH, web dan panel dilindungi agar Anda tidak terkunci.', 'Control which ports are reachable from the internet. SSH, web and panel ports are protected so you do not lock yourself out.')}
        badge={d ? <StatusBadge status={d.enabled ? 'active' : 'disabled'} label={d.enabled ? t('Aktif', 'On') : t('Mati', 'Off')} /> : undefined}
        actions={d && (d.enabled
          ? <Button variant="outline" icon={PowerOff} onClick={turnOff}>{t('Matikan', 'Turn off')}</Button>
          : <Button icon={Power} disabled={!d.installed} loading={enable.isPending} onClick={turnOn}>{t('Aktifkan firewall', 'Turn on firewall')}</Button>)} />
      {d && !d.installed && <Alert tone="warning" title={t('UFW belum terpasang', 'UFW is not installed')}>{t('Pasang dengan perintah: apt install ufw', 'Install it with: apt install ufw')}</Alert>}
      {d && d.installed && !d.enabled && <Alert tone="warning" title={t('Firewall belum aktif', 'The firewall is off')}>{t('Semua port server saat ini terbuka. Aktifkan firewall agar hanya port yang Anda izinkan yang bisa diakses.', 'All server ports are open right now. Turn it on so only the ports you allow are reachable.')}</Alert>}
      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard loading={!d} label={t('Aturan', 'Rules')} value={d?.rule_count ?? 0} icon={Flame} tone="primary" />
        <StatCard loading={!d} label={t('Port SSH / panel', 'SSH / panel ports')} value={d ? `${d.protected.ssh_port} / ${d.protected.panel_port}` : '-'} icon={Power} tone="info" hint={t('Dilindungi dari penghapusan', 'Protected from removal')} />
        <StatCard loading={!d} label={t('IP Anda', 'Your IP')} value={d?.your_ip ?? '-'} icon={Flame} tone="success" />
      </div>
      <Tabs className="min-w-0" defaultValue="rules">
        <TabsList><TabsTrigger value="rules">{t('Aturan', 'Rules')}</TabsTrigger><TabsTrigger value="presets">{t('Layanan umum', 'Common services')}</TabsTrigger><TabsTrigger value="settings">{t('Pengaturan dasar', 'Basics')}</TabsTrigger></TabsList>
        <TabsContent value="rules" className="pt-4">
          <DataTable list={rules} columns={columns} searchable searchPlaceholder={t('Cari port, IP atau catatan…', 'Search port, IP or comment…')}
            toolbar={<Button icon={Plus} onClick={() => setOpen(true)}>{t('Tambah aturan', 'Add rule')}</Button>}
            rowActions={(r) => [{
              label: t('Hapus aturan', 'Delete rule'), icon: Trash2, danger: true,
              onSelect: () => void confirm({ title: t('Hapus aturan ini?', 'Delete this rule?'), description: t('Koneksi yang diizinkan aturan ini bisa langsung ditolak. Aturan terakhir yang menjaga port SSH atau panel tidak bisa dihapus.', 'Connections allowed by this rule may be refused right away. The last rule keeping the SSH or panel port open cannot be deleted.'), danger: true, confirmLabel: t('Hapus', 'Delete'), onConfirm: () => delRule.mutateAsync(r) }),
            }]}
            empty={{ icon: Flame, title: t('Belum ada aturan', 'No rules yet'), description: t('Tambahkan aturan atau pasang layanan umum seperti SSH, web dan email dengan sekali klik.', 'Add a rule or install common services like SSH, web and email with one click.'), action: <Button icon={Plus} onClick={() => setOpen(true)}>{t('Tambah aturan', 'Add rule')}</Button> }} />
        </TabsContent>
        <TabsContent value="presets" className="pt-4">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {!d ? [0, 1, 2].map((i) => <Skeleton key={i} className="h-32" />) : d.presets.map((p) => (
              <Card key={p.key}>
                <CardHeader title={tm(p.label)} description={p.rules.map((r) => `${r.port}/${r.proto}`).join(', ')} actions={p.applied ? <Badge tone="success" dot>{t('Terpasang', 'Applied')}</Badge> : undefined} />
                <CardContent>
                  {p.applied
                    ? <Button size="sm" variant="outline" icon={Trash2} onClick={() => void confirm({ title: t(`Tutup port ${tm(p.label)}?`, `Close ${tm(p.label)} ports?`), description: t('Aturan layanan ini dihapus dari firewall.', 'This service’s rules are removed from the firewall.'), danger: true, confirmLabel: t('Tutup port', 'Close ports'), onConfirm: () => preset.mutateAsync({ p, on: false }) })}>{t('Tutup port', 'Close ports')}</Button>
                    : <Button size="sm" icon={Plus} loading={preset.isPending && preset.variables?.p.key === p.key} onClick={() => void safe(() => preset.mutateAsync({ p, on: true }))}>{t('Buka port', 'Open ports')}</Button>}
                </CardContent>
              </Card>
            ))}
          </div>
        </TabsContent>
        <TabsContent value="settings" className="pt-4">
          <Card>
            <CardHeader title={t('Kebijakan dasar', 'Default policy')} description={t('Berlaku untuk koneksi yang tidak cocok dengan aturan mana pun. Disarankan: masuk ditolak, keluar diizinkan.', 'Applies to connections matching no rule. Recommended: deny incoming, allow outgoing.')} />
            <CardContent className="grid gap-4 sm:grid-cols-3">
              <FormField label={t('Koneksi masuk', 'Incoming')}><Select disabled={!d?.installed} value={d?.default_incoming ?? 'deny'} options={policy()} onChange={(e) => void safe(() => defaults.mutateAsync({ incoming: e.target.value }))} /></FormField>
              <FormField label={t('Koneksi keluar', 'Outgoing')}><Select disabled={!d?.installed} value={d?.default_outgoing ?? 'allow'} options={policy()} onChange={(e) => void safe(() => defaults.mutateAsync({ outgoing: e.target.value }))} /></FormField>
              <FormField label={t('Level log', 'Log level')}>
                <Select disabled={!d?.installed} value={d?.logging ?? 'low'} onChange={(e) => void safe(() => logging.mutateAsync({ level: e.target.value }))} options={['off', 'low', 'medium', 'high', 'full'].map((v) => ({ value: v, label: v }))} />
              </FormField>
            </CardContent>
            <CardContent><Button variant="outline" icon={RefreshCw} loading={reload.isPending} disabled={!d?.installed} onClick={() => void safe(() => reload.mutateAsync())}>{t('Muat ulang firewall', 'Reload firewall')}</Button></CardContent>
          </Card>
        </TabsContent>
      </Tabs>
      <RuleDialog open={open} onOpenChange={setOpen} yourIp={d?.your_ip} />
    </div>
  );
}

function RuleDialog({ open, onOpenChange, yourIp }: { open: boolean; onOpenChange: (v: boolean) => void; yourIp?: string }) {
  const form = useForm({ action: 'allow', proto: 'tcp', port: '', source: 'any', comment: '' }, {
    validate: (v) => ({ port: !v.port.trim() && (!v.source.trim() || v.source.trim() === 'any') && { id: 'Isi port atau alamat sumber', en: 'Enter a port or a source address' } }),
  });
  const add = useApiMutation<Record<string, unknown>>({ url: `${B}/rules`, errorToast: false, invalidate: [B, '/api/admin/security/advisor'], success: { id: 'Berhasil menambah aturan firewall', en: 'Firewall rule added successfully' } });
  return (
    <FormDialog open={open} onOpenChange={(v) => { onOpenChange(v); if (!v) form.reset(); }} icon={Flame} title={t('Tambah aturan firewall', 'Add a firewall rule')}
      description={yourIp ? t(`IP Anda saat ini: ${yourIp}`, `Your current IP: ${yourIp}`) : undefined} submitLabel={t('Tambah aturan', 'Add rule')} submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const body = { action: v.action, proto: v.proto, ...(v.port.trim() ? { port: v.port.trim() } : {}), source: v.source.trim() || 'any', ...(v.comment.trim() ? { comment: v.comment.trim() } : {}) };
        const r = await withForce((force) => add.mutateAsync({ ...body, ...(force ? { force: true } : {}) }), { title: t('Aturan ini bisa memutus koneksi Anda', 'This rule could cut your connection'), confirmLabel: t('Tetap tambahkan', 'Add anyway') });
        if (r !== undefined) { onOpenChange(false); form.reset(); }
      })}>
      <div className="grid gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label={t('Tindakan', 'Action')} error={form.errors.action}><Select value={form.values.action} onChange={(e) => form.setValue('action', e.target.value)} options={Object.entries(ACTION_LABEL).map(([value, l]) => ({ value, label: tm(l) }))} /></FormField>
          <FormField label={t('Protokol', 'Protocol')} error={form.errors.proto}><Select value={form.values.proto} onChange={(e) => form.setValue('proto', e.target.value)} options={[{ value: 'tcp', label: 'TCP' }, { value: 'udp', label: 'UDP' }, { value: 'any', label: t('Keduanya', 'Any') }]} /></FormField>
        </div>
        <FormField label="Port" error={form.errors.port} hint={t('Satu port (22) atau rentang (30000:30100, wajib TCP/UDP). Kosongkan untuk semua port.', 'One port (22) or a range (30000:30100, needs TCP/UDP). Leave empty for all ports.')}>
          <Input mono placeholder="443" {...form.bind('port')} />
        </FormField>
        <FormField label={t('Dari alamat', 'From address')} error={form.errors.source} hint={t('"any" untuk semua, atau satu IP / CIDR seperti 203.0.113.0/24.', '"any" for everyone, or one IP / CIDR like 203.0.113.0/24.')}>
          <Input mono {...form.bind('source')} />
        </FormField>
        <FormField label={t('Catatan', 'Comment')} optional error={form.errors.comment}><Input maxLength={80} {...form.bind('comment')} /></FormField>
      </div>
    </FormDialog>
  );
}
