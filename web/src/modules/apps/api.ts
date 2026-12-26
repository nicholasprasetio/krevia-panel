import { BookOpen, Code2, Droplets, Feather, GraduationCap, LayoutTemplate, MessagesSquare, Newspaper, Package, ShoppingBag, ShoppingCart, Store, BarChart3, type LucideIcon } from 'lucide-react';
import { t, tm, type Msg } from '@/lib/i18n';
import { useAccount } from '@/lib/modules';

export type { Msg };

export interface CatalogEntry {
  key: string;
  name: string;
  category: string;
  category_label: Msg;
  description: Msg;
  homepage: string;
  license: string;
  version: string;
  reference_version: string;
  installer: string;
  php_min: string | null;
  php_max: string | null;
  php_extensions: string[];
  db_engines: string[];
  needs_database: boolean;
  has_admin: boolean;
  web_setup: boolean;
  root_only: boolean;
  admin_path: string | null;
  upgradable: boolean;
  languages: { code: string; label: string }[];
  min_disk_mb: number;
  min_memory_mb: number;
  notes: Msg[];
  enabled: boolean;
  mirror: boolean;
  php_compatible?: boolean;
  php_message?: import('@/lib/i18n').Text | null;
  installed?: number;
  // admin only
  installs?: number;
  download_url?: string;
  composer?: string;
  override?: { enabled: boolean; mirror_url: string | null; mirror_sha256: string | null; version: string | null; notes: string | null; updated_at: string } | null;
}

export interface Install {
  id: number;
  account_id: number;
  app: string;
  app_name: string;
  category: string;
  version: string;
  latest_version: string | null;
  update_available: boolean;
  can_upgrade: boolean;
  domain: string;
  domain_id: number;
  path: string;
  url: string;
  admin_url: string | null;
  directory: string;
  title: string;
  admin_user: string | null;
  admin_email: string | null;
  language: string;
  db: { engine: string; name: string; user: string; prefix: string | null } | null;
  status: 'installing' | 'ready' | 'failed' | 'upgrading' | 'deleting' | 'cloning' | string;
  stale: boolean;
  error: Msg | null;
  job_id: number | null;
  is_wordpress: boolean;
  auto_update: boolean;
  staging_of: number | null;
  is_staging: boolean;
  notes: Msg[];
  created_at: string;
  updated_at: string;
  last_upgraded_at: string | null;
  // admin list
  account_username?: string;
  owner_name?: string;
}

export interface InstallDetail extends Install {
  staging: Install[];
  backups: { id: string | number; version: string; created_at: string; has_db: boolean }[];
  job: { id: number; status: string; progress: number; message: string | null } | null;
}

export interface JobRes {
  job: { id: number };
  install?: Install;
}

export const APP_ICONS: Record<string, LucideIcon> = {
  wordpress: Newspaper,
  woocommerce: ShoppingCart,
  joomla: LayoutTemplate,
  drupal: Droplets,
  prestashop: ShoppingBag,
  opencart: Store,
  phpbb: MessagesSquare,
  mediawiki: BookOpen,
  matomo: BarChart3,
  grav: Feather,
  laravel: Code2,
  moodle: GraduationCap,
};
/** Display names of the built-in catalog (admin filters/charts only get the keys). */
export const APP_NAMES: Record<string, string> = {
  wordpress: 'WordPress',
  woocommerce: 'WooCommerce',
  joomla: 'Joomla',
  drupal: 'Drupal',
  prestashop: 'PrestaShop',
  opencart: 'OpenCart',
  phpbb: 'phpBB',
  mediawiki: 'MediaWiki',
  matomo: 'Matomo',
  grav: 'Grav',
  laravel: 'Laravel',
  moodle: 'Moodle',
};
export const appName = (key: string) => APP_NAMES[key] ?? key;

export function appIcon(key: string): LucideIcon {
  return APP_ICONS[key] ?? Package;
}

export const CATEGORY_LABELS: Record<string, Msg> = {
  blog: { id: 'Blog', en: 'Blog' },
  cms: { id: 'CMS & situs web', en: 'CMS & websites' },
  ecommerce: { id: 'Toko online', en: 'Online store' },
  forum: { id: 'Forum', en: 'Forum' },
  wiki: { id: 'Wiki', en: 'Wiki' },
  analytics: { id: 'Statistik', en: 'Analytics' },
  framework: { id: 'Framework', en: 'Framework' },
  lms: { id: 'Kelas online', en: 'Online courses' },
};
export function categoryLabel(key: string): string {
  return tm(CATEGORY_LABELS[key] ?? { id: key, en: key });
}

export const BUSY_STATUSES = ['installing', 'upgrading', 'deleting', 'cloning'];
export const isBusy = (i: { status: string }) => BUSY_STATUSES.includes(i.status);

export const STATUS_LABELS: Record<string, Msg> = {
  ready: { id: 'Siap', en: 'Ready' },
  installing: { id: 'Memasang', en: 'Installing' },
  upgrading: { id: 'Memperbarui', en: 'Updating' },
  deleting: { id: 'Menghapus', en: 'Deleting' },
  cloning: { id: 'Membuat staging', en: 'Cloning' },
  failed: { id: 'Gagal', en: 'Failed' },
};

export const appsBase = (accountId: number | string) => `/api/accounts/${accountId}/apps`;

/** Display location of an install: "domain.id/blog". */
export function locationOf(i: Pick<Install, 'domain' | 'path'>): string {
  return i.path ? `${i.domain}/${i.path}` : i.domain;
}

/** Package feature check; unknown features list (staff view) = allowed. */
export function useFeature(name: string): boolean {
  const { account } = useAccount();
  const f = account?.features;
  return !f || f.includes(name);
}

export function msgText(m: Msg | string | null | undefined): string {
  return m ? tm(m) : '';
}

export function languageName(code: string): string {
  return code === 'id_ID' ? t('Bahasa Indonesia', 'Indonesian') : code;
}
