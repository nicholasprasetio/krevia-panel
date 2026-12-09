# metrics - Statistics and monitoring

Visitor statistics from nginx access logs, bandwidth, raw log viewer and download, per-account resource usage, disk usage,
server monitoring (CPU, load, RAM, disks, network, history), service usage, process manager and the daily process log.
Server module: `server/src/modules/metrics/`. Module key `metrics`, load order 750.

- Hosting area (cPanel-like): `/api/accounts/:accountId/metrics/...`. Customer on a foreign account gets 404. Staff in scope may call it too.
- Admin area (WHM-like): `/api/admin/metrics/...`.
- All times are `YYYY-MM-DD HH:MM:SS`. Buckets (hours/days/months) use the panel timezone `settings.server.timezone` (default Asia/Jakarta). Changing the timezone does not rewrite history.
- Errors: `{ "error": { "code", "message", "fields"? } }`, messages localised id/en.

## Features, permissions, settings

| Kind | Key | Meaning |
|---|---|---|
| feature | `visitors` | visitors, top lists, 404 list |
| feature | `bandwidth` | bandwidth endpoints |
| feature | `logs` | access/error log viewer + download |
| feature | `resource_usage` | account CPU/memory/process/IO charts |
| permission (reseller ACL) | `metrics.view` (default on) | top accounts, bandwidth list, process log for own customers |
| permission | `metrics.processes` (default off) | stop all processes of an own customer's account |
| setting `metrics` | `sim_traffic` (true) | sim mode only: generate synthetic traffic |
| | `sample_days` (30, 7..90) | retention of 1-minute server samples |
| | `notify_limits` (true) | notify owner at 90% / 100% of disk and bandwidth (once per month) |
| | `ingest_max_mb` (32, 1..512) | max log bytes read per domain per run |

Disk summary, overview and refresh endpoints have no feature gate (staff bypass feature gates everywhere).
Staff always see features as enabled. Customers get 403 for a disabled feature.

## Common query parameters (hosting)

| Param | Values |
|---|---|
| `domain` | optional FQDN of a domain of the account (alias resolves to its site). Unknown/foreign -> 404. Omitted = all sites of the account |
| `range` | `today`, `yesterday`, `7d`, `30d`, `90d`, `month`, `last_month`, `year`; or `from=YYYY-MM-DD&to=YYYY-MM-DD` (max 400 days). Invalid -> 400 |
| lists | `page`, `perPage` (<=200, default 25), `search`, `sort` (`hits`\|`bytes`\|`key`), `order` (`asc`\|`desc`) |

`previous` period = same length directly before the range.

## Endpoints: hosting (`/api/accounts/:accountId/metrics`)

Who: customer owner, reseller of the account, super admin. `write` = 423 for a customer when the account is suspended.

| Method | Path | Notes |
|---|---|---|
| GET | `/overview` | dashboard card data (see below) |
| GET | `/visitors` | `range`, `domain`, `interval=hour\|day` (default hour when range <= 2 days; hour only up to 14 days else 400). Feature `visitors` |
| GET | `/visitors/top` | `kind=page\|referrer\|browser\|os\|device\|status\|bot\|404\|ip` (required) + `range`,`domain`, list params. Feature `visitors` |
| GET | `/visitors/not-found` | 404 URLs, default range 30d, list params. Feature `visitors` |
| GET | `/bandwidth` | `month=YYYY-MM` (default current), `domain`. Feature `bandwidth` |
| GET | `/bandwidth/history` | `months` 1..13 (default 12). Feature `bandwidth` |
| GET | `/logs/files` | `domain` optional. Feature `logs` |
| GET | `/logs/access` | `domain` (required), `lines` 1..1000 (100), `search`, `status` (3 digits), `ip`. Feature `logs` |
| GET | `/logs/error` | `domain` (required), `lines`, `search`, `level=debug\|info\|notice\|warn\|error\|crit\|alert\|emerg`. Feature `logs` |
| GET | `/logs/download` | `domain` (required), `file` (must be one of `/logs/files`, default `<domain>.access.log`). Streams the file as attachment, audited `metrics.log_download`. Feature `logs` |
| GET | `/resources` | `range=1h\|6h\|24h\|3d\|7d\|14d` (24h). Feature `resource_usage` |
| GET | `/resources/processes` | processes of the account's uid right now. Feature `resource_usage` |
| GET | `/disk` | disk/inode summary + stored per-directory breakdown |
| POST | `/disk/refresh` | write. **202** `{ "job" }` (job type `metrics.disk_scan`): re-measures the home (du/quota), stores the breakdown, updates `accounts.disk_used_mb/inodes_used/bandwidth_used_mb`. While a scan of this account is queued/running the same job is returned (202). Otherwise 429 if repeated within 3 s. Audit `metrics.disk_refresh` (details `{ job }`) |
| POST | `/refresh` | write. Synchronous: processes this account's new log lines now (at most `ingest_max_mb` per site) and updates `accounts.bandwidth_used_mb` (no disk scan). 429 within 3 s. Audit `metrics.refresh` |

### Response shapes

`GET /overview`
```json
{ "features": { "visitors": true, "bandwidth": true, "logs": true, "resource_usage": true },
  "usage_updated_at": "2026-12-08 03:10:00",
  "disk": { "used_mb": 1234, "limit_mb": 10240, "percent": 12.1, "inodes_used": 5678, "inodes_limit": 0 },
  "bandwidth": { "used_mb": 4567, "limit_mb": 102400, "percent": 4.5, "month": "2026-12" },
  "visitors": { "today": { "hits": 812, "pages": 301, "uniques": 120, "bandwidth_bytes": 31000000, "errors_4xx": 20, "errors_5xx": 1 },
                "last_7_days": [ { "day": "2026-12-02", "hits": 5000, "bandwidth_bytes": 123, "uniques": 400 } ] },
  "resources": { "current": { "ts": 1765000000, "cpu_percent": 8.1, "mem_mb": 210.5, "procs": 5 },
                 "limits": { "cpu_percent": 100, "memory_mb": 1024, "max_processes": 50 } } }
```
`percent` is `null` when the limit is 0 (unlimited). `visitors`/`resources` are `null` when the feature is off.

`GET /visitors`
```json
{ "range": { "key": "7d", "from": "2026-12-02", "to": "2026-12-08", "days": 7 }, "domain": null, "interval": "day",
  "totals": { "hits": 1, "pages": 1, "uniques": 1, "bandwidth_bytes": 1, "bots": 0, "status": { "s2xx": 1, "s3xx": 0, "s4xx": 0, "s5xx": 0 } },
  "previous": { "...same shape as totals..." : 0 },
  "series": [ { "t": "2026-12-02", "hits": 1, "pages": 1, "bandwidth_bytes": 1, "bots": 0, "uniques": 1, "errors_4xx": 0, "errors_5xx": 0 } ] }
```
`series` is dense (zero filled). Hourly points use `t: "YYYY-MM-DD HH"` and have no `uniques`. `uniques` = distinct non-bot IPs (exact for the whole range in `totals`; per day in the series).

`GET /visitors/top` and `/visitors/not-found`
```json
{ "range": { "key": "7d", "from": "...", "to": "...", "days": 7 }, "kind": "page", "total_hits": 900,
  "items": [ { "key": "/produk", "hits": 120, "bytes": 5400000, "percent": 13.3, "last_seen": "2026-12-08 02:11:00" } ],
  "total": 42, "page": 1, "perPage": 25, "pages": 2 }
```
`kind=ip` items carry `bot` (boolean) instead of `last_seen`. `kind=page` counts human page views only (GET/POST, status < 400, not an asset such as css/js/images). Bots appear only under `bot`, `status`, `404`, `ip`. Referrer = host without `www.`, own host excluded, direct visits not listed. Per day and kind at most 3000 pages / 1000 referrers / 1000 404 urls; extra keys fold into `(lainnya)`. No GeoIP (no countries).

`GET /bandwidth`
```json
{ "month": "2026-12", "domain": null, "total_bytes": 123456789, "total_mb": 118, "limit_mb": 102400, "percent": 0.1, "remaining_mb": 102282,
  "projected_mb": 400, "days": [ { "day": "2026-12-01", "bytes": 1, "hits": 1 } ], "domains": [ { "domain": "krevia-demo.id", "bytes": 1, "hits": 1 } ] }
```
`projected_mb` only for the current month (else null). `GET /bandwidth/history` -> `{ "limit_mb": 0, "items": [ { "month": "2026-11", "bytes": 1, "hits": 1 } ] }` oldest first, zero filled. Bandwidth = response body bytes of the access log (what nginx logs as `$body_bytes_sent`).

`GET /logs/files` -> `{ "items": [ { "domain", "type": "access|error", "file": "krevia-demo.id.access.log.1", "size": 1234, "modified": "...", "rotated": true, "compressed": false } ] }`

`GET /logs/access` -> `{ "domain", "exists": true, "size": 1234, "truncated": false, "items": [ { "raw", "ip", "time", "method", "target", "status", "bytes", "referrer", "user_agent" } ] }` newest last; lines that do not parse contain only `raw`. Only the last 4 MB of the file are scanned. Values come from visitors: the UI must escape them.

`GET /logs/error` -> same envelope, items `{ "raw", "time", "level", "message" }`.

`GET /resources`
```json
{ "limits": { "cpu_percent": 100, "memory_mb": 1024, "max_processes": 50, "io_weight": 100 }, "sample_interval_seconds": 300,
  "current": { "ts": 1765000000, "cpu_percent": 8.1, "mem_mb": 210.5, "procs": 5, "io_read_bps": 1000, "io_write_bps": 4000 },
  "range": "24h", "from": 1764913600, "to": 1765000000, "bucket_seconds": 300,
  "points": [ { "ts": 1764913800, "cpu_percent": 7.2, "cpu_peak": 12.0, "mem_mb": 200.1, "procs": 4, "io_read_bps": 1, "io_write_bps": 2 } ],
  "summary": { "cpu_avg": 7.9, "cpu_max": 33.2, "mem_avg": 190.2, "mem_max": 260.1, "procs_max": 9, "n": 288 },
  "limit_hits": { "cpu": 0, "memory": 0, "processes": 0 } }
```
`cpu_percent` 100 = one full core. 0 limits are unlimited (`limit_hits` 0). `limit_hits` = samples >= 95% of a limit. `ts` is epoch seconds.

`GET /resources/processes` -> `{ "items": [ { "pid", "cpu_percent", "mem_mb", "threads", "uptime_seconds", "command" } ] }`

`GET /disk` -> `{ "used_mb", "limit_mb", "percent", "inodes_used", "inodes_limit", "inodes_percent", "updated_at", "breakdown": [ { "name": "public_html", "size_mb": 900.5, "inodes": 4000 } ], "breakdown_scanned_at" }`.
`POST /disk/refresh` -> HTTP 202 `{ "job": { "id", "type": "metrics.disk_scan", "title", "status": "queued", "progress", "message", "log", "result": null, "error", "account_id", "user_id", "created_at", "started_at", "finished_at" } }`. Poll `GET /api/jobs/:id`; when `status` is `done`, `result` = `{ "used_mb", "inodes_used", "bandwidth_used_mb", "method": "quota|du|walk", "updated_at", "breakdown": [...] }`.
`POST /refresh` -> `{ "lines", "hits", "bytes", "skipped", "domains", "simulated", "errors": [], "bandwidth_used_mb" }`.

## Endpoints: admin (`/api/admin/metrics`)

| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/server` | super admin | live stats |
| GET | `/server/history` | super admin | `range=1h\|6h\|24h\|7d\|30d` (24h), <= 240 averaged points |
| POST | `/server/sample` | super admin | take a sample now |
| GET | `/services` | super admin | per service CPU/RAM |
| GET | `/processes` | super admin | `search` (command, user or exact pid), `user`, `sort=cpu\|mem\|pid\|user\|time\|command`, `order`, `page`, `perPage` |
| POST | `/processes/:pid/kill` | super admin | `pid` integer 1..4194304. Body `{ "signal"?: "TERM"(default)\|"KILL"\|"HUP"\|"INT"\|"USR1"\|"USR2"\|"STOP"\|"CONT", "command"?: string }`. Audit `metrics.process_kill` |
| POST | `/accounts/:accountId/kill-processes` | perm `metrics.processes` + scope | `kill -9` all processes of the account uid (uid >= 1000 only). Audit `metrics.account_kill_processes` |
| GET | `/top-accounts` | perm `metrics.view` + scope | `by=disk\|bandwidth\|cpu\|memory\|visitors` (disk), `limit` 1..100 (10) |
| GET | `/bandwidth` | perm `metrics.view` + scope | `month=YYYY-MM` (default current, invalid -> 400), list params (`sort=bytes\|hits\|username`), month totals |
| GET | `/process-log` | perm `metrics.view` + scope | `date` (today), `username`, list params (`sort=cpu\|max\|mem\|samples`) |
| POST | `/ingest` | super admin | **202** `{ "job" }` (type `metrics.ingest`, `account_id` null): read all logs now. A pending ingest job is returned instead of a new one. Audit `metrics.ingest` (details `{ job }`) |
| POST | `/usage/refresh` | super admin | **202** `{ "job" }` (type `metrics.usage_refresh`): update disk/inodes/bandwidth of all active and suspended accounts. A pending job is returned instead of a new one. Audit `metrics.usage_refresh` (details `{ job }`) |
| GET / PUT | `/settings` | super admin | PUT accepts any subset of the settings above; unknown keys -> 400. Audit `metrics.settings` |

Customers get 403 on all admin routes; resellers get 403 on super-admin routes and only see their own customers' accounts (`accountScope`).

`GET /server`
```json
{ "mode": "linux", "ts": 1765000000, "hostname": "server1.krevia.id", "platform": "Linux 6.14.0",
  "cpu": { "cores": 4, "model": "AMD EPYC", "percent": 12.3, "user": 8.0, "system": 3.0, "iowait": 1.0, "steal": 0.3 },
  "load": [0.5, 0.4, 0.3],
  "mem": { "total_mb": 8000, "used_mb": 3000, "available_mb": 5000, "cached_mb": 2000, "buffers_mb": 100, "percent": 37.5 },
  "swap": { "total_mb": 2048, "used_mb": 0, "percent": 0 }, "uptime_s": 86400,
  "disks": [ { "device": "/dev/sda2", "mount": "/", "total_mb": 100000, "used_mb": 40000, "free_mb": 60000, "percent": 40 } ],
  "net": { "rx_bytes": 1, "tx_bytes": 1, "rx_bps": 14000, "tx_bps": 52000 },
  "io": { "read_bytes": 1, "write_bytes": 1, "read_bps": 6000, "write_bps": 21000 },
  "processes": { "total": 180, "running": 2 } }
```
`GET /server/history` -> `{ "range", "bucket_seconds", "from", "to", "points": [ { "ts", "cpu", "load1", "load5", "mem_used_mb", "mem_total_mb", "swap_used_mb", "disk_used_pct", "net_rx_bps", "net_tx_bps", "io_read_bps", "io_write_bps", "procs" } ] }`.

`GET /services` -> `{ "items": [ { "key": "nginx", "label", "running", "processes", "threads", "cpu_percent", "mem_mb", "mem_percent" } ] }`. Keys: nginx, php-fpm, mariadb, postgresql, named, postfix, dovecot, pure-ftpd, rspamd, redis, fail2ban, clamav, sshd, krevia-panel. `mem_mb` is the sum of RSS (shared pages counted per process). Unit status/restart belongs to the `server` module.

`GET /processes` item: `{ "pid", "ppid", "user", "uid", "account_id": number|null, "state", "cpu_percent", "mem_mb", "vsz_mb", "threads", "uptime_seconds", "cpu_seconds", "name", "command", "protected": boolean }`. `cpu_percent` = delta between two snapshots at least 1 s apart (the snapshot baseline is renewed every >= 10 s), lifetime average on the first call. List envelope: `{ items, total, page, perPage, pages }`.

Kill rules: pid 1, kernel threads (`[..]`), the panel process and its parent -> 403; unknown pid -> 404; `command` given and not matching the start of the current command line (pid reuse) -> 409; bad pid/signal -> 400.

`GET /top-accounts` item: `{ account_id, username, primary_domain, status, disk_mb, disk_limit_mb, disk_percent, bandwidth_mb, bandwidth_limit_mb, bandwidth_percent, cpu_percent_1h, mem_mb_1h, hits_30d }`.
`GET /bandwidth` -> `{ month, total_bytes, total_hits, items: [ { account_id, username, primary_domain, status, bytes, hits, mb, limit_mb, percent } ], total, page, perPage, pages }`.
`GET /process-log` -> `{ date, items: [ { username, account_id, command, samples, cpu_avg, cpu_max, mem_max, last_ts } ], total, page, perPage, pages }`.
`POST /ingest` and `POST /usage/refresh` -> HTTP 202 `{ job }` (job object as for `/disk/refresh`). Job results: `metrics.ingest` -> `{ lines, hits, bytes, skipped, domains, simulated, errors: [ { domain, message } ] }`; `metrics.usage_refresh` -> `{ accounts }` (number of accounts updated; progress is reported every 10 accounts).

Job types registered by this module: `metrics.ingest`, `metrics.disk_scan` (payload `{ accountId }`, `account_id` set so the account owner can poll it), `metrics.usage_refresh`. Poll with the core `GET /api/jobs/:id`.

## Data model and timers

Tables (schema.sql): `metrics_hourly`, `metrics_daily`, `metrics_dims`, `metrics_ips`, `metrics_log_state`, `metrics_samples`, `metrics_account_samples`, `metrics_proc_log`, `metrics_disk`, `metrics_alerts`.

| Timer | Interval | Does |
|---|---|---|
| `host-sample` | 1 min | `/proc` + `df` + `ps` sample into `metrics_samples` |
| `account-sample` | 5 min | CPU/mem/procs/IO per active account into `metrics_account_samples`; top 25 processes of hosting users into `metrics_proc_log` |
| `log-ingest` | 2 min | read new access-log bytes of every site (aliases are logged by their parent site) |
| `usage-update` | 30 min | `accounts.disk_used_mb`, `inodes_used`, `bandwidth_used_mb`, `usage_updated_at`; notifications at 90%/100% |
| `prune` | 6 h | deletes data past retention |

Retention: server samples `sample_days` (30), hourly 35 days, IP table 35 days, dims 95 days, daily 400 days, account samples and process log 14 days.
`bandwidth_used_mb` = sum of `bytes` of the current calendar month (panel timezone) over all sites of the account (resets by itself each month).
Hooks: `domain.deleting` purges the domain's aggregates; `account.deleting` purges everything of the account.
Audit actions: `metrics.log_download`, `metrics.disk_refresh`, `metrics.refresh`, `metrics.ingest`, `metrics.usage_refresh`, `metrics.process_kill`, `metrics.account_kill_processes`, `metrics.settings`.
Notifications (owner; reseller too at 100%): "Penyimpanan hampir penuh / penuh", "Bandwidth bulan ini hampir habis / melebihi kuota", once per kind per month, link `/hosting/:id/metrics`. The panel never suspends an account for bandwidth by itself.

## Linux requirements

Target: Ubuntu 26.04, panel runs as root, `KP_MODE=linux`. This module does not install or reconfigure any service and writes no config files; it reads what the web server module already produces.

| Item | Requirement |
|---|---|
| apt packages | `procps` (ps, pkill, kill), `coreutils` (du, df), `quota` (repquota; optional but recommended), `logrotate`. All are in the base image except `quota` |
| Access logs | `/var/log/krevia/domains/<domain>.access.log` in nginx **combined** format (`access_log ... combined;`, already generated by core `webserver.ts`). Error logs `<domain>.error.log`. Do not change the log format or the file names |
| Log directory | `/var/log/krevia/domains/` readable by root (panel). Customers never read it directly |
| Logrotate | write `/etc/logrotate.d/krevia-domains`: `/var/log/krevia/domains/*.log { daily rotate 14 compress delaycompress missingok notifempty sharedscripts postrotate /usr/bin/systemctl reload nginx >/dev/null 2>&1 || true endscript }`. Use `delaycompress` and no `copytruncate` so the panel can finish `*.log.1` after a rotation (`copytruncate` also works: the reader resets when the file shrinks, lines written between its last run and the truncate can be lost) |
| Quota | recommended: enable user quotas on the filesystem that holds `/home` (`usrquota` mount option, `quotacheck -cum /home`, `quotaon /home`). With quotas `repquota -a -u -n` gives disk and inode use for all accounts in one call (values of several quota filesystems are added up per uid). The per-directory breakdown of `/disk/refresh` always uses `du`. Without quotas the panel falls back to `du` (slower) |
| cgroups | cgroup v2 (default). If `/sys/fs/cgroup/user.slice/user-<uid>.slice/{cpu.stat,memory.current,pids.current,io.stat}` exist they are used; otherwise CPU/memory/process count come from `ps` (IO is reported as 0). For accurate numbers run each account's PHP-FPM pool inside `user-<uid>.slice` (or accept the `ps` fallback). Limits themselves are written by core `applyResourceLimits` (`/etc/systemd/system/user-<uid>.slice.d/50-krevia.conf`) |
| Commands run (all through `sys.exec`, allow-listed, no shell) | `ps -eo pid,ppid,uid,user:32,stat,etimes,cputimes,rss,vsz,nlwp,pcpu,args --no-headers`; `df -P -k -x tmpfs -x devtmpfs -x squashfs -x overlay -x efivarfs`; `repquota -a -u -n`; `du -sk -x -- /home/<user>` (deep scan: `du -k -x --max-depth=1 -- /home/<user>`, GNU du refuses `-s` with `--max-depth`); `du -sx --inodes -- /home/<user>`; `kill -s <SIG> -- <pid>`; `pkill -KILL -u <uid>` |
| Files read | `/proc/stat`, `/proc/meminfo`, `/proc/loadavg`, `/proc/uptime`, `/proc/net/dev`, `/proc/diskstats`, the cgroup files above, the access/error logs and `*.log.1` |
| Files written | none (only panel DB tables). In sim mode synthetic log lines are appended to the sandbox logs |
| Services / ports | none, no firewall changes |
| One-time installer steps | 1) `apt install procps quota logrotate`; 2) create the logrotate file above; 3) (optional) enable user quotas on `/home`; 4) nothing else, timers run inside the panel process |

Details of the reader: state (inode, byte offset) per site is kept in `metrics_log_state`; lines are processed only up to the last newline (a line cut by the end of the file or by the run budget is retried on the next run); aggregates and the new offset are committed in one transaction (a crash never counts lines twice); a changed inode means rotation (the old file is finished through `<log>.1` when its inode matches; if the budget runs out first the reader stays on `<log>.1` until it is done), size < offset means truncation (restart from 0); a first run on a log > 64 MB starts at the last 64 MB; at most `ingest_max_mb` per site per run, the rest is read on the next run. Unparseable lines are counted as `skipped` and ignored. IPs are stored per day for 35 days (distinct visitor counting).

## Sim mode (default on Windows/dev/demo)

- Server paths map to `data/sandbox`. `ps`, `df`, `du`, `repquota`, `kill`, `pkill` are only recorded in `system_commands`; their output is produced by simulators and parsed by the same code as on Linux.
- Traffic: for every site of an **active** account (setting `sim_traffic`), the timer/`POST /ingest` generates deterministic synthetic visits (diurnal curve, weekday factor, per-domain popularity, Indonesian IP ranges, Chrome/Android/iOS/bots, 404s, a few 500s) since the last run, appends real combined-format lines to the sandbox access log (and matching error-log lines) and then reads them back through the normal reader. Catch-up is limited to 14 days; hours older than 48 h are aggregated directly. Sandbox logs are trimmed to about 1 MB when they exceed 3 MB. Set `sim_traffic=false` to feed your own lines (tests do this).
- Server stats: real host numbers from `node:os` (cores, memory, uptime, CPU delta), `statfs` for disks (plus fake `/boot` and `/home`), deterministic network/IO counters, synthetic swap; load average is derived from CPU on Windows.
- Process table: deterministic fake processes (nginx, php-fpm per account pool, mariadb, postgres, named, postfix, dovecot, pure-ftpd, rspamd, redis, fail2ban, clamd, the real panel process). `kill` removes a process for 90 s, then it "respawns".
- Account resource samples: deterministic synthetic series scaled below the package CPU/RAM limits (with rare spikes).
- Disk: the sandbox home is walked for real (files you create through the file manager count) plus a deterministic baseline per account so demo accounts look used; `method` is `walk`. `repquota` returns nothing in sim.
- Jobs (`metrics.ingest`, `metrics.disk_scan`, `metrics.usage_refresh`) run in the normal job worker in sim mode too; their `du`/`repquota` calls are recorded in `system_commands`.
- Demo seed (`npm run seed`): 45 days (kreviademo, 3x traffic) or 30 days of traffic for every demo site (suspended accounts stop 3 days ago), 3 days of account samples, 24 h of server samples, process-log rows, disk breakdowns and usage columns.
