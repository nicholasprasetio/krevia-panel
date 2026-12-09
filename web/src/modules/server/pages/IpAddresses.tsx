import { Link2, Link2Off, Network, Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  Alert, Badge, Button, confirm, DataTable, FormDialog, FormField, Input, PageHeader, RadioGroup, Select, StatCard, Switch, type Column,
} from '@/components/ui';
import { can, isSuperAdmin, useMe } from '@/lib/auth';
import { t, tm, type Msg } from '@/lib/i18n';
import { useApi, useApiMutation, useListQuery } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { ADMIN, type IpRow } from '../api';

interface IpList { summary?: { total: number; shared: number; dedicated: number; free_dedicated: number }; main_address?: string }
interface Iface { name: string; state: string; addresses: { address: string; prefix: number; family: number }[] }

export default function IpAddresses() {
  const me = useMe();
  const superAdmin = isSuperAdmin(me);
  const canAssign = can('server.ips');
  const list = useListQuery<IpRow>(`${ADMIN}/ips`, { perPage: 20, status: '' });
  const extra = list.data as unknown as IpList | undefined;
  const sum = extra?.summary;
  const [editing, setEditing] = useState<IpRow | 'new' | null>(null);
  const [assigning, setAssigning] = useState<IpRow | null>(null);

  const remove = useApiMutation<IpRow>({
    method: 'DELETE',
    url: (r) => `${ADMIN}/ips/${r.id}`,
    invalidate: [`${ADMIN}/ips`],
    success: { id: 'Berhasil menghapus alamat IP', en: 'IP address deleted' },
  });
  const release = useApiMutation<IpRow, { warnings?: Msg[] }>({
    url: (r) => `${ADMIN}/ips/${r.id}/release`,
    body: () => ({}),
    invalidate: [`${ADMIN}/ips`],
    success: (res) => {
      res.warnings?.forEach((w) => toast.warning(tm(w)));
      return { id: 'Berhasil melepas IP khusus', en: 'Dedicated IP released' };
    },
  });

  const columns: Column<IpRow>[] = [
    {
      key: 'address',
      header: t('Alamat IP', 'IP address'),
      primary: true,
      sortable: true,
      render: (r) => (
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono font-medium">{r.address}</span>
          <Badge outline>{`IPv${r.version}`}</Badge>
          {r.is_main && <Badge tone="primary">{t('Utama', 'Main')}</Badge>}
        </div>
      ),
    },
    {
      key: 'type',
      header: t('Jenis', 'Type'),
      render: (r) => (r.is_shared ? <Badge tone="info">{t('Bersama', 'Shared')}</Badge> : <Badge tone={r.account_id ? 'success' : 'neutral'}>{r.account_id ? t('Khusus (terpakai)', 'Dedicated (in use)') : t('Khusus (bebas)', 'Dedicated (free)')}</Badge>),
    },
    {
      key: 'account',
      header: t('Dipakai oleh', 'Used by'),
      render: (r) =>
        r.account ? (
          <div>
            <div className="font-medium">{r.account.username}</div>
            <div className="text-xs text-fg-muted">{r.account.primary_domain}</div>
          </div>
        ) : r.is_shared ? (
          <span className="text-fg-muted">{t(`${r.accounts_using} akun`, `${r.accounts_using} accounts`)}</span>
        ) : (
          '—'
        ),
    },
    { key: 'note', header: t('Catatan', 'Note'), hideBelowLg: true, render: (r) => r.note || '—' },
    {
      key: 'interface',
      header: t('Antarmuka', 'Interface'),
      hideBelowLg: true,
      render: (r) => (r.interface ? <span className="font-mono text-xs">{r.interface}{r.prefix != null ? `/${r.prefix}` : ''} {r.present ? '' : '· ' + t('tidak aktif', 'not present')}</span> : <span className="text-fg-muted">{t('Tidak diatur panel', 'Not managed')}</span>),
    },
  ];

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <PageHeader
        icon={Network}
        title={t('Alamat IP', 'IP addresses')}
        description={
          superAdmin
            ? t('Kelola kumpulan IP server. IP khusus bisa diberikan ke akun hosting yang membutuhkannya (mis. toko online).', 'Manage the server IP pool. A dedicated IP can be given to a hosting account that needs one (for example an online shop).')
            : t('Lihat IP khusus yang tersedia dan berikan ke akun pelanggan Anda.', 'See the free dedicated IPs and assign them to your customers.')
        }
        actions={superAdmin ? <Button icon={Plus} onClick={() => setEditing('new')}>{t('Tambah IP', 'Add IP')}</Button> : undefined}
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label={t('Total IP', 'Total IPs')} value={sum?.total ?? '…'} icon={Network} loading={list.isLoading} />
        <StatCard label={t('Bersama', 'Shared')} value={sum?.shared ?? '…'} tone="info" icon={Network} loading={list.isLoading} />
        <StatCard label={t('Khusus', 'Dedicated')} value={sum?.dedicated ?? '…'} tone="primary" icon={Network} loading={list.isLoading} />
        <StatCard label={t('Khusus yang bebas', 'Free dedicated')} value={sum?.free_dedicated ?? '…'} tone="success" icon={Network} hint={extra?.main_address ? t(`IP utama ${extra.main_address}`, `Main IP ${extra.main_address}`) : undefined} loading={list.isLoading} />
      </div>
      <DataTable<IpRow>
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari IP, catatan, akun…', 'Search IP, note, account…')}
        toolbar={
          <Select
            aria-label={t('Filter jenis IP', 'Filter by IP type')}
            className="sm:w-52"
            value={String(list.params.status ?? '')}
            onChange={(e) => list.setParams({ status: e.target.value })}
            placeholder={t('Semua IP', 'All IPs')}
            options={[
              { value: 'shared', label: t('Bersama', 'Shared') },
              { value: 'dedicated', label: t('Khusus', 'Dedicated') },
              { value: 'free', label: t('Khusus yang bebas', 'Free dedicated') },
              { value: 'assigned', label: t('Sedang dipakai akun', 'Assigned to an account') },
            ]}
          />
        }
        rowActions={(r) => [
          { label: t('Berikan ke akun', 'Assign to account'), icon: Link2, hidden: !canAssign || r.is_shared || r.version !== 4 || !!r.account_id, onSelect: () => setAssigning(r) },
          {
            label: t('Lepas dari akun', 'Release from account'),
            icon: Link2Off,
            hidden: !canAssign || !r.account_id,
            onSelect: () =>
              void confirm({
                title: t(`Lepas ${r.address} dari ${r.account?.username}?`, `Release ${r.address} from ${r.account?.username}?`),
                description: t('Akun kembali memakai IP bersama utama dan record A di zona DNS-nya ikut dipindahkan. Website bisa tidak terjangkau sebentar sampai DNS menyebar.', 'The account goes back to the main shared IP and the A records in its DNS zones are moved. The site may be briefly unreachable until DNS propagates.'),
                confirmLabel: t('Lepas IP', 'Release IP'),
                onConfirm: () => release.mutateAsync(r),
              }),
          },
          { label: t('Ubah', 'Edit'), icon: Pencil, hidden: !superAdmin, onSelect: () => setEditing(r) },
          {
            label: t('Hapus', 'Delete'),
            icon: Trash2,
            danger: true,
            separator: true,
            hidden: !superAdmin || r.is_main,
            disabled: !!r.account_id || r.accounts_using > 0,
            onSelect: () =>
              void confirm({
                title: t(`Hapus ${r.address} dari kumpulan IP?`, `Delete ${r.address} from the pool?`),
                description: t('Alamat ini juga dilepas dari antarmuka jaringan server jika dipasang oleh panel. Tidak bisa dibatalkan.', 'The address is also removed from the server network interface if the panel configured it. This cannot be undone.'),
                danger: true,
                confirmLabel: t('Hapus', 'Delete'),
                typeToConfirm: r.address,
                onConfirm: () => remove.mutateAsync(r),
              }),
          },
        ]}
        empty={{
          icon: Network,
          title: t('Belum ada alamat IP', 'No IP addresses yet'),
          description: t('Tambahkan IP tambahan dari penyedia server Anda agar bisa diberikan sebagai IP khusus.', 'Add extra IPs from your server provider so they can be handed out as dedicated IPs.'),
          action: superAdmin ? <Button icon={Plus} onClick={() => setEditing('new')}>{t('Tambah IP', 'Add IP')}</Button> : undefined,
        }}
      />
      {superAdmin && <IpDialog target={editing} onClose={() => setEditing(null)} />}
      <AssignDialog ip={assigning} onClose={() => setAssigning(null)} />
    </div>
  );
}

function IpDialog({ target, onClose }: { target: IpRow | 'new' | null; onClose: () => void }) {
  const isNew = target === 'new';
  const row = target && target !== 'new' ? target : null;
  const open = target !== null;
  const form = useForm({ address: '', mode: 'shared', note: '', configure: false, interface: '', prefix: '' });
  const ifaces = useApi<{ items: Iface[] }>(open ? `${ADMIN}/interfaces` : null);
  useEffect(() => {
    if (!target) return;
    form.reset({
      address: row?.address ?? '',
      mode: row ? (row.is_shared ? 'shared' : 'dedicated') : 'shared',
      note: row?.note ?? '',
      configure: !!row?.bound,
      interface: row?.interface ?? '',
      prefix: row?.prefix != null ? String(row.prefix) : '',
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);
  const save = useApiMutation<Record<string, unknown>>({
    method: isNew ? 'POST' : 'PATCH',
    url: isNew ? `${ADMIN}/ips` : `${ADMIN}/ips/${row?.id}`,
    invalidate: [`${ADMIN}/ips`],
    errorToast: false,
    success: isNew ? { id: 'Berhasil menambah alamat IP', en: 'IP address added' } : { id: 'Berhasil menyimpan alamat IP', en: 'IP address saved' },
  });
  const locked = !!row?.is_main;
  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => !v && onClose()}
      icon={Network}
      title={isNew ? t('Tambah alamat IP', 'Add IP address') : t(`Ubah ${row?.address}`, `Edit ${row?.address}`)}
      submitLabel={isNew ? t('Tambah', 'Add') : t('Simpan', 'Save')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const body: Record<string, unknown> = { note: v.note.trim(), is_shared: v.mode === 'shared' };
        if (isNew) body.address = v.address.trim();
        if (!isNew && !locked && !v.configure && row?.bound) body.configure = false;
        if (v.configure) {
          body.configure = true;
          if (v.interface) body.interface = v.interface;
          if (v.prefix) body.prefix = Number(v.prefix);
        }
        if (locked) delete body.is_shared;
        await save.mutateAsync(body);
        onClose();
      })}
    >
      <div className="grid gap-4">
        {isNew && (
          <FormField label={t('Alamat IP', 'IP address')} error={form.errors.address} hint={t('IPv4 atau IPv6 yang sudah dirutekan ke server ini.', 'An IPv4 or IPv6 address already routed to this server.')} required>
            <Input mono autoFocus placeholder="103.150.10.22" {...form.bind('address')} />
          </FormField>
        )}
        {locked ? (
          <Alert tone="info">{t('Ini IP utama server: selalu bersama dan tidak bisa dihapus.', 'This is the main server IP: always shared and cannot be deleted.')}</Alert>
        ) : (
          <FormField label={t('Jenis', 'Type')} error={form.errors.is_shared}>
            <RadioGroup
              variant="cards"
              columns={2}
              value={form.values.mode}
              onValueChange={(v) => form.setValue('mode', v)}
              options={[
                { value: 'shared', label: t('Bersama', 'Shared'), description: t('Dipakai banyak akun.', 'Used by many accounts.') },
                { value: 'dedicated', label: t('Khusus', 'Dedicated'), description: t('Untuk satu akun saja.', 'For a single account.') },
              ]}
            />
          </FormField>
        )}
        <FormField label={t('Catatan', 'Note')} error={form.errors.note} optional>
          <Input placeholder={t('mis. IP khusus toko online', 'e.g. dedicated IP for the online shop')} {...form.bind('note')} />
        </FormField>
        {!locked && (
          <>
            <Switch
              {...form.bindCheck('configure')}
              label={t('Pasang ke antarmuka jaringan server', 'Bind to a server network interface')}
              description={t('Aktifkan jika alamat ini belum terpasang di server. Perubahan disimpan lewat netplan.', 'Turn on if the address is not yet configured on the server. Persisted through netplan.')}
            />
            {form.values.configure && (
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label={t('Antarmuka', 'Interface')} error={form.errors.interface} optional>
                  <Select
                    placeholder={t('Otomatis (antarmuka pertama)', 'Automatic (first interface)')}
                    options={(ifaces.data?.items ?? []).filter((i) => i.name !== 'lo').map((i) => ({ value: i.name, label: `${i.name} (${i.state})` }))}
                    {...form.bind('interface')}
                  />
                </FormField>
                <FormField label="Prefix" error={form.errors.prefix} hint={t('Kosongkan untuk otomatis.', 'Leave empty for automatic.')} optional>
                  <Input type="number" min={1} max={128} {...form.bind('prefix')} />
                </FormField>
              </div>
            )}
          </>
        )}
      </div>
    </FormDialog>
  );
}

function AssignDialog({ ip, onClose }: { ip: IpRow | null; onClose: () => void }) {
  const open = !!ip;
  const accounts = useApi<{ items: { id: number; username: string; primary_domain: string }[] }>(open ? '/api/admin/accounts' : null, { params: { perPage: 100, status: 'active', sort: 'username', order: 'asc' } });
  const form = useForm({ account_id: '' });
  const assign = useApiMutation<{ account_id: number }, { warnings?: Msg[] }>({
    url: `${ADMIN}/ips/${ip?.id}/assign`,
    invalidate: [`${ADMIN}/ips`],
    errorToast: false,
    success: (res) => {
      res.warnings?.forEach((w) => toast.warning(tm(w)));
      return { id: 'Berhasil memberikan IP khusus ke akun', en: 'Dedicated IP assigned to the account' };
    },
  });
  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => {
        if (!v) {
          onClose();
          form.reset();
        }
      }}
      icon={Link2}
      title={t(`Berikan ${ip?.address ?? ''} ke akun`, `Assign ${ip?.address ?? ''} to an account`)}
      description={t('Record A di zona DNS akun yang memakai IP lama dipindahkan ke IP ini, dan konfigurasi website dibangun ulang.', 'A records in the account DNS zones that use the old IP move to this IP, and the website configuration is rebuilt.')}
      submitLabel={t('Berikan IP', 'Assign IP')}
      submitting={form.submitting}
      submitDisabled={!form.values.account_id}
      onSubmit={form.handleSubmit(async (v) => {
        await assign.mutateAsync({ account_id: Number(v.account_id) });
        onClose();
        form.reset();
      })}
    >
      <FormField label={t('Akun hosting', 'Hosting account')} error={form.errors.account_id} required>
        <Select
          placeholder={accounts.isLoading ? t('Memuat akun…', 'Loading accounts…') : t('Pilih akun…', 'Choose an account…')}
          options={(accounts.data?.items ?? []).map((a) => ({ value: String(a.id), label: `${a.username} · ${a.primary_domain}` }))}
          {...form.bind('account_id')}
        />
      </FormField>
    </FormDialog>
  );
}
