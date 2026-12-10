# Module `server` - Server administration (WHM-like)

Code: `server/src/modules/server/` (`index.ts` routes + seed, `services.ts`, `host.ts`, `ips.ts`, `updates.ts`, `nginx.ts`, `logs.ts`,
`catalog.ts`, `sim.ts`, `common.ts`, `schema.sql`). Tests: `server/test/server.test.ts`.

All paths are under `/api`. Errors use the shared shape `{ error: { code, message, fields? } }`; `message` is localised (Indonesian default).
Extra detail keys (e.g. `confirm_required`, `protected`, `job_id`, `output`) are merged into `error`.

## 1. Overview

| Item | Value |
|---|---|
| Who | **Super admin** for everything, except the dedicated-IP tools (`server.ips`, section 2.6) and the customer read endpoint `GET /accounts/:accountId/ip`. Resellers/customers get 403 on the rest. |
| Reseller privilege | `server.ips` (group `server`, default **off**): see free dedicated IPs, assign/release them for **own** accounts. Shown in the reseller ACL editor via `GET /meta/features`. |
| Feature keys | none (admin area only) |
| Settings keys (DB `settings`) | `server` (core: hostname, ip_address, ns1/ns2, timezone, php_versions), `server_time` `{ntp_enabled, ntp_servers}`, `server_resolvers` `{nameservers, search}`, `server_nginx` (section 2.8), `server_logrotate` `{frequency, rotate, compress, maxsize_mb}`, `server_reboot`, `server_updates`, `server_sim` (sim only) |
| Tables | `server_services` (sim service state), `server_ip_config` (interface binding of pool IPs), core `ip_addresses` |
| Job types | `server.apt_update`, `server.apt_upgrade`, `server.apt_packages` (poll `GET /api/jobs/:id`; `log` streams apt output) |
| API tokens | Read-only tokens get 403 on every non-GET route (core). Tokens restricted to one hosting account (`api_tokens.account_id`) get **403** on every `/admin/server/*` super-admin route. |
| Timers | `service-watch` (60 s, linux: notifies staff once per outage when an enabled service is down), `scheduled-reboot` (15 s; sim: performs a due scheduled reboot; linux: only clears a schedule that is more than 5 minutes overdue) |
| Audit actions | `server.service_<action>`, `server.service_<action>_failed`, `server.hostname`, `server.nameservers`, `server.time`, `server.time_sync`, `server.resolvers`, `server.ip_create/update/delete/assign/release`, `server.updates_check/upgrade/auto`, `server.package_install/remove`, `server.nginx_update/test/reset`, `server.log_download`, `server.logrotate`, `server.reboot`, `server.reboot_cancel` |

Conventions: lists are `{ items, total, page, perPage, pages }` (query `page`, `perPage`, `search`, `sort`, `order=asc|desc`, `status`).
`label`/`description` fields are `{ id, en }` messages. Times are `YYYY-MM-DD HH:MM:SS` UTC. Long work returns **202** `{ job }`
(`job` = the standard serialized job: `id, type, title, status, progress, message, log, result, error, ...`).
Staff (super admin / reseller) may write to suspended accounts; the 423 rule of `loadAccount` applies to customers only, and this module has no customer write endpoints.

## 2. Endpoints

### 2.1 Server info

| Method / path | Who | Response |
|---|---|---|
| `GET /admin/server/info` | super admin | see below |

```jsonc
{ "hostname": "server1.krevia.id", "ip_address": "203.0.113.20",
  "os": { "name": "Ubuntu", "version": "26.04 LTS", "codename": "resolute", "pretty": "Ubuntu 26.04 LTS", "kernel": "7.0.0-14-generic", "arch": "x86_64" },
  "cpu": { "model": "AMD EPYC ...", "cores": 4, "load": { "1m": 0.4, "5m": 0.5, "15m": 0.6 } },
  "memory": { "total_mb": 8192, "used_mb": 3100, "free_mb": 5092, "swap_total_mb": 2048, "swap_used_mb": 10 },
  "disks": [ { "mount": "/", "device": "/dev/vda1", "fs": "ext4", "size_mb": 102400, "used_mb": 41000, "free_mb": 61400, "percent": 40 } ],
  "uptime_seconds": 1490400, "boot_at": "2026-11-21 02:10:00", "time": "2026-12-08 08:00:00", "timezone": "Asia/Jakarta",
  "panel": { "version": "1.0.0", "mode": "sim|linux", "node": "v26.0.0", "demo": true },
  "reboot_required": true, "reboot_packages": ["linux-image-7.0.0-14-generic"], "reboot_scheduled_at": null }
```

### 2.2 Services

Catalogue (order): `nginx`, `php<ver>-fpm` for each version in settings `server.php_versions`, `mariadb`, `postgresql`, `postfix`, `dovecot`,
`named`, `pure-ftpd`, `rspamd`, `redis-server`, `fail2ban`, `clamav-daemon`, `ufw`. Key == systemd unit name. Groups: `web php database mail dns ftp security cache`.

| Method / path | Body | Response |
|---|---|---|
| `GET /admin/server/services` | - | `{ items: Service[], summary: {total, running, stopped, failed, not_installed}, php_versions }` |
| `GET /admin/server/services/:key` | - | `Service` (404 unknown key) |
| `GET /admin/server/services/:key/log?lines=100` | - | `{ key, lines: string[] }` (journalctl; `lines` integer >= 1, values above 2000 are clamped to 2000; `lines<1` or not a number -> 400) |
| `POST /admin/server/services/:key/:action` | `{ confirm?: boolean }` | `{ service: Service }` |

`action` = `start stop restart reload enable disable` (400 otherwise). **Critical** services (`nginx, mariadb, postfix, dovecot, named, ufw`) need `confirm: true` for
`stop`/`disable`, otherwise **400** with `error.confirm_required = true`. `reload` on a service without reload support (`mariadb`, `pure-ftpd`, `redis-server`) -> 400.
Before `start/restart/reload` the service's own config check runs (`nginx -t`, `postfix check`, `doveconf -n`, `named-checkconf`, `php-fpm<ver> -t`); a failing check -> **409**
`{ error.output }` and the service is left untouched. A `start/restart` that does not come up -> 409 with the journal tail. Service not installed -> 409.

```jsonc
// Service
{ "key": "php8.4-fpm", "unit": "php8.4-fpm", "label": {"id":"PHP 8.4 FPM","en":"PHP 8.4 FPM"}, "description": {"id":"...","en":"..."},
  "group": "php", "critical": false, "can_reload": true, "installed": true,
  "state": "active|inactive|failed|activating|not-installed", "sub_state": "running", "active": true, "enabled": true,
  "pid": 1234, "memory_mb": 48, "since": "2026-11-21 02:10:00" }
```

### 2.3 Hostname, nameservers, time, resolvers, interfaces

| Method / path | Body | Response / notes |
|---|---|---|
| `GET /admin/server/hostname` | - | `{ hostname, system_hostname, ip_address }` |
| `PUT /admin/server/hostname` | `{ hostname }` FQDN, lowercased, >= 2 labels, `[a-z0-9-]`, TLD not numeric | `{ hostname, previous, warnings: Msg[] }`. 400 `fields.hostname` when invalid/unchanged. Sets `hostnamectl`, rewrites the Krevia block in `/etc/hosts`, updates settings `server.hostname`, `postconf -e myhostname=` + `postfix reload` (warning if Postfix missing). Warnings remind about A/PTR record and panel SSL. |
| `GET /admin/server/nameservers` | - | `{ ns1, ns2, ns1_ip, ns2_ip }` |
| `PUT /admin/server/nameservers` | `{ ns1, ns2, ns1_ip?, ns2_ip? }` (hostnames; IPs valid or `""`; ns1 != ns2) | same shape + `warnings`. Only the settings change; existing zones are not rewritten. |
| `GET /admin/server/time` | - | `{ utc, time, local_time, timezone, utc_offset, ntp_enabled, ntp_synchronized, ntp_servers: string[], timezones: string[] }` |
| `PUT /admin/server/time` | `{ timezone?, ntp_enabled?, ntp_servers?: string[1..8] }` (at least one) | same as GET. 400 `fields.timezone` / `fields.ntp_servers`. |
| `POST /admin/server/time/sync` | - | `{ ok: true, ...time }` (restarts systemd-timesyncd) |
| `GET /admin/server/resolvers` | - | `{ nameservers: string[], search: string[], source: "panel"|"system" }` |
| `PUT /admin/server/resolvers` | `{ nameservers: string[1..3] (IPv4/IPv6, unique, not 0.0.0.0/multicast), search?: domain[<=6], verify?: boolean=true }` | `{ nameservers, search, source, verified: boolean|null }`. With `verify` the new resolvers must resolve a test name or the old file is restored (409). |
| `GET /admin/server/interfaces` | - | `{ items: [{ name, state, mac, addresses: [{ address, family: 4|6, prefix }] }] }` |

### 2.4 System cron (read only)

`GET /admin/server/cron` -> `{ entries: [{ source, schedule, user, command }], directories: { "cron.hourly": string[], "cron.daily": [...], ... }, timers: [{ unit, activates, line }] }`
(sources: `/etc/crontab`, `/etc/cron.d/*`, `crontab -u root`; plus `systemctl list-timers`).

### 2.5 Logs and log rotation

Only allowlisted files can be opened (the API never takes a path): `syslog /var/log/syslog`, `auth /var/log/auth.log`, `kern /var/log/kern.log`,
`nginx-access`, `nginx-error` (`/var/log/nginx/*.log`), `php<ver>-fpm` (`/var/log/php<ver>-fpm.log`), `mail /var/log/mail.log`, `mail-error /var/log/mail.err`,
`rspamd /var/log/rspamd/rspamd.log`, `mariadb /var/log/mysql/error.log`, `postgresql /var/log/postgresql/postgresql-18-main.log`, `fail2ban /var/log/fail2ban.log`,
`ufw /var/log/ufw.log`, `clamav`, `freshclam` (`/var/log/clamav/*.log`), `apt /var/log/apt/history.log`, `dpkg /var/log/dpkg.log`, `panel /var/log/krevia/panel.log`.

| Method / path | Query / body | Response |
|---|---|---|
| `GET /admin/server/logs` | - | `{ items: [{ key, path, label:{id,en}, group, exists, size, modified_at }] }` |
| `GET /admin/server/logs/:key` | `lines` (integer >= 1, default 200, values above 2000 clamped), `search` (literal text <= 200 chars, no NUL), `case_sensitive` / `invert` (`true|false|1|0`) | `{ key, path, exists, size, modified_at, lines: string[], matched, scanned_bytes, truncated, search }` - newest lines last. Only the last 8 MiB of a file are scanned (`truncated: true` when the file is larger). Unknown key -> 404; bad `lines`, too long `search` or a non-boolean flag -> 400 with `fields`. |
| `GET /admin/server/logs/:key/download` | - | the file as `text/plain` attachment `<key>-<YYYY-MM-DD>.log` (streamed, `cache-control: no-store`, audited). Exactly the bytes present when the request started are sent, so `content-length` stays correct while the log keeps growing. 404 when the file does not exist. |
| `GET /admin/server/logrotate` | - | `{ settings: { frequency, rotate, compress, maxsize_mb }, defaults, file, applied }` |
| `PUT /admin/server/logrotate` | any of `frequency: daily|weekly|monthly`, `rotate: 1..365`, `compress: boolean`, `maxsize_mb: 0..10240` (0 = off) | same as GET. Writes `/etc/logrotate.d/krevia`, validated with `logrotate -d`; restored (409) when rejected. Covers `/var/log/krevia/domains/*.log` (nginx USR1 reopen) and `/var/log/krevia/panel.log` (copytruncate). |

### 2.6 IP addresses (pool in `ip_addresses`)

`GET` needs `server.ips`; create/update/delete need super admin; assign/release need `server.ips` + access to the account (foreign account -> 404).
The primary IP (`server.ip_address`, and `server.ipv6_address` when set) is auto-inserted as a shared row (`is_main: true`, cannot be deleted/made dedicated/unbound).
Resellers (non super admin) only see **dedicated** IPs that are free or belong to accounts in their scope, and `summary` only counts those rows.
`:id` must be a positive integer (400 otherwise); an unknown id -> 404.

```jsonc
// IP
{ "id": 3, "address": "203.0.113.22", "version": 4, "is_shared": false, "is_main": false,
  "account_id": 5, "account": { "id": 5, "username": "kreviazeta", "primary_domain": "krevia-zeta.id" }, "accounts_using": 1,
  "note": "IP khusus - SSL toko online", "interface": "eth0", "prefix": 24, "bound": true, "present": true, "created_at": "..." }
```

| Method / path | Body | Response |
|---|---|---|
| `GET /admin/server/ips` | query `status=shared|dedicated|free|assigned`, `search` (address/note/username/domain), `sort=address|note|created_at`, paging | `{ items: IP[], total, page, perPage, pages, summary: {total, shared, dedicated, free_dedicated}, main_address }` |
| `POST /admin/server/ips` | `{ address, is_shared?=true, note?, configure?: boolean, interface?, prefix? }` | **201** IP. 400 invalid/unusable (`0.*`, `127.*`, link-local, multicast, `::1`), 409 duplicate. IPv6 is stored compressed. `configure: true` adds the address to `interface` (default: first UP non-lo interface) with `prefix` (default: the interface's prefix, else /32 | /128), persists via netplan and runs `ip addr add`. |
| `PATCH /admin/server/ips/:id` | `{ note?, is_shared?, configure?, interface?, prefix? }` | IP. 409: making an assigned IP shared, making the main IP / an IP used by accounts dedicated, unbinding the main IP. |
| `DELETE /admin/server/ips/:id` | - | `{ ok: true }`; 409 when main or still used by an account. Also removes the netplan entry and `ip addr del`. |
| `POST /admin/server/ips/:id/assign` | `{ account_id }` | `{ account: {id, username, ip_address}, ip: IP, warnings: Msg[] }`. IP must be dedicated IPv4 and free (or already this account's): 400 shared/IPv6, 409 held by another account (re-checked inside the DB transaction, so two parallel assigns cannot both win), 409 (linux) when the address is not configured on an interface. Effects: `accounts.ip_address` updated, previous dedicated IP freed, `rebuildAccount` (reverted on failure), `A` records equal to the old IP in the account's DNS zones moved to the new IP (BIND zones re-applied), event `account.updated`. |
| `POST /admin/server/ips/:id/release` | `{}` | same shape; the account falls back to the primary shared IP (A records moved back). 404 when the IP is not assigned. |
| `GET /accounts/:accountId/ip` | - | **Customer/staff.** `{ address, dedicated, shared_with, server_ip }` (foreign account -> 404). |

Nginx note: vhosts use `listen 80/443` (all addresses) and SNI, so a dedicated IP needs **no** vhost change; it only changes which address the account's DNS A records and the "your IP" display use.

### 2.7 System updates and packages

| Method / path | Body | Response |
|---|---|---|
| `GET /admin/server/updates` | - | `{ checked_at, upgradable: [{ name, current, candidate, security, new }], counts: {total, security, upgrades, new_deps, kept_back, phased}, kept_back: string[], phased: string[], full_upgrade: {installs, removes: string[]}|null, reboot_required, reboot_packages, auto_security_updates, busy_job: {id,type,status}|null, last_check_job }` (from the dry run `apt-get -s --with-new-pkgs upgrade`, cached for 30 s and refreshed after every apt job; `new: true` = a new dependency such as a new kernel ABI package). `total` = the `Inst` lines of exactly what "Install all" runs. `kept_back` = still held back by that command (needs removals; shown separately, not counted); `phased` = Ubuntu phased updates that apt defers (`apt list --upgradable` counts them, apt-get does not); `full_upgrade` = what `dist-upgrade` would add/remove, only when something is kept back |
| `GET /admin/server/updates/history` | - | `{ items: [{ id, type, title, status, progress, message, error, user_id, created_at, started_at, finished_at }] }` (last 30 apt jobs) |
| `POST /admin/server/updates/check` | - | **202** `{ job }` - `apt-get update`, then recounts. Job result `{ upgradable, security }`. |
| `POST /admin/server/updates/upgrade` | `{ security_only?: boolean, packages?: string[1..200], full?: boolean, confirm_remove?: string[] }` | **202** `{ job }`. Without options: all upgrades. `security_only`: only packages whose origin is `*-security`. `packages`: just those (must have a pending update, else 400 `fields.packages`). 409 when nothing is pending or another apt job is queued/running (`error.job_id`). `full: true` runs `apt-get dist-upgrade` (may remove packages): super admin only, alone (400 with other options), 409 when nothing is kept back, and `confirm_remove` must equal `full_upgrade.removes` (400 `fields.confirm_remove` otherwise; the job re-checks it). Job result `{ upgraded, security, reboot_required }`; staff get a notification when done. |
| `PUT /admin/server/updates/auto` | `{ enabled: boolean }` | `{ auto_security_updates }` - writes `/etc/apt/apt.conf.d/20auto-upgrades` |
| `GET /admin/server/packages` | `search` (name/summary), `upgradable` (`true|false|1|0`, other values -> 400), `sort=name|version`, `order`, paging | `{ items: [{ name, version, arch, summary, upgradable: "<candidate>"|null, protected: boolean }], total, page, perPage, pages }` |
| `POST /admin/server/packages/install` | `{ names: string[1..10] }` (`^[a-z0-9][a-z0-9+.-]{1,99}$`, lowercased) | **202** `{ job, will_install: string[] }` (every package the dry run `apt-get -s install` would install, dependencies included). 400 unknown to apt (`apt-cache policy`), 409 all already installed / apt job busy / apt dry run failed. **409** `{ error.would_remove: [...], error.protected: [...] }` when installing would remove any installed package (e.g. `exim4-daemon-light` replaces `postfix`); the job itself also runs with `--no-remove`. |
| `POST /admin/server/packages/remove` | `{ names: string[1..10], confirm: true }` | **202** `{ job, will_remove: string[] }` (dry run `apt-get -s remove`, includes dependants). 400 without `confirm` (`confirm_required`) or not installed; **409** `{ error.protected: [...] }` when the plan touches a protected package (nginx, mariadb, postgresql, postfix, dovecot, bind9, pure-ftpd, rspamd, redis, fail2ban, clamav, ufw, php*-fpm/cli/common, openssh, systemd, libc6, apt, dpkg, kernel images, ...). |

Apt jobs run non-interactively (`DEBIAN_FRONTEND=noninteractive`, `NEEDRESTART_MODE=a`, `--force-confdef --force-confold`) and stream every output line into `job.log`.
Exact command lines: check `apt-get update`; upgrade all `apt-get -y <dpkg opts> --with-new-pkgs upgrade` (new dependencies allowed, never removals);
security-only / selected `apt-get -y <dpkg opts> --no-remove install --only-upgrade -- <pkgs>`; install `apt-get -y <dpkg opts> --no-remove install -- <pkgs>`;
remove `apt-get -y remove -- <pkgs>`. In linux mode each runs inside a transient systemd scope (`systemd-run --scope --quiet --unit=krevia-apt-<job>-<ts> -- apt-get ...`)
so a restart of the panel service never kills dpkg half-way. Only one apt job may be queued/running (checked again right before enqueueing).
Failure messages are friendly for a held dpkg lock and unreachable mirrors.

### 2.8 Nginx global settings

Settings (`server_nginx`) with defaults / limits:

| Field | Default | Rule |
|---|---|---|
| `worker_processes` | `"auto"` | `auto` or 1..128 |
| `worker_connections` | 2048 | 128..65536 |
| `client_max_body_size` | `"128m"` | `<1-99999><k|m|g>`, at most 10g |
| `keepalive_timeout` / `keepalive_requests` | 30 / 1000 | 0..3600 s / 1..100000 |
| `server_tokens` | false | boolean (true shows the version) |
| `gzip`, `gzip_comp_level`, `gzip_min_length` | true, 5, 1024 | level 1..9, bytes 0..1048576 |
| `fastcgi_read_timeout` | 120 | 5..3600 s |
| `server_names_hash_bucket_size` | 128 | 32, 64, 128, 256, 512 |
| `custom_http` | `""` | <= 20000 chars, no NUL; extra `http {}`-level directives (e.g. `map`, `upstream`, `log_format`, `limit_req_zone`, `proxy_cache_path`). The snippet is tokenised like nginx does (quotes and `#` comments only start at a token boundary, `\` escapes, several directives per line are all checked). Rejected (400 `fields.custom_http`): unbalanced braces or quotes, a directive without its `;`, the directives `include`, `load_module`, `env`, `daemon`, `master_process`, `user`, `pid`, `lock_file`, `working_directory`, `worker_*`, `error_log`, `access_log`, `ssl_engine`, `ssl_certificate`, `ssl_certificate_key`, `ssl_password_file`, `ssl_dhparam`, `perl*`, `js_*`, `lua_*`, `*_by_lua*`, `thread_pool`, `debug_points`, `google_perftools_profiles`, and the blocks `events`, `http`, `stream`, `mail`, `server {}`, `location`, `if`, `types` (`server` as a plain directive inside `upstream` is allowed) |

Note for the UI: the core vhost template sets `client_max_body_size 256m;` and `fastcgi_read_timeout 300;` inside every customer `server {}`
block, and server-level values override http-level ones. The global `client_max_body_size` / `fastcgi_read_timeout` therefore apply to the
panel and any server block that does not set its own value, not to customer sites, until core stops hard-coding them.

| Method / path | Body | Response |
|---|---|---|
| `GET /admin/server/nginx` | - | `{ settings, defaults, version, files: { main, global, custom, original_backup }, managed }` |
| `PUT /admin/server/nginx` | any subset of the fields (unknown field / empty body -> 400, per-field `fields`) | same as GET. Writes the 3 files, `nginx -t`, then `reload`. On `nginx -t` failure all files are restored -> **409** `{ error.output }`. |
| `POST /admin/server/nginx/preview` | subset of fields | `{ main, global, custom }` rendered text, nothing written |
| `POST /admin/server/nginx/test` | - | `{ ok, output }` (`nginx -t`) |
| `POST /admin/server/nginx/reset` | `{ confirm: true }` | defaults re-applied (custom snippet cleared); same as GET. Missing body field -> 400 `fields.confirm`; `confirm: false` -> 400 `error.confirm_required = true`. |

Concurrent writes are serialised: two `PUT /admin/server/nginx` (or logrotate / IP-binding) requests never interleave their write-test-restore steps.

### 2.9 Reboot

| Method / path | Body | Response |
|---|---|---|
| `GET /admin/server/reboot` | - | `{ hostname, reboot_required, reboot_packages, scheduled_at, uptime_seconds, boot_at }` |
| `POST /admin/server/reboot` | `{ hostname: "<typed hostname>", delay_minutes?: 0..1440 }` | `{ ok, immediate, scheduled_at, message: Msg }`. The typed hostname must equal the server hostname (case-insensitive) else 400 `fields.hostname`. 409 while an apt job runs. `delay_minutes: 0` reboots after a 3 s grace so the response is delivered; otherwise `shutdown -r +N`. |
| `DELETE /admin/server/reboot` | - | `{ ok: true }` (`shutdown -c`); 409 when nothing is scheduled |

## 3. Linux requirements

**Packages (installer):** `nginx`, `php<ver>-fpm` (+ `php<ver>-cli`) per supported version, `mariadb-server`, `postgresql`, `postfix`, `dovecot-core dovecot-imapd dovecot-pop3d dovecot-lmtpd`, `bind9`, `pure-ftpd`,
`rspamd`, `redis-server`, `fail2ban`, `clamav-daemon`, `ufw`, `logrotate`, `cron`, `unattended-upgrades`, `needrestart`, `netplan.io`, `iproute2`, `apt`, `systemd` (timedatectl, hostnamectl, resolved, timesyncd), `util-linux`/`coreutils` (`df`).
Services the panel controls: the units listed in 2.2 plus `systemd-resolved`, `systemd-timesyncd`.

**Files written by the module** (all root:root, 0644 unless noted; every write is validated and restored on failure):

| Path | Content / validation |
|---|---|
| `/etc/nginx/nginx.conf` | Fully managed (marker `# Managed by Krevia Panel`): worker settings + `include /etc/nginx/modules-enabled/*.conf`, `mime.types`, `conf.d/*.conf`, `sites-enabled/*`. The first original is saved once to `/etc/nginx/nginx.conf.krevia-orig`. Validated with `nginx -t`, then `systemctl reload nginx`. |
| `/etc/nginx/conf.d/00-krevia-global.conf`, `/etc/nginx/conf.d/90-krevia-custom.conf` | http-level settings and the custom snippet (file always exists) |
| `/etc/hosts` | block between `# BEGIN Krevia Panel hostname` and `# END Krevia Panel hostname` (`127.0.1.1 <fqdn> <short>` and `<server ip> <fqdn> <short>`); other lines kept, any other `127.0.1.1` line removed |
| `/etc/systemd/timesyncd.conf.d/60-krevia.conf` | `[Time] NTP=... FallbackNTP=ntp.ubuntu.com` |
| `/etc/systemd/resolved.conf.d/60-krevia.conf` | `[Resolve] DNS=... Domains=...`; `systemctl restart systemd-resolved`, verified with `getent hosts acme-v02.api.letsencrypt.org`, restored on failure |
| `/etc/netplan/60-krevia-ips.yaml` (0600) | extra pool addresses per interface (`network: version: 2, ethernets: <if>: addresses: [ip/prefix]`); validated with `netplan generate`; removed when empty. Requires that the primary interface is a netplan `ethernets` device (bonds/bridges need manual setup). |
| `/etc/logrotate.d/krevia` | rotation of `/var/log/krevia/domains/*.log` and `/var/log/krevia/panel.log`; validated with `logrotate -d` |
| `/etc/apt/apt.conf.d/20auto-upgrades` | `APT::Periodic::*` flags for unattended security updates |

**Commands run** (all via `execFile`, no shell): `systemctl <start|stop|restart|reload|enable|disable|show|is-active|list-timers|reboot>`, `journalctl -u <unit> -n N --no-pager -o short-iso`,
`nginx -t | -v`, `postfix check | reload`, `postconf -e myhostname=<fqdn>`, `doveconf -n`, `named-checkconf`, `php-fpm<ver> -t`, `hostnamectl set-hostname | --static`,
`timedatectl set-timezone | set-ntp | show`, `getent hosts`, `ip -j addr show`, `ip addr add|del`, `netplan generate`, `df -P -T -BM`, `crontab -l -u root`, `dpkg-query -W`,
`apt-get update | -s --with-new-pkgs upgrade | -s install -- <pkgs> | -s remove -- <pkgs>` (dry runs use `-o Debug::NoLocking=1`), the real apt jobs listed in 2.7 (wrapped in `systemd-run --scope`),
`apt-cache policy -- <pkg>`, `logrotate -d /etc/logrotate.d/krevia`, `shutdown -r +N <message> | -c`.
Reads: `/proc/meminfo`, `/etc/os-release`, `/var/run/reboot-required(.pkgs)`, `/var/lib/apt/periodic/update-success-stamp`, `/etc/crontab`, `/etc/cron.d/*`, `/etc/cron.{hourly,daily,weekly,monthly}`, the allowlisted log files.

**One-time installer steps**
1. Install the packages above; `mkdir -p /var/log/krevia/domains` (root:adm 0750) and `touch /var/log/krevia/panel.log`. The panel logs to stdout, so its systemd unit
   must send it to that file: `StandardOutput=append:/var/log/krevia/panel.log` and `StandardError=inherit` (logrotate uses `copytruncate` for it).
   The rotated domain logs are re-created as `www-data:adm 0640` and nginx is signalled through `/run/nginx.pid` (the managed `nginx.conf` sets that pid path).
1a. needrestart must never restart the panel in the middle of an apt job: write `/etc/needrestart/conf.d/krevia.conf` with
   `$nrconf{override_rc}{qr(^krevia)} = 0;` (the panel unit name starts with `krevia`). Apt itself already runs in its own systemd scope.
2. Let the panel own `/etc/nginx/nginx.conf` (do not ship another one) and ensure `/etc/nginx/sites-enabled`, `/etc/nginx/conf.d` exist. Remove `gzip on;` style duplicates from other `conf.d` files.
3. Enable `systemd-timesyncd`, `systemd-resolved` (`/etc/resolv.conf` -> `/run/systemd/resolve/stub-resolv.conf`), `unattended-upgrades`, `cron`, and every service in 2.2 (`systemctl enable --now`).
4. Panel runs as root (no sudo). On the first start `settings.server.hostname/ip_address` must hold the real values (the installer sets them); the IP pool row of the primary IP is created automatically.
5. Additional IPs routed to the server by the provider must be added to the pool with `configure: true` (or already be on an interface) before they can be assigned to accounts.

**Firewall (UFW):** allow `22/tcp` (SSH), `80,443/tcp` (web), `<panel port>/tcp`, `21/tcp` + passive range (FTP), `25,465,587/tcp` (SMTP), `110,143,993,995/tcp` (POP3/IMAP), `53/tcp+udp` (DNS), `3306/tcp`/`5432/tcp` only if remote DB access is wanted. This module does not edit the firewall (the `security` module does).

## 4. Sim mode

* Commands are recorded in `system_commands` only; files are written into `data/sandbox/...` (all paths in section 3 exist there after use). Nginx/netplan/logrotate/postfix checks always "pass".
* Services: state lives in `server_services` (default: every service active and enabled). `stop/start/restart/enable/disable` change it; a simulated reboot starts every service that is enabled (disabled ones stay stopped) and resets uptime. `start/restart` always succeed in sim, so the "did not come up" 409 is linux-only.
* Info: fixed realistic CPU/RAM/disk numbers (4 vCPU, 8 GiB), uptime counted from `server_sim.boot_at` (~17 days after first use), interfaces `lo` + `eth0` (primary IP).
* Updates: 10 pending upgrades (5 security, incl. kernel/libc/openssl) and ~100 installed packages; `apt` jobs update `server_sim.upgraded/extra/removed`; installing a kernel/libc update sets `reboot_required`. Package names starting with `tidak-ada`, `nonexistent`, `missing-` are "unknown to apt" (for testing error paths); installing another MTA (`exim4*`, `sendmail*`, `opensmtpd`, `nullmailer`, `msmtp-mta`) plans `Remv postfix`, exactly like the real archive, and is refused.
* Logs: each allowlisted log is generated on first access with ~320 plausible lines ending "now" (nginx, postfix, dovecot, auth, fail2ban, ...), search/tail/download work on real sandbox files.
* Reboot: immediate reboot resets uptime/state; scheduled reboots are applied by the `scheduled-reboot` timer.
* Seed (`npm run seed`, demo mode): IP pool (shared + 3 dedicated, one assigned to `kreviazeta` with its A records), ClamAV stopped, a pending kernel reboot, apt history jobs, Nginx `client_max_body_size 256m`, log rotation 30 days, auto security updates on, resolvers.

## 5. Verified on Ubuntu 26.04

Checked in the `KreviaTest` WSL distro (Ubuntu 26.04, nginx 1.28.3, logrotate 3.22, netplan 1.2): the generated `nginx.conf` +
`00-krevia-global.conf` + `90-krevia-custom.conf` (with `upstream`/`map`/`log_format` snippet) pass `nginx -t` next to the stock
`sites-enabled/default`; `/etc/logrotate.d/krevia` passes `logrotate -d`; `60-krevia-ips.yaml` merges with a cloud-init `ethernets` file under
`netplan generate` (DHCP kept, extra `Address=` added); `apt-get`/`apt-cache` accept `--` before package names; the `Inst ...` parser matches
real `apt-get -s --with-new-pkgs upgrade` output (security origin detected); `systemctl show`, `systemctl list-timers`, `timedatectl show`,
`ip -j addr show` and `dpkg-query -W` output formats match the parsers; `systemd-run --scope` passes stdout/stderr and the exit code through.
Not verified on a real host: live service start/stop, `hostnamectl`/`timedatectl` changes, resolver switching, `ip addr add`, apt upgrades and reboots.
