import { useEffect, useState } from 'react';
import { useApi } from '@/lib/query';
import type { Msg } from '@/lib/i18n';

export interface AccountVersion {
  version: string;
  label: string;
  source: 'distro' | 'ppa';
  eol_date: string | null;
  eol: boolean;
  eol_soon: boolean;
  full_version: string | null;
  allowed: boolean;
  is_account_default: boolean;
  is_server_default: boolean;
  domains: number;
}

export interface PoolSettings {
  pm: string;
  max_children: number;
  start_servers: number;
  min_spare_servers: number;
  max_spare_servers: number;
  process_idle_timeout: number;
  max_requests: number;
  request_terminate_timeout: number;
}

export interface PhpOverview {
  account: { id: number; username: string; php_version: string };
  server_default: string;
  versions: AccountVersion[];
  domains_total: number;
  domains_overridden: number;
  ini_overridden: number;
  pool: PoolSettings;
  pool_customised: boolean;
  limits: { memory_mb: number; max_processes: number; php_versions: string[] };
  can_edit_pool: boolean;
}

export interface DomainRow {
  id: number;
  name: string;
  type: 'primary' | 'addon' | 'subdomain' | string;
  document_root: string;
  php_version: string | null;
  effective_version: string;
  inherited: boolean;
  eol: boolean;
}

export interface IniItem {
  key: string;
  group: 'basic' | 'advanced';
  kind: 'size' | 'int' | 'bool' | 'enum' | 'timezone';
  label: Msg;
  description: Msg;
  unit: string | null;
  options: { value: string; label: string }[] | null;
  lock: 'admin' | 'user';
  staff_only: boolean;
  php_default: string;
  server_default: string | null;
  default_value: string;
  value: string | null;
  effective: string;
  source: 'default' | 'server' | 'account';
  modified: boolean;
  min?: number | null;
  max?: number | null;
  min_text?: string | null;
  max_text?: string | null;
}

export interface IniView {
  version: string;
  items: IniItem[];
  warnings: Msg[];
  raw?: string;
  overridden?: number;
  ceiling?: { memory_mb: number };
  path?: string;
}

export interface PoolField {
  key: keyof PoolSettings;
  label: Msg;
  description: Msg;
  min?: number;
  max?: number;
  unit?: string;
  options?: string[];
}

export interface PoolView {
  version: string;
  effective: PoolSettings;
  server_defaults?: Partial<PoolSettings>;
  defaults?: Partial<PoolSettings>;
  overrides?: Partial<PoolSettings>;
  fields: PoolField[];
  warnings?: Msg[];
  errors?: Record<string, Msg>;
  can_edit?: boolean;
}

export interface AdminVersion {
  version: string;
  label: string;
  source: 'distro' | 'ppa';
  eol_date: string | null;
  eol: boolean;
  eol_soon: boolean;
  status: 'available' | 'installing' | 'installed' | 'removing' | 'failed';
  installed: boolean;
  full_version: string | null;
  is_default: boolean;
  in_use: { accounts: number; domains: number };
  packages: string[];
  extension_count: number;
  has_global_ini: boolean;
  has_fpm_defaults: boolean;
  job_id: number | null;
  last_error: string | null;
  installed_at: string | null;
  requires_ppa: boolean;
}

export interface CatalogExtension {
  key: string;
  package: string;
  label: Msg | string;
  group: string;
  description: Msg | string;
  modules: string[];
  default: boolean;
  installed: boolean;
}

export interface PhpModule { name: string; zend: boolean }

export const GROUP_LABELS: Record<string, Msg> = {
  database: { id: 'Database', en: 'Database' },
  core: { id: 'Umum', en: 'General' },
  cache: { id: 'Cache', en: 'Cache' },
  media: { id: 'Gambar', en: 'Images' },
  other: { id: 'Lainnya', en: 'Other' },
  dev: { id: 'Pengembangan', en: 'Development' },
};

/** Picks a PHP version for an account page: starts at the account default, only allowed versions selectable. */
export function useAccountVersion(accountId: number) {
  const q = useApi<{ items: AccountVersion[]; account_default: string; server_default: string }>(`/api/accounts/${accountId}/php/versions`);
  const [version, setVersion] = useState('');
  useEffect(() => {
    if (!version && q.data) setVersion(q.data.account_default || q.data.server_default || q.data.items[0]?.version || '');
  }, [q.data, version]);
  return { versions: q.data?.items ?? [], accountDefault: q.data?.account_default, version, setVersion, isLoading: q.isLoading, error: q.error, refetch: q.refetch };
}

export function msgOf(v: Msg | string | undefined | null): Msg | string {
  return v ?? '';
}
