/**
 * Sim mode: realistic file skeletons written into the sandbox in place of the real download.
 * Linux mode never uses this file.
 */
import { randomToken } from '../../core/util.ts';
import { phpStr } from './util.ts';

export interface SkeletonCtx {
  app: string;
  version: string;
  url: string;
  title: string;
  adminUser: string;
  adminEmail: string;
  language: string;
  dbEngine: string | null;
  db: { name: string; user: string; password: string; host: string; prefix: string } | null;
  home: string;
  directory: string;
  dataroot: string;
  phpVersion: string;
}

const salt = () => randomToken(24);

export function wpConfig(c: SkeletonCtx, debug = false): string {
  const d = c.db!;
  const keys = ['AUTH_KEY', 'SECURE_AUTH_KEY', 'LOGGED_IN_KEY', 'NONCE_KEY', 'AUTH_SALT', 'SECURE_AUTH_SALT', 'LOGGED_IN_SALT', 'NONCE_SALT'];
  return `<?php
/** Dibuat oleh Krevia Panel (WP-CLI). */
define( 'DB_NAME', ${phpStr(d.name)} );
define( 'DB_USER', ${phpStr(d.user)} );
define( 'DB_PASSWORD', ${phpStr(d.password)} );
define( 'DB_HOST', ${phpStr(d.host)} );
define( 'DB_CHARSET', 'utf8mb4' );
define( 'DB_COLLATE', '' );

${keys.map((k) => `define( '${k}', ${phpStr(salt())} );`).join('\n')}

$table_prefix = ${phpStr(d.prefix)};

define( 'WP_DEBUG', ${debug ? 'true' : 'false'} );
define( 'WP_AUTO_UPDATE_CORE', 'minor' );

if ( ! defined( 'ABSPATH' ) ) {
\tdefine( 'ABSPATH', __DIR__ . '/' );
}
require_once ABSPATH . 'wp-settings.php';
`;
}

const WP_PLUGIN_HEADER = (name: string, version: string) => `<?php\n/**\n * Plugin Name: ${name}\n * Version: ${version}\n */\n`;

function wordpress(c: SkeletonCtx): Record<string, string> {
  return {
    'index.php': "<?php\ndefine( 'WP_USE_THEMES', true );\nrequire __DIR__ . '/wp-blog-header.php';\n",
    'wp-blog-header.php': "<?php\nrequire_once __DIR__ . '/wp-load.php';\nwp();\nrequire_once ABSPATH . WPINC . '/template-loader.php';\n",
    'wp-load.php': "<?php\ndefine( 'ABSPATH', __DIR__ . '/' );\nrequire_once ABSPATH . 'wp-config.php';\n",
    'wp-settings.php': "<?php\n// WordPress bootstrap (disederhanakan di mode simulasi)\n",
    'wp-login.php': "<?php\nrequire __DIR__ . '/wp-load.php';\n",
    'wp-cron.php': "<?php\nrequire __DIR__ . '/wp-load.php';\n",
    'xmlrpc.php': "<?php\nrequire __DIR__ . '/wp-load.php';\n",
    'wp-config.php': wpConfig(c),
    'license.txt': 'WordPress - GNU General Public License v2\n',
    'readme.html': `<!DOCTYPE html><html><head><title>WordPress &rsaquo; ReadMe</title></head><body><h1>WordPress ${c.version}</h1></body></html>\n`,
    'wp-admin/index.php': "<?php\nrequire_once __DIR__ . '/admin.php';\n",
    'wp-admin/admin.php': "<?php\nrequire_once dirname( __DIR__ ) . '/wp-load.php';\n",
    'wp-includes/version.php': `<?php\n$wp_version = '${c.version}';\n$wp_db_version = 60717;\n$required_php_version = '7.4';\n$required_mysql_version = '5.5.5';\n`,
    'wp-content/index.php': '<?php\n// Silence is golden.\n',
    'wp-content/plugins/index.php': '<?php\n// Silence is golden.\n',
    'wp-content/plugins/akismet/akismet.php': WP_PLUGIN_HEADER('Akismet Anti-spam', '5.4'),
    'wp-content/themes/index.php': '<?php\n// Silence is golden.\n',
    'wp-content/themes/twentytwentyfive/style.css': '/*\nTheme Name: Twenty Twenty-Five\nVersion: 1.2\n*/\n',
    'wp-content/themes/twentytwentyfive/theme.json': '{ "version": 3 }\n',
    'wp-content/uploads/index.php': '<?php\n// Silence is golden.\n',
    'wp-content/languages/.keep': '',
    ...(c.app === 'woocommerce' ? { 'wp-content/plugins/woocommerce/woocommerce.php': WP_PLUGIN_HEADER('WooCommerce', '10.4.0') } : {}),
  };
}

function wrap(files: Record<string, string>, app: string, c: SkeletonCtx): Record<string, string> {
  return { ...files, 'README-krevia.txt': `${app} ${c.version} dipasang oleh Krevia Panel (mode simulasi).\n` };
}

export function skeletonFor(c: SkeletonCtx): { files: Record<string, string>; subdir?: string } {
  const d = c.db;
  const mysqlDsn = d ? `${d.host}` : '';
  switch (c.app) {
    case 'wordpress':
    case 'woocommerce':
      return { files: wordpress(c) };
    case 'joomla':
      return {
        files: wrap({
          'index.php': '<?php\n// Joomla! entry point\n',
          'configuration.php': `<?php\nclass JConfig {\n\tpublic $offline = false;\n\tpublic $sitename = ${phpStr(c.title)};\n\tpublic $dbtype = ${phpStr(c.dbEngine === 'postgresql' ? 'pgsql' : 'mysqli')};\n\tpublic $host = ${phpStr(mysqlDsn)};\n\tpublic $user = ${phpStr(d?.user ?? '')};\n\tpublic $password = ${phpStr(d?.password ?? '')};\n\tpublic $db = ${phpStr(d?.name ?? '')};\n\tpublic $dbprefix = ${phpStr(d?.prefix ?? '')};\n\tpublic $secret = ${phpStr(salt().slice(0, 16))};\n\tpublic $live_site = '';\n}\n`,
          'administrator/index.php': '<?php\n// Joomla! administrator\n',
          'libraries/src/Version.php': `<?php\nfinal class Version { public const MAJOR_VERSION = ${c.version.split('.')[0]}; public const RELEASE = ${phpStr(c.version)}; }\n`,
          'templates/cassiopeia/templateDetails.xml': '<extension type="template"><name>cassiopeia</name></extension>\n',
          'robots.txt.dist': 'User-agent: *\n',
        }, 'Joomla!', c),
      };
    case 'drupal':
      return {
        files: wrap({
          'composer.json': JSON.stringify({ name: 'drupal/recommended-project', require: { 'drupal/core-recommended': `^${c.version}` } }, null, 2) + '\n',
          'web/index.php': '<?php\n// Drupal front controller\n',
          'web/core/lib/Drupal.php': `<?php\nclass Drupal { const VERSION = ${phpStr(c.version)}; }\n`,
          'web/sites/default/settings.php': `<?php\n$databases['default']['default'] = [\n  'database' => ${phpStr(d?.name ?? '')},\n  'username' => ${phpStr(d?.user ?? '')},\n  'password' => ${phpStr(d?.password ?? '')},\n  'host' => ${phpStr(d?.host ?? '')},\n  'prefix' => ${phpStr(d?.prefix ?? '')},\n  'driver' => ${phpStr(c.dbEngine === 'postgresql' ? 'pgsql' : 'mysql')},\n];\n$settings['hash_salt'] = ${phpStr(salt())};\n`,
          'web/modules/custom/.keep': '',
          'web/themes/custom/.keep': '',
          'vendor/autoload.php': '<?php\n',
        }, 'Drupal', c),
      };
    case 'prestashop':
      return {
        files: wrap({
          'index.php': '<?php\n// PrestaShop front controller\n',
          'app/config/parameters.php': `<?php\nreturn ['parameters' => ['database_host' => ${phpStr(d?.host ?? '')}, 'database_name' => ${phpStr(d?.name ?? '')}, 'database_user' => ${phpStr(d?.user ?? '')}, 'database_password' => ${phpStr(d?.password ?? '')}, 'database_prefix' => ${phpStr(d?.prefix ?? '')}, 'secret' => ${phpStr(salt())}]];\n`,
          'config/config.inc.php': `<?php\ndefine('_PS_VERSION_', ${phpStr(c.version)});\n`,
          'admin/index.php': '<?php\n// admin\n',
          'img/.keep': '',
          'modules/index.php': '<?php\n',
          'themes/classic/config/theme.yml': 'name: classic\n',
          'upload/.keep': '',
        }, 'PrestaShop', c),
      };
    case 'opencart':
      return {
        files: wrap({
          'index.php': `<?php\ndefine('VERSION', ${phpStr(c.version)});\n`,
          'config.php': `<?php\ndefine('HTTP_SERVER', ${phpStr(c.url + '/')});\ndefine('DB_HOSTNAME', ${phpStr(d?.host ?? '')});\ndefine('DB_USERNAME', ${phpStr(d?.user ?? '')});\ndefine('DB_PASSWORD', ${phpStr(d?.password ?? '')});\ndefine('DB_DATABASE', ${phpStr(d?.name ?? '')});\ndefine('DB_PREFIX', ${phpStr(d?.prefix ?? '')});\n`,
          'admin/index.php': '<?php\n// OpenCart admin\n',
          'admin/config.php': '<?php\n// admin config\n',
          'image/.keep': '',
          'system/storage/.keep': '',
        }, 'OpenCart', c),
      };
    case 'phpbb':
      return {
        files: wrap({
          'index.php': '<?php\n// phpBB\n',
          'config.php': `<?php\n$dbms = 'phpbb\\\\db\\\\driver\\\\${c.dbEngine === 'postgresql' ? 'postgres' : 'mysqli'}';\n$dbhost = ${phpStr(d?.host ?? '')};\n$dbname = ${phpStr(d?.name ?? '')};\n$dbuser = ${phpStr(d?.user ?? '')};\n$dbpasswd = ${phpStr(d?.password ?? '')};\n$table_prefix = ${phpStr(d?.prefix ?? '')};\n@define('PHPBB_INSTALLED', true);\n`,
          'includes/constants.php': `<?php\n@define('PHPBB_VERSION', ${phpStr(c.version)});\n`,
          'adm/index.php': '<?php\n// ACP\n',
          'files/.htaccess': 'Deny from all\n',
          'store/.htaccess': 'Deny from all\n',
          'ext/.keep': '',
        }, 'phpBB', c),
      };
    case 'mediawiki':
      return {
        files: wrap({
          'index.php': '<?php\n// MediaWiki entry point\n',
          'LocalSettings.php': `<?php\n$wgSitename = ${phpStr(c.title)};\n$wgServer = ${phpStr(c.url)};\n$wgDBtype = ${phpStr(c.dbEngine === 'postgresql' ? 'postgres' : 'mysql')};\n$wgDBserver = ${phpStr(d?.host ?? '')};\n$wgDBname = ${phpStr(d?.name ?? '')};\n$wgDBuser = ${phpStr(d?.user ?? '')};\n$wgDBpassword = ${phpStr(d?.password ?? '')};\n$wgDBprefix = ${phpStr(d?.prefix ?? '')};\n$wgSecretKey = ${phpStr(randomToken(32))};\n`,
          'includes/Defines.php': `<?php\ndefine( 'MW_VERSION', ${phpStr(c.version)} );\n`,
          'images/.keep': '',
          'extensions/.keep': '',
          'skins/Vector/skin.json': '{ "name": "Vector" }\n',
        }, 'MediaWiki', c),
      };
    case 'matomo':
      return {
        files: wrap({
          'index.php': '<?php\n// Matomo\n',
          'matomo.php': '<?php\n// tracker\n',
          'core/Version.php': `<?php\nclass Version { const VERSION = ${phpStr(c.version)}; }\n`,
          'config/config.ini.php': `; <?php exit; ?> DO NOT REMOVE THIS LINE\n[database]\nhost = "${d?.host ?? ''}"\nusername = "${d?.user ?? ''}"\npassword = "${d?.password ?? ''}"\ndbname = "${d?.name ?? ''}"\ntables_prefix = "${d?.prefix ?? ''}"\nadapter = "PDO\\MYSQL"\n`,
          'plugins/index.php': '<?php\n',
          'misc/user/.keep': '',
        }, 'Matomo', c),
      };
    case 'grav':
      return {
        files: wrap({
          'index.php': '<?php\n// Grav\n',
          'system/defines.php': `<?php\ndefine('GRAV_VERSION', ${phpStr(c.version)});\n`,
          'user/config/site.yaml': `title: ${JSON.stringify(c.title)}\n`,
          [`user/accounts/${c.adminUser}.yaml`]: `email: ${c.adminEmail}\naccess:\n  admin:\n    login: true\n    super: true\n`,
          'user/pages/01.home/default.md': `---\ntitle: Beranda\n---\n# Selamat datang di ${c.title}\n`,
          'user/plugins/admin/admin.yaml': 'enabled: true\n',
          'backup/.keep': '',
          'logs/.keep': '',
        }, 'Grav', c),
      };
    case 'laravel':
      return {
        files: wrap({
          'composer.json': JSON.stringify({ name: 'laravel/laravel', require: { 'laravel/framework': `^${c.version}` } }, null, 2) + '\n',
          'artisan': '#!/usr/bin/env php\n<?php\n',
          '.env': `APP_NAME=${JSON.stringify(c.title)}\nAPP_ENV=production\nAPP_KEY=base64:${Buffer.from(randomToken(24)).toString('base64').slice(0, 44)}\nAPP_DEBUG=false\nAPP_URL=${c.url}\n\nDB_CONNECTION=${c.dbEngine === 'postgresql' ? 'pgsql' : 'mysql'}\nDB_HOST=127.0.0.1\nDB_PORT=${c.dbEngine === 'postgresql' ? 5432 : 3306}\nDB_DATABASE=${d?.name ?? ''}\nDB_USERNAME=${d?.user ?? ''}\nDB_PASSWORD=${d?.password ?? ''}\n`,
          'public/index.php': '<?php\nrequire __DIR__ . "/../bootstrap/app.php";\n',
          'bootstrap/app.php': '<?php\n',
          'routes/web.php': "<?php\nuse Illuminate\\Support\\Facades\\Route;\nRoute::get('/', fn () => view('welcome'));\n",
          'app/Models/User.php': '<?php\nnamespace App\\Models;\n',
          'resources/views/welcome.blade.php': `<h1>${c.title}</h1>\n`,
          'database/migrations/0001_01_01_000000_create_users_table.php': '<?php\n',
          'storage/logs/.gitignore': '*\n',
          'vendor/autoload.php': '<?php\n',
        }, 'Laravel', c),
      };
    case 'moodle':
      return {
        files: wrap({
          'public/index.php': '<?php\n// Moodle front page\n',
          'config.php': `<?php\nunset($CFG);\nglobal $CFG;\n$CFG = new stdClass();\n$CFG->dbtype = ${phpStr(c.dbEngine === 'postgresql' ? 'pgsql' : 'mariadb')};\n$CFG->dbhost = ${phpStr(d?.host ?? '')};\n$CFG->dbname = ${phpStr(d?.name ?? '')};\n$CFG->dbuser = ${phpStr(d?.user ?? '')};\n$CFG->dbpass = ${phpStr(d?.password ?? '')};\n$CFG->prefix = ${phpStr(d?.prefix ?? '')};\n$CFG->wwwroot = ${phpStr(c.url)};\n$CFG->dataroot = ${phpStr(c.dataroot)};\n$CFG->admin = 'admin';\nrequire_once(__DIR__ . '/lib/setup.php');\n`,
          'version.php': `<?php\n$release = ${phpStr(c.version)};\n`,
          'admin/cli/cron.php': '<?php\n// cron\n',
          'lib/setup.php': '<?php\n',
        }, 'Moodle', c),
      };
    default:
      return { files: wrap({ 'index.php': '<?php\n' }, c.app, c) };
  }
}
