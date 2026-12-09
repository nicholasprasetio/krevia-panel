import { Pencil, Plus, RefreshCw, Router, Trash2, Wifi } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Alert, Badge, Button, CodeBlock, confirm, CopyButton, DataTable, Dialog, ErrorState, FormDialog, FormField, Input, PageHeader, RadioGroup, ReadonlyField, Select, Switch, UsageMeter, type Column } from '@/components/ui';
import { formatDateTime, formatRelative } from '@/lib/format';
import { t } from '@/lib/i18n';
import { hostingPath, useAccount, useAccountId } from '@/lib/modules';
import { errorMessage } from '@/lib/api';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { ttlLabel, type Ddns } from '../api';

interface DdnsList {
  items: Ddns[];
  limit: { used: number; max: number };
  zones: { id: number; name: string }[];
  url_template: string;
}

/** Hosting: Dynamic DNS hosts (keep a name pointed at a changing home/office IP). */
export default function DynamicDns() {
  const accountId = useAccountId();
  const base = `/api/accounts/${accountId}/dns/ddns`;
  const { data, isLoading, error, refetch } = useApi<DdnsList>(base);
  const [createOpen, setCreateOpen] = useState(false);
  const [reveal, setReveal] = useState<Ddns | null>(null);
  const [usage, setUsage] = useState<Ddns | null>(null);
  const [editing, setEditing] = useState<Ddns | null>(null);

  const patch = useApiMutation<{ id: number; enabled?: boolean; ttl?: number; description?: string }>({
    method: 'PATCH',
    url: (v) => `${base}/${v.id}`,
    body: ({ id: _id, ...rest }) => rest,
    invalidate: [base],
    success: { id: 'Berhasil menyimpan Dynamic DNS', en: 'Dynamic DNS saved' },
  });
  const rotate = useApiMutation<Ddns, Ddns>({
    url: (d) => `${base}/${d.id}/rotate`,
    body: () => ({}),
    invalidate: [base],
    onSuccess: (r) => setReveal(r),
    success: { id: 'Berhasil membuat token baru', en: 'New token created' },
  });
  const del = useApiMutation<Ddns>({
    method: 'DELETE',
    url: (d) => `${base}/${d.id}`,
    invalidate: [base, `/api/accounts/${accountId}/dns/zones`, `/api/accounts/${accountId}`],
    success: { id: 'Berhasil menghapus host Dynamic DNS', en: 'Dynamic DNS host deleted' },
  });

  const items = data?.items ?? [];
  const atLimit = !!data && data.limit.max > 0 && data.limit.used >= data.limit.max;

  const columns: Column<Ddns>[] = [
    {
      key: 'hostname',
      header: t('Host', 'Host'),
      primary: true,
      render: (d) => (
        <div className="min-w-0">
          <div className="break-all font-mono text-sm font-medium text-fg">{d.hostname}</div>
          {d.description && <div className="text-xs text-fg-muted">{d.description}</div>}
        </div>
      ),
    },
    { key: 'type', header: t('Jenis', 'Type'), hideOnMobile: true, render: (d) => <Badge outline className="font-mono">{d.type}</Badge> },
    {
      key: 'last_ip',
      header: t('IP terakhir', 'Last IP'),
      render: (d) => (
        <div>
          <div className="font-mono text-sm">{d.last_ip ?? '—'}</div>
          <div className="text-xs text-fg-subtle">{d.last_update_at ? `${formatRelative(d.last_update_at)} · ${d.update_count}×` : t('Belum pernah update', 'Never updated')}</div>
        </div>
      ),
    },
    { key: 'ttl', header: 'TTL', hideBelowLg: true, render: (d) => <span className="text-sm text-fg-muted">{ttlLabel(d.ttl)}</span> },
    {
      key: 'enabled',
      header: t('Aktif', 'Enabled'),
      render: (d) => <Switch checked={d.enabled} onCheckedChange={(v) => patch.mutate({ id: d.id, enabled: v })} aria-label={t('Aktifkan', 'Enable')} />,
    },
  ];

  return (
    <div className="grid min-w-0 grid-cols-1 gap-6">
      <PageHeader
        icon={Router}
        title="Dynamic DNS"
        description={t('Jaga agar nama seperti kantor.domainanda.id selalu menunjuk ke IP rumah atau kantor yang sering berubah.', 'Keep a name like office.yourdomain.com pointing at a home or office IP that changes.')}
        back={{ to: hostingPath(accountId, 'dns'), label: t('Editor Zona DNS', 'DNS Zone Editor') }}
        actions={
          <Button icon={Plus} onClick={() => setCreateOpen(true)} disabled={atLimit || !data?.zones.length}>
            {t('Buat host', 'Create host')}
          </Button>
        }
      />
      {data && data.limit.max > 0 && <UsageMeter compact label={t('Host Dynamic DNS', 'Dynamic DNS hosts')} value={data.limit.used} limit={data.limit.max} />}
      {error ? (
        <ErrorState error={error} onRetry={refetch} />
      ) : (
        <DataTable
          rows={items}
          loading={isLoading}
          columns={columns}
          rowKey={(d) => d.id}
          pageSize={0}
          rowActions={(d) => [
            { label: t('Ubah', 'Edit'), icon: Pencil, onSelect: () => setEditing(d) },
            { label: t('Cara memakai', 'How to use'), icon: Wifi, onSelect: () => setUsage(d) },
            {
              label: t('Buat token baru', 'Create new token'),
              icon: RefreshCw,
              onSelect: () =>
                void confirm({
                  title: t(`Buat token baru untuk ${d.hostname}?`, `Create a new token for ${d.hostname}?`),
                  description: t('Token lama langsung berhenti bekerja. Router atau skrip Anda harus diperbarui dengan URL baru.', 'The old token stops working immediately. Update your router or script with the new URL.'),
                  confirmLabel: t('Buat token baru', 'Create token'),
                  onConfirm: () => rotate.mutateAsync(d),
                }),
            },
            {
              label: t('Hapus', 'Delete'),
              icon: Trash2,
              danger: true,
              separator: true,
              onSelect: () =>
                void confirm({
                  title: t(`Hapus ${d.hostname}?`, `Delete ${d.hostname}?`),
                  description: t('Record DNS-nya ikut terhapus dan perangkat yang memakainya tidak bisa update lagi.', 'Its DNS record is removed too and devices using it can no longer update.'),
                  danger: true,
                  confirmLabel: t('Hapus', 'Delete'),
                  onConfirm: () => del.mutateAsync(d),
                }),
            },
          ]}
          empty={{
            icon: Router,
            title: t('Belum ada host Dynamic DNS', 'No Dynamic DNS hosts yet'),
            description: t(
              'Berguna untuk CCTV, NAS, atau server kantor di koneksi internet tanpa IP tetap. Router Anda cukup membuka satu URL setiap IP berubah.',
              'Handy for CCTV, NAS or an office server on a connection without a fixed IP. Your router only needs to open one URL whenever its IP changes.',
            ),
            action: !data?.zones.length ? undefined : (
              <Button icon={Plus} onClick={() => setCreateOpen(true)}>
                {t('Buat host pertama', 'Create your first host')}
              </Button>
            ),
          }}
        />
      )}
      {data && !data.zones.length && !isLoading && <Alert tone="info">{t('Anda belum punya zona DNS. Tambahkan domain dulu.', 'You have no DNS zone yet. Add a domain first.')}</Alert>}

      <CreateDialog open={createOpen} onOpenChange={setCreateOpen} base={base} zones={data?.zones ?? []} onCreated={setReveal} />
      <TokenDialog ddns={reveal} onClose={() => setReveal(null)} template={data?.url_template} />
      <UsageDialog ddns={usage} onClose={() => setUsage(null)} template={data?.url_template} />
      <EditDialog ddns={editing} onClose={() => setEditing(null)} base={base} />
    </div>
  );
}

function CreateDialog({ open, onOpenChange, base, zones, onCreated }: { open: boolean; onOpenChange: (v: boolean) => void; base: string; zones: { id: number; name: string }[]; onCreated: (d: Ddns) => void }) {
  const { account } = useAccount();
  const form = useForm({ zone_id: 0, name: '', type: 'A', ttl: 60 as number | string, description: '' }, {
    validate: (v) => ({
      name: !v.name.trim()
        ? t('Wajib diisi. Isi @ untuk domain utama.', 'Required. Use @ for the main domain.')
        : v.name.trim() !== '@' && !/^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?)*$/i.test(v.name.trim())
          ? t('Hanya huruf, angka, tanda minus dan titik. Contoh: kantor', 'Letters, digits, hyphens and dots only. Example: office')
          : undefined,
      ttl: ttlError(v.ttl),
    }),
  });
  const [serverError, setServerError] = useState<string | null>(null);
  const create = useApiMutation<any, Ddns>({ url: base, invalidate: [base, base.replace(/\/ddns$/, '/zones')], errorToast: false, success: { id: 'Berhasil membuat host Dynamic DNS', en: 'Dynamic DNS host created' } });
  const zoneId = form.values.zone_id || zones.find((z) => z.name === account?.primary_domain)?.id || zones[0]?.id || 0;
  const zoneName = zones.find((z) => z.id === zoneId)?.name ?? '';
  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => {
        onOpenChange(v);
        if (!v) {
          form.reset();
          setServerError(null);
        }
      }}
      icon={Router}
      title={t('Buat host Dynamic DNS', 'Create Dynamic DNS host')}
      submitLabel={t('Buat', 'Create')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        setServerError(null);
        let res: Ddns;
        try {
          res = await create.mutateAsync({ zone_id: zoneId, name: v.name.trim().toLowerCase(), type: v.type, ttl: Number(v.ttl), description: v.description.trim() || undefined });
        } catch (e) {
          if (!form.applyApiError(e)) setServerError(errorMessage(e));
          return;
        }
        onOpenChange(false);
        form.reset();
        onCreated(res);
      })}
    >
      <div className="grid gap-4">
        {serverError && (
          <Alert tone="danger" title={t('Host belum dibuat', 'Host not created')}>
            {serverError}
          </Alert>
        )}
        {zones.length > 1 && (
          <FormField label={t('Domain', 'Domain')} error={form.errors.zone_id}>
            <Select value={String(zoneId)} onChange={(e) => form.setValue('zone_id', Number(e.target.value))} options={zones.map((z) => ({ value: String(z.id), label: z.name }))} />
          </FormField>
        )}
        <FormField label={t('Nama host', 'Host name')} hint={t('Contoh: kantor → kantor.' + zoneName, 'Example: office → office.' + zoneName)} error={form.errors.name} required>
          <Input mono autoFocus suffix={`.${zoneName}`} placeholder="kantor" {...form.bind('name')} />
        </FormField>
        <FormField label={t('Jenis IP', 'IP type')} error={form.errors.type}>
          <RadioGroup
            orientation="horizontal"
            value={form.values.type}
            onValueChange={(v) => form.setValue('type', v)}
            options={[
              { value: 'A', label: 'IPv4 (A)', description: t('Paling umum', 'Most common') },
              { value: 'AAAA', label: 'IPv6 (AAAA)' },
            ]}
          />
        </FormField>
        <FormField label={t('Catatan', 'Note')} optional error={form.errors.description}>
          <Input placeholder={t('Router kantor', 'Office router')} {...form.bind('description')} />
        </FormField>
        <FormField label="TTL" hint={t('Detik. 60 membuat perubahan IP cepat terlihat.', 'Seconds. 60 makes IP changes show up quickly.')} error={form.errors.ttl}>
          <Input type="number" min={30} max={86400} suffix={t('detik', 'sec')} {...form.bind('ttl')} />
        </FormField>
      </div>
    </FormDialog>
  );
}

function ttlError(v: unknown): string | undefined {
  const n = Number(v);
  return String(v).trim() !== '' && Number.isInteger(n) && n >= 30 && n <= 86400 ? undefined : t('Isi angka 30–86400 detik', 'Enter a number from 30 to 86400 seconds');
}

function EditDialog({ ddns, onClose, base }: { ddns: Ddns | null; onClose: () => void; base: string }) {
  const form = useForm({ description: '', ttl: 60 as number | string }, { validate: (v) => ({ ttl: ttlError(v.ttl) }) });
  useEffect(() => {
    if (ddns) form.reset({ description: ddns.description ?? '', ttl: ddns.ttl });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ddns?.id]);
  const save = useApiMutation<{ description: string; ttl: number }, Ddns>({
    method: 'PATCH',
    url: `${base}/${ddns?.id ?? 0}`,
    invalidate: [base],
    errorToast: false,
    success: { id: 'Berhasil menyimpan Dynamic DNS', en: 'Dynamic DNS saved' },
  });
  return (
    <FormDialog
      open={!!ddns}
      onOpenChange={(v) => !v && onClose()}
      icon={Pencil}
      title={t('Ubah host Dynamic DNS', 'Edit Dynamic DNS host')}
      description={ddns?.hostname}
      submitLabel={t('Simpan', 'Save')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        await save.mutateAsync({ description: v.description.trim(), ttl: Number(v.ttl) });
        onClose();
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Catatan', 'Note')} optional error={form.errors.description}>
          <Input placeholder={t('Router kantor', 'Office router')} {...form.bind('description')} />
        </FormField>
        <FormField label="TTL" hint={t('30–86400 detik. Record DNS-nya ikut diperbarui.', '30–86400 seconds. The DNS record is updated too.')} error={form.errors.ttl}>
          <Input type="number" min={30} max={86400} suffix={t('detik', 'sec')} {...form.bind('ttl')} />
        </FormField>
      </div>
    </FormDialog>
  );
}

function urlWithToken(d: Ddns, template?: string) {
  if (d.update_url) return d.update_url;
  if (d.token && template) return template.replace('{token}', d.token).replace('<token>', d.token);
  return d.token ? `${location.origin}/api/dns/ddns/${d.token}` : '';
}

function TokenDialog({ ddns, onClose, template }: { ddns: Ddns | null; onClose: () => void; template?: string }) {
  const url = ddns ? urlWithToken(ddns, template) : '';
  return (
    <Dialog
      open={!!ddns}
      onOpenChange={(v) => !v && onClose()}
      size="lg"
      icon={Wifi}
      title={t('Simpan URL update Anda', 'Save your update URL')}
      description={ddns?.hostname}
      footer={<Button onClick={onClose}>{t('Saya sudah menyimpannya', 'I have saved it')}</Button>}
    >
      <div className="grid gap-4">
        <Alert tone="warning" title={t('URL ini hanya ditampilkan sekali', 'This URL is shown only once')}>
          {t('Siapa pun yang memegang URL ini bisa mengubah IP host Anda. Jika hilang, buat token baru.', 'Anyone with this URL can change your host IP. If you lose it, create a new token.')}
        </Alert>
        <FormField label={t('URL update', 'Update URL')}>
          <ReadonlyField value={url} />
        </FormField>
        <p className="text-sm text-fg-muted">{t('Buka URL ini dari router/skrip setiap IP berubah. IP terdeteksi otomatis, atau tambahkan ?ip=ALAMAT_IP.', 'Open this URL from your router/script whenever the IP changes. The IP is detected automatically, or add ?ip=ADDRESS.')}</p>
      </div>
    </Dialog>
  );
}

function UsageDialog({ ddns, onClose, template }: { ddns: Ddns | null; onClose: () => void; template?: string }) {
  const sample = (template ?? `${location.origin}/api/dns/ddns/{token}`).replace('{token}', 'TOKEN_ANDA').replace('<token>', 'TOKEN_ANDA');
  return (
    <Dialog open={!!ddns} onOpenChange={(v) => !v && onClose()} size="lg" icon={Wifi} title={t('Cara memakai', 'How to use')} description={ddns?.hostname}>
      <div className="grid gap-4">
        <p className="text-sm text-fg-muted">{t('Token hanya ditampilkan saat dibuat. Gunakan URL yang Anda simpan, dengan format:', 'The token is only shown when created. Use the URL you saved, in the form:')}</p>
        <CodeBlock code={sample} wrap />
        <p className="text-sm text-fg-muted">{t('Contoh dari terminal (IP terdeteksi otomatis):', 'Example from a terminal (IP detected automatically):')}</p>
        <CodeBlock code={`curl "${sample}"`} wrap />
        <p className="text-xs text-fg-subtle">
          {ddns?.token_hint && (
            <>
              {t('Token Anda berakhir dengan', 'Your token ends with')} <code className="font-mono">{ddns.token_hint}</code>.{' '}
            </>
          )}
          {ddns?.last_update_at && t(`Update terakhir ${formatDateTime(ddns.last_update_at)} dari ${ddns.last_client_ip ?? '—'}.`, `Last update ${formatDateTime(ddns.last_update_at)} from ${ddns.last_client_ip ?? '—'}.`)}
        </p>
        <div className="flex justify-end">
          <CopyButton value={sample} label={t('Salin format URL', 'Copy URL format')} />
        </div>
      </div>
    </Dialog>
  );
}

