import { ExternalLink, RotateCcw, ServerCog, Users } from 'lucide-react';
import { Badge, confirm, DataTable, PageHeader, Select, StatusBadge, type Column } from '@/components/ui';
import { t } from '@/lib/i18n';
import { hostingPath } from '@/lib/modules';
import { invalidate, useApi, useApiMutation, useListQuery } from '@/lib/query';
import type { AdminVersion } from '../api';
import { EolBadge } from '../components/common';

interface AccountRow {
  id: number; username: string; primary_domain: string | null; status: string; package: { id: number; name: string } | null;
  php_version: string; domains_overridden: number; ini_overrides: number; fpm_overrides: Record<string, unknown>; fpm_customised: boolean; eol: boolean; eol_soon: boolean;
}

export default function AdminAccounts() {
  const list = useListQuery<AccountRow>('/api/admin/php/accounts', { perPage: 20, sort: 'username', order: 'asc', version: '' });
  const versions = useApi<{ items: AdminVersion[] }>('/api/admin/php/versions');
  const reset = useApiMutation<{ id: number }, unknown>({
    method: 'DELETE', url: (v) => `/api/accounts/${v.id}/php/fpm`, invalidate: ['/api/admin/php/accounts'],
    success: { id: 'Pengaturan proses akun dikembalikan ke bawaan', en: 'Account process settings restored to defaults' },
  });

  const columns: Column<AccountRow>[] = [
    { key: 'username', header: t('Akun', 'Account'), sortable: true, primary: true, render: (a) => (
      <div className="min-w-0">
        <div className="flex items-center gap-2"><span className="font-semibold">{a.username}</span>{a.status !== 'active' && <StatusBadge status={a.status} />}</div>
        <div className="truncate text-xs text-fg-subtle">{a.primary_domain ?? '-'}</div>
      </div>
    ) },
    { key: 'version', header: t('Versi PHP', 'PHP version'), sortable: true, render: (a) => (
      <span className="flex flex-wrap items-center gap-2"><span className="font-mono text-sm">PHP {a.php_version}</span><EolBadge eol={a.eol} eol_soon={a.eol_soon} /></span>
    ) },
    { key: 'package', header: t('Paket', 'Package'), hideOnMobile: true, render: (a) => a.package?.name ?? '-' },
    { key: 'overrides', header: t('Pengaturan khusus', 'Custom settings'), hideBelowLg: true, render: (a) => (
      <span className="flex flex-wrap gap-1.5">
        {a.domains_overridden > 0 && <Badge tone="neutral" size="sm">{t(`${a.domains_overridden} domain beda versi`, `${a.domains_overridden} domain(s) on other version`)}</Badge>}
        {a.ini_overrides > 0 && <Badge tone="info" size="sm">{t(`${a.ini_overrides} INI`, `${a.ini_overrides} INI`)}</Badge>}
        {a.fpm_customised && <Badge tone="primary" size="sm">{t('Proses diatur', 'Custom pool')}</Badge>}
        {!a.domains_overridden && !a.ini_overrides && !a.fpm_customised && <span className="text-fg-subtle">-</span>}
      </span>
    ) },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader icon={Users} title={t('PHP per akun', 'PHP by account')} description={t('Lihat versi PHP dan pengaturan khusus tiap akun. Buka pengelola akun untuk mengubah versi, INI, atau jumlah proses PHP-FPM.', 'See each account\'s PHP version and custom settings. Open the account manager to change the version, INI or PHP-FPM workers.')} />
      <DataTable
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari akun atau domain…', 'Search account or domain…')}
        toolbar={(
          <Select
            aria-label={t('Filter versi PHP', 'Filter PHP version')}
            value={String(list.params.version ?? '')}
            onChange={(e) => list.setParams({ version: e.target.value } as never)}
            options={[{ value: '', label: t('Semua versi', 'All versions') }, ...(versions.data?.items ?? []).filter((v) => v.installed).map((v) => ({ value: v.version, label: v.label }))]}
            className="w-44"
          />
        )}
        rowHref={(a) => hostingPath(a.id, 'php')}
        rowActions={(a) => [
          { label: t('Buka pengelola PHP', 'Open PHP manager'), icon: ExternalLink, to: hostingPath(a.id, 'php') },
          { label: t('Atur proses PHP-FPM', 'Edit PHP-FPM workers'), icon: ServerCog, to: hostingPath(a.id, 'php/pool') },
          {
            label: t('Kembalikan proses ke bawaan', 'Reset workers to defaults'), icon: RotateCcw, danger: true, separator: true, hidden: !a.fpm_customised,
            onSelect: () => void confirm({
              title: t(`Kembalikan pengaturan proses ${a.username}?`, `Reset ${a.username}'s process settings?`),
              description: t('Pengaturan PHP-FPM khusus akun ini dihapus dan memakai bawaan server. PHP-FPM dimuat ulang sebentar.', 'Account-specific PHP-FPM settings are removed and server defaults apply. PHP-FPM reloads briefly.'),
              danger: true, confirmLabel: t('Kembalikan', 'Reset'),
              onConfirm: async () => { await reset.mutateAsync({ id: a.id }); void invalidate('/api/admin/php'); },
            }),
          },
        ]}
        empty={{ icon: Users, title: t('Belum ada akun', 'No accounts yet'), description: t('Akun hosting yang memakai PHP akan tampil di sini.', 'Hosting accounts using PHP will show up here.') }}
      />
    </div>
  );
}
