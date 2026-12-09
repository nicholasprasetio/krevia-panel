import { Cpu, FileCog, Puzzle, ServerCog, Star } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router';
import { Alert, Badge, Button, Callout, Card, CardContent, CardHeader, Checkbox, ErrorState, JobProgressDialog, KeyValueList, PageHeader, SearchInput, Skeleton, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui';
import { isSuperAdmin, useMe } from '@/lib/auth';
import { formatDate } from '@/lib/format';
import { t, tm } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { invalidate, useApi, useApiMutation } from '@/lib/query';
import { GROUP_LABELS, type AdminVersion, type CatalogExtension, type IniView, type PhpModule, type PoolView } from '../api';
import { EOL_HINT, EolBadge } from '../components/common';
import { IniSettings } from '../components/IniSettings';
import { PoolForm } from '../components/PoolForm';
import { VersionStatus } from './AdminVersions';

interface Detail extends AdminVersion { extensions: CatalogExtension[]; modules: PhpModule[] }

export default function AdminVersionDetail() {
  const { version = '' } = useParams();
  const superAdmin = isSuperAdmin(useMe());
  const base = `/api/admin/php/versions/${version}`;
  const [tab, setTab] = useState('extensions');
  const [job, setJob] = useState<{ id: number; title: string } | null>(null);
  const detail = useApi<Detail>(base, { refetchInterval: (q) => (q.state.data?.status === 'installing' || q.state.data?.status === 'removing' ? 3000 : false) });
  const ini = useApi<IniView>(tab === 'ini' ? `${base}/ini` : null, { keepPrevious: true });
  const fpm = useApi<PoolView>(tab === 'fpm' ? `${base}/fpm` : null, { keepPrevious: true });
  const d = detail.data;

  const setDefault = useApiMutation<{ version: string }, unknown>({
    method: 'PUT', url: '/api/admin/php/default', invalidate: ['/api/admin/php'],
    success: (_r, v) => ({ id: `Berhasil menjadikan PHP ${v.version} default untuk akun baru`, en: `PHP ${v.version} is now the default for new accounts` }),
  });

  return (
    <div className="grid gap-6 pb-24">
      <PageHeader
        back={{ to: adminPath('php'), label: { id: 'Semua versi PHP', en: 'All PHP versions' } }}
        icon={Cpu}
        title={d ? d.label : `PHP ${version}`}
        description={t('Ekstensi, konfigurasi global, dan pengaturan proses untuk versi PHP ini.', 'Extensions, global configuration and process settings for this PHP version.')}
        actions={superAdmin && d && d.installed && !d.is_default && d.status === 'installed' ? (
          <Button variant="outline" icon={Star} loading={setDefault.isPending} onClick={() => setDefault.mutate({ version })}>{t('Jadikan default', 'Make default')}</Button>
        ) : undefined}
      />
      {detail.error ? <ErrorState error={detail.error} onRetry={detail.refetch} /> : !d ? <Skeleton className="h-40" /> : (
        <>
          {d.eol && <Alert tone="warning" title={t('Versi ini sudah EOL', 'This version is end-of-life')}>{EOL_HINT()}</Alert>}
          {d.status === 'failed' && d.last_error && <Alert tone="danger" title={t('Proses terakhir gagal', 'The last run failed')}>{d.last_error}</Alert>}
          <Card>
            <CardContent>
              <KeyValueList columns={2} items={[
                { label: t('Status', 'Status'), value: <span className="flex flex-wrap items-center gap-2"><VersionStatus v={d} />{d.is_default && <Badge tone="primary" size="sm" icon={Star}>{t('Default', 'Default')}</Badge>}<EolBadge eol={d.eol} eol_soon={d.eol_soon} date={d.eol_date} /></span> },
                { label: t('Versi lengkap', 'Full version'), value: <span className="font-mono">{d.full_version ?? '-'}</span> },
                { label: t('Sumber', 'Source'), value: d.source === 'ppa' ? 'ppa:ondrej/php' : t('Repositori Ubuntu', 'Ubuntu repository') },
                { label: t('Dipakai oleh', 'Used by'), value: t(`${d.in_use.accounts} akun, ${d.in_use.domains} domain`, `${d.in_use.accounts} accounts, ${d.in_use.domains} domains`) },
                { label: t('Dukungan sampai', 'Supported until'), value: d.eol_date ? formatDate(d.eol_date) : '-' },
                { label: t('Dipasang pada', 'Installed on'), value: d.installed_at ? formatDate(d.installed_at) : '-' },
              ]} />
            </CardContent>
          </Card>

          {!d.installed ? (
            <Callout tone="info" title={t('Versi ini belum terpasang', 'This version is not installed')}>{t('Pasang dulu dari halaman Versi PHP untuk mengatur ekstensi dan konfigurasinya.', 'Install it first from the PHP versions page to manage its extensions and configuration.')}</Callout>
          ) : (
            <Tabs value={tab} onValueChange={setTab}>
              <TabsList>
                <TabsTrigger value="extensions" icon={Puzzle} count={d.modules.length}>{t('Ekstensi', 'Extensions')}</TabsTrigger>
                <TabsTrigger value="ini" icon={FileCog}>{t('Konfigurasi global (INI)', 'Global config (INI)')}</TabsTrigger>
                <TabsTrigger value="fpm" icon={ServerCog}>{t('Proses PHP-FPM', 'PHP-FPM processes')}</TabsTrigger>
              </TabsList>
              <TabsContent value="extensions" className="pt-4">
                <ExtensionsTab detail={d} superAdmin={superAdmin} onJob={(id, title) => setJob({ id, title })} />
              </TabsContent>
              <TabsContent value="ini" className="grid gap-4 pt-4">
                <Callout tone="info" title={t('Nilai bawaan untuk semua akun di versi ini', 'Defaults for every account on this version')}>
                  {t('Urutan prioritas: bawaan PHP, lalu pengaturan global ini, lalu pengaturan khusus akun. Perubahan langsung diuji (php-fpm -t) dan dimuat ulang.', 'Priority order: PHP default, then this global setting, then account-specific settings. Changes are tested (php-fpm -t) and reloaded right away.')}
                </Callout>
                {ini.error ? <ErrorState error={ini.error} onRetry={ini.refetch} /> : !ini.data ? <Skeleton className="h-72" /> : (
                  <IniSettings key={ini.data.version} view={ini.data} scope="server" putUrl={`${base}/ini`} invalidatePrefix={[base]} readOnly={!superAdmin} />
                )}
              </TabsContent>
              <TabsContent value="fpm" className="grid gap-4 pt-4">
                <Callout tone="info" title={t('Pengaturan proses bawaan', 'Default process settings')}>
                  {t('Berlaku untuk akun yang belum punya pengaturan sendiri. Bila ada akun memakai versi ini, kolam proses mereka dibangun ulang sebagai tugas latar belakang.', 'Applies to accounts without their own settings. When accounts use this version, their pools are rebuilt as a background job.')}
                </Callout>
                {fpm.error ? <ErrorState error={fpm.error} onRetry={fpm.refetch} /> : !fpm.data ? <Skeleton className="h-72" /> : (
                  <PoolForm
                    key={fpm.data.version}
                    view={fpm.data}
                    scope="server"
                    putUrl={`${base}/fpm`}
                    invalidatePrefix={[base]}
                    readOnly={!superAdmin}
                    onSaved={(res) => { if (res?.job) setJob({ id: res.job.id, title: t(`Membangun ulang pool PHP ${version}`, `Rebuilding PHP ${version} pools`) }); }}
                  />
                )}
              </TabsContent>
            </Tabs>
          )}
        </>
      )}
      <JobProgressDialog
        jobId={job?.id}
        title={job?.title ?? ''}
        onClose={() => { setJob(null); void invalidate('/api/admin/php'); }}
        onDone={() => void invalidate('/api/admin/php')}
        onFailed={() => void invalidate('/api/admin/php')}
      />
    </div>
  );
}

function ExtensionsTab({ detail, superAdmin, onJob }: { detail: Detail; superAdmin: boolean; onJob: (id: number, title: string) => void }) {
  const [q, setQ] = useState('');
  const [wanted, setWanted] = useState<Record<string, boolean>>({});
  const catalog = detail.extensions;
  useEffect(() => { setWanted({}); }, [detail.version, detail.extension_count, detail.packages.length]);
  const state = (e: CatalogExtension) => (e.key in wanted ? wanted[e.key] : e.installed);
  const install = catalog.filter((e) => !e.installed && wanted[e.key] === true).map((e) => e.key);
  const remove = catalog.filter((e) => e.installed && wanted[e.key] === false).map((e) => e.key);
  const dirty = install.length + remove.length > 0;
  const apply = useApiMutation<{ install: string[]; remove: string[] }, { job: { id: number } | null; message?: string }>({
    url: `/api/admin/php/versions/${detail.version}/extensions`, invalidate: ['/api/admin/php'],
    success: (r) => (r.job ? { id: 'Perubahan ekstensi sedang diproses', en: 'Extension changes are being processed' } : { id: 'Tidak ada yang perlu diubah', en: 'Nothing to change' }),
  });
  const groups = useMemo(() => {
    const out = new Map<string, CatalogExtension[]>();
    for (const e of catalog) out.set(e.group, [...(out.get(e.group) ?? []), e]);
    return [...out.entries()];
  }, [catalog]);
  const modules = detail.modules.filter((m) => m.name.toLowerCase().includes(q.trim().toLowerCase()));

  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader title={t('Ekstensi yang bisa dipasang', 'Installable extensions')} description={t('Centang untuk memasang, hilangkan centang untuk menghapus. Perubahan diproses sebagai tugas latar belakang dan PHP-FPM dimuat ulang.', 'Tick to install, untick to remove. Changes run as a background job and PHP-FPM is reloaded.')} />
        <CardContent className="grid gap-5">
          {groups.map(([g, list]) => (
            <div key={g} className="grid gap-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">{tm(GROUP_LABELS[g] ?? { id: g, en: g })}</p>
              <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                {list.map((e) => (
                  <div key={e.key} className="rounded-lg border border-line p-3">
                    <Checkbox
                      checked={state(e)}
                      disabled={!superAdmin || apply.isPending}
                      onCheckedChange={(c) => setWanted((p) => ({ ...p, [e.key]: c === true }))}
                      label={<span className="flex flex-wrap items-center gap-2">{tm(e.label as never)}{e.default && <Badge tone="neutral" size="sm">{t('Bawaan', 'Default')}</Badge>}</span>}
                      description={tm(e.description as never)}
                    />
                    <p className="mt-1 pl-6 font-mono text-xs text-fg-subtle">{e.package}</p>
                  </div>
                ))}
              </div>
            </div>
          ))}
          {superAdmin ? (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
              <p className="text-sm text-fg-muted">{dirty ? t(`${install.length} dipasang, ${remove.length} dihapus`, `${install.length} to install, ${remove.length} to remove`) : t('Belum ada perubahan.', 'No changes yet.')}</p>
              <div className="flex gap-2">
                <Button variant="ghost" disabled={!dirty} onClick={() => setWanted({})}>{t('Batal', 'Cancel')}</Button>
                <Button disabled={!dirty} loading={apply.isPending} onClick={async () => {
                  const r = await apply.mutateAsync({ install, remove });
                  setWanted({});
                  if (r.job) onJob(r.job.id, t(`Mengubah ekstensi PHP ${detail.version}`, `Changing PHP ${detail.version} extensions`));
                }}>{t('Terapkan perubahan', 'Apply changes')}</Button>
              </div>
            </div>
          ) : <p className="text-xs text-fg-subtle">{t('Hanya super admin yang dapat memasang atau menghapus ekstensi.', 'Only super admins can install or remove extensions.')}</p>}
        </CardContent>
      </Card>
      <Card>
        <CardHeader title={t('Modul yang aktif sekarang', 'Modules loaded now')} description={t(`${detail.modules.length} modul terdeteksi dari php -m.`, `${detail.modules.length} modules detected from php -m.`)} />
        <CardContent className="grid gap-3">
          <SearchInput value={q} onValueChange={setQ} placeholder={t('Cari modul…', 'Search modules…')} className="sm:w-72" />
          <div className="flex flex-wrap gap-1.5">
            {modules.map((m) => <Badge key={m.name} tone={m.zend ? 'info' : 'neutral'} size="sm" className="font-mono">{m.name}</Badge>)}
            {modules.length === 0 && <p className="text-sm text-fg-subtle">{t('Tidak ada modul yang cocok.', 'No matching modules.')}</p>}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
