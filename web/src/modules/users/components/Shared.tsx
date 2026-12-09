import { Gauge, HardDrive, Server, Wifi } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Alert, Avatar, Button, Select, SearchInput, UsageMeter } from '@/components/ui';
import { formatMB, formatPercent } from '@/lib/format';
import { t } from '@/lib/i18n';
import type { ListQuery } from '@/lib/query';
import { personName, type ResellerUsage } from '../api';

/** Name + username (+ optional email) with avatar, linked to the detail page. */
export function UserCell({ user, to, sub, you }: { user: { name?: string | null; username: string; email?: string }; to?: string; sub?: ReactNode; you?: boolean }) {
  const name = <span className="font-medium text-fg">{personName(user)}</span>;
  return (
    <div className="flex min-w-0 items-center gap-3">
      <Avatar name={personName(user)} size="sm" />
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          {to ? <Link to={to} className="truncate font-medium text-fg hover:text-primary-text hover:underline">{personName(user)}</Link> : name}
          {you && <span className="rounded bg-primary-soft px-1.5 py-0.5 text-[11px] font-semibold text-primary-text">{t('Anda', 'You')}</span>}
        </div>
        <div className="truncate text-xs text-fg-muted">
          <span className="font-mono">{user.username}</span>
          {sub ?? (user.email ? <> · {user.email}</> : null)}
        </div>
      </div>
    </div>
  );
}

/** Search box + status filter + extras above a list. */
export function FilterBar({ list, placeholder, extra, statusOptions }: {
  list: ListQuery<any>;
  placeholder: string;
  extra?: ReactNode;
  statusOptions?: boolean;
}) {
  const p = list.params;
  return (
    <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center sm:justify-end">
      <div className="col-span-2 sm:mr-auto sm:w-80">
        <SearchInput value={String(p.search ?? '')} onValueChange={(v) => list.setParams({ search: v })} placeholder={placeholder} slashFocus />
      </div>
      {statusOptions !== false && (
        <Select
          aria-label={t('Filter status', 'Status filter')}
          selectSize="sm"
          className="w-full sm:w-44"
          value={String(p.status ?? '')}
          onChange={(e) => list.setParams({ status: e.target.value })}
          options={[
            { value: '', label: t('Semua status', 'All statuses') },
            { value: 'active', label: t('Aktif', 'Active') },
            { value: 'suspended', label: t('Ditangguhkan', 'Suspended') },
          ]}
        />
      )}
      {extra}
    </div>
  );
}

export function ClearFilters({ list, keys }: { list: ListQuery<any>; keys: string[] }) {
  const active = keys.some((k) => list.params[k]);
  if (!active) return null;
  return <Button size="sm" variant="ghost" onClick={() => list.reset()}>{t('Hapus filter', 'Clear filters')}</Button>;
}

/** Usage vs limits of a reseller (accounts, disk, bandwidth), shared by the reseller detail and "my quota" pages. */
export function UsageBlock({ usage }: { usage: ResellerUsage }) {
  const over = usage.over_limit;
  const overAny = over.accounts || over.disk || over.bandwidth;
  return (
    <div className="grid gap-4">
      {overAny && (
        <Alert tone="danger" title={t('Ada batas yang terlampaui', 'A limit has been exceeded')}>
          {[over.accounts && t('jumlah akun', 'number of accounts'), over.disk && t('disk', 'disk'), over.bandwidth && t('bandwidth', 'bandwidth')].filter(Boolean).join(', ')}
          {' - '}
          {t('akun baru tidak bisa dibuat sampai batas dinaikkan atau akun dikurangi.', 'new accounts cannot be created until the limit is raised or accounts are removed.')}
        </Alert>
      )}
      <div className="grid gap-5 md:grid-cols-2">
        <UsageMeter label={t('Akun hosting', 'Hosting accounts')} icon={Server} value={usage.accounts.total} limit={usage.accounts.limit} unit="count" />
        <UsageMeter label={t('Disk dialokasikan ke akun', 'Disk allocated to accounts')} icon={HardDrive} value={usage.disk.allocated_mb} limit={usage.disk.limit_mb} unit="mb" />
        <UsageMeter label={t('Bandwidth dialokasikan ke akun', 'Bandwidth allocated to accounts')} icon={Wifi} value={usage.bandwidth.allocated_mb} limit={usage.bandwidth.limit_mb} unit="mb" />
        <UsageMeter label={t('Disk terpakai nyata', 'Disk actually used')} icon={Gauge} value={usage.disk.used_mb} limit={usage.disk.limit_mb} unit="mb" />
      </div>
      <ul className="grid gap-1 text-sm text-fg-muted">
        <li>
          {t('Akun aktif', 'Active accounts')}: <b className="text-fg">{usage.accounts.active}</b>, {t('ditangguhkan', 'suspended')}: <b className="text-fg">{usage.accounts.suspended}</b>
          {usage.accounts.limit > 0 && usage.accounts.remaining != null && <>, {t('sisa jatah', 'remaining')}: <b className="text-fg">{usage.accounts.remaining}</b></>}
        </li>
        <li>
          {t('Bandwidth terpakai nyata', 'Bandwidth actually used')}: <b className="text-fg">{formatMB(usage.bandwidth.used_mb)}</b>
          {usage.bandwidth.used_percent != null && <> ({formatPercent(usage.bandwidth.used_percent, 1)})</>}
        </li>
        {(usage.disk.has_unlimited_accounts || usage.bandwidth.has_unlimited_accounts) && (
          <li>{t('Sebagian akun tidak dibatasi, jadi angka alokasi bisa lebih rendah dari pemakaian sebenarnya.', 'Some accounts are unlimited, so allocation figures can be lower than real usage.')}</li>
        )}
      </ul>
    </div>
  );
}
