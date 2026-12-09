import { Clock, Globe, Network as NetworkIcon, RefreshCw, Router, Server } from 'lucide-react';
import { useState } from 'react';
import {
  Alert, Badge, Button, confirm, DataTable, ErrorState, FormField, Input, KeyValueList, PageHeader, PageLoader, Section, SectionStack,
  Select, Switch, Tabs, TabsContent, TabsList, TabsTrigger, Textarea, type Column,
} from '@/components/ui';
import { t, tm, type Msg } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { ADMIN } from '../api';

const lines = (s: string) => s.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);

function Warnings({ items }: { items: Msg[] }) {
  if (!items.length) return null;
  return (
    <Alert tone="warning" title={t('Perlu tindak lanjut', 'Follow-up needed')}>
      <ul className="list-disc pl-4">
        {items.map((w, i) => (
          <li key={i}>{tm(w)}</li>
        ))}
      </ul>
    </Alert>
  );
}

// ------------------------------------------------------------------ hostname
function HostnameSection() {
  const q = useApi<{ hostname: string; system_hostname: string; ip_address: string }>(`${ADMIN}/hostname`);
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <PageLoader />;
  return <HostnameForm initial={q.data} />;
}

function HostnameForm({ initial }: { initial: { hostname: string; system_hostname: string; ip_address: string } }) {
  const form = useForm({ hostname: initial.hostname });
  const [warnings, setWarnings] = useState<Msg[]>([]);
  const save = useApiMutation<{ hostname: string }, { hostname: string; previous: string; warnings: Msg[] }>({
    method: 'PUT',
    url: `${ADMIN}/hostname`,
    invalidate: [`${ADMIN}/hostname`, `${ADMIN}/info`, `${ADMIN}/reboot`],
    errorToast: false,
    success: { id: 'Berhasil mengubah hostname', en: 'Hostname changed successfully' },
  });
  const mismatch = initial.system_hostname && initial.system_hostname !== initial.hostname;
  return (
    <Section
      title="Hostname"
      description={t('Nama lengkap server ini, mis. server1.domainanda.id. Dipakai oleh email dan sertifikat SSL panel.', 'The full name of this server, e.g. server1.yourdomain.com. Used by mail and the panel SSL certificate.')}
      footer={
        <Button
          loading={form.submitting}
          disabled={form.values.hostname.trim() === initial.hostname}
          onClick={form.handleSubmit(async (v) => {
            if (!v.hostname.trim()) {
              form.setError('hostname', t('Isi hostname server', 'Enter the server hostname'));
              return;
            }
            const ok = await confirm({
              title: t(`Ubah hostname ke ${v.hostname.trim()}?`, `Change hostname to ${v.hostname.trim()}?`),
              description: t('Hostname baru perlu record A (dan PTR) yang mengarah ke IP server, dan SSL panel mungkin perlu diterbitkan ulang. Pengaturan Postfix ikut diperbarui.', 'The new hostname needs an A (and PTR) record pointing to the server IP, and the panel SSL may need to be reissued. Postfix settings are updated too.'),
              confirmLabel: t('Ubah hostname', 'Change hostname'),
            });
            if (!ok) return;
            const res = await save.mutateAsync({ hostname: v.hostname.trim() });
            setWarnings(res.warnings ?? []);
            form.reset({ hostname: res.hostname });
          })}
        >
          {t('Simpan hostname', 'Save hostname')}
        </Button>
      }
    >
      <div className="grid max-w-xl gap-4">
        <FormField label="Hostname" error={form.errors.hostname} hint={t('Huruf kecil, angka, dan tanda hubung; minimal dua bagian.', 'Lowercase letters, digits and hyphens; at least two labels.')} required>
          <Input mono autoComplete="off" {...form.bind('hostname')} />
        </FormField>
        <KeyValueList dense items={[{ label: t('IP server', 'Server IP'), value: initial.ip_address, mono: true, copy: initial.ip_address }]} />
        {mismatch && <Alert tone="warning">{t(`Hostname sistem saat ini (${initial.system_hostname}) berbeda dengan pengaturan panel.`, `The system hostname (${initial.system_hostname}) differs from the panel setting.`)}</Alert>}
        <Warnings items={warnings} />
      </div>
    </Section>
  );
}

// ------------------------------------------------------------------ nameservers
interface Ns { ns1: string; ns2: string; ns1_ip: string; ns2_ip: string }
function NameserversSection() {
  const q = useApi<Ns>(`${ADMIN}/nameservers`);
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <PageLoader />;
  return <NameserversForm initial={q.data} />;
}

function NameserversForm({ initial }: { initial: Ns }) {
  const norm = (n: Ns): Ns => ({ ns1: n.ns1 ?? '', ns2: n.ns2 ?? '', ns1_ip: n.ns1_ip ?? '', ns2_ip: n.ns2_ip ?? '' });
  const form = useForm(norm(initial));
  const [warnings, setWarnings] = useState<Msg[]>([]);
  const save = useApiMutation<Ns, Ns & { warnings: Msg[] }>({
    method: 'PUT',
    url: `${ADMIN}/nameservers`,
    invalidate: [`${ADMIN}/nameservers`],
    errorToast: false,
    success: { id: 'Berhasil menyimpan nameserver', en: 'Nameservers saved' },
  });
  return (
    <Section
      title={t('Nameserver', 'Nameservers')}
      description={t('Nameserver yang ditampilkan kepada pelanggan untuk diarahkan di registrar domain mereka.', 'The nameservers shown to customers to point their domain at the registrar.')}
      footer={
        <Button
          loading={form.submitting}
          disabled={!form.dirty}
          onClick={form.handleSubmit(async (v) => {
            const res = await save.mutateAsync({ ns1: v.ns1.trim(), ns2: v.ns2.trim(), ns1_ip: v.ns1_ip.trim(), ns2_ip: v.ns2_ip.trim() });
            setWarnings(res.warnings ?? []);
            form.reset(norm(res));
          })}
        >
          {t('Simpan nameserver', 'Save nameservers')}
        </Button>
      }
    >
      <div className="grid max-w-2xl gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label="Nameserver 1" error={form.errors.ns1} required>
            <Input mono placeholder="ns1.domainanda.id" {...form.bind('ns1')} />
          </FormField>
          <FormField label={t('IP Nameserver 1', 'Nameserver 1 IP')} error={form.errors.ns1_ip} optional>
            <Input mono placeholder="103.150.10.20" {...form.bind('ns1_ip')} />
          </FormField>
          <FormField label="Nameserver 2" error={form.errors.ns2} required>
            <Input mono placeholder="ns2.domainanda.id" {...form.bind('ns2')} />
          </FormField>
          <FormField label={t('IP Nameserver 2', 'Nameserver 2 IP')} error={form.errors.ns2_ip} optional>
            <Input mono placeholder="103.150.10.21" {...form.bind('ns2_ip')} />
          </FormField>
        </div>
        <p className="text-sm text-fg-muted">{t('Zona DNS yang sudah ada tidak ditulis ulang; hanya pengaturan default untuk domain baru yang berubah.', 'Existing DNS zones are not rewritten; only the defaults for new domains change.')}</p>
        <Warnings items={warnings} />
      </div>
    </Section>
  );
}

// ------------------------------------------------------------------ time
interface TimeInfo {
  utc: string; time: string; local_time: string; timezone: string; utc_offset: string;
  ntp_enabled: boolean; ntp_synchronized: boolean; ntp_servers: string[]; timezones: string[];
}
function TimeSection() {
  const q = useApi<TimeInfo>(`${ADMIN}/time`, { refetchInterval: 30_000 });
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <PageLoader />;
  return <TimeForm data={q.data} />;
}

function TimeForm({ data }: { data: TimeInfo }) {
  const mk = (d: TimeInfo) => ({ timezone: d.timezone, ntp_enabled: d.ntp_enabled, ntp_servers: d.ntp_servers.join('\n') });
  const form = useForm(mk(data));
  const save = useApiMutation<{ timezone: string; ntp_enabled: boolean; ntp_servers: string[] }, TimeInfo>({
    method: 'PUT',
    url: `${ADMIN}/time`,
    invalidate: [`${ADMIN}/time`, `${ADMIN}/info`],
    errorToast: false,
    success: { id: 'Berhasil menyimpan pengaturan waktu', en: 'Time settings saved' },
  });
  const sync = useApiMutation({ url: `${ADMIN}/time/sync`, invalidate: [`${ADMIN}/time`, `${ADMIN}/info`], success: { id: 'Berhasil menyinkronkan waktu', en: 'Time synchronised' } });
  return (
    <Section
      title={t('Zona waktu & sinkronisasi waktu', 'Time zone & time sync')}
      description={t('Waktu yang benar penting untuk log, cron, sertifikat SSL, dan email.', 'A correct clock matters for logs, cron, SSL certificates and email.')}
      footer={
        <div className="flex flex-wrap gap-2">
          <Button
            loading={form.submitting}
            disabled={!form.dirty}
            onClick={form.handleSubmit(async (v) => {
              const res = await save.mutateAsync({ timezone: v.timezone, ntp_enabled: v.ntp_enabled, ntp_servers: lines(v.ntp_servers) });
              form.reset(mk(res));
            })}
          >
            {t('Simpan', 'Save')}
          </Button>
          <Button variant="outline" icon={RefreshCw} loading={sync.isPending} onClick={() => sync.mutate(undefined)}>
            {t('Sinkronkan sekarang', 'Sync now')}
          </Button>
        </div>
      }
    >
      <div className="grid max-w-2xl gap-4">
        <KeyValueList
          dense
          columns={2}
          items={[
            { label: t('Waktu lokal', 'Local time'), value: data.local_time ?? data.time },
            { label: 'UTC', value: data.utc, mono: true },
            { label: t('Selisih UTC', 'UTC offset'), value: data.utc_offset, mono: true },
            { label: t('Status sinkron', 'Sync status'), value: data.ntp_synchronized ? <Badge tone="success" dot>{t('Tersinkron', 'Synchronised')}</Badge> : <Badge tone="warning" dot>{t('Belum sinkron', 'Not synchronised')}</Badge> },
          ]}
        />
        <FormField label={t('Zona waktu', 'Time zone')} error={form.errors.timezone}>
          <Select options={data.timezones.map((z) => ({ value: z, label: z }))} {...form.bind('timezone')} />
        </FormField>
        <Switch {...form.bindCheck('ntp_enabled')} label={t('Sinkronkan waktu otomatis (NTP)', 'Sync time automatically (NTP)')} description={t('Disarankan tetap aktif.', 'Recommended to keep on.')} />
        <FormField label={t('Server NTP', 'NTP servers')} error={form.errors.ntp_servers} hint={t('Satu server per baris (maks. 8).', 'One server per line (max 8).')}>
          <Textarea mono rows={3} {...form.bind('ntp_servers')} />
        </FormField>
      </div>
    </Section>
  );
}

// ------------------------------------------------------------------ resolvers
interface Resolvers { nameservers: string[]; search: string[]; source: string }
function ResolversSection() {
  const q = useApi<Resolvers>(`${ADMIN}/resolvers`);
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <PageLoader />;
  return <ResolversForm data={q.data} />;
}

function ResolversForm({ data }: { data: Resolvers }) {
  const mk = (d: Resolvers) => ({ nameservers: d.nameservers.join('\n'), search: d.search.join('\n'), verify: true });
  const form = useForm(mk(data));
  const [verified, setVerified] = useState<boolean | null | undefined>(undefined);
  const save = useApiMutation<{ nameservers: string[]; search: string[]; verify: boolean }, Resolvers & { verified: boolean | null }>({
    method: 'PUT',
    url: `${ADMIN}/resolvers`,
    invalidate: [`${ADMIN}/resolvers`],
    errorToast: false,
    success: { id: 'Berhasil menyimpan resolver DNS', en: 'DNS resolvers saved' },
  });
  return (
    <Section
      title={t('Resolver DNS', 'DNS resolvers')}
      description={t('Server DNS yang dipakai server ini untuk mencari alamat domain (mis. saat menerbitkan SSL atau mengirim email).', 'The DNS servers this machine uses to look up domains (for example when issuing SSL or sending mail).')}
      footer={
        <Button
          loading={form.submitting}
          disabled={!form.dirty}
          onClick={form.handleSubmit(async (v) => {
            const res = await save.mutateAsync({ nameservers: lines(v.nameservers), search: lines(v.search), verify: v.verify });
            setVerified(res.verified);
            form.reset({ ...mk(res), verify: v.verify });
          })}
        >
          {t('Simpan resolver', 'Save resolvers')}
        </Button>
      }
    >
      <div className="grid max-w-2xl gap-4">
        <p className="text-sm text-fg-muted">
          {t('Sumber saat ini:', 'Current source:')} <Badge tone="neutral">{data.source === 'panel' ? t('diatur panel', 'managed by the panel') : t('bawaan sistem', 'system default')}</Badge>
        </p>
        <FormField label={t('Alamat resolver', 'Resolver addresses')} error={form.errors.nameservers} hint={t('Satu alamat IP per baris (1-3), mis. 1.1.1.1 atau 8.8.8.8.', 'One IP address per line (1-3), e.g. 1.1.1.1 or 8.8.8.8.')} required>
          <Textarea mono rows={3} {...form.bind('nameservers')} />
        </FormField>
        <FormField label={t('Domain pencarian', 'Search domains')} error={form.errors.search} hint={t('Opsional, satu per baris (maks. 6).', 'Optional, one per line (max 6).')}>
          <Textarea mono rows={2} {...form.bind('search')} />
        </FormField>
        <Switch {...form.bindCheck('verify')} label={t('Uji dulu sebelum dipakai', 'Test before applying')} description={t('Jika resolver baru tidak bisa mencari nama domain, pengaturan lama dikembalikan otomatis.', 'If the new resolvers cannot look up a name, the old settings are restored automatically.')} />
        {verified === true && <Alert tone="success">{t('Resolver baru lolos uji pencarian domain.', 'The new resolvers passed the lookup test.')}</Alert>}
      </div>
    </Section>
  );
}

// ------------------------------------------------------------------ interfaces
interface Iface { name: string; state: string; mac: string; addresses: { address: string; family: 4 | 6; prefix: number }[] }
function InterfacesSection() {
  const q = useApi<{ items: Iface[] }>(`${ADMIN}/interfaces`);
  const columns: Column<Iface>[] = [
    { key: 'name', header: t('Antarmuka', 'Interface'), primary: true, mono: true },
    { key: 'state', header: t('Status', 'State'), render: (r) => <Badge tone={r.state.toLowerCase() === 'up' ? 'success' : 'neutral'} dot>{r.state}</Badge> },
    { key: 'mac', header: 'MAC', mono: true, hideBelowLg: true, render: (r) => r.mac || '—' },
    {
      key: 'addresses',
      header: t('Alamat', 'Addresses'),
      render: (r) => (
        <div className="flex flex-wrap gap-1">
          {r.addresses.length ? r.addresses.map((a) => <Badge key={a.address} outline>{`${a.address}/${a.prefix}`}</Badge>) : '—'}
        </div>
      ),
    },
  ];
  return (
    <Section title={t('Antarmuka jaringan', 'Network interfaces')} description={t('Hanya untuk dilihat. Tambahkan IP baru dari halaman Alamat IP.', 'Read only. Add new IPs from the IP addresses page.')} plain>
      <DataTable<Iface> rows={q.data?.items ?? []} rowKey={(r) => r.name} columns={columns} loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} pageSize={0} empty={{ icon: Router, title: t('Tidak ada antarmuka', 'No interfaces') }} />
    </Section>
  );
}

export default function Network() {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <PageHeader
        icon={NetworkIcon}
        title={t('Hostname & jaringan', 'Hostname & network')}
        description={t('Nama server, nameserver, waktu, dan pengaturan DNS server.', 'Server name, nameservers, time and DNS settings.')}
      />
      <Tabs defaultValue="names">
        <TabsList>
          <TabsTrigger value="names" icon={Server}>{t('Nama server', 'Server names')}</TabsTrigger>
          <TabsTrigger value="time" icon={Clock}>{t('Waktu', 'Time')}</TabsTrigger>
          <TabsTrigger value="resolvers" icon={Globe}>{t('Resolver DNS', 'DNS resolvers')}</TabsTrigger>
          <TabsTrigger value="interfaces" icon={Router}>{t('Antarmuka', 'Interfaces')}</TabsTrigger>
        </TabsList>
        <TabsContent value="names">
          <SectionStack>
            <HostnameSection />
            <NameserversSection />
          </SectionStack>
        </TabsContent>
        <TabsContent value="time"><TimeSection /></TabsContent>
        <TabsContent value="resolvers"><ResolversSection /></TabsContent>
        <TabsContent value="interfaces"><InterfacesSection /></TabsContent>
      </Tabs>
    </div>
  );
}
