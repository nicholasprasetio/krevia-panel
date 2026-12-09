# apps — One-click app installer & WordPress manager

Module `apps` (`server/src/modules/apps/`). Hosting area `/api/accounts/:accountId/apps/...`, admin area `/api/admin/apps/...`.
Conventions of `MODULE_GUIDE.md` apply (JSON, errors `{ "error": { "code", "message", "fields?" } }` localised, lists `{ items, total, page, perPage, pages }`, `201` create, `202` + `{ job }` for background work, dates `YYYY-MM-DD HH:MM:SS` UTC).

## Concepts

- **Catalog** (built in, official free downloads only): `wordpress`, `woocommerce` (WordPress + plugin), `joomla`, `drupal`, `prestashop`, `opencart`, `phpbb`, `mediawiki`, `matomo`, `grav`, `laravel`, `moodle`. Categories: `blog cms ecommerce forum wiki analytics framework lms`. Installers: `wpcli` (WordPress family), `archive` (download + checksum + extract), `composer` (Drupal, Laravel).
- **Installation** = row in `app_installs` (one per `domain` + `path`). Status: `installing` -> `ready` | `failed`; `upgrading` -> `ready`; `deleting` -> removed (or `failed`); `cloning` (staging) -> `ready` | `failed`. `failed` installs are already rolled back (files, database, docroot) and only show `error` (`{id,en}`); `DELETE` on them forgets the record at once. Busy states older than 3 h are recovered by a timer (`failed` / `ready` + error); for a stale `cloning` staging install the timer also deletes the subdomain the clone had created (`deleteDomain`, files included).
- **Never stored**: the admin password (kept in server memory only while the install job runs; if the panel restarts mid-install the job fails with a clear message), DB passwords (written only to the app config), login tokens (only a SHA-256 hash).
- Target = a non-alias domain of the account (`/targets`) + optional `path` (`''` = domain root, else `blog` or `a/b`, max 3 levels, `[A-Za-z0-9._-]`, stored lower-case). Rules: same location twice -> 409; target folder containing another install -> 409; non-empty folder (anything except `.well-known`, `cgi-bin`, `index.html/htm`) -> 409; root-only apps (`drupal`, `laravel`, `moodle`: `root_only: true`) refuse a path -> 400; app PHP requirement vs the domain PHP version (`php_min`/`php_max`) -> 400; `max_databases` package limit and free disk (`min_disk_mb`) -> 403; the app is disabled by the admin -> 404.
- **Upgrade** (`can_upgrade`): `wordpress`/`woocommerce` (`wp core update`), `joomla`, `drupal` (composer), `phpbb`, `mediawiki`, `matomo`, `moodle`, `grav`, `laravel`. `prestashop`/`opencart` are upgraded through their own admin (`can_upgrade: false`). A backup is taken first and restored automatically if the upgrade fails: `files.tar.gz` is written **by the account user** to `~/.krevia/app-backups/<installId>/<YYYYMMDDHHMMSS>/`, the database dump `db.sql` and the metadata `backup.json` are kept in the **panel-owned** `/var/lib/krevia-apps/backups/<installId>/<stamp>/` (root only, so root never writes through a path the user controls). Newest 2 kept; removed on delete / account deletion.
- **WooCommerce** = WordPress + the WooCommerce plugin. The install's `version` / `latest_version` are the **WordPress core** version (follows the WordPress pin / latest); the plugin itself is updated from the WordPress manager (plugins `update`, and automatically after a core upgrade). The catalog `version` of `woocommerce` shows the plugin reference version only.
- **WordPress manager**: wp-cli run as the account user (`--path`, `--skip-plugins --skip-themes` where possible). Long operations (plugin/theme update + install, real search-replace, staging) are jobs; one mutating WordPress operation per install at a time (409 if busy).
- **One-click admin login**: a temporary `wp-content/mu-plugins/kp-login-<12hex>.php` (mode 0600, owner = account user) holding only `sha256(token)`; valid **60 s**, **single use** (the plugin `unlink`s itself before logging in), purged by a 30 s timer and on delete. URL: `<siteurl>/?kp_login=<token>` (raw token is returned once, never stored).
- **Staging**: clone of a WordPress install to `<name>.<domain>` (a real subdomain created through core `createDomain`, own MariaDB database, copied files, URL replaced, search engines blocked `blog_public=0`, `WP_ENVIRONMENT_TYPE=staging`, title prefixed `[Staging]`). Deleting the staging install removes subdomain + DB + files.
- Admin catalog overrides (`app_catalog`): `enabled`, `mirror_url` (https only; `{version}`, `{branch}`, `{branch_nodot}` placeholders; no credentials / localhost / private IPs; **requires** `mirror_sha256`; only for `archive` apps), `version` pin (installed and offered for upgrades), `notes`.

Features (package toggles): `app_installer` (catalog + installs), `wordpress_manager` (all `/wp/*` routes). Permission: `apps.manage` (resellers: view their customers' installs; default on). Usage provider `app_installs`. Search provider `apps` (Ctrl+K). Settings key `apps` (`{ latest: { checked_at, versions } }`). Jobs: `apps.install`, `apps.upgrade`, `apps.delete`, `apps.clone`, `apps.wp-task`. Timers: `purge-login-tokens` (30 s), `refresh-versions` (12 h, linux only), `recover-stale` (15 min). Hooks: `account.deleting` (rows, login tokens, panel-side backups; the home and databases are removed by core / `databases`), `domain.deleting` (rows of that domain, login tokens, backups; the database of a **staging** install is dropped, the database of a regular install is kept and stays visible on the Databases page; files are removed by core `deleteDomain`).

Unknown or malformed extra query parameters are rejected with **400** (`category` `[a-z]{0,20}`, `app` catalog key `[a-z0-9_-]{1,40}`, `staging` `0|1`, `filter` `all|active|inactive|update`, `lines` 10-1000, `accountId` positive integer); `page/perPage/search/sort/order/status` follow core `listQuery`.

### Permissions

| Area | Rule |
| --- | --- |
| `/accounts/:accountId/apps/*` | Owner customer, managing reseller, super admin (`loadAccount`). Foreign account or foreign install id -> **404**. Customers also need feature `app_installer` (`wordpress_manager` for `/wp/*`) -> 403 `feature_disabled`. Writes on a **suspended** account by the customer -> **423**. |
| `GET /admin/apps/installs`, `/summary` | Admin permission `apps.manage` (super admin always), scoped with `accountScope` (reseller sees only own accounts). Customer -> 403. |
| `/admin/apps/catalog*` | `super_admin` only (reseller/customer -> 403). |

## Objects

**Catalog entry** (`GET /catalog`, `/catalog/:key`; admin adds `installs`, `override`, `download_url`, `composer`)
```json
{ "key": "wordpress", "name": "WordPress", "category": "blog", "category_label": { "id": "Blog", "en": "Blog" },
  "description": { "id": "Platform blog…", "en": "…" }, "homepage": "https://wordpress.org", "license": "GPL-2.0+",
  "version": "6.9.4", "reference_version": "6.9.4", "installer": "wpcli", "php_min": "7.4", "php_max": null,
  "php_extensions": ["mysqli", "curl"], "db_engines": ["mysql"], "needs_database": true, "has_admin": true, "web_setup": false,
  "root_only": false, "webroot_subdir": null, "admin_path": "/wp-admin/", "upgradable": true,
  "languages": [{ "code": "id_ID", "label": "Bahasa Indonesia" }], "min_disk_mb": 100, "min_memory_mb": 128,
  "notes": [{ "id": "…", "en": "…" }], "enabled": true, "mirror": false,
  "php_compatible": true, "php_message": null, "installed": 1 }
```
(`php_compatible`/`php_message`/`installed` only in the hosting area; `version` = admin pin > latest stable known > reference.)

**Installation** (`present()`)
```json
{ "id": 7, "account_id": 1, "app": "wordpress", "app_name": "WordPress", "category": "blog", "version": "6.8.3",
  "latest_version": "6.9.4", "update_available": true, "can_upgrade": true,
  "domain": "krevia-demo.id", "domain_id": 1, "path": "", "url": "https://krevia-demo.id", "admin_url": "https://krevia-demo.id/wp-admin/",
  "directory": "/home/kreviademo/public_html", "title": "Toko Kopi", "admin_user": "andi", "admin_email": "andi@krevia-demo.id", "language": "id_ID",
  "db": { "engine": "mysql", "name": "kreviademo_wp1", "user": "kreviademo_wp1", "prefix": "wpa1b_" },
  "status": "ready", "stale": false, "error": null, "job_id": 12, "is_wordpress": true, "auto_update": true,
  "staging_of": null, "is_staging": false, "notes": [], "created_at": "…", "updated_at": "…", "last_upgraded_at": null }
```
`db` is `null` for apps without a database. `error` is `{id,en}` or null (an upgrade that failed and was rolled back leaves `status: "ready"` plus `error`). `admin_url` is `null` when the app has no admin.

## Endpoints — hosting area (prefix `/api/accounts/:accountId/apps`)

| Method & path | Body / query | Response |
| --- | --- | --- |
| `GET /catalog` | `?category=&search=` | `{ items: CatalogEntry[], categories: string[], php_version }` (disabled apps hidden) |
| `GET /catalog/:key` | | CatalogEntry + `domains: [{ id, name, php_version, compatible, php_message }]`; unknown/disabled -> 404 |
| `GET /targets` | | `{ items: [{ id, name, type, php_version, document_root, ssl_enabled, installs: [{ id, app, path }] }] }` (non-alias domains) |
| `GET /installs` | `?search=&app=&status=&staging=1&sort=id\|app\|domain\|title\|created\|status&order=&page=&perPage=` (default `id DESC`) | `{ items: Installation[], total, page, perPage, pages, updates }` (`updates` = ready installs with a newer version) |
| `GET /installs/:id` | | Installation + `staging: Installation[]`, `backups: [{ id, version, created_at, has_db }]`, `job` (last job or null) |
| `POST /installs` | `{ app, domain_id, path?, title (1-100, no line breaks), language? = "id_ID", admin_user (3-60 `[A-Za-z0-9._@-]`), admin_email, admin_password (strong), db_engine? "mysql"\|"postgresql" }` — admin_* required when `has_admin` | **202** `{ job, install }` (`install.status = "installing"`); 400 validation/PHP/engine, 403 `max_databases`/disk/PostgreSQL feature, 404 app/domain, 409 conflicts |
| `POST /installs/:id/upgrade` | `{ backup?: true }` | **202** `{ job, install }` (`status: "upgrading"`); 409 not ready / already latest, 400 not upgradable / PHP incompatible |
| `DELETE /installs/:id` | `{ delete_files?: true, delete_database?: true }` (both `false` = just forget the record) | **202** `{ job, install }`; failed installs -> `200 { ok: true }`; 409 if busy or if another install lives inside the folder (delete those first) |

### WordPress manager (prefix `/installs/:id/wp`, feature `wordpress_manager`, install must be `ready` and `is_wordpress`, else 400/409)

| Method & path | Body / query | Response |
| --- | --- | --- |
| `GET /overview` | | `{ install, version, latest_version, core_update, site_url, home_url, title, search_visible, php_version, db_size_mb, maintenance, debug: { enabled, log, display }, auto_update: { core: "off"\|"minor"\|"all", plugins, themes }, admins: [{ id, username, email }], plugins: { total, active, updates }, themes: { total, active, updates }, woocommerce: { version, active } \| null }` |
| `GET /plugins`, `GET /themes` | `?search=&filter=active\|inactive\|update` | `{ items: [{ name, title, status: "active"\|"inactive", version, update: "available"\|"none", update_version, auto_update: "on"\|"off" }], total }` |
| `POST /plugins/action`, `POST /themes/action` | `{ action: "activate"\|"deactivate"\|"update"\|"delete"\|"auto_update_on"\|"auto_update_off", names: string[1..100] }` (`"*"` = all; names `[A-Za-z0-9._-]`; theme `activate` takes exactly one, themes cannot be deactivated, the active theme cannot be deleted) | `200 { done: string[] }`; `update` -> **202** `{ job }` (job result `{ done }`); unknown name -> 400 |
| `POST /plugins/install`, `POST /themes/install` | `{ slug, activate?: false }` (wordpress.org slug) | **202** `{ job }`; the job fails if already installed |
| `PUT /maintenance` | `{ enabled }` | `{ maintenance }` |
| `PUT /debug` | `{ enabled, log?: true, display?: false }` | `{ enabled, log, display }` (edits `WP_DEBUG`, `WP_DEBUG_LOG`, `WP_DEBUG_DISPLAY`) |
| `GET /debug-log` | `?lines=200` (10-1000) | `{ exists, size, lines: string[] }` (tail of `wp-content/debug.log`; only the last 1 MB is read; a `debug.log` symlinked outside the home -> 400) |
| `PUT /auto-update` | `{ core?: "off"\|"minor"\|"all", plugins?, themes? }` | `{ core, plugins, themes }`; `app_installs.auto_update` = any enabled |
| `POST /login` | `{ username? }` (default: install admin, else first administrator) | `{ url, user, expires_in: 60, expires_at }`; unknown/non-admin user -> 404; `wp-content/mu-plugins` symlinked outside the home -> 400 |
| `POST /reset-password` | `{ username, password? }` (omitted = generated) | `{ username, email, password, generated }` — the only time the password is shown |
| `POST /search-replace` | `{ from, to, dry_run?: true }` (`from` 1-500 chars, `to` 0-500 chars, no line breaks, neither starting with `-`, `from != to`) | dry run: `{ replacements, dry_run: true }`; real run: **202** `{ job }` (result `{ replacements, dry_run: false }`) |
| `POST /staging` | `{ name?: "staging" }` (DNS label) | **202** `{ job, install }` (`status: "cloning"`, `staging_of`); 409 subdomain exists or the source has no database, 403 `max_subdomains`/`max_databases`/not enough disk, 400 when the source is itself staging / on a subdomain / PHP incompatible |

Core update = `POST /installs/:id/upgrade`.

## Endpoints — admin area (prefix `/api/admin/apps`)

| Method & path | Who | Body / query | Response |
| --- | --- | --- | --- |
| `GET /catalog` | super admin | | `{ items: CatalogEntry+admin fields[], latest_checked_at }`; `override: { enabled, mirror_url, mirror_sha256, version, notes, updated_at } \| null` |
| `PUT /catalog/:key` | super admin | `{ enabled?, mirror_url? (https, nullable), mirror_sha256? (64 hex, nullable), version? (`1.2[.3[.4]]`, nullable), notes? }` | CatalogEntry + `override`; 400 invalid mirror (http, credentials, localhost/private host, missing checksum, app without archive download), 404 unknown app; a `version` pin on `woocommerce` -> 400 (pin WordPress instead). Setting `mirror_url: null` also clears the checksum |
| `POST /catalog/refresh` | super admin | | `{ checked_at, simulated, versions: { key: version } }` — looks up the latest stable versions (linux) |
| `GET /installs` | `apps.manage` (scoped) | `?search=&app=&status=&accountId=&sort=id\|app\|domain\|account\|created\|status\|version&order=&page=&perPage=` | like the hosting list, each item + `account_username`, `owner_name` |
| `GET /summary` | `apps.manage` (scoped) | | `{ total, by_app: {}, by_status: {}, outdated, failed, wordpress }` |

Staff manage a customer's install through the hosting routes with the customer's `accountId`.

## Audit actions

`apps.install`, `apps.upgrade`, `apps.delete`, `apps.catalog.update`, `apps.catalog.refresh`, `apps.wp.{plugin,theme}.{activate,deactivate,update,delete,install,auto_update_on,auto_update_off}`, `apps.wp.maintenance`, `apps.wp.debug`, `apps.wp.auto_update`, `apps.wp.login_link`, `apps.wp.reset_password`, `apps.wp.search_replace`, `apps.wp.staging`; system: `apps.install.done|failed`, `apps.delete.done`, `apps.staging.done`, `apps.staging.cleanup_failed`, `apps.wp.task.*`. Details never contain passwords or tokens. Owner notifications (`notify`) are sent when an install/upgrade/staging finishes or fails.

## Linux requirements

**apt packages** (Ubuntu 26.04; PHP 8.5 is the distro version, see `docs/LINUX_STACK.md`): `curl ca-certificates unzip tar bzip2 composer php8.5-cli php8.5-mysql php8.5-pgsql php8.5-curl php8.5-gd php8.5-intl php8.5-mbstring php8.5-xml php8.5-zip php8.5-opcache`, plus the same extensions for every extra PHP version the panel offers (`php8.x-cli`, the installer runs `php<version>` of the domain). MariaDB / PostgreSQL come from the `databases` module (the installer calls its `createDatabaseWithUser` / `dropDatabase` / `dumpDatabase` / `restoreDatabase`).

**One-time installer steps**
1. WP-CLI: `curl -fsSL -o /usr/local/bin/wp https://raw.githubusercontent.com/wp-cli/builds/gh-pages/phar/wp-cli.phar && chmod 0755 /usr/local/bin/wp` (verify with `wp --info`; checksum file `wp-cli.phar.sha512` is published next to the phar).
2. `install -d -m 0755 /var/cache/krevia/apps` (archive download cache; files are `<app>-<version>-<urlhash>.<ext>`, safe to purge anytime), `install -d -m 0711 /var/lib/krevia-apps /var/lib/krevia-apps/xfer` and `install -d -m 0700 /var/lib/krevia-apps/backups /var/lib/krevia-apps/tmp` (the panel also creates them on demand with these modes; all root-owned).
3. Outbound HTTPS (443) must be open for the panel host and for account users: `downloads.wordpress.org`, `api.wordpress.org`, `wordpress.org` (plugins/themes via wp-cli), `github.com` + `objects.githubusercontent.com` (Joomla, PrestaShop, OpenCart), `download.phpbb.com`, `version.phpbb.com`, `releases.wikimedia.org`, `builds.matomo.org`, `api.matomo.org`, `getgrav.org`, `download.moodle.org`, `packagist.org` + `repo.packagist.org` (Composer), `ftp.drupal.org`/`git.drupalcode.org`. No inbound port is opened by this module. The one-click login uses the site's own HTTP(S) port.
4. Nothing else: no systemd unit, no nginx include and no cron entry is added. (Drupal, Laravel and Moodle installs change the *domain document root* to `<root>/web` (Drupal) or `<root>/public` (Laravel, Moodle) through core `updateDomain`, which re-renders the vhost and PHP-FPM pool; it is restored on delete/rollback.)

**Files and directories written** (inside a home: always by the account user — `mkdir -p -m`, `cp`, `chmod`, `mv -T`, `rm -rf` run with the account uid/gid; generated files such as the login mu-plugin, phpBB install YAML, Matomo `config.ini.php` and Laravel `.env` are first written by root to `/var/lib/krevia-apps/xfer/<32 random chars>` (0600, chowned to the user) and then copied by the user; configs mode 0640, other files 0644, dirs 0755)
- `<docroot>[/<path>]/` — application files (document root of the domain from `docrootOf`, e.g. `/home/<user>/public_html`); app config: `wp-config.php`, `configuration.php`, `config.php`, `LocalSettings.php`, `.env`, `app/config/parameters.php`, `config/config.ini.php`, `web/sites/default/settings.php`. A pre-existing `index.html/htm` is renamed `*.kp-bak-<ts>` (restored on rollback).
- `<home>/.krevia/app-backups/<installId>/<YYYYMMDDHHMMSS>/files.tar.gz` (dir 0700) — upgrade backup of the files; `<home>/.kp-tmp/<rand>` (archive extraction / composer scratch, removed afterwards); `<home>/moodledata-<installId>` (Moodle dataroot); `<home>/.composer`, `<home>/.wp-cli/cache` (HOME/caches of the tools).
- `<install>/wp-content/mu-plugins/kp-login-<12hex>.php` (0600) — temporary login plugin.
- `/var/cache/krevia/apps/*` — root-owned download cache.
- `/var/lib/krevia-apps/backups/<installId>/<stamp>/{db.sql,backup.json}` (0600, root) — database dump + metadata of upgrade backups; `/var/lib/krevia-apps/tmp/clone-<id>-<rand>.sql` — temporary dump of a staging clone (deleted right after the restore); `/var/lib/krevia-apps/xfer/*` — transient hand-over files.

**Commands run** (all through `sys.exec` with `execFile`, no shell; as the account uid/gid except the curl/checksum cache steps run as root)
- Download: `curl --fail --silent --show-error --location --proto =https --proto-redir =https --retry 3 --connect-timeout 20 --max-time 1800 --output <cache>.part <url>`; checksum: the published file is fetched with curl (phpBB `.sha256`) or the admin-supplied `mirror_sha256` is used; SHA-256 (also sha1/md5/sha512 by length) is computed in Node and a mismatch aborts and deletes the download. Only `https://` URLs are accepted. Extract: `tar -xf <archive> -C <tmp> --no-same-owner` or `unzip -q -o <zip> -d <tmp>` (PrestaShop: nested `prestashop.zip`), then `cp -a -- <root>/. <dir>`.
- WordPress: `wp --path=<dir> core download --locale=<lang> --force`, `config create --dbname --dbuser --dbhost=localhost --dbprefix=wp<rand>_ --dbcharset=utf8mb4 --locale --force --prompt=dbpass` (DB password on stdin), `core install --url --title --admin_user --admin_email --skip-email --prompt=admin_password` (admin password on stdin), `config set WP_AUTO_UPDATE_CORE minor`, `option update timezone_string Asia/Jakarta`, `rewrite structure /%postname%/`, `plugin delete hello`; WooCommerce adds `plugin install woocommerce --activate` and `option update woocommerce_currency IDR` (+ country `ID:JK`, 0 decimals, `.` / `,` separators). `WP_CLI_PHP=/usr/bin/php<domain php>`, `WP_CLI_PHP_ARGS=-d memory_limit=512M`, `WP_CLI_DISABLE_AUTO_CHECK_UPDATE=1`, `HOME=<home>`. WordPress secrets (DB password, admin password, reset password) are sent on **stdin** through wp-cli `--prompt=<arg>`, so they never appear in `ps`; other apps' CLI installers (Joomla, MediaWiki, OpenCart, PrestaShop, Moodle, Grav, Drupal) take them as arguments flagged `sensitive` (redacted in `system_commands` / job logs, but briefly visible in `ps` to other local users unless `/proc` is mounted with `hidepid=2`, which the server module / installer should set). The staging clone sets `DB_PASSWORD` with `wp config set` (argument, `sensitive`).
- Others via `php<ver> -d memory_limit=512M`: `installation/joomla.php install …`, `install/phpbbcli.php install <yaml>`, `maintenance/run.php install …` (MediaWiki), `console … core:update`, Matomo/PrestaShop/OpenCart CLI installers (`install/index_cli.php`, `install/cli_install.php`), Moodle `admin/cli/install.php`, Grav `bin/plugin login new-user`; Drupal `composer create-project drupal/recommended-project:^11` + `composer require drush/drush` + `vendor/bin/drush site:install standard`; Laravel `composer create-project laravel/laravel` + `artisan key:generate`, `artisan migrate --force`. Upgrades: `wp core update --version=<v> --force` + `core update-db`; Joomla `cli/joomla.php core:update`; MediaWiki `maintenance/run.php update --quick`; phpBB `bin/phpbbcli.php db:migrate`; Matomo `console core:update --yes`; Moodle `admin/cli/upgrade.php --non-interactive`; Drupal `composer update drupal/core-* --with-all-dependencies` + `drush updatedb -y`; Laravel `composer update` + `artisan migrate --force`.
- Permissions: `chmod -R u=rwX,go=rX <dir>`, then `chmod 0640` on the config files. Backups: `tar -czf … -C <dir> .` / `tar -xzf … --no-same-owner` (as the user) + `dumpDatabase` to the panel-owned dir. Staging: `cp -a -- <src>/. <dst>` + `dumpDatabase` / `restoreDatabase` through `/var/lib/krevia-apps/tmp` + `wp config set DB_NAME|DB_USER|DB_PASSWORD|WP_ENVIRONMENT_TYPE` + `wp search-replace <old> <new> --all-tables --skip-columns=guid --report-changed-only --format=count`.
- Manager: `wp core version|check-update`, `plugin|theme list --fields=… --format=json`, `plugin|theme activate|deactivate|update|delete|install|auto-update enable|disable`, `user list --role=administrator`, `user update <id> --skip-email --prompt=user_pass` (password on stdin), `maintenance-mode activate|deactivate`, `config get|set`, `option get|update`, `db size --size_format=mb`.
- Version lookups (timer `refresh-versions`, linux only; failures are silent and the catalog reference version is used): `https://api.wordpress.org/core/version-check/1.7/`, `https://api.github.com/repos/<repo>/releases/latest`, `https://version.phpbb.com/phpbb/versions.json`, `https://api.matomo.org/1.0/getLatestVersion/`.

**Safety rules the installer relies on**: every path is resolved under the account home and symlinks leaving it are refused (`assertInsideHome`, deepest existing ancestor resolved with `realpath`); install folders are validated (no `..`, no `.well-known`/`cgi-bin`); files inside homes are created, moved and removed by the account user only, root only writes into its own `/var/cache/krevia/apps` and `/var/lib/krevia-apps`; failures roll back DB users/databases, new files (a snapshot of the folder is taken) and the docroot change.

## Sim-mode behaviour

- `KP_MODE=sim`: no network access at all. Commands are recorded in `system_commands` (`wp`, `chmod`, `cp`, `tar`, `php8.x`, `composer`...) with secrets redacted; instead of downloading, a realistic **file skeleton** of the app is written into the sandbox (`wp-config.php` with random salts and the real DB credentials, `index.php`, `wp-content/{plugins,themes,uploads,mu-plugins}`, `wp-includes/version.php`, Joomla `configuration.php`, Drupal `web/sites/default/settings.php`, Laravel `.env`, ...). Databases are real rows through the `databases` service (simulated server).
- WordPress state (version, siteurl, plugins/themes with updates, users, maintenance/debug flags, auto-update flags, DB size) is kept as a small state machine in `app_installs.meta.wp`, so the whole manager (including plugin install/update, search-replace counts, staging clone, upgrades) works; `.maintenance` and `wp-config.php` constants are really written to the sandbox, the login mu-plugin is a real PHP file.
- `POST /admin/apps/catalog/refresh` returns the catalog reference versions with `simulated: true`; the timer does nothing in sim mode.
- `seed()` (sim mode only) creates for `kreviademo`: WordPress 6.8.3 (root, auto-update on, update available, Yoast SEO / Contact Form 7 / LiteSpeed Cache with pending plugin updates), WooCommerce (WordPress at the current reference version) in `/toko`, phpBB 3.3.14 in `/forum` (update available) and one failed OpenCart install; for the second demo account a WordPress site "Batik Sekar Jagad". Each seeded install gets a real database through `createDatabaseWithUser` and skeleton files, so delete / staging / upgrade work on seeded data. In linux mode `seed()` does nothing.

## Security hardening

- A download mirror (`PUT /admin/apps/catalog/:key`) must carry `mirror_sha256`; an install/upgrade with a mirror without checksum is refused. The mirror host is resolved at download time, refused when any address is private/loopback/link-local, curl is pinned to the validated address with `--resolve`, and redirects are not followed for mirrors.
- The shared archive cache is keyed by URL + pinned checksum. Downloads that could not be verified (no checksum available) are used for that installation only (`*.unverified-*`, pruned after one hour) and never reused by other accounts.
- Secrets: WP-CLI passwords go through stdin (`--prompt`); installers without a stdin option are run as the account user with `sensitive: true` (argv redacted in `system_commands`).
- Staging subdomains created from an installation run the domain policy (`403 domain_blocked`, `409 domain_foreign_parent`).
