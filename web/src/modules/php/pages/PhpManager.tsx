import { ArrowRight, Boxes, Cpu, FileCog, Globe, Layers, ServerCog, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, CardContent, CardHeader, DataTable, ErrorState, FormDialog, FormField, PageHeader, RadioGroup, Select, Skeleton, Spinner, StatCard, type Column } from '@/components/ui';
import { t } from '@/lib/i18n';
import { hostingPath, useAccount, useAccountId } from '@/lib/modules';
import { useApi, useApiMutation, useListQuery } from '@/lib/query';
import type { AccountVersion, DomainRow, PhpOverview } from '../api';
import { EOL_HINT, EolBadge } from '../components/common';

const INHERIT = '__inherit__';

function optionsFor(versions: AccountVersion[], accountDefault: string | undefined, withInherit = true) {
  const opts = versions.map((v) => ({
    value: v.version,
    label: `${v.label}${v.eol ? ' · EOL' : v.eol_soon ? ' · ' + t('segera EOL', 'EOL soon') : ''}${!v.allowed ? ' · ' + t('tidak ada di paket', 'not in package') : ''}`,
    disabled: !v.allowed,
  }));
  return withInherit ? [{ value: INHERIT, label: t(`Ikuti default akun (${accountDefault ?? '-'})`, `Follow account default (${accountDefault ?? '-'})`), disabled: false }, ...opts] : opts;
}

export default function PhpManager() {
  const accountId = useAccountId();
  const { account } = useAccount();
  const base = `/api/accounts/${accountId}/php`;
  const overview = useApi<PhpOverview>(base);
  const list = useListQuery<DomainRow & { id: number }>(`${base}/domains`, { perPage: 25, version: '' });
  const [bulk, setBulk] = useState<{ ids: number[] | 'all'; clear?: () => void } | null>(null);
  const suspended = account?.status === 'suspended';

  const o = overview.data;
  const versions = o?.versions ?? [];
  const accountDefault = o?.account.php_version;
  const setDefault = useApiMutation<{ version: string }>({
    method: 'PUT', url: `${base}/default-version`, invalidate: [base],
    success: { id: 'Berhasil mengubah versi PHP default akun', en: 'Account default PHP version changed' },
  });
  const setDomain = useApiMutation<{ id: number; version: string | null }>({
    method: 'PUT', url: (v) => `${base}/domains/${v.id}`, body: (v) => ({ version: v.version }), invalidate: [base],
    success: { id: 'Berhasil mengubah versi PHP domain', en: 'Domain PHP version changed' },
  });

  const columns: Column<DomainRow>[] = [
    { key: 'name', header: t('Domain', 'Domain'), sortable: true, primary: true, render: (d) => (
      <div className="min-w-0">
        <div className="truncate font-medium">{d.name}</div>
        <div className="truncate font-mono text-xs text-fg-subtle">{d.document_root}</div>
      </div>
    ) },
    { key: 'type', header: t('Jenis', 'Type'), hideOnMobile: true, render: (d) => (
      <Badge size="sm" tone="neutral">{d.type === 'primary' ? t('Utama', 'Primary') : d.type === 'addon' ? t('Tambahan', 'Addon') : d.type === 'subdomain' ? 'Subdomain' : d.type}</Badge>
    ) },
    { key: 'effective_version', header: t('Versi PHP', 'PHP version'), width: '280px', render: (d) => (
      <div className="flex flex-wrap items-center gap-2">
        <Select
          aria-label={t(`Versi PHP untuk ${d.name}`, `PHP version for ${d.name}`)}
          className="w-52"
          selectSize="sm"
          disabled={suspended || setDomain.isPending}
          value={d.php_version ?? INHERIT}
          onChange={(e) => setDomain.mutate({ id: d.id, version: e.target.value === INHERIT ? null : e.target.value })}
          options={optionsFor(versions, accountDefault)}
        />
        {d.eol && <EolBadge eol />}
      </div>
    ) },
  ];

  if (overview.error) return <ErrorState error={overview.error} onRetry={overview.refetch} />;

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Layers}
        title={t('Versi PHP', 'PHP versions')}
        description={t('Pilih versi PHP untuk akun dan masing-masing domain. Perubahan berlaku dalam hitungan detik tanpa mengubah file Anda.', 'Choose the PHP version for your account and each domain. Changes apply within seconds without touching your files.')}
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label={t('Versi default akun', 'Account default')} value={o ? `PHP ${o.account.php_version}` : '…'} icon={Cpu} loading={overview.isLoading} hint={o ? t(`Default server: PHP ${o.server_default}`, `Server default: PHP ${o.server_default}`) : undefined} />
        <StatCard label={t('Domain', 'Domains')} value={o?.domains_total ?? 0} icon={Globe} loading={overview.isLoading} hint={o ? t(`${o.domains_overridden} memakai versi sendiri`, `${o.domains_overridden} use their own version`) : undefined} />
        <StatCard label={t('Pengaturan diubah', 'Customised settings')} value={o?.ini_overridden ?? 0} icon={FileCog} loading={overview.isLoading} to={hostingPath(accountId, 'php/ini')} hint={t('Buka pengaturan PHP', 'Open PHP settings')} />
        <StatCard label={t('Proses maksimum', 'Max workers')} value={o?.pool.max_children ?? 0} icon={ServerCog} loading={overview.isLoading} to={hostingPath(accountId, 'php/pool')} hint={o ? `pm: ${o.pool.pm}` : undefined} />
      </div>

      <Card>
        <CardHeader
          icon={Layers}
          title={t('Versi PHP default akun', 'Account default PHP version')}
          description={t('Dipakai oleh semua domain yang tidak punya versi sendiri, termasuk domain yang Anda tambahkan nanti.', 'Used by every domain without its own version, including domains you add later.')}
        />
        <CardContent className="grid gap-4">
          {overview.isLoading ? <Skeleton className="h-10 w-72" /> : (
            <div className="flex flex-wrap items-end gap-3">
              <FormField label={t('Versi default', 'Default version')} className="w-full sm:w-80">
                <Select
                  value={accountDefault ?? ''}
                  disabled={suspended || setDefault.isPending}
                  onChange={(e) => setDefault.mutate({ version: e.target.value })}
                  options={optionsFor(versions, accountDefault, false)}
                />
              </FormField>
              {setDefault.isPending && <Spinner label={t('Menyimpan…', 'Saving…')} />}
            </div>
          )}
          {versions.find((v) => v.version === accountDefault)?.eol && (
            <Alert tone="warning" icon={TriangleAlert} title={t(`PHP ${accountDefault} sudah tidak didukung`, `PHP ${accountDefault} is no longer supported`)}>{EOL_HINT()}</Alert>
          )}
          {o && o.limits.php_versions.length > 0 && (
            <p className="text-sm text-fg-muted">{t(`Paket Anda mengizinkan: ${o.limits.php_versions.map((v) => 'PHP ' + v).join(', ')}.`, `Your package allows: ${o.limits.php_versions.map((v) => 'PHP ' + v).join(', ')}.`)}</p>
          )}
        </CardContent>
      </Card>

      <DataTable
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari domain…', 'Search domains…')}
        selectable
        bulkActions={[{ label: t('Ubah versi PHP…', 'Change PHP version…'), icon: Boxes, onSelect: (rows, clear) => setBulk({ ids: rows.map((r) => r.id), clear }) }]}
        toolbar={
          <div className="flex flex-wrap items-center gap-2">
            <Select
              aria-label={t('Saring versi', 'Filter by version')}
              className="w-44"
              placeholder={t('Semua versi', 'All versions')}
              value={String(list.params.version ?? '')}
              onChange={(e) => list.setParams({ version: e.target.value })}
              options={versions.map((v) => ({ value: v.version, label: v.label }))}
            />
            <Button variant="outline" icon={Boxes} disabled={suspended || !list.total} onClick={() => setBulk({ ids: 'all' })}>{t('Ubah semua domain', 'Change all domains')}</Button>
          </div>
        }
        empty={{
          icon: Globe,
          title: t('Belum ada domain', 'No domains yet'),
          description: t('Tambahkan domain lebih dulu, lalu pilih versi PHP untuk masing-masing.', 'Add a domain first, then pick a PHP version for each.'),
          action: <Button to={hostingPath(accountId, 'domains')} iconRight={ArrowRight}>{t('Kelola domain', 'Manage domains')}</Button>,
        }}
      />

      <BulkDialog base={base} state={bulk} versions={versions} accountDefault={accountDefault} onClose={() => setBulk(null)} />
    </div>
  );
}

function BulkDialog({ base, state, versions, accountDefault, onClose }: {
  base: string; state: { ids: number[] | 'all'; clear?: () => void } | null; versions: AccountVersion[]; accountDefault?: string; onClose: () => void;
}) {
  const [choice, setChoice] = useState(INHERIT);
  useEffect(() => { if (state) setChoice(INHERIT); }, [state]);
  const mut = useApiMutation<{ version: string | null; domain_ids?: number[]; all?: boolean }, { changed: number; unchanged: number }>({
    method: 'PUT', url: `${base}/domains`, invalidate: [base],
    success: (r) => ({ id: `Berhasil mengubah ${r.changed} domain (${r.unchanged} tidak berubah)`, en: `${r.changed} domain(s) changed (${r.unchanged} unchanged)` }),
  });
  const count = state?.ids === 'all' ? null : state?.ids.length;
  return (
    <FormDialog
      open={!!state}
      onOpenChange={(v) => { if (!v) onClose(); }}
      icon={Boxes}
      title={state?.ids === 'all' ? t('Ubah versi PHP semua domain', 'Change PHP version for all domains') : t(`Ubah versi PHP (${count} domain)`, `Change PHP version (${count} domains)`)}
      description={t('Semua perubahan diterapkan bersama. Jika ada yang gagal, semuanya dibatalkan.', 'All changes apply together. If one fails, everything is rolled back.')}
      submitLabel={t('Terapkan', 'Apply')}
      submitting={mut.isPending}
      onSubmit={async () => {
        const version = choice === INHERIT ? null : choice;
        await mut.mutateAsync(state?.ids === 'all' ? { version, all: true } : { version, domain_ids: state?.ids as number[] });
        state?.clear?.();
        onClose();
      }}
    >
      <RadioGroup
        value={choice}
        onValueChange={setChoice}
        options={optionsFor(versions, accountDefault).map((o) => ({ value: o.value, label: o.label, disabled: o.disabled }))}
      />
    </FormDialog>
  );
}
