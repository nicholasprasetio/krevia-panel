import { ArrowUpCircle, Download, History, Package, Plus, RefreshCw, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  Alert, Badge, Button, Card, CardContent, confirm, DataTable, FormDialog, FormField, JobProgressDialog, PageHeader, Select, StatCard, StatusBadge,
  Switch, Tabs, TabsContent, TabsList, TabsTrigger, Textarea, type Column,
} from '@/components/ui';
import { formatDateTime, formatRelative } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { invalidate, useApi, useApiMutation, useListQuery } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { ADMIN, aptText, type AptHistoryItem, type JobResponse, type PackageRow, type UpdatesResponse, type UpgradablePackage } from '../api';

interface RunningJob { id: number; title: { id: string; en: string } }

export default function Updates() {
  const q = useApi<UpdatesResponse>(`${ADMIN}/updates`, {
    refetchInterval: (query) => (query.state.data?.busy_job ? 3000 : 30_000),
  });
  const [job, setJob] = useState<RunningJob | null>(null);
  const [installOpen, setInstallOpen] = useState(false);
  const d = q.data;
  const refreshAll = () => invalidate(`${ADMIN}/updates`, `${ADMIN}/packages`, `${ADMIN}/info`);

  const check = useApiMutation<void, JobResponse>({
    url: `${ADMIN}/updates/check`,
    onSuccess: (r) => setJob({ id: r.job.id, title: { id: 'Memeriksa pembaruan', en: 'Checking for updates' } }),
  });
  const upgrade = useApiMutation<{ security_only?: boolean; packages?: string[]; full?: boolean; confirm_remove?: string[] }, JobResponse>({
    url: `${ADMIN}/updates/upgrade`,
    onSuccess: (r, v) => {
      refreshAll();
      setJob({
        id: r.job.id,
        title: v.full ? { id: 'Memasang pembaruan penuh', en: 'Installing full upgrade' } : v.packages ? { id: 'Memasang pembaruan terpilih', en: 'Installing selected updates' } : v.security_only ? { id: 'Memasang pembaruan keamanan', en: 'Installing security updates' } : { id: 'Memasang semua pembaruan', en: 'Installing all updates' },
      });
    },
  });
  const auto = useApiMutation<{ enabled: boolean }>({
    method: 'PUT',
    url: `${ADMIN}/updates/auto`,
    invalidate: [`${ADMIN}/updates`],
    success: (_r, v) => (v.enabled ? { id: 'Berhasil mengaktifkan pembaruan keamanan otomatis', en: 'Automatic security updates turned on' } : { id: 'Berhasil mematikan pembaruan keamanan otomatis', en: 'Automatic security updates turned off' }),
  });

  const upgradeAll = async (securityOnly: boolean) => {
    if (!d) return;
    const n = securityOnly ? d.counts.security : d.counts.total;
    await confirm({
      title: securityOnly ? t(`Pasang ${n} pembaruan keamanan?`, `Install ${n} security updates?`) : t(`Pasang ${n} pembaruan?`, `Install ${n} updates?`),
      description: t(
        'Proses berjalan di latar belakang dan bisa memakan beberapa menit. Layanan yang diperbarui dimulai ulang sebentar. Paket tidak akan dihapus. Kernel baru baru aktif setelah server dimulai ulang.',
        'This runs in the background and can take a few minutes. Updated services restart briefly. No package is removed. A new kernel only takes effect after a server restart.',
      ),
      confirmLabel: t('Pasang sekarang', 'Install now'),
      onConfirm: () => upgrade.mutateAsync(securityOnly ? { security_only: true } : {}),
    });
  };

  const fullUpgrade = async () => {
    const f = d?.full_upgrade;
    if (!d || !f) return;
    await confirm({
      title: t('Jalankan pembaruan penuh?', 'Run a full upgrade?'),
      description: f.removes.length
        ? t(
            `Pembaruan penuh bisa menghapus paket. Akan dihapus: ${f.removes.join(', ')}. Pasang ${f.installs} paket tambahan yang saat ini tertahan. Pastikan paket tersebut tidak dipakai layanan Anda.`,
            `A full upgrade can remove packages. To be removed: ${f.removes.join(', ')}. It also installs ${f.installs} packages that are currently kept back. Make sure your services do not need them.`,
          )
        : t(`Memasang ${f.installs} paket yang saat ini tertahan. Tidak ada paket yang dihapus.`, `Installs ${f.installs} packages that are currently kept back. Nothing is removed.`),
      confirmLabel: t('Jalankan pembaruan penuh', 'Run full upgrade'),
      onConfirm: () => upgrade.mutateAsync({ full: true, confirm_remove: f.removes }),
    });
  };

  const cols: Column<UpgradablePackage>[] = [
    { key: 'name', header: t('Paket', 'Package'), primary: true, sortable: true, render: (p) => <span className="font-mono font-medium">{p.name}</span> },
    { key: 'current', header: t('Versi sekarang', 'Current'), mono: true, hideBelowLg: true },
    { key: 'candidate', header: t('Versi baru', 'New version'), mono: true },
    {
      key: 'security',
      header: t('Jenis', 'Type'),
      sortValue: (p) => (p.security ? 0 : 1),
      sortable: true,
      render: (p) => (
        <div className="flex flex-wrap gap-1">
          {p.security ? <Badge tone="danger" icon={ShieldAlert}>{t('Keamanan', 'Security')}</Badge> : <Badge>{t('Biasa', 'Regular')}</Badge>}
          {p.new && <Badge tone="info">{t('Paket baru', 'New package')}</Badge>}
        </div>
      ),
    },
  ];

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <PageHeader
        icon={ArrowUpCircle}
        title={t('Pembaruan sistem', 'System updates')}
        description={t('Jaga server tetap aman dengan memasang pembaruan Ubuntu, dan kelola paket yang terpasang.', 'Keep the server safe by installing Ubuntu updates and managing installed packages.')}
        actions={
          <>
            <Button variant="outline" icon={RefreshCw} loading={check.isPending} disabled={!!d?.busy_job} onClick={() => check.mutate(undefined)}>
              {t('Periksa pembaruan', 'Check for updates')}
            </Button>
            <Button icon={Download} disabled={!d || d.counts.total === 0 || !!d.busy_job} onClick={() => void upgradeAll(false)}>
              {t('Pasang semua', 'Install all')}
            </Button>
          </>
        }
      />
      {d?.busy_job && (
        <Alert
          tone="info"
          title={t('Ada proses apt yang sedang berjalan', 'An apt task is running')}
          action={<Button size="sm" variant="outline" onClick={() => setJob({ id: d.busy_job!.id, title: { id: 'Proses apt berjalan', en: 'Running apt task' } })}>{t('Lihat progres', 'View progress')}</Button>}
        >
          {t('Tombol pembaruan dinonaktifkan sampai proses selesai.', 'Update buttons are disabled until it finishes.')}
        </Alert>
      )}
      {d && (d.kept_back.length > 0 || d.phased.length > 0) && (
        <div className="grid gap-4">
          {d.kept_back.length > 0 && (
            <Alert
              tone="warning"
              title={t(`${d.kept_back.length} paket tertahan (tidak ikut dipasang)`, `${d.kept_back.length} packages kept back (not installed)`)}
              action={d.full_upgrade ? <Button size="sm" variant="outline" disabled={!!d.busy_job} onClick={() => void fullUpgrade()}>{t('Pembaruan penuh…', 'Full upgrade…')}</Button> : undefined}
            >
              {t(
                'Pembaruan ini butuh paket baru atau penghapusan paket, jadi "Pasang semua" tidak menyentuhnya. Pembaruan penuh adalah tindakan terpisah dan meminta konfirmasi.',
                'These updates need new dependencies or removals, so "Install all" leaves them alone. A full upgrade is a separate action and asks for confirmation.',
              )}
              <span className="mt-1 block font-mono text-xs">{d.kept_back.join(', ')}</span>
            </Alert>
          )}
          {d.phased.length > 0 && (
            <Alert tone="info" title={t(`${d.phased.length} paket ditunda oleh Ubuntu (bertahap)`, `${d.phased.length} packages deferred by Ubuntu (phased)`)}>
              {t(
                'Ubuntu merilis pembaruan ini bertahap ke sebagian server dulu. Pembaruan akan muncul sendiri saat giliran server ini tiba.',
                'Ubuntu is rolling these updates out to a few servers at a time. They will appear on their own when the rollout reaches this server.',
              )}
              <span className="mt-1 block font-mono text-xs">{d.phased.join(', ')}</span>
            </Alert>
          )}
        </div>
      )}
      {d?.reboot_required && (
        <Alert tone="warning" title={t('Server perlu dimulai ulang', 'The server needs a restart')} action={<Button size="sm" variant="outline" to={adminPath('server')}>{t('Buka informasi server', 'Open server info')}</Button>}>
          {t('Pembaruan yang sudah dipasang baru aktif setelah restart.', 'Updates already installed only take effect after a restart.')}
          {d.reboot_packages.length > 0 && <span className="mt-1 block font-mono text-xs">{d.reboot_packages.join(', ')}</span>}
        </Alert>
      )}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard icon={ArrowUpCircle} label={t('Akan dipasang', 'Will be installed')} value={d?.counts.total ?? '…'} tone={d && d.counts.total ? 'warning' : 'success'} loading={q.isLoading} />
        <StatCard icon={ShieldAlert} label={t('Pembaruan keamanan', 'Security updates')} value={d?.counts.security ?? '…'} tone={d && d.counts.security ? 'danger' : 'success'} loading={q.isLoading} />
        <StatCard icon={RefreshCw} label={t('Terakhir diperiksa', 'Last checked')} value={d?.checked_at ? formatRelative(d.checked_at) : t('Belum pernah', 'Never')} hint={d?.checked_at ? formatDateTime(d.checked_at) : undefined} tone="neutral" loading={q.isLoading} />
        <Card>
          <CardContent className="grid h-full content-center">
            <Switch
              checked={!!d?.auto_security_updates}
              disabled={!d || auto.isPending}
              onCheckedChange={(v) => auto.mutate({ enabled: v })}
              label={t('Pasang pembaruan keamanan otomatis', 'Install security updates automatically')}
              description={t('Server memasang tambalan keamanan sendiri tiap hari.', 'The server installs security patches by itself every day.')}
            />
          </CardContent>
        </Card>
      </div>

      <Tabs defaultValue="updates">
        <TabsList>
          <TabsTrigger value="updates" icon={ArrowUpCircle} count={d?.counts.total}>{t('Pembaruan', 'Updates')}</TabsTrigger>
          <TabsTrigger value="packages" icon={Package}>{t('Paket', 'Packages')}</TabsTrigger>
          <TabsTrigger value="history" icon={History}>{t('Riwayat', 'History')}</TabsTrigger>
        </TabsList>
        <TabsContent value="updates">
          <DataTable<UpgradablePackage>
            rows={d?.upgradable ?? []}
            rowKey={(p) => p.name}
            columns={cols}
            loading={q.isLoading}
            error={q.error}
            onRetry={() => void q.refetch()}
            searchable
            searchPlaceholder={t('Cari paket…', 'Search packages…')}
            selectable
            toolbar={
              d && d.counts.security > 0 ? (
                <Button variant="outline" icon={ShieldCheck} disabled={!!d.busy_job} onClick={() => void upgradeAll(true)}>
                  {t(`Hanya keamanan (${d.counts.security})`, `Security only (${d.counts.security})`)}
                </Button>
              ) : undefined
            }
            bulkActions={[
              {
                label: t('Pasang yang dipilih', 'Install selected'),
                icon: Download,
                onSelect: (rows, clear) => {
                  if (d?.busy_job) return toast.error(t('Masih ada proses apt yang berjalan.', 'An apt task is still running.'));
                  void upgrade.mutateAsync({ packages: rows.map((r) => r.name) }).then(clear).catch(() => undefined);
                },
              },
            ]}
            empty={{
              icon: ShieldCheck,
              title: t('Semua paket sudah terbaru', 'Everything is up to date'),
              description: d?.checked_at ? t('Tidak ada pembaruan yang menunggu. Periksa lagi kapan saja.', 'Nothing is waiting. You can check again any time.') : t('Server belum pernah memeriksa pembaruan.', 'The server has never checked for updates.'),
              action: <Button icon={RefreshCw} onClick={() => check.mutate(undefined)} loading={check.isPending}>{t('Periksa pembaruan', 'Check for updates')}</Button>,
            }}
          />
        </TabsContent>
        <TabsContent value="packages">
          <PackagesTab busy={!!d?.busy_job} onJob={(j) => setJob(j)} onInstall={() => setInstallOpen(true)} />
        </TabsContent>
        <TabsContent value="history">
          <HistoryTab onOpen={(h) => setJob({ id: h.id, title: { id: h.title || 'Proses apt', en: aptText(h.title) || 'Apt task' } })} />
        </TabsContent>
      </Tabs>

      <InstallDialog open={installOpen} onOpenChange={setInstallOpen} onJob={(j) => setJob(j)} />
      <JobProgressDialog
        jobId={job?.id}
        onClose={() => setJob(null)}
        title={job ? job.title : ''}
        successMessage={t('Berhasil menyelesaikan proses apt', 'Apt task finished successfully')}
        onDone={refreshAll}
        onFailed={refreshAll}
      />
    </div>
  );
}

function PackagesTab({ busy, onJob, onInstall }: { busy: boolean; onJob: (j: RunningJob) => void; onInstall: () => void }) {
  const list = useListQuery<PackageRow>(`${ADMIN}/packages`, { perPage: 25, upgradable: '', sort: 'name', order: 'asc' });
  const remove = useApiMutation<PackageRow, JobResponse>({
    url: `${ADMIN}/packages/remove`,
    body: (p) => ({ names: [p.name], confirm: true }),
    onSuccess: (r, p) => {
      invalidate(`${ADMIN}/packages`);
      onJob({ id: r.job.id, title: { id: `Menghapus ${p.name}`, en: `Removing ${p.name}` } });
    },
  });
  const upgrade = useApiMutation<PackageRow, JobResponse>({
    url: `${ADMIN}/updates/upgrade`,
    body: (p) => ({ packages: [p.name] }),
    onSuccess: (r, p) => onJob({ id: r.job.id, title: { id: `Memperbarui ${p.name}`, en: `Updating ${p.name}` } }),
  });
  const cols: Column<PackageRow>[] = [
    { key: 'name', header: t('Paket', 'Package'), primary: true, sortable: true, render: (p) => <span className="font-mono font-medium">{p.name}</span> },
    { key: 'version', header: t('Versi', 'Version'), sortable: true, mono: true, hideBelowLg: true },
    { key: 'summary', header: t('Keterangan', 'Description'), hideBelowLg: true, render: (p) => <span className="line-clamp-2 text-fg-muted">{p.summary}</span> },
    {
      key: 'upgradable',
      header: t('Status', 'Status'),
      render: (p) => (
        <div className="flex flex-wrap gap-1">
          {p.upgradable ? <Badge tone="warning">{t(`Bisa diperbarui ke ${p.upgradable}`, `Update to ${p.upgradable}`)}</Badge> : <Badge tone="success">{t('Terbaru', 'Up to date')}</Badge>}
          {p.protected && <Badge tone="neutral">{t('Dilindungi', 'Protected')}</Badge>}
        </div>
      ),
    },
  ];
  return (
    <DataTable<PackageRow>
      list={list}
      rowKey={(p) => p.name}
      columns={cols}
      searchable
      searchPlaceholder={t('Cari nama atau keterangan paket…', 'Search package name or description…')}
      toolbar={
        <>
          <Select
            aria-label={t('Filter paket', 'Filter packages')}
            className="sm:w-48"
            value={String(list.params.upgradable ?? '')}
            onChange={(e) => list.setParams({ upgradable: e.target.value })}
            placeholder={t('Semua paket', 'All packages')}
            options={[{ value: 'true', label: t('Bisa diperbarui', 'Upgradable') }]}
          />
          <Button icon={Plus} variant="outline" onClick={onInstall} disabled={busy}>{t('Pasang paket', 'Install package')}</Button>
        </>
      }
      rowActions={(p) => [
        { label: t('Perbarui paket', 'Update package'), icon: ArrowUpCircle, hidden: !p.upgradable, disabled: busy, onSelect: () => upgrade.mutate(p) },
        {
          label: p.protected ? t('Dilindungi, tidak bisa dihapus', 'Protected, cannot be removed') : t('Hapus paket', 'Remove package'),
          icon: Trash2,
          danger: true,
          disabled: p.protected || busy,
          separator: true,
          onSelect: () =>
            void confirm({
              title: t(`Hapus paket ${p.name}?`, `Remove package ${p.name}?`),
              description: t('Paket lain yang bergantung padanya ikut dihapus. Server menolak jika rencana ini menyentuh paket penting (nginx, mariadb, postfix, dan sejenisnya).', 'Packages that depend on it are removed too. The server refuses if the plan touches a critical package (nginx, mariadb, postfix and the like).'),
              danger: true,
              confirmLabel: t('Hapus paket', 'Remove package'),
              typeToConfirm: p.name,
              onConfirm: () => remove.mutateAsync(p),
            }),
        },
      ]}
      empty={{ icon: Package, title: t('Tidak ada paket yang cocok', 'No matching packages'), description: t('Coba kata kunci lain.', 'Try another keyword.') }}
    />
  );
}

function HistoryTab({ onOpen }: { onOpen: (h: AptHistoryItem) => void }) {
  const q = useApi<{ items: AptHistoryItem[] }>(`${ADMIN}/updates/history`);
  const cols: Column<AptHistoryItem>[] = [
    { key: 'title', header: t('Proses', 'Task'), primary: true, render: (h) => <span className="font-medium">{aptText(h.title) || h.type}</span> },
    { key: 'status', header: t('Status', 'Status'), render: (h) => <StatusBadge status={h.status} /> },
    { key: 'created_at', header: t('Dimulai', 'Started'), render: (h) => formatDateTime(h.created_at) },
    { key: 'message', header: t('Hasil', 'Result'), hideBelowLg: true, render: (h) => <span className="text-fg-muted">{aptText(h.error || h.message) || '—'}</span> },
  ];
  return (
    <DataTable<AptHistoryItem>
      rows={q.data?.items ?? []}
      columns={cols}
      loading={q.isLoading}
      error={q.error}
      onRetry={() => void q.refetch()}
      onRowClick={onOpen}
      empty={{ icon: History, title: t('Belum ada riwayat', 'No history yet'), description: t('Pemeriksaan dan pemasangan pembaruan akan tercatat di sini.', 'Update checks and installs show up here.') }}
    />
  );
}

function InstallDialog({ open, onOpenChange, onJob }: { open: boolean; onOpenChange: (v: boolean) => void; onJob: (j: RunningJob) => void }) {
  const form = useForm({ names: '' });
  const install = useApiMutation<{ names: string[] }, JobResponse>({ url: `${ADMIN}/packages/install`, errorToast: false });
  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => {
        onOpenChange(v);
        if (!v) form.reset();
      }}
      icon={Package}
      title={t('Pasang paket', 'Install packages')}
      description={t('Paket diunduh dari repositori Ubuntu bersama dependensinya. Tidak ada paket yang dihapus.', 'Packages come from the Ubuntu repositories with their dependencies. Nothing is removed.')}
      submitLabel={t('Pasang', 'Install')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const names = v.names.split(/[\s,]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
        if (!names.length) {
          form.setError('names', t('Isi minimal satu nama paket', 'Enter at least one package name'));
          return;
        }
        const r = await install.mutateAsync({ names });
        invalidate(`${ADMIN}/packages`);
        const list = (r.will_install?.length ? r.will_install : names).join(', ');
        toast.info(t(`Akan dipasang: ${list}`, `To be installed: ${list}`));
        onJob({ id: r.job.id, title: { id: 'Memasang paket', en: 'Installing packages' } });
        onOpenChange(false);
        form.reset();
      })}
    >
      <FormField label={t('Nama paket', 'Package names')} error={form.errors.names} hint={t('Pisahkan dengan spasi atau baris baru, maks. 10. Contoh: htop ncdu', 'Separate with spaces or new lines, max 10. Example: htop ncdu')} required>
        <Textarea mono rows={3} autoFocus placeholder="htop ncdu" {...form.bind('names')} />
      </FormField>
    </FormDialog>
  );
}
