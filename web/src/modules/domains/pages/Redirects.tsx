import { ArrowRight, ArrowRightLeft, FlaskConical, Pencil, Plus, Power, PowerOff, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { Badge, Button, confirm, DataTable, PageHeader, Select, Switch, type Column } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { t } from '@/lib/i18n';
import { useAccountId } from '@/lib/modules';
import { invalidate, useApi, useApiMutation, useListQuery } from '@/lib/query';
import { base, type Domain, type DomainListResponse, type Redirect } from '../api';
import { RedirectDialog } from '../components/RedirectDialog';
import { TestRedirectDialog } from '../components/TestRedirectDialog';

export default function Redirects() {
  const accountId = useAccountId();
  const [sp, setSp] = useSearchParams();
  const url = `${base(accountId)}/redirects`;
  const list = useListQuery<Redirect>(url, { perPage: 25, domain_id: sp.get('domain') ?? '', enabled: '' });
  const domainsQ = useApi<DomainListResponse>(`${base(accountId)}/domains`, { params: { perPage: 200 } });
  const domains: Domain[] = (domainsQ.data?.items ?? []).filter((d) => !!d);
  const [editing, setEditing] = useState<Redirect | null>(null);
  const [creating, setCreating] = useState(false);
  const [testUrl, setTestUrl] = useState<string | null>(null);
  const filterDomain = String(list.params.domain_id ?? '');

  const refresh = [url, `${base(accountId)}/domains`];
  const toggle = useApiMutation<Redirect>({
    method: 'PATCH',
    url: (r) => `${url}/${r.id}`,
    body: (r) => ({ enabled: !r.enabled }),
    invalidate: refresh,
    success: (_r, v) => (v.enabled ? { id: 'Berhasil menonaktifkan pengalihan', en: 'Redirect disabled' } : { id: 'Berhasil mengaktifkan pengalihan', en: 'Redirect enabled' }),
  });
  const del = useApiMutation<Redirect>({ method: 'DELETE', url: (r) => `${url}/${r.id}`, invalidate: refresh, success: { id: 'Berhasil menghapus pengalihan', en: 'Redirect deleted' } });

  const bulk = async (action: 'enable' | 'disable' | 'delete', rows: Redirect[], clear: () => void) => {
    if (action === 'delete' && !(await confirm({
      title: t(`Hapus ${rows.length} pengalihan?`, `Delete ${rows.length} redirects?`),
      description: t('Pengunjung tidak lagi dialihkan oleh aturan ini. Tindakan ini tidak bisa dibatalkan.', 'Visitors will no longer be redirected by these rules. This cannot be undone.'),
      danger: true, confirmLabel: t('Hapus', 'Delete'),
    }))) return;
    try {
      const res = await api<{ affected: number }>(`${url}/bulk`, { method: 'POST', body: { action, ids: rows.map((r) => r.id) } });
      const n = res?.affected ?? rows.length;
      toast.success(action === 'delete' ? t(`Berhasil menghapus ${n} pengalihan`, `${n} redirects deleted`)
        : action === 'enable' ? t(`Berhasil mengaktifkan ${n} pengalihan`, `${n} redirects enabled`)
        : t(`Berhasil menonaktifkan ${n} pengalihan`, `${n} redirects disabled`));
      clear();
    } catch (e) {
      toast.error(errorMessage(e));
    }
    await invalidate(...refresh);
  };

  const columns: Column<Redirect>[] = [
    {
      key: 'source', header: t('Dari', 'From'), sortable: true, primary: true,
      render: (r) => (
        <div className="grid gap-1">
          <span className="break-all font-mono text-xs font-medium">{r.source_url}</span>
          <span className="flex flex-wrap gap-1">{r.wildcard && <Badge tone="info" size="sm">{t('+ halaman di bawahnya', '+ everything below')}</Badge>}{r.note && <span className="text-xs text-fg-subtle">{r.note}</span>}</span>
        </div>
      ),
    },
    { key: 'destination', header: t('Ke', 'To'), sortable: true, render: (r) => <span className="flex items-center gap-2"><ArrowRight className="size-3.5 shrink-0 text-fg-subtle" aria-hidden /><span className="break-all font-mono text-xs">{r.destination}</span></span> },
    { key: 'status_code', header: t('Jenis', 'Type'), sortable: true, render: (r) => <Badge tone={r.status_code === 301 || r.status_code === 308 ? 'primary' : 'warning'} outline>{r.status_code} {r.status_code === 301 || r.status_code === 308 ? t('Permanen', 'Permanent') : t('Sementara', 'Temporary')}</Badge> },
    {
      key: 'enabled', header: t('Aktif', 'Enabled'), width: '90px',
      render: (r) => <Switch size="sm" checked={r.enabled} onCheckedChange={() => toggle.mutate(r)} aria-label={t(`Aktifkan pengalihan ${r.source_url}`, `Enable redirect ${r.source_url}`)} />,
    },
  ];

  const noDomains = domainsQ.data && domains.length === 0;

  return (
    <div className="grid grid-cols-1 gap-6">
      <PageHeader
        icon={ArrowRightLeft}
        title={t('Pengalihan', 'Redirects')}
        description={t('Arahkan alamat lama ke alamat baru, atau satu domain ke domain lain.', 'Send old addresses to new ones, or one domain to another.')}
        actions={
          <>
            <Button variant="outline" icon={FlaskConical} onClick={() => setTestUrl(domains[0] ? `https://${domains[0].name}/` : '')}>{t('Uji pengalihan', 'Test redirects')}</Button>
            <Button icon={Plus} disabled={!!noDomains} onClick={() => setCreating(true)}>{t('Buat pengalihan', 'Create redirect')}</Button>
          </>
        }
      />
      <DataTable
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari alamat atau tujuan…', 'Search address or destination…')}
        selectable
        toolbar={
          <>
            <Select
              aria-label={t('Filter domain', 'Filter by domain')}
              value={filterDomain}
              onChange={(e) => { list.setParams({ domain_id: e.target.value }); const n = new URLSearchParams(sp); if (e.target.value) n.set('domain', e.target.value); else n.delete('domain'); setSp(n, { replace: true }); }}
              options={[{ value: '', label: t('Semua domain', 'All domains') }, ...domains.map((d) => ({ value: String(d.id), label: d.name }))]}
              className="min-w-36 flex-1 basis-36 sm:flex-none sm:w-52"
            />
            <Select
              aria-label={t('Filter status', 'Filter by status')}
              value={String(list.params.enabled ?? '')}
              onChange={(e) => list.setParams({ enabled: e.target.value })}
              options={[{ value: '', label: t('Semua status', 'Any status') }, { value: '1', label: t('Aktif', 'Enabled') }, { value: '0', label: t('Nonaktif', 'Disabled') }]}
              className="min-w-36 flex-1 basis-36 sm:flex-none sm:w-40"
            />
          </>
        }
        bulkActions={[
          { label: t('Aktifkan', 'Enable'), icon: Power, onSelect: (rows, clear) => void bulk('enable', rows, clear) },
          { label: t('Nonaktifkan', 'Disable'), icon: PowerOff, onSelect: (rows, clear) => void bulk('disable', rows, clear) },
          { label: t('Hapus', 'Delete'), icon: Trash2, danger: true, onSelect: (rows, clear) => void bulk('delete', rows, clear) },
        ]}
        rowActions={(r) => [
          { label: t('Ubah', 'Edit'), icon: Pencil, onSelect: () => setEditing(r) },
          { label: t('Uji', 'Test'), icon: FlaskConical, onSelect: () => setTestUrl(`https://${r.domain_name}${r.source_path === '/' ? '/' : r.source_path}`) },
          {
            label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true,
            onSelect: () => void confirm({
              title: t(`Hapus pengalihan ${r.source_url}?`, `Delete redirect ${r.source_url}?`),
              description: t('Pengunjung tidak lagi dialihkan ke alamat tujuan.', 'Visitors will no longer be sent to the destination.'),
              danger: true, confirmLabel: t('Hapus', 'Delete'), onConfirm: () => del.mutateAsync(r),
            }),
          },
        ]}
        empty={{
          icon: ArrowRightLeft,
          title: t('Belum ada pengalihan', 'No redirects yet'),
          description: t('Berguna saat Anda pindah alamat, mengganti nama halaman, atau ingin domain lama membuka domain baru tanpa kehilangan pengunjung.', 'Useful when you move an address, rename a page, or want an old domain to open the new one without losing visitors.'),
          action: <Button icon={Plus} disabled={!!noDomains} onClick={() => setCreating(true)}>{t('Buat pengalihan', 'Create redirect')}</Button>,
        }}
      />
      <RedirectDialog key={`new-${creating}`} open={creating} onOpenChange={setCreating} accountId={accountId} redirect={null} domains={domains} defaultDomainId={filterDomain ? Number(filterDomain) : undefined} />
      {editing && <RedirectDialog key={editing.id} open onOpenChange={(v) => !v && setEditing(null)} accountId={accountId} redirect={editing} domains={domains} />}
      <TestRedirectDialog open={testUrl !== null} onOpenChange={(v) => !v && setTestUrl(null)} accountId={accountId} initialUrl={testUrl ?? ''} />
    </div>
  );
}
