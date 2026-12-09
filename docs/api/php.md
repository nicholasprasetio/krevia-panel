# Module `php` — MultiPHP manager, INI editor, PHP versions & PHP-FPM pools

Server module `server/src/modules/php/`. All paths are prefixed with `/api`. Auth: session cookie `kp_sid` (or bearer token). Messages are bilingual (`error.message` follows the user locale).

## Conventions

- **Errors**: `{ "error": { "code": "validation|bad_request|unauthorized|forbidden|not_found|conflict|account_suspended|server_error", "message": "<localized>", "fields"?: { "<key>": "<localized>" } } }`. Statuses: 400 validation, 401, 403, 404, 409 conflict, 423 suspended account, 500.
- **Access**
  - `/accounts/:accountId/php/...`: package feature `php`. Customer on a foreign account = **404**; reseller only for accounts they manage (else 404). Suspended account: reads OK, every write **423** (customers).
  - `/admin/php/...`: any staff (admin/reseller/super) may **read** (`GET versions…`); **mutations need super admin** (reseller gets 403). `GET /admin/php/accounts` and the staff-only pool write on account routes need permission `php.fpm` (default on for resellers). Customers = **403**.
- **Lists**: `?page=1&perPage=25&search=&sort=&order=asc|desc` -> `{ items, total, page, perPage, pages }`.
- **Version strings** are `"8.4"` (`^\d\.\d{1,2}$`). Unknown shape = 400 (body, `?version=` query and `:version` path alike; `?domain_id=` must be a positive integer, `?key=` must match `^[A-Za-z0-9_.]{1,80}$`).
- **API tokens**: read-only tokens get 403 on every non-GET route (core).
- **Endpoints**: 27 (15 account routes, 12 admin routes). Not installed = 400 (account routes) / 409 (admin mutations).
- **Audit actions**: `php.domain_version`, `php.default_version`, `php.ini_update`, `php.ini_reset`, `php.fpm_update`, `php.fpm_reset`, `php.version_install`, `php.version_remove`, `php.extensions`, `php.global_ini`, `php.global_fpm`, `php.default`, `php.refresh`; background jobs add `php.version_installed`, `php.version_install_failed`, `php.version_removed`, `php.extensions_changed`.
- **Background jobs** (`202 { job }`, poll `GET /api/jobs/:id`, core jobs API): `php.install`, `php.remove`, `php.extensions`, `php.rebuild-pools`. The owner (super admin) gets a notification on finish/failure. At most one apt operation runs at a time (internal lock).
- **Apply = write config -> `php-fpm<ver> -t` -> reload `php<ver>-fpm`**; when the test fails the previous file is restored and (for INI/pool edits) the DB change is reverted -> `500` with the `php-fpm -t` output tail.

### Features / permissions / limits

| Item | Key | Notes |
|---|---|---|
| Package feature | `php` | all `/accounts/:id/php` routes |
| Admin permission | `php.fpm` | `GET /admin/php/accounts`; PUT/DELETE `/accounts/:id/php/fpm` (default on for resellers; super admin always) |
| Package limit `php_versions` | list of versions | empty = all installed versions; others are `allowed:false` and rejected (400) |
| Package limit `memory_mb` | clamps `memory_limit` | INI editor rejects larger values (max shown in `max_text`); pool render clamps too. Re-rendered on `account.package_changed` |
| Package limit `max_processes` | warning only | `GET fpm` returns `warnings[]` when `pm.max_children` is larger |
| Core settings | `server.php_versions`, `server.default_php` | kept in sync with installed versions by this module (install/remove/refresh/default) |

## Customer routes — `/accounts/:accountId/php`

### Overview and versions

`GET /php` ->
```json
{ "account": {"id":1,"username":"kreviademo","php_version":"8.4"}, "server_default":"8.4",
  "versions":[ ...see GET /versions items... ], "domains_total":3, "domains_overridden":1, "ini_overridden":6,
  "pool":{"pm":"ondemand","max_children":10,"start_servers":2,"min_spare_servers":1,"max_spare_servers":3,"process_idle_timeout":30,"max_requests":500,"request_terminate_timeout":0},
  "pool_customised":false, "limits":{"memory_mb":2048,"max_processes":100,"php_versions":[]}, "can_edit_pool":false }
```
`can_edit_pool` = the caller has permission `php.fpm` (super admin always, resellers with the privilege, customers never).

`GET /php/versions` -> `{ items:[{ version, label:"PHP 8.4", source:"distro|ppa", eol_date, eol:false, eol_soon:false, full_version:"8.4.16", allowed:true, is_account_default, is_server_default, domains:<count using it explicitly> }], account_default, server_default }`. Only installed versions are listed; `allowed:false` = excluded by the package (show disabled).

### Per-domain version (MultiPHP Manager)

| Method & path | Body / query | Response |
|---|---|---|
| `GET /domains` | `?search=&version=&sort=&order=&page=&perPage=` (alias domains excluded) | page of `{ id, name, type, document_root, php_version: "8.3"|null, effective_version, inherited:bool, eol:bool }` + `account_default` |
| `PUT /domains/:domainId` | `{ "version": "8.3" }` or `{ "version": null }` (= inherit account default) | `{ ...domain item, "changed": bool }` |
| `PUT /domains` (bulk) | `{ "version": "8.3"|null, "domain_ids": [1,2] }` or `{ "version": ..., "all": true }` | `{ items:[domain items], changed:n, unchanged:n }` — all-or-nothing: on a failure already changed domains are reverted |
| `PUT /default-version` | `{ "version": "8.3" }` | `{ php_version, changed, versions }` — account default (domains without override follow it) |

Errors: version not installed / not in package -> 400; domain of another account -> 404; unknown domain id in bulk -> 404. Same version again = `changed:false` (idempotent). Effect: nginx vhost `fastcgi_pass` switches to the version's socket and the pool is created in `/etc/php/<ver>/fpm/pool.d/kp-<user>.conf`.

### INI editor (MultiPHP INI Editor)

`GET /ini?version=8.4` ->
```json
{ "version":"8.4", "overridden":2, "raw":"; ...\nmemory_limit = 512M\n", "warnings":[{"id":"...","en":"..."}], "ceiling":{"memory_mb":2048},
  "items":[{ "key":"memory_limit","group":"basic|advanced","kind":"size|int|bool|enum|timezone","label":{"id":"","en":""},"description":{"id":"","en":""},
    "unit":null,"options":null,"lock":"admin|user","staff_only":false,"php_default":"128M","server_default":"256M","default_value":"256M",
    "value":"512M","effective":"512M","source":"default|server|account","modified":true,"min":16777216,"max":2147483648,"min_text":"16M","max_text":"2G" }] }
```
`value` = customer override (null if none). `options` for enums = `[{value,label}]`. `staff_only` directives are never listed for customers.

| Method & path | Body | Notes |
|---|---|---|
| `PUT /ini` | `{ "values": { "memory_limit": "512M", "display_errors": true, "max_execution_time": 120, "date.timezone": null } }` | `null` or `""` resets that key to the server default. Normalised (`384m`->`384M`, bool -> `on/off`). Returns the new `GET /ini` view. 400 `fields` per invalid key |
| `PUT /ini/raw` | `{ "content": "memory_limit = 256M\nmax_input_vars = 2500" }` | Editor mode: replaces the whole override set (`;` comments allowed, `directive = value` lines). 400 `fields.content` + `fields.line_<n>` + `lines:[{line,message}]`; nothing is saved on error |
| `DELETE /ini` | `?key=memory_limit` (optional) | reset one key or all overrides |

Rules: only allow-listed directives (groups below) — anything else (disable_functions, open_basedir, auto_prepend_file…) -> 400 `Direktif … tidak diizinkan`. Ranges are enforced (`min`/`max`; `memory_limit` capped by package memory). Cross-checks after merge: `upload_max_filesize <= post_max_size` (400), `memory_limit < post_max_size` produces a `warnings` entry. Saving writes `php_admin_value[...]`/`php_value[...]`/`php_flag[...]` into the account pool (via pool contributor `php`), tests and reloads FPM.

**Allow-list** (key — kind — account range; `lock` admin => `php_admin_*` (not overridable by scripts), user => `php_value`):
basic: `memory_limit` size 16M–2G (≤ package memory), `upload_max_filesize` size 1M–2G, `post_max_size` size 1M–2G, `max_execution_time` int 1–600, `max_input_time` int -1–600, `max_input_vars` int 100–100000, `display_errors` bool (user), `error_reporting` enum E_ALL / E_ALL&~E_DEPRECATED&~E_STRICT / E_ALL&~E_NOTICE&~E_DEPRECATED / E_ERROR|E_WARNING|E_PARSE (user), `date.timezone` timezone (user; IANA, e.g. Asia/Jakarta, Asia/Makassar, Asia/Jayapura), `file_uploads` bool, `allow_url_fopen` bool.
advanced: `short_open_tag`, `max_file_uploads` 1–1000, `default_socket_timeout` 1–600 (user), `zlib.output_compression` (user), `output_buffering` enum off/4096/8192/16384/32768, `default_charset` enum (user), `session.gc_maxlifetime` 60–2592000 (user), `session.cookie_lifetime` (user), `session.use_strict_mode` (user), `session.cookie_samesite` enum (user), `realpath_cache_size` 16K–16M, `realpath_cache_ttl` 0–86400, `opcache.enable`, `opcache.memory_consumption` 32–1024, `opcache.max_accelerated_files` 200–1000000, `opcache.revalidate_freq` 0–3600, `opcache.validate_timestamps`, `pcre.backtrack_limit` (user), `pcre.jit` (user).
Staff-only (server defaults only, never in account pools): `expose_php`, `max_input_nesting_level`. The authoritative list with bounds always comes from `GET /ini` (render the form from `items`, do not hard-code).

### Extensions and phpinfo-lite

- `GET /extensions?version=8.4` -> `{ version, full_version, sapi:"fpm-fcgi", count, items:[{ name:"curl", zend:false }], installable:[{ key:"redis", package:"php8.4-redis", label, group, description, modules:["redis"], default:bool, installed:bool }] }`. `items` = loaded modules (`php<ver> -m`), read-only for customers (admins install via `/admin/php`).
- `GET /info?version=8.4&domain_id=` -> `{ version, full_version, label, eol_date, eol, eol_soon, source, domain:{id,name}|null, sapi:"fpm-fcgi", server_api:"FPM/FastCGI", user, socket:"/run/php/kp-<user>-<ver>.sock", php_ini, scan_dir, open_basedir, disable_functions, extensions:[{name,zend}], ini:[{key,value,source}], pool:{...}, pool_customised, pool_defaults:{...} }`. With `domain_id` the version defaults to that domain's effective version.

### PHP-FPM pool (customers read, staff write)

- `GET /fpm?version=` -> `{ version, effective:{pm,max_children,start_servers,min_spare_servers,max_spare_servers,process_idle_timeout,max_requests,request_terminate_timeout}, server_defaults:{}, overrides:{}, fields:[{key,label,description,min,max,unit,options}], warnings:[Msg], errors:{}, can_edit:bool }`.
- `PUT /fpm` (needs `php.fpm`; customers 403) `{ "values": { "pm":"dynamic","max_children":20,"start_servers":4,"min_spare_servers":2,"max_spare_servers":8,"max_requests":1000,"max_children":null } }` — `null` resets a key. Ranges: `max_children` 1–500 (resellers max 50), `process_idle_timeout` 1–3600, `max_requests` 0–100000, `request_terminate_timeout` 0–3600; `pm` = `static|dynamic|ondemand`; dynamic requires `min_spare <= start_servers <= max_spare <= max_children`. Returns the view like `GET`.
- `DELETE /fpm` (staff) resets all account overrides.

## Admin routes — `/admin/php`

| Method & path | Auth | Body | Response |
|---|---|---|---|
| `GET /versions` | staff | — | `{ items:[Version], default_php, server_versions:[...], ppa:"ppa:ondrej/php", can_manage:bool }` |
| `GET /versions/:version` | staff | — | `Version` + `extensions:[{key,package,label,group,description,modules,default,installed}]`, `modules:[{name,zend}]`, `ini:{items,warnings,path}`, `fpm:{defaults,effective,fields}` |
| `POST /versions` | super | `{ "version":"8.3", "extensions":["redis","imagick"], "confirm_eol":false }` | **202** `{ job, version }` |
| `DELETE /versions/:version` | super | `{ "migrate_to": "8.4" }` (optional) | **202** `{ job, version }` |
| `POST /versions/:version/extensions` | super | `{ "install":["gmp"], "remove":["imagick"] }` | **202** `{ job, version, install, remove }`; nothing to do -> 200 `{ job:null, message }` |
| `GET /versions/:version/ini` | staff | — | `{ version, items, warnings, path }` (server scope list incl. staff-only directives; max values are `serverMax`) |
| `PUT /versions/:version/ini` | super | `{ "values": { "memory_limit":"256M","date.timezone":"Asia/Jakarta","expose_php":false,"x":null } }` | `{ version, items, warnings, path }`; writes + tests + reloads synchronously |
| `GET /versions/:version/fpm` | staff | — | `{ version, defaults, effective, fields }` |
| `PUT /versions/:version/fpm` | super | `{ "values": { "pm":"dynamic","max_children":12,"max_requests":null } }` | `{ version, defaults, effective, fields, job }`; **202** with `job` (`php.rebuild-pools`) when accounts use the version, else 200 `job:null` |
| `PUT /default` | super | `{ "version":"8.4" }` | `{ default_php, changed, eol }` (must be installed, else 409) |
| `POST /refresh` | super | — | `{ adopted:[versions found installed outside the panel], refreshed:[...], php_versions, default_php, items }` |
| `GET /accounts` | `php.fpm` (scoped) | `?search=&version=&sort=username|version|domain&order=&page=&perPage=` | page of `{ id, username, primary_domain, status, package:{id,name}|null, php_version, domains_overridden, ini_overrides:n, fpm_overrides:{}, fpm_customised, eol, eol_soon }` |

`Version` item: `{ version, label, source:"distro|ppa", eol_date, eol, eol_soon, status:"available|installing|installed|removing|failed", installed, full_version, is_default, in_use:{accounts,domains}, packages:["curl",...], extension_count, has_global_ini, has_fpm_defaults, job_id, last_error, installed_at, requires_ppa }`.

Catalog: 7.4, 8.0, 8.1, 8.2, 8.3, 8.4 (ondrej PPA) and 8.5 (Ubuntu 26.04 distro). EOL dates are built in; `eol_soon` = within 6 months.

### Rules

- **Install**: unknown version (not in catalog) 400; already installed 409; running job 409; EOL version needs `confirm_eol:true` else 409; unknown extension key 400. Base packages `php<v>-fpm,-cli,-common` + default extensions (mysql, sqlite3, curl, mbstring, xml, zip, intl, bcmath, soap, readline, opcache, gd, imagick, redis) + chosen extras (optional packages missing from apt are logged and skipped). On success the version is added to `server.php_versions`; a failed install sets `status:"failed"` + `last_error` and can be retried.
- **Remove**: refused (409) when it is the default for new accounts (change the default first), when it is the only installed version, when not installed, or when accounts/domains still use it and `migrate_to` is missing (body includes `in_use`). `migrate_to` must differ and be installed and not itself being removed (400). The job moves accounts + domain overrides to the target, rebuilds their pools, then stops/disables the service, purges `php<v>-*`, removes `99-krevia.ini` and updates `server.php_versions`/`default_php`. On failure the version returns to `installed` with `last_error`.
- **Extensions**: only keys from the catalog for that version (400); install+remove of the same key 400; version must be installed (409). Catalog groups: database (mysql, pgsql, sqlite3), core (curl, mbstring, xml, zip, intl, bcmath, gmp, soap, readline, ldap, imap, tidy, yaml, ssh2, snmp), cache (opcache, redis, memcached, apcu, igbinary, msgpack), media (gd, imagick), other (mongodb, xdebug).
- **Interrupted jobs**: a version left in `installing`/`removing` whose job no longer runs (panel restarted mid-job, core marks such jobs failed) is repaired automatically on the next admin read/mutation and by the timer: `installing` -> `failed` (or `installed` if the job finished), `removing` -> `installed` (or `available` if the job finished), with `last_error` = "Proses sebelumnya terhenti (panel dimulai ulang). Silakan ulangi. / The previous run was interrupted (panel restart). Please retry." so the action can simply be retried.
- A version with `status:"removing"` is still listed but cannot be selected: account default / domain version -> 400, admin `PUT /default` -> 409, `migrate_to` -> 400.
- Global INI/FPM defaults apply to all accounts on that version; precedence: PHP default < version default < account override.

## Linux requirements

**Target**: Ubuntu 26.04 LTS, panel runs as root, `KP_MODE=linux`. Distro ships PHP **8.5** only (`php8.5-fpm`, `php8.5-cli`, … from `universe`/`main`). Older versions come from the **Ondřej Surý PPA** `ppa:ondrej/php` (module adds it on first PPA install via `add-apt-repository -y ppa:ondrej/php`; the installer may pre-add it).

| Item | Detail |
|---|---|
| APT packages (installer, once) | `software-properties-common ca-certificates apt-transport-https php8.5-fpm php8.5-cli php8.5-common php8.5-mysql php8.5-sqlite3 php8.5-curl php8.5-mbstring php8.5-xml php8.5-zip php8.5-intl php8.5-bcmath php8.5-soap php8.5-readline php8.5-gd php8.5-imagick php8.5-redis` (8.5 opcache is built in). Other versions: panel installs `php<v>-<ext>` on demand |
| Services | `php<ver>-fpm.service` per installed version (enabled + started by the module; `reload` after each config change, `stop/disable` on removal) |
| Config files written | `/etc/php/<ver>/fpm/conf.d/99-krevia.ini` (global defaults per version, mode 0644, header `; Managed by Krevia Panel`); `/etc/php/<ver>/fpm/pool.d/kp-<user>.conf` (rendered by core `renderPool` + contributor `php`: lines `php_admin_value[..]`, `php_admin_flag[..]`, `php_value[..]`, `php_flag[..]`, and `pm.*` overrides; written by core/this module via `applyPools`, files for versions an account no longer uses are removed by core) |
| Socket | `/run/php/kp-<user>-<ver>.sock` (referenced by the nginx vhost; rendered by core `renderPool`: `listen.owner = www-data`, `listen.group = www-data`, `listen.mode = 0660`; workers run as the account user) |
| Commands run (all through `sys.exec`, allow-listed) | `apt-get update`, `apt-get install -y -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold --no-install-recommends <pkgs>`, `apt-get remove|purge -y <pkgs>`, `apt-get autoremove -y` (env `DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a LC_ALL=C.UTF-8`, 25 min timeout), `apt-cache show --no-all-versions <pkg>`, `add-apt-repository -y ppa:ondrej/php`, `dpkg-query -W -f '${binary:Package}\t${db:Status-Abbrev}\n' 'php<v>-*'`, `php<v> -r 'echo PHP_VERSION;'`, `php<v> -m`, `php-fpm<v> -t`, `systemctl enable|start|stop|disable|reload php<v>-fpm` |
| Validation | `php-fpm<v> -t` **before** every reload (global ini and every account pool change); failure restores the previous file and aborts with the output tail |
| Timers | `php/refresh-versions` every 6 h and on start: adopts versions already installed outside the panel (`dpkg-query php<v>-fpm`), re-reads `php -m`/full version/packages, syncs `server.php_versions` / `default_php`. On Linux it first demotes versions registered as installed whose `php<v>-fpm` package is absent (a fresh install registers 8.1-8.5 from the settings list although the installer puts only 8.5 on the box), and the same check runs once at panel start (`init`), so `default_php` never points at a version without an FPM pool |
| Firewall | none (FPM listens on unix sockets only; apt needs outbound 80/443 to `archive.ubuntu.com` and `ppa.launchpadcontent.net`) |
| Extra | `/etc/php/<v>/fpm/php-fpm.conf` must keep `include=/etc/php/<v>/fpm/pool.d/*.conf` (distro default); remove the stock `www.conf` pool if not needed (installer step); `opcache` ships inside `php<v>-opcache` for <= 8.4 |
| Security | the panel never exposes `php_admin_value` for `disable_functions`, `open_basedir`, `auto_*_file`, `extension`, `sendmail_path`, `error_log`; those come from core `renderPool` |

One-time installer steps: (1) `apt-get install` the table above; (2) optionally `add-apt-repository -y ppa:ondrej/php && apt-get update` to pre-enable older versions; (3) `mkdir -p /run/php` is handled by the distro unit (`RuntimeDirectory=php`); (4) set `server.php_versions=["8.5"]`, `default_php="8.5"` (module `refresh` corrects them if different).

## Sim mode behaviour (`KP_MODE=sim`)

- Registry rows for `server.php_versions` (default 8.1–8.5) are created as `installed` with realistic `full_version`, package list and `php -m` module list (`simModules`). Install/remove/extension jobs really run through the job worker, record `apt-get`, `apt-cache`, `add-apt-repository`, `php-fpm<v> -t` and `systemctl` rows in `system_commands` (`simulated=1`) and update packages/modules/`php_versions`/`default_php` exactly as on Linux.
- Pool files, `99-krevia.ini` and vhost files are written into the sandbox through `sys.writeFile` (same paths as Linux, readable with `sys.readFile`), and `php-fpm -t` always succeeds.
- `POST /refresh` and the timer do nothing external (no adoption).

## Demo seed

For `kreviademo` (+ the next two demo accounts): realistic INI overrides (e.g. 512M memory, 128M uploads, `Asia/Jakarta`/`Asia/Makassar`), a custom FPM pool (`dynamic`, 20 workers) for the first, one add-on/subdomain on PHP 8.3, global defaults per installed version (`date.timezone=Asia/Jakarta`, `expose_php=off`, 64M uploads) and FPM defaults for 8.4.

**New accounts.** `core/settings.ts usablePhpDefault()` picks the PHP version of a new account (admin wizard, `createAccount`, restore/import): the configured `default_php` when it is installed and allowed by the package, otherwise the newest installed (allowed) version.
