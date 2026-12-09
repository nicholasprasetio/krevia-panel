import { Globe, Settings2, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { Alert, Badge, Button, confirm, ErrorState, FormDialog, FormField, Input, PageHeader, Skeleton } from '@/components/ui';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { invalidate, queryClient, useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { checkRange, healthLabel, healthTone, type DnsZone } from '../api';
import ZoneWorkspace from '../components/ZoneWorkspace';

/** Admin: one zone — full editor (managed records editable), SOA, DNSSEC, health, delete. */
export default function AdminZoneDetail() {
  const { zoneId } = useParams();
  const nav = useNavigate();
  const url = `/api/admin/dns/zones/${zoneId}`;
  const { data: zone, isLoading, error, refetch } = useApi<DnsZone>(url);
  const [soaOpen, setSoaOpen] = useState(false);

  const del = useApiMutation<boolean>({
    method: 'DELETE',
    url: (force) => `${url}${force ? '?force=1' : ''}`,
    // Invalidate only after leaving the page, otherwise this (deleted) zone is refetched and 404s.
    invalidate: [],
    errorToast: false,
    success: { id: 'Berhasil menghapus zona', en: 'Zone deleted' },
  });

  const back = { to: adminPath('dns'), label: t('Semua zona', 'All zones') };
  if (isLoading) {
    return (
      <div className="grid min-w-0 grid-cols-1 gap-6">
        <PageHeader title="…" back={back} />
        <Skeleton className="h-28" />
        <Skeleton className="h-72" />
      </div>
    );
  }
  if (error || !zone) {
    return (
      <div className="grid min-w-0 grid-cols-1 gap-6">
        <PageHeader title={t('Zona DNS', 'DNS zone')} back={back} />
        <ErrorState error={error} onRetry={refetch} />
      </div>
    );
  }

  async function remove() {
    if (!zone) return;
    await confirm({
      title: t(`Hapus zona ${zone.name}?`, `Delete zone ${zone.name}?`),
      description: t('Semua record ikut terhapus dan domain berhenti menyala sampai zona dibuat ulang. Tidak bisa dibatalkan.', 'All records are deleted and the domain goes dark until the zone is recreated. This cannot be undone.'),
      danger: true,
      typeToConfirm: zone.name,
      confirmLabel: t('Hapus zona', 'Delete zone'),
      onConfirm: async () => {
        try {
          await del.mutateAsync(false);
        } catch (e: any) {
          if (e?.status !== 409) throw e;
          const ok = await confirm({
            title: t('Zona ini milik domain hosting', 'This zone belongs to a hosting domain'),
            description: t('Menghapusnya memutus website dan email domain tersebut. Hapus paksa?', 'Deleting it cuts off that domain’s website and email. Force delete?'),
            danger: true,
            confirmLabel: t('Hapus paksa', 'Force delete'),
            onConfirm: () => del.mutateAsync(true),
          });
          if (!ok) throw e;
        }
        // Stop every query of the deleted zone (zone, records, DNSSEC polling…) before leaving, so nothing refetches into a 404.
        const gone = (q: { queryKey: readonly unknown[] }) => typeof q.queryKey[0] === 'string' && (q.queryKey[0] === url || q.queryKey[0].startsWith(`${url}/`));
        await queryClient.cancelQueries({ predicate: gone });
        nav(adminPath('dns'));
        setTimeout(() => {
          queryClient.removeQueries({ predicate: gone });
          void invalidate('/api/admin/dns');
        }, 300);
      },
    });
  }

  return (
    <div className="grid min-w-0 grid-cols-1 gap-6">
      <PageHeader
        icon={Globe}
        back={back}
        title={zone.name}
        badge={
          <span className="flex flex-wrap gap-2">
            {zone.health && (
              <Badge tone={healthTone(zone.health.status)} dot>
                {healthLabel(zone.health.status)}
              </Badge>
            )}
            {zone.account ? <Badge outline>{zone.account.username}</Badge> : <Badge tone="info">{t('Zona server', 'Server zone')}</Badge>}
          </span>
        }
        description={t('Sebagai admin, record yang dikelola sistem juga bisa diubah. Hati-hati, ini bisa memutus website atau email.', 'As an admin you can also edit system-managed records. Be careful, this can break the website or email.')}
        actions={
          <>
            <Button variant="outline" icon={Settings2} onClick={() => setSoaOpen(true)}>
              {t('Pengaturan SOA', 'SOA settings')}
            </Button>
            <Button variant="danger-outline" icon={Trash2} onClick={remove}>
              {t('Hapus zona', 'Delete zone')}
            </Button>
          </>
        }
      />
      {!zone.account && (
        <Alert tone="info">{t('Ini zona server (tanpa akun hosting), misalnya domain nameserver Anda.', 'This is a server zone (no hosting account), for example your nameserver domain.')}</Alert>
      )}
      <ZoneWorkspace zone={zone} base="/api/admin/dns" staff />
      <SoaDialog open={soaOpen} onOpenChange={setSoaOpen} zone={zone} url={url} />
    </div>
  );
}

function SoaDialog({ open, onOpenChange, zone, url }: { open: boolean; onOpenChange: (v: boolean) => void; zone: DnsZone; url: string }) {
  const soa = zone.soa;
  const init = { email: soa?.email ?? '', ttl: zone.ttl, refresh: soa?.refresh ?? 3600, retry: soa?.retry ?? 600, expire: soa?.expire ?? 1209600, minimum: soa?.minimum ?? 300 };
  const form = useForm(init, {
    validate: (v) => ({
      email: v.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email.trim()) ? t('Alamat email tidak valid', 'Invalid email address') : undefined,
      ttl: checkRange(v.ttl, 60, 604800),
      refresh: checkRange(v.refresh, 300, 2419200),
      retry: checkRange(v.retry, 60, 604800),
      expire: checkRange(v.expire, 3600, 4838400),
      minimum: checkRange(v.minimum, 60, 259200),
    }),
  });
  useEffect(() => {
    if (open) form.reset(init);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const save = useApiMutation({ method: 'PUT', url, invalidate: [url, '/api/admin/dns/zones'], errorToast: false, success: { id: 'Berhasil menyimpan pengaturan SOA', en: 'SOA settings saved' } });
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      icon={Settings2}
      title={t('Pengaturan SOA', 'SOA settings')}
      description={t('Pengaturan lanjutan zona. Biasanya tidak perlu diubah.', 'Advanced zone settings. Usually no need to change them.')}
      submitLabel={t('Simpan', 'Save')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        await save.mutateAsync({ email: v.email, ttl: Number(v.ttl), refresh: Number(v.refresh), retry: Number(v.retry), expire: Number(v.expire), minimum: Number(v.minimum) });
        onOpenChange(false);
      })}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <FormField label={t('Email admin zona', 'Zone admin email')} hint="hostmaster@domain" error={form.errors.email}>
            <Input type="email" {...form.bind('email')} />
          </FormField>
        </div>
        <FormField label={t('TTL bawaan', 'Default TTL')} hint={t('60–604800 detik', '60–604800 seconds')} error={form.errors.ttl}>
          <Input type="number" {...form.bind('ttl')} />
        </FormField>
        <FormField label="Refresh" hint={t('300–2419200 detik', '300–2419200 seconds')} error={form.errors.refresh}>
          <Input type="number" {...form.bind('refresh')} />
        </FormField>
        <FormField label="Retry" hint={t('60–604800 detik', '60–604800 seconds')} error={form.errors.retry}>
          <Input type="number" {...form.bind('retry')} />
        </FormField>
        <FormField label="Expire" hint={t('3600–4838400 detik', '3600–4838400 seconds')} error={form.errors.expire}>
          <Input type="number" {...form.bind('expire')} />
        </FormField>
        <FormField label={t('Minimum (negative cache)', 'Minimum (negative cache)')} hint={t('60–259200 detik', '60–259200 seconds')} error={form.errors.minimum}>
          <Input type="number" {...form.bind('minimum')} />
        </FormField>
      </div>
    </FormDialog>
  );
}
