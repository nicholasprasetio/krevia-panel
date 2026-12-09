import { Activity, Globe, KeyRound, ListTree, Plus, Router, ShieldAlert, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Badge, Button, confirm, DataTable, FormDialog, FormField, Input, PageHeader, Select, StatCard, Switch, Textarea, type Column } from '@/components/ui';
import { formatRelative } from '@/lib/format';
import { t } from '@/lib/i18n';
import { isSuperAdmin, useMe } from '@/lib/auth';
import { adminPath } from '@/lib/modules';
import { useApi, useApiMutation, useListQuery } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { checkDomain, checkIp, dnssecLabel, healthLabel, healthTone, requiredMsg, type DnsZone } from '../api';

interface Overview {
  zones: number;
  records: number;
  signed_zones: number;
  ddns_entries: number;
  unhealthy: number;
  rebuild_pending: boolean;
}

/** Admin: all DNS zones with overview, filters, add zone. */
export default function AdminZones() {
  const me = useMe();
  const sa = isSuperAdmin(me);
  const nav = useNavigate();
  const { data: ov, isLoading: ovLoading } = useApi<Overview>('/api/admin/dns/overview');
  const list = useListQuery<DnsZone>('/api/admin/dns/zones', { perPage: 25, sort: 'name', order: 'asc', filter: '' });
  const [createOpen, setCreateOpen] = useState(false);
  const filter = String(list.params.filter ?? '');

  const del = useApiMutation<{ z: DnsZone; force: boolean }>({
    method: 'DELETE',
    url: ({ z, force }) => `/api/admin/dns/zones/${z.id}${force ? '?force=1' : ''}`,
    invalidate: ['/api/admin/dns'],
    errorToast: false,
    success: { id: 'Berhasil menghapus zona', en: 'Zone deleted' },
  });

  function setFilter(f: string) {
    list.setParams({ filter: f, dnssec: f === 'dnssec' ? 1 : undefined, status: f === 'unhealthy' ? 'unhealthy' : undefined, server: f === 'server' ? 1 : undefined });
  }

  const columns: Column<DnsZone>[] = [
    {
      key: 'name',
      header: t('Zona', 'Zone'),
      sortable: true,
      primary: true,
      render: (z) => <span className="break-all font-mono text-sm font-medium text-fg">{z.name}</span>,
    },
    {
      key: 'account',
      header: t('Akun', 'Account'),
      sortable: true,
      render: (z) => (z.account ? <div><div className="text-sm">{z.account.username}</div>{z.owner && <div className="text-xs text-fg-subtle">{z.owner.name}</div>}</div> : <Badge tone="info">{t('Zona server', 'Server zone')}</Badge>),
    },
    { key: 'records', header: t('Record', 'Records'), sortable: true, align: 'right', hideOnMobile: true, render: (z) => z.record_count ?? z.records?.total ?? 0 },
    {
      key: 'health',
      header: t('Kesehatan', 'Health'),
      render: (z) => (z.health ? <Badge tone={healthTone(z.health.status)} dot>{healthLabel(z.health.status)}</Badge> : <span className="text-xs text-fg-subtle">{t('Belum dicek', 'Not checked')}</span>),
    },
    {
      key: 'dnssec',
      header: 'DNSSEC',
      hideBelowLg: true,
      render: (z) => (z.dnssec?.enabled ? <Badge tone={z.dnssec.state === 'active' ? 'success' : 'warning'} icon={KeyRound}>{dnssecLabel(z.dnssec.state)}</Badge> : <span className="text-xs text-fg-subtle">—</span>),
    },
    { key: 'updated', header: t('Diubah', 'Updated'), sortable: true, hideBelowLg: true, render: (z) => <span className="text-sm text-fg-muted">{formatRelative(z.updated_at)}</span> },
  ];

  const chips = [
    { v: '', label: t('Semua', 'All') },
    { v: 'unhealthy', label: t('Bermasalah', 'Unhealthy') },
    { v: 'dnssec', label: 'DNSSEC' },
    ...(sa ? [{ v: 'server', label: t('Zona server', 'Server zones') }] : []),
  ];

  return (
    <div className="grid min-w-0 grid-cols-1 gap-6">
      <PageHeader
        icon={Globe}
        title={t('Zona DNS', 'DNS Zones')}
        description={t('Semua zona DNS di server ini. Buka zona untuk mengubah record, DNSSEC, dan kesehatannya.', 'All DNS zones on this server. Open a zone to edit its records, DNSSEC and health.')}
        actions={<Button icon={Plus} onClick={() => setCreateOpen(true)}>{t('Tambah zona', 'Add zone')}</Button>}
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label={t('Zona', 'Zones')} value={ov?.zones ?? 0} icon={Globe} loading={ovLoading} hint={t(`${ov?.signed_zones ?? 0} memakai DNSSEC`, `${ov?.signed_zones ?? 0} use DNSSEC`)} />
        <StatCard label={t('Record', 'Records')} value={ov?.records ?? 0} icon={ListTree} tone="info" loading={ovLoading} hint={t('Di semua zona', 'Across all zones')} />
        <StatCard label={t('Bermasalah', 'Unhealthy')} value={ov?.unhealthy ?? 0} icon={ShieldAlert} tone={ov?.unhealthy ? 'danger' : 'success'} loading={ovLoading} hint={t('Zona dengan masalah DNS', 'Zones with DNS problems')} />
        <StatCard label="Dynamic DNS" value={ov?.ddns_entries ?? 0} icon={Router} tone="neutral" loading={ovLoading} hint={t('Host dengan IP dinamis', 'Hosts with a dynamic IP')} />
      </div>
      {ov?.rebuild_pending && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm text-fg">
          <span className="flex items-center gap-2"><Activity className="size-4 text-warning" aria-hidden />{t('Nameserver diganti. Zona lama masih memakai nameserver lama sampai Anda menjalankan pembaruan.', 'Nameservers were changed. Existing zones still use the old ones until you run the rebuild.')}</span>
          {sa && <Button size="sm" variant="outline" to={adminPath('dns/nameservers')}>{t('Buka pengaturan nameserver', 'Open nameserver settings')}</Button>}
        </div>
      )}
      <DataTable
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari zona, akun, atau pemilik…', 'Search zone, account or owner…')}
        rowHref={(z) => adminPath(`dns/zones/${z.id}`)}
        toolbar={
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('Filter', 'Filter')}>
            {chips.map((c) => (
              <Button key={c.v} size="sm" variant={filter === c.v ? 'secondary' : 'ghost'} aria-pressed={filter === c.v} onClick={() => setFilter(c.v)}>
                {c.label}
              </Button>
            ))}
          </div>
        }
        rowActions={(z) => [
          { label: t('Buka zona', 'Open zone'), icon: ListTree, onSelect: () => nav(adminPath(`dns/zones/${z.id}`)) },
          {
            label: t('Hapus zona', 'Delete zone'),
            icon: Trash2,
            danger: true,
            separator: true,
            onSelect: () =>
              void confirm({
                title: t(`Hapus zona ${z.name}?`, `Delete zone ${z.name}?`),
                description: t('Domain berhenti menyala (website dan email tidak akan ditemukan) sampai zona dibuat ulang. Tidak bisa dibatalkan.', 'The domain goes dark (website and email cannot be found) until the zone is recreated. This cannot be undone.'),
                danger: true,
                typeToConfirm: z.name,
                confirmLabel: t('Hapus zona', 'Delete zone'),
                onConfirm: () => forceDelete(z),
              }),
          },
        ]}
        empty={{
          icon: Globe,
          title: t('Belum ada zona', 'No zones yet'),
          description: t('Zona dibuat otomatis saat domain ditambahkan ke akun hosting. Anda juga bisa membuatnya manual.', 'Zones are created automatically when a domain is added to a hosting account. You can also create one manually.'),
          action: <Button icon={Plus} onClick={() => setCreateOpen(true)}>{t('Tambah zona', 'Add zone')}</Button>,
        }}
      />
      <CreateZoneDialog open={createOpen} onOpenChange={setCreateOpen} sa={sa} onCreated={(z) => nav(adminPath(`dns/zones/${z.id}`))} />
    </div>
  );

  async function forceDelete(z: DnsZone) {
    try {
      await del.mutateAsync({ z, force: false });
    } catch (e: any) {
      if (e?.status === 409) {
        const ok = await confirm({
          title: t('Zona ini milik domain hosting', 'This zone belongs to a hosting domain'),
          description: t('Menghapusnya memutus website dan email domain tersebut. Hapus paksa?', 'Deleting it cuts off that domain’s website and email. Force delete?'),
          danger: true,
          confirmLabel: t('Hapus paksa', 'Force delete'),
          onConfirm: () => del.mutateAsync({ z, force: true }),
        });
        if (!ok) throw e;
        return;
      }
      throw e;
    }
  }
}

interface AccountOpt {
  id: number;
  username: string;
  primary_domain?: string;
}

function CreateZoneDialog({ open, onOpenChange, sa, onCreated }: { open: boolean; onOpenChange: (v: boolean) => void; sa: boolean; onCreated: (z: DnsZone) => void }) {
  const accounts = useApi<{ items: AccountOpt[] }>(open ? '/api/admin/accounts' : null, { params: { perPage: 200 } });
  const form = useForm(
    { name: '', account_id: '', ip: '', template: true, import_content: '' },
    { validate: (v) => ({ name: checkDomain(v.name), ip: checkIp(v.ip), account_id: !sa && !v.account_id ? requiredMsg() : undefined }) },
  );
  const create = useApiMutation<any, DnsZone>({ url: '/api/admin/dns/zones', invalidate: ['/api/admin/dns'], errorToast: false, success: { id: 'Berhasil membuat zona', en: 'Zone created' } });
  const opts = accounts.data?.items ?? [];
  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => {
        onOpenChange(v);
        if (!v) form.reset();
      }}
      icon={Globe}
      size="lg"
      title={t('Tambah zona DNS', 'Add DNS zone')}
      submitLabel={t('Buat zona', 'Create zone')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const body: Record<string, unknown> = { name: v.name.trim().toLowerCase(), template: v.template };
        if (v.account_id) body.account_id = Number(v.account_id);
        if (v.ip.trim()) body.ip = v.ip.trim();
        if (v.import_content.trim()) body.import_content = v.import_content;
        const z = await create.mutateAsync(body);
        onOpenChange(false);
        form.reset();
        onCreated(z);
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Nama zona', 'Zone name')} hint={t('Contoh: tokoandi.id', 'Example: tokoandi.id')} error={form.errors.name} required>
          <Input mono autoFocus placeholder="contoh.com" {...form.bind('name')} />
        </FormField>
        <FormField
          label={t('Akun hosting', 'Hosting account')}
          hint={sa ? t('Kosongkan untuk zona server, mis. domain nameserver.', 'Leave empty for a server zone, e.g. the nameserver domain.') : undefined}
          error={form.errors.account_id}
          required={!sa}
        >
          {opts.length > 0 ? (
            <Select
              value={String(form.values.account_id)}
              onChange={(e) => form.setValue('account_id', e.target.value)}
              placeholder={sa ? t('Zona server (tanpa akun)', 'Server zone (no account)') : t('Pilih akun', 'Choose an account')}
              options={opts.map((a) => ({ value: String(a.id), label: a.primary_domain ? `${a.username} — ${a.primary_domain}` : a.username }))}
            />
          ) : (
            <Input type="number" min={1} placeholder="ID" {...form.bind('account_id')} />
          )}
        </FormField>
        <FormField label={t('Alamat IP website', 'Website IP address')} optional hint={t('Dipakai untuk record A dari template. Kosong = IP server ini.', 'Used for the template A records. Empty = this server’s IP.')} error={form.errors.ip}>
          <Input mono placeholder="103.150.10.20" {...form.bind('ip')} />
        </FormField>
        <Switch checked={form.values.template} onCheckedChange={(v) => form.setValue('template', v)} label={t('Pakai template DNS', 'Use the DNS template')} description={t('Matikan untuk hanya membuat record NS.', 'Turn off to create only the NS records.')} />
        <FormField label={t('Impor file zona', 'Import a zone file')} error={form.errors.import_content} optional>
          <Textarea mono rows={4} placeholder="$ORIGIN contoh.com.&#10;@ 3600 IN A 192.0.2.1" {...form.bind('import_content')} />
        </FormField>
      </div>
    </FormDialog>
  );
}

