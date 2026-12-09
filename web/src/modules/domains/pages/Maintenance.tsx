import { Power, PowerOff, Settings2, Wrench } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Alert, Button, confirm, DataTable, PageHeader, Switch, type Column } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { t } from '@/lib/i18n';
import { useAccountId } from '@/lib/modules';
import { invalidate, useApi, useApiMutation } from '@/lib/query';
import { toast } from 'sonner';
import { base, type Domain, type DomainListResponse } from '../api';
import { StateBadge, TypeBadge } from '../components/DomainBadges';
import { MaintenanceEditor } from '../components/MaintenanceEditor';

interface BulkResult { enabled: boolean; results: { id: number; name: string; ok: boolean; error?: string }[] }

export default function Maintenance() {
  const accountId = useAccountId();
  const [sp, setSp] = useSearchParams();
  const q = useApi<DomainListResponse>(`${base(accountId)}/domains`, { params: { perPage: 200 } });
  const sites = (q.data?.items ?? []).filter((d) => d.type !== 'alias');
  const aliasCount = (q.data?.items ?? []).length - sites.length;
  const [editing, setEditing] = useState<Domain | null>(null);
  const wanted = sp.get('domain');
  useEffect(() => {
    if (wanted && q.data) {
      const d = sites.find((s) => String(s.id) === wanted);
      if (d) setEditing(d);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, q.data]);
  const closeEditor = () => {
    setEditing(null);
    if (sp.has('domain')) { const n = new URLSearchParams(sp); n.delete('domain'); setSp(n, { replace: true }); }
  };

  const refresh = () => invalidate(`${base(accountId)}/domains`);
  const toggle = useApiMutation<Domain>({
    method: 'PUT',
    url: (d) => `${base(accountId)}/domains/${d.id}/maintenance`,
    body: (d) => ({ enabled: d.state !== 'maintenance' }),
    invalidate: [`${base(accountId)}/domains`],
    success: (_r, d) => (d.state !== 'maintenance' ? { id: `Berhasil mengaktifkan mode perawatan untuk ${d.name}`, en: `Maintenance mode turned on for ${d.name}` } : { id: `Berhasil mematikan mode perawatan untuk ${d.name}`, en: `Maintenance mode turned off for ${d.name}` }),
  });

  const bulk = async (enabled: boolean, payload: { domain_ids?: number[]; all?: true }, count: number, clear?: () => void) => {
    if (enabled && !(await confirm({
      title: t(`Aktifkan mode perawatan untuk ${count} website?`, `Turn on maintenance mode for ${count} websites?`),
      description: t('Pengunjung akan melihat halaman perawatan sampai Anda mematikannya lagi.', 'Visitors will see the maintenance page until you turn it off again.'),
      confirmLabel: t('Aktifkan', 'Turn on'),
    }))) return;
    let res: BulkResult;
    try {
      res = await api<BulkResult>(`${base(accountId)}/domains/maintenance`, { method: 'PUT', body: { enabled, ...payload } });
    } catch (e) {
      toast.error(errorMessage(e));
      return;
    }
    const bad = res.results.filter((r) => !r.ok);
    const ok = res.results.length - bad.length;
    if (ok) toast.success(enabled ? t(`Berhasil mengaktifkan mode perawatan di ${ok} website`, `Maintenance mode turned on for ${ok} websites`) : t(`Berhasil mematikan mode perawatan di ${ok} website`, `Maintenance mode turned off for ${ok} websites`));
    bad.forEach((b) => toast.error(`${b.name}: ${b.error ?? ''}`));
    await refresh();
    clear?.();
  };

  const columns: Column<Domain>[] = [
    { key: 'name', header: t('Website', 'Website'), primary: true, sortable: true, render: (d) => <span className="font-medium">{d.name}</span> },
    { key: 'type', header: t('Jenis', 'Type'), hideOnMobile: true, render: (d) => <TypeBadge type={d.type} /> },
    { key: 'state', header: t('Status', 'Status'), render: (d) => <StateBadge state={d.state} /> },
    {
      key: 'toggle', header: t('Perawatan', 'Maintenance'), width: '120px',
      render: (d) => (
        <Switch size="sm" checked={d.state === 'maintenance'} disabled={d.state === 'suspended' || toggle.isPending}
          onCheckedChange={() => toggle.mutate(d)} aria-label={t(`Mode perawatan ${d.name}`, `Maintenance mode ${d.name}`)} />
      ),
    },
  ];

  const active = sites.filter((s) => s.state === 'maintenance');

  return (
    <div className="grid grid-cols-1 gap-6">
      <PageHeader
        icon={Wrench}
        title={t('Mode perawatan', 'Maintenance mode')}
        description={t('Tampilkan halaman “sedang dirawat” saat Anda memperbarui website, tanpa menutup akses Anda sendiri.', 'Show a “back soon” page while you update a website, without locking yourself out.')}
        actions={
          <>
            {active.length > 0 && <Button variant="outline" icon={PowerOff} onClick={() => void bulk(false, { all: true }, active.length)}>{t('Matikan semua', 'Turn all off')}</Button>}
            <Button variant="outline" icon={Power} disabled={sites.length === 0} onClick={() => void bulk(true, { all: true }, sites.length)}>{t('Aktifkan semua', 'Turn all on')}</Button>
          </>
        }
      />
      {active.length > 0 && (
        <Alert tone="warning" title={t(`${active.length} website sedang dalam mode perawatan`, `${active.length} website(s) in maintenance mode`)}>
          {t('Pengunjung di luar daftar IP yang diizinkan melihat halaman perawatan.', 'Visitors outside the allowed IP list see the maintenance page.')}
        </Alert>
      )}
      <DataTable
        rows={sites}
        loading={q.isLoading}
        error={q.error ?? undefined}
        onRetry={() => void q.refetch()}
        columns={columns}
        searchable
        searchText={(d) => d.name}
        searchPlaceholder={t('Cari website…', 'Search websites…')}
        selectable
        pageSize={0}
        bulkActions={[
          { label: t('Aktifkan', 'Turn on'), icon: Power, onSelect: (rows, clear) => void bulk(true, { domain_ids: rows.map((r) => r.id) }, rows.length, clear) },
          { label: t('Matikan', 'Turn off'), icon: PowerOff, onSelect: (rows, clear) => void bulk(false, { domain_ids: rows.map((r) => r.id) }, rows.length, clear) },
        ]}
        rowActions={(d) => [{ label: t('Atur halaman & IP', 'Edit page & IPs'), icon: Settings2, onSelect: () => setEditing(d) }]}
        onRowClick={(d) => setEditing(d)}
        empty={{ icon: Wrench, title: t('Belum ada website', 'No websites yet'), description: t('Tambahkan domain terlebih dahulu.', 'Add a domain first.') }}
      />
      {aliasCount > 0 && <p className="text-sm text-fg-muted">{t(`${aliasCount} alias tidak ditampilkan karena mengikuti website induknya.`, aliasCount === 1 ? "1 alias is not shown because it follows its main website." : `${aliasCount} aliases are not shown because they follow their main website.`)}</p>}
      <MaintenanceEditor domain={editing} accountId={accountId} onClose={closeEditor} />
    </div>
  );
}
