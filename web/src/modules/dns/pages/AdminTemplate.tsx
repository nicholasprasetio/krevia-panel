import { Eye, Lock, LockOpen, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, CardContent, CardHeader, confirm, DataTable, ErrorState, FormField, IconButton, Input, PageHeader, PageLoader, SaveBar, Select, Sheet, Tooltip, type Column } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { toast } from 'sonner';
import { copyText } from '@/lib/utils';
import { RECORD_TYPES } from '../api';

interface TRecord {
  name: string;
  type: string;
  content: string;
  ttl: number | null | string;
  priority: number | null | string;
  locked: boolean;
}
interface Template {
  is_default: boolean;
  records: TRecord[];
  placeholders: { key: string; description: string }[];
  types: string[];
}
interface PreviewRec {
  name: string;
  type: string;
  content: string;
  ttl?: number;
  priority?: number | null;
}

const clean = (r: TRecord) => ({
  name: r.name.trim() || '@',
  type: r.type,
  content: r.content,
  ttl: r.ttl === '' || r.ttl === null ? undefined : Number(r.ttl),
  priority: r.priority === '' || r.priority === null ? undefined : Number(r.priority),
  locked: r.locked,
});

/** Admin (super admin): default records installed in every new zone. */
export default function AdminTemplate() {
  const { data, isLoading, error, refetch } = useApi<Template>('/api/admin/dns/template');
  const [rows, setRows] = useState<TRecord[]>([]);
  const [saved, setSaved] = useState('[]');
  const [preview, setPreview] = useState<PreviewRec[] | null>(null);
  const [previewDomain, setPreviewDomain] = useState('contoh.com');
  const [previewBusy, setPreviewBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (data) {
      setRows(data.records);
      setSaved(JSON.stringify(data.records));
    }
  }, [data]);

  const dirty = JSON.stringify(rows) !== saved;
  // A stale error makes no sense once the rows match the saved template again.
  useEffect(() => {
    if (!dirty) setSaveError(null);
  }, [dirty]);
  const reset = useApiMutation({ url: '/api/admin/dns/template/reset', invalidate: ['/api/admin/dns/template'], success: { id: 'Berhasil mengembalikan template bawaan', en: 'Default template restored' } });

  function update(i: number, patch: Partial<TRecord>) {
    setRows((rs) => rs.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  }

  /** Empty name/content are caught here; everything else is validated by the server (it names the line). */
  function localError(): string | null {
    const i = rows.findIndex((r) => !String(r.name ?? '').trim() || !String(r.content ?? '').trim());
    return i < 0 ? null : t(`Baris ${i + 1}: nama dan isi wajib diisi (pakai @ untuk domain utama).`, `Line ${i + 1}: name and value are required (use @ for the main domain).`);
  }

  async function save() {
    const local = localError();
    setSaveError(local);
    if (local) return;
    setSaving(true);
    try {
      await api('/api/admin/dns/template', { method: 'PUT', body: { records: rows.map(clean) } });
      toast.success(t('Berhasil menyimpan template DNS', 'DNS template saved'));
      await refetch();
    } catch (e) {
      setSaveError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  async function runPreview() {
    const local = localError();
    if (local) {
      setSaveError(local);
      return;
    }
    setPreviewBusy(true);
    try {
      const r = await api<{ records: PreviewRec[] }>('/api/admin/dns/template/preview', { method: 'POST', body: { records: rows.map(clean), domain: previewDomain || 'contoh.com' } });
      setPreview(r.records);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setPreviewBusy(false);
    }
  }

  const columns: Column<TRecord & { _i: number }>[] = [
    {
      key: 'type',
      header: t('Jenis', 'Type'),
      width: '8.5rem',
      render: (r) => (
        <Select aria-label={t('Jenis', 'Type')} selectSize="sm" value={r.type} onChange={(e) => update(r._i, { type: e.target.value })} options={RECORD_TYPES.map((x) => ({ value: x, label: x }))} />
      ),
    },
    {
      key: 'name',
      header: t('Nama', 'Name'),
      width: '10rem',
      primary: true,
      render: (r) => <Input aria-label={t('Nama', 'Name')} inputSize="sm" mono placeholder="@" value={r.name} onChange={(e) => update(r._i, { name: e.target.value })} />,
    },
    {
      key: 'content',
      header: t('Isi', 'Value'),
      render: (r) => <Input aria-label={t('Isi', 'Value')} inputSize="sm" mono placeholder="{ip}" value={r.content} onChange={(e) => update(r._i, { content: e.target.value })} />,
    },
    {
      key: 'priority',
      header: t('Prioritas', 'Priority'),
      width: '6rem',
      hideOnMobile: true,
      render: (r) => (r.type === 'MX' || r.type === 'SRV' ? <Input aria-label={t('Prioritas', 'Priority')} inputSize="sm" type="number" value={r.priority ?? ''} onChange={(e) => update(r._i, { priority: e.target.value === '' ? null : e.target.value })} /> : <span className="text-fg-subtle">—</span>),
    },
    {
      key: 'ttl',
      header: 'TTL',
      width: '9rem',
      hideOnMobile: true,
      render: (r) => <Input aria-label="TTL" inputSize="sm" type="number" placeholder={t('bawaan', 'default')} value={r.ttl ?? ''} onChange={(e) => update(r._i, { ttl: e.target.value === '' ? null : e.target.value })} />,
    },
    {
      key: 'locked',
      header: t('Dikunci', 'Locked'),
      width: '6rem',
      render: (r) => (
        <Tooltip content={r.locked ? t('Terkunci: pelanggan tidak bisa mengubah', 'Locked: customers cannot edit') : t('Terbuka: pelanggan boleh mengubah', 'Open: customers may edit')}>
          <span>
            <IconButton
              icon={r.locked ? Lock : LockOpen}
              label={r.locked ? t('Terkunci, klik untuk membuka', 'Locked, click to unlock') : t('Terbuka, klik untuk mengunci', 'Unlocked, click to lock')}
              variant="ghost"
              onClick={() => update(r._i, { locked: !r.locked })}
            />
          </span>
        </Tooltip>
      ),
    },
    {
      key: 'del',
      header: '',
      width: '3rem',
      align: 'right',
      render: (r) => <IconButton icon={Trash2} label={t('Hapus baris', 'Remove row')} variant="ghost" onClick={() => setRows((rs) => rs.filter((_, i) => i !== r._i))} />,
    },
  ];

  return (
    <div className="grid min-w-0 grid-cols-1 gap-6 pb-24">
      <PageHeader
        icon={RotateCcw}
        title={t('Template DNS', 'DNS Template')}
        description={t('Record bawaan yang dipasang di setiap zona baru dan saat pelanggan memilih “Kembalikan ke template”.', 'Default records installed in every new zone and when a customer picks “Reset to template”.')}
        badge={data?.is_default ? <Badge tone="neutral">{t('Bawaan', 'Default')}</Badge> : data ? <Badge tone="info">{t('Kustom', 'Customised')}</Badge> : undefined}
        actions={
          <>
            <Button variant="outline" icon={Eye} loading={previewBusy} onClick={runPreview}>
              {t('Pratinjau', 'Preview')}
            </Button>
            <Button
              variant="outline"
              icon={RotateCcw}
              onClick={() =>
                void confirm({
                  title: t('Kembalikan template bawaan?', 'Restore the default template?'),
                  description: t('Template kustom Anda diganti. Zona yang sudah ada tidak berubah.', 'Your custom template is replaced. Existing zones are not changed.'),
                  danger: true,
                  confirmLabel: t('Kembalikan', 'Restore'),
                  onConfirm: () => reset.mutateAsync({}),
                })
              }
            >
              {t('Bawaan', 'Restore default')}
            </Button>
          </>
        }
      />
      <Alert tone="info">
        {t('Perubahan template hanya berlaku untuk zona baru dan saat zona di-reset. Zona yang sudah ada tidak diubah otomatis.', 'Template changes only affect new zones and zone resets. Existing zones are not changed automatically.')}
      </Alert>
      {isLoading ? (
        <PageLoader />
      ) : error || !data ? (
        <ErrorState error={error} onRetry={refetch} />
      ) : (
        <>
          <Card>
            <CardHeader title={t('Placeholder', 'Placeholders')} description={t('Klik untuk menyalin lalu tempel di kolom isi.', 'Click to copy, then paste into a value field.')} />
            <CardContent className="flex flex-wrap gap-2">
              {data.placeholders.map((p) => (
                <Tooltip key={p.key} content={p.description}>
                  <button
                    type="button"
                    onClick={() => {
                      void copyText(p.key);
                      toast.success(t(`${p.key} disalin`, `${p.key} copied`));
                    }}
                    className="rounded-md border border-line bg-surface-2 px-2 py-1 font-mono text-xs text-fg hover:bg-surface-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    {p.key}
                  </button>
                </Tooltip>
              ))}
            </CardContent>
          </Card>
          {saveError && (
            <Alert tone="danger" title={t('Template belum bisa disimpan', 'Template could not be saved')}>
              {saveError}
            </Alert>
          )}
          <DataTable
            rows={rows.map((r, i) => ({ ...r, _i: i }))}
            columns={columns}
            rowKey={(r) => r._i}
            pageSize={0}
            dense
            toolbar={
              <Button size="sm" icon={Plus} onClick={() => setRows((rs) => [...rs, { name: '', type: 'A', content: '', ttl: null, priority: null, locked: true }])}>
                {t('Tambah baris', 'Add row')}
              </Button>
            }
            empty={{ title: t('Template kosong', 'Template is empty'), description: t('Template minimal berisi satu record NS di domain utama.', 'A template needs at least one apex NS record.') }}
          />
        </>
      )}
      <SaveBar dirty={dirty} saving={saving} onSave={save} onReset={() => { setRows(data?.records ?? []); setSaveError(null); }} message={t('Template belum disimpan', 'Template has unsaved changes')} />
      <Sheet open={!!preview} onOpenChange={(v) => !v && setPreview(null)} title={t('Pratinjau template', 'Template preview')} description={t('Seperti apa isi zona baru dengan template ini.', 'What a new zone looks like with this template.')} size="lg">
        <div className="grid gap-4">
          <FormField label={t('Contoh domain', 'Example domain')}>
            <div className="flex gap-2">
              <Input mono value={previewDomain} onChange={(e) => setPreviewDomain(e.target.value)} />
              <Button variant="outline" loading={previewBusy} onClick={runPreview}>
                {t('Perbarui', 'Refresh')}
              </Button>
            </div>
          </FormField>
          <ul className="divide-y divide-line rounded-lg border border-line">
            {preview?.map((r, i) => (
              <li key={i} className="grid gap-1 px-3 py-2 sm:grid-cols-[4rem_8rem_1fr] sm:items-baseline">
                <Badge outline className="w-fit font-mono">
                  {r.type}
                </Badge>
                <span className="break-all font-mono text-sm">{r.name}</span>
                <span className="break-all font-mono text-xs text-fg-muted">
                  {r.priority != null ? `${r.priority} ` : ''}
                  {r.content}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </Sheet>
    </div>
  );
}
