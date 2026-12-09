import { Download, FileUp, Lock, Pencil, Plus, RotateCcw, Sparkles, Trash2 } from 'lucide-react';
import { Fragment, useState } from 'react';
import { toast } from 'sonner';
import { Alert, Badge, Button, confirm, DataTable, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, SearchInput, Select, Tooltip, type Column } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { t } from '@/lib/i18n';
import { useApiMutation, useListQuery } from '@/lib/query';
import { cn } from '@/lib/utils';
import { downloadText, managedLabel, recordValue, ttlLabel, typeLabel, typeTone, useDnsMeta, type DnsRecord, type DnsZone } from '../api';
import PresetsDialog from './PresetsDialog';
import RecordDialog from './RecordDialog';
import { ImportDialog, ResetDialog } from './ZoneDialogs';

const QUICK_TYPES = ['A', 'CNAME', 'MX', 'TXT'] as const;

/** Zone editor: records table + add/edit, presets, import/export, reset. Works for hosting (`staff=false`) and admin. */
export default function ZoneEditor({ zone, base, staff }: { zone: DnsZone; base: string; staff: boolean }) {
  const zoneBase = `${base}/zones/${zone.id}`;
  const { data: meta } = useDnsMeta(base);
  const list = useListQuery<DnsRecord>(`${zoneBase}/records`, { perPage: 25, type: '', managed: 'all' });
  const typeCounts = ((list.data as any)?.types ?? {}) as Record<string, number>;
  const typeFilter = String(list.params.type ?? '');

  const [recordDlg, setRecordDlg] = useState<{ open: boolean; record: DnsRecord | null; type?: string }>({ open: false, record: null });
  const [presetOpen, setPresetOpen] = useState(false);
  const [presetKey, setPresetKey] = useState<string | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);

  const del = useApiMutation<DnsRecord>({
    method: 'DELETE',
    url: (r) => `${zoneBase}/records/${r.id}`,
    invalidate: [`${zoneBase}/records`, `${base}/zones`, `${zoneBase}/health`],
    success: { id: 'Berhasil menghapus record', en: 'Record deleted' },
  });
  const bulk = useApiMutation<{ ids: number[] }>({
    url: `${zoneBase}/records/bulk-delete`,
    invalidate: [`${zoneBase}/records`, `${base}/zones`, `${zoneBase}/health`],
    success: (r: any) => ({ id: `Berhasil menghapus ${r?.deleted ?? ''} record`, en: `Deleted ${r?.deleted ?? ''} records` }),
  });

  const canEdit = (r: DnsRecord) => r.editable || staff;

  function confirmDelete(r: DnsRecord) {
    return confirm({
      title: t(`Hapus record ${r.type} “${r.fqdn}”?`, `Delete ${r.type} record “${r.fqdn}”?`),
      description: r.managed_by
        ? t('Record ini dibuat otomatis oleh sistem. Menghapusnya bisa membuat website atau email berhenti bekerja. Anda bisa memulihkannya lewat “Kembalikan ke template”.', 'This record was created by the system. Deleting it may break the website or email. You can restore it with “Reset to template”.')
        : t('Perubahan langsung berlaku di DNS. Tindakan ini tidak bisa dibatalkan.', 'The change takes effect in DNS right away and cannot be undone.'),
      danger: true,
      confirmLabel: t('Hapus', 'Delete'),
      onConfirm: () => del.mutateAsync(r),
    });
  }

  async function exportZone() {
    setExporting(true);
    try {
      const r = await api<{ filename: string; content: string }>(`${zoneBase}/export`, { query: { format: 'json' } });
      downloadText(r.filename || `${zone.name}.zone`, r.content);
      toast.success(t('Berhasil mengekspor file zona', 'Zone file exported'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setExporting(false);
    }
  }

  const columns: Column<DnsRecord>[] = [
    {
      key: 'type',
      header: t('Jenis', 'Type'),
      sortable: true,
      width: '6.5rem',
      render: (r) => (
        <Tooltip content={typeLabel(r.type)}>
          <span>
            <Badge tone={typeTone(r.type)} outline className="font-mono">
              {r.type}
            </Badge>
          </span>
        </Tooltip>
      ),
    },
    {
      key: 'name',
      header: t('Nama', 'Name'),
      sortable: true,
      primary: true,
      width: '30%',
      render: (r) => (
        <div className="min-w-0">
          <div className="font-mono text-sm font-medium text-fg [overflow-wrap:anywhere]">{breakable(r.name === '@' ? zone.name : r.fqdn.replace(/\.$/, ''))}</div>
          {r.managed_by && (
            <Badge tone={r.editable ? 'neutral' : 'info'} size="sm" icon={r.editable ? undefined : Lock} className="mt-1">
              {managedLabel(r)}
            </Badge>
          )}
        </div>
      ),
    },
    {
      key: 'content',
      header: t('Isi', 'Value'),
      sortable: true,
      render: (r) => <span className="line-clamp-2 break-all font-mono text-xs text-fg-muted">{recordValue(r)}</span>,
    },
    { key: 'ttl', header: 'TTL', sortable: true, hideOnMobile: true, align: 'right', render: (r) => <span className="whitespace-nowrap text-sm text-fg-muted">{ttlLabel(r.ttl)}</span> },
  ];

  const total = zone.records?.total ?? zone.record_count ?? list.total;
  const max = meta?.max_records_per_zone ?? 0;

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('Filter jenis record', 'Filter by record type')}>
        <span className="text-xs font-medium text-fg-subtle">{t('Filter jenis:', 'Filter by type:')}</span>
        <button type="button" onClick={() => list.setParams({ type: '' })} className={chip(typeFilter === '')} aria-pressed={typeFilter === ''}>
          {t('Semua', 'All')} <span className="text-fg-subtle">{total}</span>
        </button>
        {Object.entries(typeCounts).map(([ty, n]) => (
          <button key={ty} type="button" onClick={() => list.setParams({ type: typeFilter === ty ? '' : ty })} className={chip(typeFilter === ty)} aria-pressed={typeFilter === ty}>
            {ty} <span className="text-fg-subtle">{n}</span>
          </button>
        ))}
        <span className="ml-auto flex flex-wrap items-center gap-1 text-xs text-fg-subtle">
          {t('Tambah cepat:', 'Quick add:')}
          {QUICK_TYPES.map((ty) => (
            <Button key={ty} size="xs" variant="ghost" onClick={() => setRecordDlg({ open: true, record: null, type: ty })}>
              {ty}
            </Button>
          ))}
        </span>
      </div>
      <DataTable
        list={list}
        columns={columns}
        selectable
        bulkActions={[
          {
            label: t('Hapus terpilih', 'Delete selected'),
            icon: Trash2,
            danger: true,
            onSelect: async (rows, clear) => {
              const ids = rows.filter(canEdit).map((r) => r.id);
              if (ids.length === 0) {
                toast.error(t('Record sistem tidak bisa dihapus massal.', 'System records cannot be bulk deleted.'));
                return;
              }
              const ok = await confirm({
                title: t(`Hapus ${ids.length} record?`, `Delete ${ids.length} records?`),
                description: t('Perubahan langsung berlaku dan tidak bisa dibatalkan.', 'Takes effect right away and cannot be undone.'),
                danger: true,
                confirmLabel: t('Hapus', 'Delete'),
                onConfirm: () => bulk.mutateAsync({ ids }),
              });
              if (ok) clear();
            },
          },
        ]}
        toolbar={
          // Own search box (instead of DataTable `searchable`) so it takes a full row on mobile and the buttons wrap below it.
          <div className="flex w-full flex-wrap items-center gap-2">
            <SearchInput
              value={String(list.params.search ?? '')}
              onValueChange={(v) => list.setParams({ search: v })}
              placeholder={t('Cari nama atau isi record…', 'Search record name or value…')}
              aria-label={t('Cari record', 'Search records')}
              className="basis-full sm:mr-auto sm:w-72 sm:flex-none sm:basis-auto"
              slashFocus
            />
            <Select
              aria-label={t('Tampilkan', 'Show')}
              className="w-auto min-w-[10rem]"
              selectSize="sm"
              value={String(list.params.managed ?? 'all')}
              onChange={(e) => list.setParams({ managed: e.target.value })}
              options={[
                { value: 'all', label: t('Semua record', 'All records') },
                { value: 'user', label: t('Buatan saya', 'Created by me') },
                { value: 'managed', label: t('Dikelola sistem', 'System managed') },
              ]}
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" icon={Sparkles}>
                  {t('Siap pakai', 'Quick setups')}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                {(meta?.presets ?? []).map((p) => (
                  <DropdownMenuItem
                    key={p.key}
                    onSelect={() => {
                      setPresetKey(p.key);
                      setPresetOpen(true);
                    }}
                  >
                    {p.label}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={() => {
                    setPresetKey(null);
                    setPresetOpen(true);
                  }}
                >
                  {t('Lihat semua…', 'See all…')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" loading={exporting}>
                  {t('Lainnya', 'More')}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <DropdownMenuItem icon={Download} onSelect={exportZone}>
                  {t('Ekspor file zona', 'Export zone file')}
                </DropdownMenuItem>
                {staff && (
                  <DropdownMenuItem icon={FileUp} onSelect={() => setImportOpen(true)}>
                    {t('Impor file zona', 'Import zone file')}
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem icon={RotateCcw} danger onSelect={() => setResetOpen(true)}>
                  {t('Kembalikan ke template…', 'Reset to template…')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button size="sm" icon={Plus} onClick={() => setRecordDlg({ open: true, record: null })}>
              {t('Tambah record', 'Add record')}
            </Button>
          </div>
        }
        rowActions={(r) => [
          { label: t('Ubah', 'Edit'), icon: Pencil, disabled: !canEdit(r), onSelect: () => setRecordDlg({ open: true, record: r }) },
          { label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true, disabled: !canEdit(r), onSelect: () => void confirmDelete(r) },
        ]}
        onRowClick={(r) => canEdit(r) && setRecordDlg({ open: true, record: r })}
        empty={{
          icon: Plus,
          title: t('Belum ada record', 'No records yet'),
          description: t('Record DNS menentukan ke mana domain Anda mengarah: website, email, dan layanan lain.', 'DNS records decide where your domain points: website, email and other services.'),
          action: <Button icon={Plus} onClick={() => setRecordDlg({ open: true, record: null })}>{t('Tambah record', 'Add record')}</Button>,
        }}
        caption={t(`Record DNS ${zone.name}`, `DNS records for ${zone.name}`)}
      />

      {max > 0 && total >= max * 0.9 && (
        <Alert tone="warning">{t(`Zona ini hampir mencapai batas ${max} record.`, `This zone is close to its limit of ${max} records.`)}</Alert>
      )}

      <RecordDialog open={recordDlg.open} onOpenChange={(v) => setRecordDlg((s) => ({ ...s, open: v }))} zone={zone} base={base} meta={meta} record={recordDlg.record} initialType={recordDlg.type} staff={staff} />
      <PresetsDialog open={presetOpen} onOpenChange={setPresetOpen} zone={zone} base={base} initialKey={presetKey} />
      <ResetDialog open={resetOpen} onOpenChange={setResetOpen} zone={zone} base={base} />
      {staff && <ImportDialog open={importOpen} onOpenChange={setImportOpen} zone={zone} base={base} />}
    </div>
  );
}

/** Lets long host names wrap after a dot instead of in the middle of a label. */
function breakable(name: string) {
  const parts = name.split('.');
  return parts.map((p, i) => (
    <Fragment key={i}>
      {p}
      {i < parts.length - 1 && <>.<wbr /></>}
    </Fragment>
  ));
}

function chip(active: boolean) {
  return cn(
    'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
    active ? 'border-primary bg-primary-soft text-primary-text' : 'border-line bg-surface text-fg-muted hover:bg-surface-2',
  );
}
