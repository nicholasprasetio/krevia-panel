import { Copy, Package, Save, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import {
  Alert, Badge, Button, Card, CardContent, CardHeader, DataTable, ErrorState, FormField, Input, JobProgressDialog, PageHeader, PageLoader, Section, SectionStack,
  StatusBadge, Switch, Tabs, TabsContent, TabsList, TabsTrigger, Textarea, Checkbox, type Column,
} from '@/components/ui';
import { api } from '@/lib/api';
import { formatMB } from '@/lib/format';
import { t, tm } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { invalidate, useApi, useListQuery } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import {
  FEATURE_GROUP_LABEL, LIMIT_GROUP_LABEL, unitText, useFeaturesMeta, type AccountListItem, type FeaturesMeta, type PackageRow,
} from '../api';
import { usePackageActions } from '../components/PackageActions';

type FormValues = {
  name: string; description: string; is_public: boolean; price_monthly: number; price_yearly: number;
  shell_access: boolean; php_versions: string[]; disabled_features: string[];
  [limit: string]: string | number | boolean | string[];
};

export default function PackageEditor() {
  const { id } = useParams();
  const isNew = !id || id === 'new';
  const features = useFeaturesMeta();
  const q = useApi<PackageRow>(isNew ? null : `/api/admin/packages/${id}`, { retry: false });
  if (features.isLoading || (!isNew && q.isLoading)) return <PageLoader />;
  if (features.error || !features.data) return <ErrorState error={features.error} onRetry={() => void features.refetch()} />;
  if (!isNew && (q.error || !q.data)) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return <Editor key={q.data?.id ?? 'new'} pkg={q.data} meta={features.data} />;
}

/** Starting limits for a brand-new package (same as the server's column defaults) so "0 = unlimited" is never the accidental default. */
const NEW_PACKAGE_LIMITS: Record<string, number> = {
  disk_mb: 1024, bandwidth_mb: 10240, inodes: 0, max_domains: 1, max_subdomains: 10, max_aliases: 5, max_email_accounts: 10, email_quota_mb: 1024,
  max_email_forwarders: 50, max_mailing_lists: 2, max_emails_per_hour: 300, max_databases: 5, max_ftp_accounts: 5, max_cron_jobs: 10, max_apps: 2,
  max_backups: 5, cpu_percent: 100, memory_mb: 1024, max_processes: 100, io_weight: 100,
};

function initialValues(pkg: PackageRow | undefined, meta: FeaturesMeta): FormValues {
  const v: FormValues = {
    name: pkg?.name ?? '', description: pkg?.description ?? '', is_public: pkg?.is_public ?? true,
    price_monthly: pkg?.price_monthly ?? 0, price_yearly: pkg?.price_yearly ?? 0,
    shell_access: pkg?.shell_access ?? false, php_versions: pkg?.php_versions ?? [], disabled_features: pkg?.disabled_features ?? [],
  };
  for (const l of meta.limits) v[l.key] = Number(pkg ? (pkg[l.key] ?? 0) : (NEW_PACKAGE_LIMITS[l.key] ?? 0));
  return v;
}

function Editor({ pkg, meta }: { pkg?: PackageRow; meta: FeaturesMeta }) {
  const navigate = useNavigate();
  const isNew = !pkg;
  const editable = isNew || pkg.editable;
  const form = useForm<FormValues>(initialValues(pkg, meta));
  const v = form.values;
  const [jobId, setJobId] = useState<number | null>(null);
  const actions = usePackageActions({ onDeleted: () => navigate(adminPath('packages')), onCloned: (p) => navigate(adminPath(`packages/${p.id}`)) });

  const limitGroups = useMemo(() => {
    const map = new Map<string, FeaturesMeta['limits']>();
    for (const l of meta.limits) map.set(l.group, [...(map.get(l.group) ?? []), l]);
    return [...map.entries()];
  }, [meta]);

  const totalFeatures = meta.groups.reduce((n, g) => n + g.features.length, 0);
  const enabledCount = totalFeatures - v.disabled_features.length;

  const setFeature = (key: string, on: boolean) =>
    form.setValue('disabled_features', on ? v.disabled_features.filter((k) => k !== key) : [...new Set([...v.disabled_features, key])]);
  const setGroup = (keys: string[], on: boolean) =>
    form.setValue('disabled_features', on ? v.disabled_features.filter((k) => !keys.includes(k)) : [...new Set([...v.disabled_features, ...keys])]);

  const save = form.handleSubmit(async (x) => {
    if (x.name.trim().length < 2) {
      form.setError('name', t('Nama paket minimal 2 karakter', 'Package name needs at least 2 characters'));
      return;
    }
    const body: Record<string, unknown> = {
      name: x.name.trim(), description: (x.description ?? '').trim(), is_public: x.is_public,
      price_monthly: Number(x.price_monthly) || 0, price_yearly: Number(x.price_yearly) || 0,
      shell_access: x.shell_access, php_versions: x.php_versions, disabled_features: x.disabled_features,
    };
    for (const l of meta.limits) body[l.key] = Math.max(0, Math.floor(Number(x[l.key]) || 0));
    const { toast } = await import('sonner');
    if (isNew) {
      const created = await api<PackageRow>('/api/admin/packages', { method: 'POST', body });
      await invalidate('/api/admin/packages', '/api/admin/accounts/meta');
      toast.success(t(`Berhasil membuat paket ${created.name}`, `Package ${created.name} created`));
      navigate(adminPath(`packages/${created.id}`), { replace: true });
      return;
    }
    const res = await api<PackageRow & { applied?: { applied?: number; failed?: { id: number; error: string }[]; job?: { id: number } } }>(`/api/admin/packages/${pkg.id}`, { method: 'PATCH', body });
    await invalidate('/api/admin/packages', '/api/admin/accounts/meta', '/api/admin/accounts', '/api/accounts');
    const ap = res.applied;
    if (ap?.job?.id) setJobId(ap.job.id);
    else if (ap?.failed?.length) toast.warning(t(`Tersimpan, tetapi ${ap.failed.length} akun gagal diperbarui: ${ap.failed.map((f) => f.error).slice(0, 2).join('; ')}`, `Saved, but ${ap.failed.length} accounts failed to update: ${ap.failed.map((f) => f.error).slice(0, 2).join('; ')}`));
    else toast.success(ap?.applied ? t(`Berhasil menyimpan paket dan memperbarui ${ap.applied} akun`, `Package saved and ${ap.applied} accounts updated`) : t('Berhasil menyimpan paket', 'Package saved'));
    form.reset(initialValues(res, meta));
  });

  const phpAll = v.php_versions.length === 0;

  return (
    <div className="grid gap-6 pb-24">
      <PageHeader
        icon={Package}
        title={isNew ? t('Buat paket baru', 'Create package') : pkg.name}
        description={isNew ? t('Isi nama dan batasnya. Angka 0 berarti tak terbatas.', 'Give it a name and limits. A value of 0 means unlimited.') : t(`${pkg.accounts_count} akun memakai paket ini.`, `${pkg.accounts_count} accounts use this package.`)}
        badge={!isNew && (pkg.scope === 'global' ? <Badge tone="neutral">{t('Global', 'Global')}</Badge> : <Badge tone="info">{pkg.owner ? pkg.owner.name || pkg.owner.username : t('Milik Anda', 'Yours')}</Badge>)}
        back={{ to: adminPath('packages'), label: t('Semua paket', 'All packages') }}
        actions={!isNew && (
          <>
            <Button variant="outline" icon={Copy} onClick={() => actions.clone(pkg)}>{t('Gandakan', 'Clone')}</Button>
            {pkg.editable && <Button variant="danger-outline" icon={Trash2} onClick={() => void actions.remove(pkg)}>{t('Hapus', 'Delete')}</Button>}
          </>
        )}
      />
      {!editable && (
        <Alert tone="info" action={<Button size="sm" variant="outline" icon={Copy} onClick={() => actions.clone(pkg!)}>{t('Gandakan paket ini', 'Clone this package')}</Button>}>
          {t('Ini paket global milik server, jadi hanya bisa dilihat. Gandakan untuk membuat versi Anda sendiri.', 'This is a global server package, so it is read-only. Clone it to make your own version.')}
        </Alert>
      )}

      <Tabs defaultValue="settings">
        <TabsList>
          <TabsTrigger value="settings">{t('Pengaturan', 'Settings')}</TabsTrigger>
          <TabsTrigger value="features" count={`${enabledCount}/${totalFeatures}` as unknown as number}>{t('Fitur', 'Features')}</TabsTrigger>
          {!isNew && <TabsTrigger value="accounts" count={pkg.accounts_count}>{t('Akun', 'Accounts')}</TabsTrigger>}
        </TabsList>

        <TabsContent value="settings" className="pt-6">
          <fieldset disabled={!editable} className="min-w-0">
            <SectionStack>
              <Section title={t('Umum', 'General')} description={t('Nama dan harga tampil ke pelanggan di pilihan paket.', 'The name and price are shown to customers in package pickers.')}>
                <div className="grid gap-4">
                  <FormField label={t('Nama paket', 'Package name')} error={form.errors.name} required><Input {...form.bind('name')} /></FormField>
                  <FormField label={t('Deskripsi', 'Description')} optional error={form.errors.description}><Textarea rows={2} {...form.bind('description')} /></FormField>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <FormField label={t('Harga bulanan', 'Monthly price')} error={form.errors.price_monthly}><Input type="number" min={0} prefix="Rp" {...form.bind('price_monthly')} /></FormField>
                    <FormField label={t('Harga tahunan', 'Yearly price')} error={form.errors.price_yearly}><Input type="number" min={0} prefix="Rp" {...form.bind('price_yearly')} /></FormField>
                  </div>
                  <Switch {...form.bindCheck('is_public')} label={t('Tampilkan sebagai paket publik', 'Show as a public package')} description={t('Paket tersembunyi hanya bisa dipilih staf saat membuat akun.', 'Hidden packages can only be picked by staff when creating accounts.')} />
                </div>
              </Section>

              {limitGroups.map(([group, limits]) => (
                <Section key={group} title={tm(LIMIT_GROUP_LABEL[group] ?? { id: group, en: group })} description={group === 'resources' ? t('0 = tak terbatas.', '0 = unlimited.') : group === 'performance' ? t('Pembatasan CPU, memori dan proses di server. 0 = tanpa batas khusus.', 'CPU, memory and process caps on the server. 0 = no special cap.') : undefined}>
                  <div className="grid gap-4 sm:grid-cols-2">
                    {limits.map((l) => (
                      <FormField key={l.key} label={tm(l.label)} error={form.errors[l.key]}>
                        <Input type="number" min={0} suffix={unitText(l.unit)} {...form.bind(l.key)} />
                      </FormField>
                    ))}
                  </div>
                </Section>
              ))}

              <Section title="PHP" description={t('Versi PHP yang boleh dipilih pelanggan. Kosong = semua versi yang terpasang.', 'PHP versions customers may choose. Empty = all installed versions.')}>
                <div className="grid gap-3">
                  <Switch checked={phpAll} onCheckedChange={(on) => form.setValue('php_versions', on ? [] : [meta.default_php])} label={t('Izinkan semua versi terpasang', 'Allow all installed versions')} />
                  {!phpAll && (
                    <div className="flex flex-wrap gap-4">
                      {meta.php_versions.map((p) => (
                        <Checkbox key={p} label={`PHP ${p}`} checked={v.php_versions.includes(p)} onCheckedChange={(on) => form.setValue('php_versions', on ? [...v.php_versions, p] : v.php_versions.filter((x) => x !== p))} />
                      ))}
                    </div>
                  )}
                </div>
              </Section>

              <Section title={t('Akses shell', 'Shell access')}>
                <Switch {...form.bindCheck('shell_access')} label={t('Izinkan akses shell (SSH)', 'Allow shell (SSH) access')} description={t('Bisa diubah per akun di tab "Batas & penyesuaian".', 'Can be overridden per account under "Limits & overrides".')} />
              </Section>
            </SectionStack>
          </fieldset>
        </TabsContent>

        <TabsContent value="features" className="pt-6">
          <fieldset disabled={!editable} className="grid min-w-0 gap-4">
            <Alert tone="info">{t('Fitur yang dimatikan hilang dari menu pelanggan dan ditolak oleh server. Perubahan berlaku ke semua akun yang memakai paket ini.', 'Features switched off disappear from the customer menu and are refused by the server. Changes apply to every account using this package.')}</Alert>
            {meta.groups.map((g) => {
              const keys = g.features.map((f) => f.key);
              const on = keys.filter((k) => !v.disabled_features.includes(k)).length;
              return (
                <Card key={g.key}>
                  <CardHeader
                    title={tm(FEATURE_GROUP_LABEL[g.key] ?? { id: g.key, en: g.key })}
                    description={t(`${on} dari ${keys.length} aktif`, `${on} of ${keys.length} enabled`)}
                    actions={editable && (
                      <div className="flex gap-1">
                        <Button size="xs" variant="ghost" disabled={on === keys.length} onClick={() => setGroup(keys, true)}>{t('Aktifkan semua', 'Enable all')}</Button>
                        <Button size="xs" variant="ghost" disabled={on === 0} onClick={() => setGroup(keys, false)}>{t('Matikan semua', 'Disable all')}</Button>
                      </div>
                    )}
                  />
                  <CardContent className="grid gap-4 md:grid-cols-2">
                    {g.features.map((f) => (
                      <Switch key={f.key} checked={!v.disabled_features.includes(f.key)} onCheckedChange={(x) => setFeature(f.key, x)} label={tm(f.label)} description={f.description ? tm(f.description) : undefined} />
                    ))}
                  </CardContent>
                </Card>
              );
            })}
          </fieldset>
        </TabsContent>

        {!isNew && <TabsContent value="accounts" className="pt-6"><PackageAccounts pkg={pkg} /></TabsContent>}
      </Tabs>

      {editable && (
        <div className="sticky bottom-3 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface p-3 shadow-lg">
          <span className="text-sm text-fg-muted">{form.dirty ? t('Ada perubahan yang belum disimpan.', 'You have unsaved changes.') : isNew ? t('Paket baru belum disimpan.', 'The new package is not saved yet.') : t('Semua perubahan tersimpan.', 'All changes saved.')}</span>
          <div className="flex gap-2">
            {!isNew && <Button variant="outline" disabled={!form.dirty} onClick={() => form.reset()}>{t('Batalkan', 'Discard')}</Button>}
            <Button icon={Save} loading={form.submitting} disabled={!isNew && !form.dirty} onClick={() => void save()}>{isNew ? t('Buat paket', 'Create package') : t('Simpan paket', 'Save package')}</Button>
          </div>
        </div>
      )}
      {actions.dialogs}
      <JobProgressDialog
        jobId={jobId}
        onClose={() => setJobId(null)}
        title={t('Menerapkan perubahan paket ke semua akun', 'Applying package changes to all accounts')}
        description={t('Jumlah akunnya banyak, jadi diproses di latar belakang.', 'There are many accounts, so this runs in the background.')}
        successMessage={t('Semua akun berhasil diperbarui', 'All accounts updated')}
        onDone={() => void invalidate('/api/admin/accounts', '/api/accounts')}
      />
    </div>
  );
}

function PackageAccounts({ pkg }: { pkg: PackageRow }) {
  const list = useListQuery<AccountListItem>(`/api/admin/packages/${pkg.id}/accounts`, { perPage: 10 });
  const columns: Column<AccountListItem>[] = [
    { key: 'primary_domain', header: 'Domain', primary: true, render: (a) => <div><div className="font-medium">{a.primary_domain}</div><div className="font-mono text-xs text-fg-muted">{a.username}</div></div> },
    { key: 'owner', header: t('Pemilik', 'Owner'), hideOnMobile: true, render: (a) => a.owner?.name || a.owner?.username || '-' },
    { key: 'disk', header: 'Disk', render: (a) => `${formatMB(a.disk_used_mb)} / ${formatMB(a.disk_limit_mb, { zeroIsUnlimited: true })}` },
    { key: 'status', header: 'Status', render: (a) => <StatusBadge status={a.status} /> },
  ];
  return <DataTable<AccountListItem> list={list} columns={columns} searchable rowHref={(a) => adminPath(`accounts/${a.id}`)} empty={{ icon: Package, title: t('Belum ada akun di paket ini', 'No accounts on this package yet') }} />;
}

