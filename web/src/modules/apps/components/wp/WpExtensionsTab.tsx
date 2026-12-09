import { ArrowUpCircle, Download, Palette, Power, PowerOff, Puzzle, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Alert, Badge, Button, confirm, DataTable, FormDialog, FormField, Input, Select, Switch, type Column } from '@/components/ui';
import { useApi, useApiMutation } from '@/lib/query';
import { t, type Msg } from '@/lib/i18n';
import { useForm } from '@/lib/useForm';
import type { WpCtx, WpItem } from './types';

type Kind = 'plugins' | 'themes';
type Action = 'activate' | 'deactivate' | 'update' | 'delete' | 'auto_update_on' | 'auto_update_off';

export function WpExtensionsTab({ ctx, kind }: { ctx: WpCtx; kind: Kind }) {
  const isPlugin = kind === 'plugins';
  const url = `${ctx.wp}/${kind}`;
  const [filter, setFilter] = useState('');
  const [installOpen, setInstallOpen] = useState(false);
  const list = useApi<{ items: WpItem[]; total: number }>(url, { params: { filter }, keepPrevious: true, staleTime: 5_000 });
  const items = list.data?.items ?? [];
  const noun = isPlugin ? t('plugin', 'plugin') : t('tema', 'theme');

  const act = useApiMutation<{ action: Action; names: string[]; success?: Msg }, { done?: string[]; job?: { id: number } }>({
    url: `${url}/action`,
    body: (v) => ({ action: v.action, names: v.names }),
    invalidate: [url, `${ctx.wp}/overview`],
    success: (res, v) => (res.job ? null : (v.success ?? { id: 'Berhasil menyimpan perubahan', en: 'Changes saved' })),
    onSuccess: (res) => {
      if (res.job) ctx.watchJob({ id: res.job.id, title: isPlugin ? t('Memperbarui plugin', 'Updating plugins') : t('Memperbarui tema', 'Updating themes'), success: isPlugin ? t('Berhasil memperbarui plugin', 'Plugins updated successfully') : t('Berhasil memperbarui tema', 'Themes updated successfully') });
    },
  });
  /** `success` = full toast text ("Berhasil mengaktifkan …"); update runs as a job and shows a progress dialog instead. */
  const run = (action: Action, names: string[], success?: Msg) => act.mutate({ action, names, success });
  const many = (n: number) => (isPlugin ? { id: `${n} plugin`, en: `${n} plugin${n > 1 ? 's' : ''}` } : { id: `${n} tema`, en: `${n} theme${n > 1 ? 's' : ''}` });

  const updates = items.filter((i) => i.update === 'available');

  const columns: Column<WpItem>[] = [
    {
      key: 'title',
      header: isPlugin ? 'Plugin' : t('Tema', 'Theme'),
      primary: true,
      sortValue: (i) => i.title.toLowerCase(),
      sortable: true,
      render: (i) => (
        <div className="min-w-0">
          <div className="truncate font-medium text-fg">{i.title || i.name}</div>
          <div className="truncate font-mono text-xs text-fg-subtle">{i.name}</div>
        </div>
      ),
    },
    {
      key: 'status',
      header: t('Status', 'Status'),
      render: (i) => (i.status === 'active' ? <Badge tone="success" dot>{t('Aktif', 'Active')}</Badge> : <Badge dot>{t('Nonaktif', 'Inactive')}</Badge>),
    },
    {
      key: 'version',
      header: t('Versi', 'Version'),
      render: (i) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-mono text-xs">{i.version}</span>
          {i.update === 'available' && <Badge tone="warning" size="sm" icon={ArrowUpCircle}>{i.update_version ?? t('baru', 'new')}</Badge>}
        </div>
      ),
    },
    {
      key: 'auto',
      header: t('Update otomatis', 'Auto-update'),
      hideBelowLg: true,
      render: (i) => (
        <Switch
          size="sm"
          checked={i.auto_update === 'on'}
          disabled={act.isPending}
          aria-label={t(`Update otomatis ${i.title}`, `Auto-update ${i.title}`)}
          onCheckedChange={(v) => run(v ? 'auto_update_on' : 'auto_update_off', [i.name], v ? { id: `Berhasil mengaktifkan update otomatis ${i.title}`, en: `Auto-update turned on for ${i.title}` } : { id: `Berhasil mematikan update otomatis ${i.title}`, en: `Auto-update turned off for ${i.title}` })}
        />
      ),
    },
  ];

  return (
    <div className="grid gap-4">
      {updates.length > 0 && (
        <Alert tone="warning" icon={ArrowUpCircle} title={t(`${updates.length} ${noun} punya versi baru`, `${updates.length} ${noun}${updates.length > 1 ? 's' : ''} can be updated`)} action={<Button size="sm" loading={act.isPending} onClick={() => run('update', ['*'])}>{t('Perbarui semua', 'Update all')}</Button>}>
          {t('Perbarui secara berkala untuk menutup celah keamanan. Disarankan membuat cadangan lebih dulu.', 'Update regularly to close security holes. A backup beforehand is a good idea.')}
        </Alert>
      )}
      <DataTable
        rows={items}
        loading={list.isLoading}
        error={list.error}
        onRetry={() => list.refetch()}
        rowKey={(i) => i.name}
        columns={columns}
        searchable
        searchPlaceholder={isPlugin ? t('Cari plugin…', 'Search plugins…') : t('Cari tema…', 'Search themes…')}
        searchText={(i) => `${i.title} ${i.name}`}
        toolbar={
          <>
            <Select className="w-44" aria-label={t('Filter', 'Filter')} value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t('Semua', 'All')} options={[
              { value: 'active', label: t('Aktif', 'Active') },
              { value: 'inactive', label: t('Nonaktif', 'Inactive') },
              { value: 'update', label: t('Perlu update', 'Needs update') },
            ]} />
            <Button icon={Download} onClick={() => setInstallOpen(true)}>{isPlugin ? t('Pasang plugin', 'Install plugin') : t('Pasang tema', 'Install theme')}</Button>
          </>
        }
        selectable={isPlugin}
        bulkActions={
          isPlugin
            ? [
                { label: t('Aktifkan', 'Activate'), icon: Power, onSelect: (rows, clear) => { const m = many(rows.length); run('activate', rows.map((r) => r.name), { id: `Berhasil mengaktifkan ${m.id}`, en: `${m.en} activated` }); clear(); } },
                { label: t('Nonaktifkan', 'Deactivate'), icon: PowerOff, onSelect: (rows, clear) => { const m = many(rows.length); run('deactivate', rows.map((r) => r.name), { id: `Berhasil menonaktifkan ${m.id}`, en: `${m.en} deactivated` }); clear(); } },
                { label: t('Perbarui', 'Update'), icon: ArrowUpCircle, onSelect: (rows, clear) => { run('update', rows.map((r) => r.name)); clear(); } },
              ]
            : undefined
        }
        rowActions={(i) => [
          { label: t('Aktifkan', 'Activate'), icon: Power, hidden: i.status === 'active', onSelect: () => run('activate', [i.name], { id: `Berhasil mengaktifkan ${i.title}`, en: `${i.title} activated` }) },
          { label: t('Nonaktifkan', 'Deactivate'), icon: PowerOff, hidden: !isPlugin || i.status !== 'active', onSelect: () => run('deactivate', [i.name], { id: `Berhasil menonaktifkan ${i.title}`, en: `${i.title} deactivated` }) },
          { label: t('Perbarui', 'Update'), icon: ArrowUpCircle, hidden: i.update !== 'available', onSelect: () => run('update', [i.name]) },
          {
            label: t('Hapus', 'Delete'),
            icon: Trash2,
            danger: true,
            separator: true,
            hidden: !isPlugin && i.status === 'active',
            onSelect: () =>
              void confirm({
                title: t(`Hapus ${i.title}?`, `Delete ${i.title}?`),
                description: isPlugin
                  ? t('Plugin dan filenya dihapus dari situs. Pengaturan di database biasanya tetap ada jika Anda memasangnya lagi.', 'The plugin and its files are removed. Settings in the database usually stay if you install it again.')
                  : t('Tema dan filenya dihapus dari situs.', 'The theme and its files are removed from the site.'),
                danger: true,
                confirmLabel: t('Hapus', 'Delete'),
                onConfirm: () => act.mutateAsync({ action: 'delete', names: [i.name], success: { id: `Berhasil menghapus ${i.title}`, en: `${i.title} deleted` } }),
              }),
          },
        ]}
        empty={{
          icon: isPlugin ? Puzzle : Palette,
          title: isPlugin ? t('Belum ada plugin', 'No plugins yet') : t('Belum ada tema', 'No themes yet'),
          description: filter ? t('Tidak ada yang cocok dengan filter ini.', 'Nothing matches this filter.') : isPlugin ? t('Plugin menambah fitur: SEO, formulir, cache, dan lainnya.', 'Plugins add features: SEO, forms, caching and more.') : t('Tema mengatur tampilan situs Anda.', 'Themes control how your site looks.'),
          action: <Button icon={Download} onClick={() => setInstallOpen(true)}>{isPlugin ? t('Pasang plugin', 'Install plugin') : t('Pasang tema', 'Install theme')}</Button>,
        }}
      />
      {installOpen && <InstallDialog ctx={ctx} kind={kind} onClose={() => setInstallOpen(false)} />}
    </div>
  );
}

function InstallDialog({ ctx, kind, onClose }: { ctx: WpCtx; kind: Kind; onClose: () => void }) {
  const isPlugin = kind === 'plugins';
  const form = useForm({ slug: '', activate: true });
  const install = useApiMutation<{ slug: string; activate: boolean }, { job: { id: number } }>({
    url: `${ctx.wp}/${kind}/install`,
    errorToast: false,
    invalidate: [`${ctx.wp}/${kind}`, `${ctx.wp}/overview`],
  });
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      icon={Download}
      title={isPlugin ? t('Pasang plugin', 'Install plugin') : t('Pasang tema', 'Install theme')}
      description={t('Dari direktori resmi wordpress.org.', 'From the official wordpress.org directory.')}
      submitLabel={t('Pasang', 'Install')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const slug = v.slug.trim().toLowerCase();
        if (!/^[a-z0-9][a-z0-9._-]*$/.test(slug)) {
          form.setError('slug', t('Gunakan nama slug dari alamat wordpress.org, mis. “wordpress-seo”.', 'Use the slug from the wordpress.org address, e.g. “wordpress-seo”.'));
          return;
        }
        const res = await install.mutateAsync({ slug, activate: v.activate });
        onClose();
        ctx.watchJob({ id: res.job.id, title: t(`Memasang ${slug}`, `Installing ${slug}`), success: t(`Berhasil memasang ${slug}`, `${slug} installed successfully`) });
      })}
    >
      <div className="grid gap-4">
        <FormField
          label={t('Slug', 'Slug')}
          hint={isPlugin ? t('Bagian terakhir alamat plugin: wordpress.org/plugins/contact-form-7 → contact-form-7', 'Last part of the plugin address: wordpress.org/plugins/contact-form-7 → contact-form-7') : t('Bagian terakhir alamat tema: wordpress.org/themes/astra → astra', 'Last part of the theme address: wordpress.org/themes/astra → astra')}
          error={form.errors.slug}
          required
        >
          <Input autoFocus mono placeholder={isPlugin ? 'contact-form-7' : 'astra'} {...form.bind('slug')} />
        </FormField>
        <Switch {...form.bindCheck('activate')} label={t('Aktifkan setelah dipasang', 'Activate after installing')} />
      </div>
    </FormDialog>
  );
}
