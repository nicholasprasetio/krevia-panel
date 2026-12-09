/**
 * Built-in app catalog (official free downloads only) + admin overrides (table app_catalog)
 * + "latest stable" resolution. Pure data/logic: no side effects except fetch() in resolveLatest().
 */
import { all, get } from '../../core/db.ts';
import type { Msg } from '../../core/http.ts';
import { getSetting, setSetting } from '../../core/settings.ts';
import type { DbEngine } from '../databases/service.ts';

export type Category = 'blog' | 'cms' | 'ecommerce' | 'forum' | 'wiki' | 'analytics' | 'framework' | 'lms';
export type InstallerKind = 'wpcli' | 'archive' | 'composer';

export interface CatalogApp {
  key: string;
  name: string;
  category: Category;
  description: { id: string; en: string };
  homepage: string;
  license: string;
  /** reference version (shown in the UI, installed when the live lookup fails) */
  version: string;
  installer: InstallerKind;
  /** archive installers */
  download?: {
    /** {version}, {branch} (major.minor) and {branch_nodot} are substituted */
    url: string;
    format: 'tar.gz' | 'tar.bz2' | 'zip';
    /** published checksum file (`<hash>  <name>`); a 404 only logs a warning, a mismatch aborts */
    checksum_url?: string;
    checksum_algo?: 'sha256' | 'sha1' | 'md5';
    /** how many leading folders of the extracted archive are the package root */
    strip: number;
    /** folder inside the root that holds the web files (OpenCart: upload) */
    subdir?: string;
    /** release zip that contains the real package zip (PrestaShop) */
    inner_zip?: string;
  };
  composer?: { package: string; constraint: string };
  latest?: { kind: 'github'; repo: string } | { kind: 'wordpress' } | { kind: 'phpbb' } | { kind: 'matomo' };
  php_min: string;
  php_max?: string;
  php_extensions: string[];
  /** empty = the app does not use a database */
  db_engines: DbEngine[];
  /** the app is served from a sub folder of the install dir (changes the domain docroot, install at the domain root only) */
  webroot_subdir?: string;
  admin_path: string;
  /** wizard asks for admin user / email / password */
  has_admin: boolean;
  /** complete the setup in the browser after the files + database are ready */
  web_setup?: boolean;
  /** files kept untouched when upgrading */
  preserve: string[];
  /** false = upgrade through the app itself */
  upgradable: boolean;
  languages: string[];
  min_disk_mb: number;
  min_memory_mb: number;
  notes: Msg[];
}

const WP_LANGS = ['id_ID', 'en_US', 'en_GB', 'jv_ID', 'ms_MY', 'ar', 'ja', 'zh_CN'];
const BASIC_LANGS = ['id_ID', 'en_US'];

export const CATALOG: CatalogApp[] = [
  {
    key: 'wordpress', name: 'WordPress', category: 'blog', version: '6.9.4', homepage: 'https://wordpress.org', license: 'GPL-2.0+',
    description: { id: 'Platform blog dan website paling populer di dunia, dengan ribuan tema dan plugin gratis.', en: 'The most popular blog and website platform, with thousands of free themes and plugins.' },
    installer: 'wpcli', latest: { kind: 'wordpress' }, php_min: '7.4', php_extensions: ['mysqli', 'curl', 'dom', 'exif', 'fileinfo', 'gd', 'intl', 'mbstring', 'xml', 'zip'],
    db_engines: ['mysql'], admin_path: '/wp-admin/', has_admin: true, preserve: ['wp-config.php', 'wp-content'], upgradable: true, languages: WP_LANGS, min_disk_mb: 100, min_memory_mb: 128, notes: [],
  },
  {
    key: 'woocommerce', name: 'WooCommerce', category: 'ecommerce', version: '10.4.0', homepage: 'https://woocommerce.com', license: 'GPL-3.0+',
    description: { id: 'Toko online lengkap berbasis WordPress: produk, keranjang, pembayaran, dan pengiriman. Terpasang bersama WordPress.', en: 'A complete online store on top of WordPress: products, cart, payments and shipping. Installed together with WordPress.' },
    installer: 'wpcli', php_min: '7.4', php_extensions: ['mysqli', 'curl', 'dom', 'exif', 'fileinfo', 'gd', 'intl', 'mbstring', 'xml', 'zip'],
    db_engines: ['mysql'], admin_path: '/wp-admin/', has_admin: true, preserve: ['wp-config.php', 'wp-content'], upgradable: true, languages: WP_LANGS, min_disk_mb: 250, min_memory_mb: 256,
    notes: [{ id: 'Mata uang diatur ke Rupiah (IDR) dan negara ke Indonesia. Atur metode pembayaran dan pengiriman di WooCommerce > Pengaturan.', en: 'Currency is set to Rupiah (IDR) and the country to Indonesia. Configure payments and shipping under WooCommerce > Settings.' }],
  },
  {
    key: 'joomla', name: 'Joomla!', category: 'cms', version: '5.4.2', homepage: 'https://www.joomla.org', license: 'GPL-2.0+',
    description: { id: 'CMS fleksibel untuk website perusahaan, komunitas, dan portal berita.', en: 'A flexible CMS for company sites, communities and news portals.' },
    installer: 'archive', latest: { kind: 'github', repo: 'joomla/joomla-cms' },
    download: { url: 'https://github.com/joomla/joomla-cms/releases/download/{version}/Joomla_{version}-Stable-Full_Package.tar.gz', format: 'tar.gz', strip: 0 },
    php_min: '8.1', php_extensions: ['mysqli', 'pdo_mysql', 'pgsql', 'curl', 'gd', 'intl', 'mbstring', 'xml', 'zip', 'json'],
    db_engines: ['mysql', 'postgresql'], admin_path: '/administrator/', has_admin: true, preserve: ['configuration.php'], upgradable: true, languages: BASIC_LANGS, min_disk_mb: 200, min_memory_mb: 128, notes: [],
  },
  {
    key: 'drupal', name: 'Drupal', category: 'cms', version: '11.2.8', homepage: 'https://www.drupal.org', license: 'GPL-2.0+',
    description: { id: 'CMS tingkat enterprise untuk situs besar dengan struktur konten yang kompleks.', en: 'An enterprise-grade CMS for large sites with complex content structures.' },
    installer: 'composer', composer: { package: 'drupal/recommended-project', constraint: '^11' }, php_min: '8.3',
    php_extensions: ['gd', 'pdo_mysql', 'pgsql', 'xml', 'mbstring', 'curl', 'zip', 'opcache'], db_engines: ['mysql', 'postgresql'], webroot_subdir: 'web', admin_path: '/user/login', has_admin: true,
    preserve: ['web/sites', 'web/modules/custom', 'web/themes/custom'], upgradable: true, languages: BASIC_LANGS, min_disk_mb: 500, min_memory_mb: 256,
    notes: [{ id: 'Document root domain diubah ke folder "web". Drupal hanya bisa dipasang di akar domain/subdomain.', en: 'The domain document root is changed to the "web" folder. Drupal can only be installed at a domain/subdomain root.' }],
  },
  {
    key: 'prestashop', name: 'PrestaShop', category: 'ecommerce', version: '9.0.1', homepage: 'https://www.prestashop.com', license: 'AFL-3.0',
    description: { id: 'Toko online open-source dengan banyak modul pembayaran dan pengiriman.', en: 'An open-source online store with many payment and shipping modules.' },
    installer: 'archive', latest: { kind: 'github', repo: 'PrestaShop/PrestaShop' },
    download: { url: 'https://github.com/PrestaShop/PrestaShop/releases/download/{version}/prestashop_{version}.zip', format: 'zip', strip: 0, inner_zip: 'prestashop.zip' },
    php_min: '8.1', php_max: '8.4', php_extensions: ['mysqli', 'pdo_mysql', 'curl', 'gd', 'intl', 'mbstring', 'xml', 'zip', 'fileinfo'], db_engines: ['mysql'], admin_path: '/admin/', has_admin: true,
    preserve: ['app/config/parameters.php', 'img', 'upload', 'modules', 'themes'], upgradable: false, languages: BASIC_LANGS, min_disk_mb: 400, min_memory_mb: 256,
    notes: [{ id: 'Folder admin diganti nama acak demi keamanan. Perbarui versi lewat modul "1-Click Upgrade" di panel admin PrestaShop.', en: 'The admin folder is renamed to a random name for security. Upgrade through the "1-Click Upgrade" module inside PrestaShop.' }],
  },
  {
    key: 'opencart', name: 'OpenCart', category: 'ecommerce', version: '4.1.0.3', homepage: 'https://www.opencart.com', license: 'GPL-3.0',
    description: { id: 'Toko online ringan dan mudah dipakai untuk UMKM.', en: 'A light and easy-to-use online store for small businesses.' },
    installer: 'archive', latest: { kind: 'github', repo: 'opencart/opencart' },
    download: { url: 'https://github.com/opencart/opencart/releases/download/{version}/opencart-{version}.zip', format: 'zip', strip: 1, subdir: 'upload' },
    php_min: '8.0', php_extensions: ['mysqli', 'curl', 'gd', 'mbstring', 'zip', 'xml'], db_engines: ['mysql'], admin_path: '/admin/', has_admin: true,
    preserve: ['config.php', 'admin/config.php', 'image', 'system/storage'], upgradable: false, languages: BASIC_LANGS, min_disk_mb: 150, min_memory_mb: 128,
    notes: [{ id: 'Perbarui versi lewat menu Tools > Upgrade di panel admin OpenCart.', en: 'Upgrade through Tools > Upgrade in the OpenCart admin.' }],
  },
  {
    key: 'phpbb', name: 'phpBB', category: 'forum', version: '3.3.15', homepage: 'https://www.phpbb.com', license: 'GPL-2.0',
    description: { id: 'Forum diskusi klasik yang stabil dan mudah dikelola.', en: 'A classic, stable and easy-to-manage discussion forum.' },
    installer: 'archive', latest: { kind: 'phpbb' },
    download: { url: 'https://download.phpbb.com/pub/release/{branch}/{version}/phpBB-{version}.tar.bz2', format: 'tar.bz2', checksum_url: 'https://download.phpbb.com/pub/release/{branch}/{version}/phpBB-{version}.tar.bz2.sha256', checksum_algo: 'sha256', strip: 1 },
    php_min: '7.2', php_max: '8.4', php_extensions: ['mysqli', 'pgsql', 'json', 'mbstring', 'xml', 'zlib'], db_engines: ['mysql', 'postgresql'], admin_path: '/adm/', has_admin: true,
    preserve: ['config.php', 'files', 'images/avatars/upload', 'store', 'ext'], upgradable: true, languages: BASIC_LANGS, min_disk_mb: 100, min_memory_mb: 64, notes: [],
  },
  {
    key: 'mediawiki', name: 'MediaWiki', category: 'wiki', version: '1.44.2', homepage: 'https://www.mediawiki.org', license: 'GPL-2.0+',
    description: { id: 'Mesin wiki yang dipakai Wikipedia, cocok untuk dokumentasi dan basis pengetahuan.', en: 'The wiki engine behind Wikipedia, great for documentation and knowledge bases.' },
    installer: 'archive', download: { url: 'https://releases.wikimedia.org/mediawiki/{branch}/mediawiki-{version}.tar.gz', format: 'tar.gz', strip: 1 },
    php_min: '8.1', php_extensions: ['mbstring', 'xml', 'intl', 'mysqli', 'pgsql', 'curl', 'fileinfo', 'json'], db_engines: ['mysql', 'postgresql'], admin_path: '/index.php?title=Special:UserLogin', has_admin: true,
    preserve: ['LocalSettings.php', 'images', 'extensions', 'skins'], upgradable: true, languages: BASIC_LANGS, min_disk_mb: 150, min_memory_mb: 128, notes: [],
  },
  {
    key: 'matomo', name: 'Matomo', category: 'analytics', version: '5.5.0', homepage: 'https://matomo.org', license: 'GPL-3.0+',
    description: { id: 'Analitik web yang menghormati privasi, alternatif Google Analytics yang datanya milik Anda sendiri.', en: 'Privacy-respecting web analytics, a Google Analytics alternative where you own your data.' },
    installer: 'archive', latest: { kind: 'matomo' }, download: { url: 'https://builds.matomo.org/matomo-{version}.tar.gz', format: 'tar.gz', strip: 1 },
    php_min: '7.2', php_extensions: ['mysqli', 'pdo_mysql', 'curl', 'gd', 'mbstring', 'xml', 'zip'], db_engines: ['mysql'], admin_path: '/', has_admin: false, web_setup: true,
    preserve: ['config/config.ini.php', 'misc/user', 'plugins'], upgradable: true, languages: BASIC_LANGS, min_disk_mb: 150, min_memory_mb: 128,
    notes: [{ id: 'Selesaikan pengaturan awal Matomo di browser (buat akun super user dan situs pertama). Data database sudah terisi otomatis.', en: 'Finish the Matomo setup in the browser (create the super user and the first site). Database details are pre-filled.' }],
  },
  {
    key: 'grav', name: 'Grav', category: 'cms', version: '1.7.49', homepage: 'https://getgrav.org', license: 'MIT',
    description: { id: 'CMS berbasis file tanpa database: cepat, ringan, dan mudah dicadangkan.', en: 'A flat-file CMS without a database: fast, light and easy to back up.' },
    installer: 'archive', latest: { kind: 'github', repo: 'getgrav/grav' },
    download: { url: 'https://github.com/getgrav/grav/releases/download/{version}/grav-admin-v{version}.zip', format: 'zip', strip: 1 },
    php_min: '7.3', php_extensions: ['curl', 'gd', 'mbstring', 'xml', 'zip', 'yaml'], db_engines: [], admin_path: '/admin', has_admin: true,
    preserve: ['user', 'backup', 'logs'], upgradable: true, languages: BASIC_LANGS, min_disk_mb: 60, min_memory_mb: 64, notes: [],
  },
  {
    key: 'laravel', name: 'Laravel', category: 'framework', version: '12.0', homepage: 'https://laravel.com', license: 'MIT',
    description: { id: 'Kerangka kerja PHP modern untuk membangun aplikasi web. Dipasang lewat Composer dengan database siap pakai.', en: 'A modern PHP web framework. Installed with Composer with a ready database.' },
    installer: 'composer', composer: { package: 'laravel/laravel', constraint: '^12.0' }, php_min: '8.2',
    php_extensions: ['mbstring', 'xml', 'curl', 'pdo_mysql', 'pgsql', 'zip', 'bcmath', 'fileinfo'], db_engines: ['mysql', 'postgresql'], webroot_subdir: 'public', admin_path: '/', has_admin: false,
    preserve: ['.env', 'storage', 'app', 'routes', 'resources', 'database'], upgradable: true, languages: BASIC_LANGS, min_disk_mb: 250, min_memory_mb: 256,
    notes: [{ id: 'Document root domain diubah ke folder "public". Laravel hanya bisa dipasang di akar domain/subdomain.', en: 'The domain document root is changed to the "public" folder. Laravel can only be installed at a domain/subdomain root.' }],
  },
  {
    key: 'moodle', name: 'Moodle', category: 'lms', version: '5.1.1', homepage: 'https://moodle.org', license: 'GPL-3.0+',
    description: { id: 'Sistem pembelajaran online (LMS) untuk sekolah, kampus, dan pelatihan.', en: 'An online learning system (LMS) for schools, universities and training.' },
    installer: 'archive', download: { url: 'https://download.moodle.org/download.php/direct/stable{branch_nodot}/moodle-{version}.tgz', format: 'tar.gz', checksum_url: 'https://download.moodle.org/download.php/direct/stable{branch_nodot}/moodle-{version}.tgz.sha256', checksum_algo: 'sha256', strip: 1 },
    php_min: '8.2', php_extensions: ['mysqli', 'pgsql', 'curl', 'gd', 'intl', 'mbstring', 'xml', 'zip', 'soap', 'sodium', 'opcache'], db_engines: ['mysql', 'postgresql'], webroot_subdir: 'public', admin_path: '/login/index.php', has_admin: true,
    preserve: ['config.php'], upgradable: true, languages: BASIC_LANGS, min_disk_mb: 600, min_memory_mb: 256,
    notes: [{ id: 'Moodle perlu cron setiap menit: php admin/cli/cron.php. Tambahkan lewat menu Cron Job. Data moodle disimpan di folder moodledata di luar web.', en: 'Moodle needs a cron every minute: php admin/cli/cron.php. Add it from the Cron Jobs page. Moodle data lives in a moodledata folder outside the web root.' }],
  },
];

export const CATEGORY_LABELS: Record<Category, Msg> = {
  blog: { id: 'Blog', en: 'Blog' }, cms: { id: 'CMS', en: 'CMS' }, ecommerce: { id: 'Toko online', en: 'E-commerce' }, forum: { id: 'Forum', en: 'Forum' },
  wiki: { id: 'Wiki', en: 'Wiki' }, analytics: { id: 'Analitik', en: 'Analytics' }, framework: { id: 'Framework', en: 'Framework' }, lms: { id: 'E-learning', en: 'E-learning' },
};

export const LANGUAGE_LABELS: Record<string, string> = {
  id_ID: 'Bahasa Indonesia', en_US: 'English (US)', en_GB: 'English (UK)', jv_ID: 'Basa Jawa', ms_MY: 'Bahasa Melayu', ar: 'العربية', ja: '日本語', zh_CN: '简体中文',
};

export function catalogApp(key: string): CatalogApp | undefined {
  return CATALOG.find((a) => a.key === key);
}

// ---------------------------------------------------------------------------------------------
// versions
// ---------------------------------------------------------------------------------------------
export function cmpVersion(a: string, b: string): number {
  const pa = String(a).split(/[.\-+]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b).split(/[.\-+]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** Why an app cannot run with a PHP version (empty = compatible). */
export function phpIncompatibility(app: CatalogApp, php: string): Msg | null {
  if (cmpVersion(php, app.php_min) < 0) {
    return { id: `${app.name} membutuhkan PHP ${app.php_min} atau lebih baru (akun ini memakai PHP ${php}).`, en: `${app.name} needs PHP ${app.php_min} or newer (this account uses PHP ${php}).` };
  }
  if (app.php_max && cmpVersion(php, app.php_max + '.99') > 0) {
    return { id: `${app.name} belum mendukung PHP ${php} (maksimal ${app.php_max}). Ganti versi PHP domain terlebih dahulu.`, en: `${app.name} does not support PHP ${php} yet (maximum ${app.php_max}). Change the domain PHP version first.` };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// admin overrides + effective catalog
// ---------------------------------------------------------------------------------------------
export interface CatalogOverride {
  app: string;
  enabled: number;
  mirror_url: string | null;
  mirror_sha256: string | null;
  version: string | null;
  notes: string | null;
  updated_at: string;
}
export function overrideOf(key: string): CatalogOverride | undefined {
  return get<CatalogOverride>('SELECT * FROM app_catalog WHERE app = ?', key);
}
export function isEnabled(key: string): boolean {
  const o = overrideOf(key);
  return !o || !!o.enabled;
}
export function allOverrides(): Map<string, CatalogOverride> {
  return new Map(all<CatalogOverride>('SELECT * FROM app_catalog').map((o) => [o.app, o]));
}

interface LatestCache {
  checked_at: string | null;
  versions: Record<string, string>;
}
export function latestCache(): LatestCache {
  return getSetting<{ latest?: LatestCache }>('apps').latest ?? { checked_at: null, versions: {} };
}

/** Version a new install / upgrade targets: admin pin > live lookup (linux) > catalog reference. WooCommerce follows WordPress. */
export function targetVersion(app: CatalogApp): string {
  const o = overrideOf(app.key);
  if (o?.version) return o.version;
  const live = latestCache().versions[app.key];
  return live && cmpVersion(live, app.version) >= 0 ? live : app.version;
}

/**
 * Catalog entry whose version an install tracks. A WooCommerce install is a WordPress site with the WooCommerce
 * plugin: its `version` is the WordPress core version (the plugin is updated from the WordPress manager).
 */
export function versionApp(app: CatalogApp): CatalogApp {
  return app.key === 'woocommerce' ? (catalogApp('wordpress') ?? app) : app;
}

export function branchOf(version: string): string {
  return version.split('.').slice(0, 2).join('.');
}

/** Download URL (mirror aware) of an archive installer for a version. */
export function downloadUrl(app: CatalogApp, version: string): { url: string; checksum_url?: string; sha256?: string; mirror?: boolean } | null {
  if (!app.download) return null;
  const sub = (s: string) => s.replaceAll('{version}', version).replaceAll('{branch}', branchOf(version)).replaceAll('{branch_nodot}', branchOf(version).replace('.', ''));
  const o = overrideOf(app.key);
  if (o?.mirror_url) return { url: sub(o.mirror_url), sha256: o.mirror_sha256 ?? undefined, mirror: true };
  return { url: sub(app.download.url), checksum_url: app.download.checksum_url ? sub(app.download.checksum_url) : undefined };
}

/** Public catalog entry. */
export function effectiveApp(app: CatalogApp, o?: CatalogOverride) {
  return {
    key: app.key, name: app.name, category: app.category, category_label: CATEGORY_LABELS[app.category], description: app.description, homepage: app.homepage, license: app.license,
    version: targetVersion(app), reference_version: app.version, installer: app.installer, php_min: app.php_min, php_max: app.php_max ?? null, php_extensions: app.php_extensions,
    db_engines: app.db_engines, needs_database: app.db_engines.length > 0, has_admin: app.has_admin, web_setup: !!app.web_setup, root_only: !!app.webroot_subdir, webroot_subdir: app.webroot_subdir ?? null,
    admin_path: app.admin_path, upgradable: app.upgradable, languages: app.languages.map((c) => ({ code: c, label: LANGUAGE_LABELS[c] ?? c })), min_disk_mb: app.min_disk_mb, min_memory_mb: app.min_memory_mb,
    notes: app.notes, enabled: !o || !!o.enabled, mirror: !!o?.mirror_url,
  };
}

// ---------------------------------------------------------------------------------------------
// latest stable lookup (linux mode, timer + install time). Failures are silent: the reference version is used.
// ---------------------------------------------------------------------------------------------
async function fetchJson(url: string, headers: Record<string, string> = {}): Promise<any> {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { 'user-agent': 'KreviaPanel/1.0', accept: 'application/json', ...headers } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function resolveLatest(app: CatalogApp): Promise<string | null> {
  const l = app.latest;
  if (!l) return null;
  try {
    if (l.kind === 'wordpress') {
      const j = await fetchJson('https://api.wordpress.org/core/version-check/1.7/');
      const v = j?.offers?.[0]?.version;
      return typeof v === 'string' && /^\d+(\.\d+){1,2}$/.test(v) ? v : null;
    }
    if (l.kind === 'github') {
      const j = await fetchJson(`https://api.github.com/repos/${l.repo}/releases/latest`);
      const v = String(j?.tag_name ?? '').replace(/^v/i, '');
      return /^\d+(\.\d+){1,3}$/.test(v) ? v : null;
    }
    if (l.kind === 'phpbb') {
      const j = await fetchJson('https://version.phpbb.com/phpbb/versions.json');
      const v = j?.stable?.['3.3']?.current;
      return typeof v === 'string' && /^\d+(\.\d+){1,3}$/.test(v) ? v : null;
    }
    if (l.kind === 'matomo') {
      const res = await fetch('https://api.matomo.org/1.0/getLatestVersion/', { signal: AbortSignal.timeout(15_000) });
      const v = (await res.text()).trim();
      return /^\d+\.\d+\.\d+$/.test(v) ? v : null;
    }
  } catch {
    /* offline or rate limited */
  }
  return null;
}

/** Refresh the cached latest versions of every app that has a lookup (WooCommerce installs follow WordPress, see versionApp). */
export async function refreshLatestVersions(): Promise<Record<string, string>> {
  const versions = { ...latestCache().versions };
  for (const app of CATALOG) {
    const v = await resolveLatest(app);
    if (v) versions[app.key] = v;
  }
  const cur = getSetting<Record<string, unknown>>('apps');
  setSetting('apps', { ...cur, latest: { checked_at: new Date().toISOString(), versions } });
  return versions;
}
