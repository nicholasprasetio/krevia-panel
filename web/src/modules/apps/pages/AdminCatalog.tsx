import { ArrowUpCircle, Boxes, RefreshCw, Settings2 } from 'lucide-react';
import { useState } from 'react';
import { Alert, Badge, Button, DataTable, FormDialog, FormField, Input, PageHeader, Switch, Textarea, type Column } from '@/components/ui';
import { isApiError } from '@/lib/api';
import { formatRelative } from '@/lib/format';
import { t, tm } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { categoryLabel, type CatalogEntry } from '../api';
import { AppIcon } from '../components/AppIcon';

const URL = '/api/admin/apps/catalog';

export default function AdminCatalog() {
  const q = useApi<{ items: CatalogEntry[]; latest_checked_at: string | null }>(URL);
  const [edit, setEdit] = useState<CatalogEntry | null>(null);
  const refresh = useApiMutation<void, { simulated: boolean; versions: Record<string, string> }>({
    url: `${URL}/refresh`,
    invalidate: [URL],
    success: (r) => (r.simulated ? { id: 'Berhasil memeriksa versi (mode simulasi memakai versi bawaan)', en: 'Versions checked (simulation uses the built-in versions)' } : { id: 'Berhasil memeriksa versi terbaru', en: 'Latest versions checked' }),
  });
  const toggle = useApiMutation<{ key: string; enabled: boolean }>({ method: 'PUT', url: (v) => `${URL}/${v.key}`, body: (v) => ({ enabled: v.enabled }), invalidate: [URL], success: { id: 'Berhasil menyimpan katalog', en: 'Catalog saved' } });

  const columns: Column<CatalogEntry>[] = [
    { key: 'name', header: t('Aplikasi', 'Application'), primary: true, sortValue: (a) => a.name, sortable: true, render: (a) => <div className="flex items-center gap-3"><AppIcon app={a.key} category={a.category} size="sm" /><div><div className="font-medium text-fg">{a.name}</div><div className="font-mono text-xs text-fg-subtle">{a.key}</div></div></div> },
    { key: 'category', header: t('Kategori', 'Category'), hideBelowLg: true, render: (a) => categoryLabel(a.category) },
    { key: 'version', header: t('Versi', 'Version'), render: (a) => <span className="inline-flex flex-wrap items-center gap-1.5 font-mono text-xs">{a.version}{a.override?.version && <Badge size="sm" tone="info">{t('dikunci', 'pinned')}</Badge>}{a.mirror && <Badge size="sm" tone="primary">Mirror</Badge>}</span> },
    { key: 'installs', header: t('Terpasang', 'Installs'), align: 'right', sortValue: (a) => a.installs ?? 0, sortable: true, render: (a) => a.installs ?? 0 },
    { key: 'enabled', header: t('Aktif', 'Enabled'), render: (a) => <Switch size="sm" checked={a.enabled} disabled={toggle.isPending} aria-label={t(`Aktifkan ${a.name}`, `Enable ${a.name}`)} onCheckedChange={(v) => toggle.mutate({ key: a.key, enabled: v })} /> },
    { key: 'edit', header: '', label: t('Atur', 'Settings'), align: 'right', render: (a) => <Button size="sm" variant="outline" icon={Settings2} onClick={() => setEdit(a)}>{t('Atur', 'Settings')}</Button> },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Boxes}
        title={t('Katalog Aplikasi', 'App Catalog')}
        description={t('Pilih aplikasi yang boleh dipasang pelanggan, kunci versi, atau pakai mirror unduhan sendiri.', 'Choose which apps customers may install, pin versions, or use your own download mirror.')}
        actions={<Button icon={RefreshCw} loading={refresh.isPending} onClick={() => refresh.mutate()}>{t('Periksa versi terbaru', 'Check latest versions')}</Button>}
      />
      {q.data?.latest_checked_at && <p className="text-sm text-fg-muted">{t('Terakhir diperiksa ', 'Last checked ')}{formatRelative(q.data.latest_checked_at)}</p>}
      <DataTable rows={q.data?.items ?? []} rowKey={(a) => a.key} loading={q.isLoading} error={q.error} onRetry={() => q.refetch()} columns={columns} searchable searchText={(a) => `${a.name} ${a.key}`} searchPlaceholder={t('Cari aplikasi…', 'Search applications…')} pageSize={0} />
      {edit && <EditDialog app={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function EditDialog({ app, onClose }: { app: CatalogEntry; onClose: () => void }) {
  const o = app.override;
  const archive = app.installer === 'archive';
  const form = useForm({ version: o?.version ?? '', mirror_url: o?.mirror_url ?? '', mirror_sha256: o?.mirror_sha256 ?? '', notes: o?.notes ?? '', enabled: app.enabled });
  const save = useApiMutation<Record<string, unknown>>({ method: 'PUT', url: `${URL}/${app.key}`, invalidate: [URL], errorToast: false, success: { id: 'Berhasil menyimpan katalog', en: 'Catalog saved' } });
  return (
    <FormDialog
      open
      onOpenChange={(v) => !v && onClose()}
      icon={Settings2}
      title={t(`Atur ${app.name}`, `Configure ${app.name}`)}
      description={tm(app.description)}
      size="lg"
      submitLabel={t('Simpan', 'Save')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const mirror = v.mirror_url.trim();
        const sha = v.mirror_sha256.trim().toLowerCase();
        const version = v.version.trim();
        // the same checks as the server, shown inline before the round trip
        let bad = false;
        if (version && !/^\d+\.\d+(\.\d+){0,2}$/.test(version)) { form.setError('version', t('Format versi: 1.2, 1.2.3 atau 1.2.3.4.', 'Version format: 1.2, 1.2.3 or 1.2.3.4.')); bad = true; }
        if (archive && mirror && !/^https:\/\/[^\s/@]+(\/\S*)?$/i.test(mirror)) { form.setError('mirror_url', t('URL mirror harus diawali https:// dan tanpa nama pengguna/kata sandi.', 'The mirror URL must start with https:// and contain no credentials.')); bad = true; }
        if (archive && mirror && !/^[a-f0-9]{64}$/.test(sha)) { form.setError('mirror_sha256', t('Wajib diisi: 64 karakter heksadesimal.', 'Required: 64 hexadecimal characters.')); bad = true; }
        if (bad) return;
        const body: Record<string, unknown> = { enabled: v.enabled, version: version || null, notes: v.notes.trim() || null };
        if (archive) {
          body.mirror_url = mirror || null;
          if (mirror) body.mirror_sha256 = sha;
        }
        try {
          await save.mutateAsync(body);
        } catch (e) {
          // mirror errors (private host, no archive download) come without `fields`: show them under the URL
          if (isApiError(e) && !Object.keys(e.fields ?? {}).length && mirror && e.status === 400) {
            form.setError('mirror_url', e.message);
            return;
          }
          throw e;
        }
        onClose();
      })}
    >
      <div className="grid gap-4">
        <Switch {...form.bindCheck('enabled')} label={t('Boleh dipasang pelanggan', 'Customers may install it')} description={t('Aplikasi yang dimatikan tersembunyi dari katalog; instalasi yang ada tidak terpengaruh.', 'Disabled apps are hidden from the catalog; existing installs are not affected.')} />
        <FormField label={t('Kunci versi', 'Pin version')} hint={app.key === 'woocommerce' ? t('Kunci versi WordPress, bukan WooCommerce.', 'Pin the WordPress version instead of WooCommerce.') : t(`Kosongkan untuk memakai versi terbaru (sekarang ${app.reference_version}). Contoh: 1.2.3`, `Leave empty for the latest (reference ${app.reference_version}). Example: 1.2.3`)} error={form.errors.version}>
          <Input mono disabled={app.key === 'woocommerce'} {...form.bind('version')} />
        </FormField>
        {archive ? (
          <>
            <FormField label={t('URL mirror unduhan', 'Download mirror URL')} hint={t('Harus https. Placeholder: {version}, {branch}, {branch_nodot}.', 'Must be https. Placeholders: {version}, {branch}, {branch_nodot}.')} error={form.errors.mirror_url} optional>
              <Input mono placeholder="https://mirror.example.id/app-{version}.zip" {...form.bind('mirror_url')} />
            </FormField>
            {form.values.mirror_url.trim() && (
              <FormField label="SHA-256" hint={t('Wajib untuk mirror: 64 karakter heksadesimal.', 'Required for a mirror: 64 hex characters.')} error={form.errors.mirror_sha256} required>
                <Input mono {...form.bind('mirror_sha256')} />
              </FormField>
            )}
          </>
        ) : (
          <Alert tone="neutral" icon={ArrowUpCircle}>{t('Aplikasi ini dipasang lewat WP-CLI atau Composer sehingga mirror unduhan tidak berlaku.', 'This app installs through WP-CLI or Composer, so a download mirror does not apply.')}</Alert>
        )}
        <FormField label={t('Catatan untuk pelanggan', 'Note for customers')} optional error={form.errors.notes}>
          <Textarea rows={3} maxLength={500} {...form.bind('notes')} />
        </FormField>
      </div>
    </FormDialog>
  );
}
