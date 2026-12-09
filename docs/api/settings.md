# Module `settings` — Dashboard, branding, panel settings, notifications, hooks, logs, jobs, health, config export

Server module `server/src/modules/settings/` (`index.ts`, `dashboard.ts`, `branding.ts` + `svg.ts`, `policy.ts` (general / security / mail / notifications), `rules.ts`, `hooks.ts`, `logs.ts`, `jobs.ts`, `health.ts`, `config.ts`, `events.ts`, `seed.ts`, `schema.sql`). All routes are under `/api`.

## Conventions

- **Errors**: `{ "error": { "code": "validation|not_found|forbidden|conflict|limit_reached|two_factor_required|...", "message": "<localized id/en>", "fields": { "field": "code or message" } } }`. 400 validation, 403 permission, 404 not found, 409 conflict.
- **Lists**: `?page=1&perPage=25` (perPage max 200) -> `{ items, total, page, perPage, pages }`. `search` (alias `q`) is a case-insensitive substring match.
- **Ids**: every `:id` path parameter must be a positive integer, otherwise 400 `validation`. Request bodies are strict objects: unknown fields -> 400.
- **Dates**: `from`/`to` are `YYYY-MM-DD` (UTC, inclusive, real calendar dates; otherwise 400). Timestamps in responses are UTC `YYYY-MM-DD HH:MM:SS`.
- **Every mutation writes an audit entry** (`settings.*`). Secrets (`password`, `token`, `key`, `secret`, `pem`, `private`) are redacted in audit details, job payloads, command-log arguments and exports.
- **Access**: "SA" = super admin only (others get 403). "Staff" = super admin or reseller (`admin`); customers always get 403. Resellers are scoped to own data (see below) and need permission `settings.logs` (default granted) for logs and jobs.

| Permission | Default | Meaning |
|---|---|---|
| `settings.logs` | reseller yes | Reseller can read audit log and jobs of own scope (activity of own customers/accounts, jobs of own accounts or started by self) |

## Endpoints

### Dashboard — `GET /api/admin/dashboard` (staff)
Super admin = whole server, reseller = own accounts only (`scope: "reseller"`, `system: null`).
```json
{ "generated_at": "2026-12-08 10:00:00", "scope": "server|reseller",
  "counts": { "accounts": { "total": 5, "active": 4, "suspended": 1, "provisioning": 0, "error": 0 }, "domains": 9, "customers": 4,
              "resellers": 2, "packages": 4, "email_accounts": 12, "databases": 6, "ftp_accounts": 3, "ssl_certificates": 7 },
  "usage": { "disk_used_mb": 1200, "disk_quota_mb": 20480, "disk_pct": 6, "bandwidth_used_mb": 0, "bandwidth_quota_mb": 0, "bandwidth_pct": 0,
             "accounts_with_unlimited_disk": 1, "truncated": false },
  "recent_accounts": [ { "id": 1, "username": "kreviademo", "primary_domain": "krevia-demo.id", "status": "active", "created_at": "", "owner_username": "demo", "owner_name": "", "package_name": "Bisnis" } ],
  "recent_activity": [ { "id": 1, "username": "demo", "account_id": 1, "account_username": "kreviademo", "action": "email.account.create", "target": "", "ip": "", "created_at": "" } ],
  "new_accounts_30d": [ { "date": "2026-11-09", "count": 0 }, "... 30 entries, oldest first, today last" ], "accounts_by_package": [ { "package": "Bisnis", "count": 3 } ],
  "jobs": { "queued": 0, "running": 0, "failed_24h": 1 },
  "alerts": [ { "key": "suspended_accounts|account_errors|near_quota|ssl_expiring|failed_jobs|mail_failed", "level": "danger|warning|info", "title": "", "detail": "", "count": 1, "link": "/admin/jobs?status=failed", "items": [ { "id": 1, "label": "", "extra": "" } ] } ],
  "system": { "hostname": "", "ip_address": "", "mode": "sim|linux", "version": "", "node": "", "os": "", "uptime_seconds": 0, "cpus": 4, "load": [0.1, 0.2, 0.3], "memory": { "total_mb": 0, "used_mb": 0, "pct": 0 }, "disk": { "path": "", "total_gb": 0, "used_gb": 0, "pct": 0 }, "timezone": "Asia/Jakarta" } }
```
`email_accounts`, `databases`, `ftp_accounts`, `ssl_certificates` are `null` when the corresponding optional module tables (`email_mailboxes`, `db_databases`, `files_ftp_accounts`, `ssl_certs`) do not exist. `resellers` is `null` for resellers. Alerts are sorted danger, warning, info. `near_quota` = disk or bandwidth >= 90 % of the effective limit (package value, per-account override wins, 0 = unlimited); `ssl_expiring` = certificates ending within 14 days (only when the ssl module is installed; resellers see only certificates of own accounts); `mail_failed` is super admin only. Usage totals scan at most 20 000 accounts (`usage.truncated: true` beyond that); package limits are loaded once per request.

### Branding (SA)
| Method + path | Body / notes | Response |
|---|---|---|
| `GET /admin/settings/branding` | | `{ company_name, panel_name, short_name, tagline, logo_url, favicon_url, primary_color, support_email, support_url, footer_text, default_locale, login_message, logo: { set, type, size, updated_at }, favicon: { ... } }` (`type` = MIME type or `null`) |
| `PUT /admin/settings/branding` | partial: `company_name`(1-120) `panel_name`(1-60) `short_name`(1-20) `tagline`(<=160) `primary_color` (`#RRGGBB`, lowercased) `support_email` (or `""`) `support_url` (`http(s)://` or `""`) `footer_text`(<=300) `login_message`(<=500) | overview + `warnings[]` (e.g. colour too light for white button text) |
| `POST /admin/settings/branding/logo` and `/favicon` | `multipart/form-data`, field `file` | overview |
| `DELETE /admin/settings/branding/logo` and `/favicon` | | overview |
| `GET /api/branding/logo` and `/favicon` | **public**, no auth | image bytes, 404 when none |

Upload rules: type is detected from the bytes (client file name and content type ignored). Allowed: PNG, JPEG, WebP, ICO (favicon only), SVG (strict allow-list sanitiser, max 200 KB: DOCTYPE/ENTITY/CDATA, `<script>`, `<style>`, embedded images, `foreignObject`, event handlers and external references and unsafe attribute values are all rejected with 400 (nothing is silently stripped); HTML disguised as SVG -> 400; only the XML declaration and comments are removed, the stored file is exactly the validated markup). Size limits: logo 2 MB, favicon 512 KB (over the limit -> 400; a request body above the global multipart limit is cut off earlier with 413). Files: `<dataDir>/branding/logo.<ext>` and `favicon.<ext>` (mode 0640, atomic write, the other extensions are removed). Public responses carry the real content type, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`, `Cache-Control: public, max-age=300`, `ETag` (304 supported). After upload `branding.logo_url` / `favicon_url` = `/api/branding/<kind>?v=<hash>` and is exposed by `GET /api/auth/meta`; delete sets it to `null`.

### General settings (SA)
`GET /admin/settings/general` -> `{ default_locale, timezone, admin_email, panel_url, retention_audit_days, retention_command_days, retention_jobs_days, retention_outbox_days, locales: ["id","en"], timezones: [...] }`.
`PUT` partial body, same fields (no `locales`/`timezones`): `default_locale` `id|en`; `timezone` valid IANA name; `admin_email`; `panel_url` full `http(s)` URL without credentials (normalised to origin) or `""`; `retention_audit_days` 0-3650 (0 = keep forever); `retention_command_days|jobs|outbox` 1-3650. Returns the new view. In linux mode a timezone change runs `timedatectl set-timezone <tz>` first; on failure nothing is saved (500).

### Security policy (SA)
`GET /admin/settings/security` -> `{ min_password_length, login_max_attempts, lockout_minutes, require_2fa_staff, require_2fa_customers, session_ttl_hours, admin_ip_allowlist: [], allow_password_reset, current_ip, enforcement: { setting: "where enforced" } }`.
`PUT` partial: `min_password_length` 8-64, `login_max_attempts` 3-50, `lockout_minutes` 1-1440, `require_2fa_staff` bool, `require_2fa_customers` bool, `session_ttl_hours` 1-720, `admin_ip_allowlist` up to 100 IPs/CIDRs (deduplicated; **400 `current_ip_missing` if the caller's own IP is not included**), `allow_password_reset` bool. Response adds `impact: { staff_without_2fa, customers_without_2fa }` and `warnings[]`.
`POST /admin/settings/security/revoke-sessions` body `{ include_self?: false, user_id?: number }` -> `{ ok, revoked }`. Default revokes every session except the caller's; `user_id` limits it to that user (404 unknown user).

**Enforcement** (all active in both modes): `min_password_length` (self password change, account password), `login_max_attempts` + `lockout_minutes` (login, per user; per IP x4), `session_ttl_hours` (session creation + sliding expiry), `allow_password_reset` (forgot flow + `/auth/meta`), `admin_ip_allowlist` (staff sessions and API tokens: requests from other IPs are treated as unauthenticated, 401), `require_2fa_staff` / `require_2fa_customers` (users without 2FA get **403 `two_factor_required`** on every route except `/api/auth/*`, `/api/me/*`, `/api/meta`, `/api/branding/*` until they enrol; staff cannot disable their own 2FA while required). The UI must route a `two_factor_required` response to the 2FA enrolment page.

### Mail transport and outbox (SA)
| Method + path | Notes |
|---|---|
| `GET /admin/settings/mail` | `{ transport: "outbox|smtp|sendmail", smtp_host, smtp_port, smtp_secure, smtp_user, smtp_pass_set, from_address, from_name, simulated, outbox: { queued, sent, failed, simulated } }` — the password is never returned |
| `PUT /admin/settings/mail` | partial: `transport`, `smtp_host` (hostname/IP), `smtp_port` 1-65535, `smtp_secure`, `smtp_user`, `smtp_pass` (empty/omitted keeps the old one), `clear_smtp_pass`, `from_address`, `from_name` (no quotes or `<>`). `smtp` needs a host; a user needs a password. Returns the view |
| `POST /admin/settings/mail/test` | `{ to? }` (default: caller's email) -> `{ ok, to, status: "sent|failed|simulated", outbox_id, simulated, error, message }` |
| `GET /admin/settings/mail/outbox` | `?search=&status=queued|sent|failed|simulated&page&perPage` -> `{ items: [ { id, to_address, subject, status, error, created_at, sent_at } ], ...page }` |
| `GET /admin/settings/mail/outbox/:id` | full row including bodies |
| `POST /admin/settings/mail/outbox/:id/resend` | `{ ok, outbox_id, status }` (creates a new outbox row) |
| `DELETE /admin/settings/mail/outbox?olderThanDays=30&status=sent|failed|simulated` | purge, queued rows are never deleted -> `{ ok, deleted }` |

In sim mode a non-`outbox` transport never opens a connection: test mails are stored with status `simulated`.

### Notification rules (SA)
`GET /admin/settings/notifications` -> `{ items: [ { key, group: "account|domain|user|system", label, description, recipients: ["super_admin","reseller","owner"], default: Rule, rule: Rule } ] }` with `Rule = { enabled, panel, email, super_admin, reseller, owner }`. Events: `account.created`, `account.suspended`, `account.unsuspended`, `account.deleted`, `account.package_changed`, `domain.created`, `domain.deleted`, `user.created`, `job.failed`, `mail.failed`.
`PUT` body `{ "rules": { "<event>": { partial Rule } } }` (unknown event or a recipient not applicable to the event -> 400). `POST .../notifications/test` body `{ event? }` (default `job.failed`) sends a sample notice to the caller according to the rule -> `{ ok: true, sent: { panel, email } }` (delivered to the caller only).
Delivery: `panel` = in-panel notification (bell, core `notify`), `email` = mail via the configured transport in each recipient's language. Failed jobs and failed outbox mails are detected by a 60 s timer (the first run only records a baseline, no flood on start).

### Operation hooks (SA)
Scripts run when core events occur. A hook never blocks or fails the operation (also "before" events: `account.deleting`, `domain.deleting`, `user.deleting` run the script first, a failing script is only recorded).
| Method + path | Notes |
|---|---|
| `GET /admin/settings/hooks` | `{ items: [ { id, name, event, phase, script_path, timeout_seconds, enabled, last_run_at, last_status, last_exit_code, created_at, updated_at, script_ok, script_problem } ], events: [ { event, phase, label, variables } ], executes: bool, note }`. `script_ok` is checked live in linux mode and `null` in sim mode |
| `POST /admin/settings/hooks` | `{ name (1-80), event, script_path, timeout_seconds: 30 (1-300), enabled: true }` -> 201 hook. Max 100 (-> `limit_reached`); duplicate (event, script) -> 409 |
| `PUT /admin/settings/hooks/:id` | partial of the above, **no defaults**: omitted fields keep their stored value -> hook (404 unknown id) |
| `DELETE /admin/settings/hooks/:id` | also deletes run history |
| `POST /admin/settings/hooks/:id/test` | runs once with sample data (`KP_TEST=1`) -> `{ ok, run }` |
| `GET /admin/settings/hooks/runs` | `?hookId=&status=ok|failed|timeout|blocked|simulated&page&perPage` -> items `{ id, hook_id, hook_name, script_path, event, status, exit_code, duration_ms, output (<=8000 chars), simulated, is_test, context, created_at }`; the latest 100 runs per hook are kept |

Events (variables are passed as `KP_<NAME>` env vars): `account.created|suspended|unsuspended|package_changed|deleted` (after), `account.deleting` (before), `domain.created|deleted` (after), `domain.deleting` (before), `user.created` (after), `user.deleting` (before). Variables: account events `account_id account_username account_domain account_owner_id account_package_id account_status` (+ `reason` for suspended, `old_package_id new_package_id` for package_changed); domain events add `domain_id domain_name domain_type`; user events `user_id user_username user_role`. Also always `KP_EVENT`, `KP_PHASE` (`before|after`), `KP_TEST` (`0|1`) and the same data as JSON on **stdin** `{ event, phase, test, at, context }`. Values are stripped of control characters and truncated to 255 chars.

Script path rules (checked at create/update in every mode, strictly in linux mode): absolute, characters `A-Za-z0-9._+@-` and `/` only, no `.`/`..`, not under `/home /tmp /var/tmp /dev /proc /sys /run/user /var/www /mnt /media` or the configured home base (`KP_HOME_BASE`). Linux additionally requires: real path equals given path (no symlinks), regular file, **owned by root**, not group/other-writable (`mode & 022 == 0`), executable by owner, and every parent directory owned by root and not group/other-writable. Otherwise create -> 400 `unsafe_script`; at run time -> status `blocked` (not executed).
Execution (linux only): `execFile('timeout', ['--kill-after=5s', '<timeout_seconds>s', <script>])` as root, `cwd /`, no arguments to the script. Exit 0 = `ok`; 124 (SIGTERM after the timeout) or 137 (SIGKILL 5 s later, script ignored SIGTERM) = `timeout`; anything else = `failed`; stdout + stderr stored. Environment: the panel's process environment with **every inherited `KP_*` variable blanked** (`KP_SECRET`, `KP_ENV_FILE`, ...), `PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`, then `KP_EVENT`, `KP_PHASE`, `KP_TEST` and the context variables. Hooks of one event run sequentially in creation order. Sim mode: nothing is executed, a `simulated` run with an Indonesian note is recorded (and a row in `system_commands`).

### Audit log (staff, `settings.logs` for resellers)
Reseller scope = rows by the reseller, by own customers, or about accounts the reseller manages. Customers get 403.
| Path | Notes |
|---|---|
| `GET /admin/audit` | `?search=` (action/target/user/ip/details) `&user=` (username substring) `&userId=&action=` (exact or prefix: `email` matches `email.*`) `&accountId=&target=&ip=&from=&to=&sort=id|created_at|action|username&order=asc|desc` -> `{ items: [ { id, user_id, username, impersonator_id, account_id, account_username, action, target, details (object, secrets redacted), ip, created_at } ], ...page }` (newest first by default) |
| `GET /admin/audit/actions` | `{ items: [ { action, n } ], groups: [ { group, count } ] }` for filter dropdowns |
| `GET /admin/audit/:id` | one row (404 outside scope) |
| `GET /admin/audit/export` | same filters, CSV (`text/csv; charset=utf-8`, `Content-Disposition: attachment`, headers `X-Total-Rows`, `X-Truncated`), max 100 000 rows, cells starting with `= + - @` are prefixed with `'` (formula injection), itself audited. Columns: `id,waktu_utc,pengguna,user_id,impersonator_id,akun,aksi,target,ip,detail` |

### Command log (SA)
Records every system command the panel ran (or simulated).
| Path | Notes |
|---|---|
| `GET /admin/command-log` | `?search=&command=&accountId=&simulated=0|1&failed=0|1&from=&to=&sort=id|created_at|command|duration_ms&order&page&perPage` -> items `{ id, account_id, account_username, command, args[] (secrets masked), line, exit_code, ok, output (<=300 chars), simulated, duration_ms, created_at }` |
| `GET /admin/command-log/:id` | full output |
| `GET /admin/command-log/stats` | `{ total, last_24h, failed_24h, simulated, real, top_commands: [ { command, n, failed } ], oldest }` |
| `GET /admin/command-log/export` | CSV, same filters. Columns `id,waktu_utc,akun,perintah,exit_code,simulasi,durasi_ms,keluaran` |
| `DELETE /admin/command-log?olderThanDays=30` | `{ ok, deleted, message }` |

### Jobs (staff, `settings.logs` for resellers)
Reseller scope = jobs started by the reseller or belonging to accounts they manage; a foreign job id -> 404. Customers keep using core `GET /api/jobs/:id`.
| Path | Notes |
|---|---|
| `GET /admin/jobs` | `?search=&status=queued|running|done|failed|cancelled&type=&accountId=&from=&to=&page&perPage` -> `{ items: [ { id, type, title, status, progress, message, error, account_id, account_username, user_id, username, created_at, started_at, finished_at, duration_seconds, can_retry, can_cancel } ], summary: { queued, running, done, failed, cancelled }, ...page }` (summary ignores the status filter) |
| `GET /admin/jobs/types` | `{ items: [ { type, n } ] }` |
| `GET /admin/jobs/:id` | list item + `log` (text), `payload`, `result` (secrets redacted) |
| `POST /admin/jobs/:id/retry` | only `failed`/`cancelled` (else 409) -> **202** `{ job, retry_of, message }`; a new job with the original payload is enqueued under the caller. When the job belongs to an existing account the caller must still be able to access that account (core `loadAccount(write)`): a reseller who started the job but no longer manages the account gets 404, an API token bound to another account 403, a read-only token 403 |
| `POST /admin/jobs/:id/cancel` | only `queued` (running -> 409 "tunggu selesai", finished -> 409) -> `{ ok, job }` |
| `DELETE /admin/jobs?olderThanDays=30&status=done|failed|cancelled` | SA, prunes finished jobs only -> `{ ok, deleted }` |

### Health check — `GET /admin/health` (SA)
`{ status: "ok|warn|fail", summary: { ok, warn, fail }, generated_at, mode, checks: [ { key, group: "panel|system|services|security|config", status, title, detail, hint? } ] }`. Check keys: `database` (integrity), `disk`, `memory`, `load`, `job_queue` (stuck queued/running), `job_failures`, `commands`, `mail_transport`, `service_nginx|mariadb|postfix|dovecot|named|php<ver>-fpm`, `panel_cert` (when the ssl module is installed), `staff_2fa`, `ip_allowlist`, `failed_logins`, `hostname`, `server_ip`, `panel_url`, `audit_size`. Service checks run `systemctl is-active <unit>` via `sys.service` (simulated as active in sim mode). Texts are localized (Indonesian/English by the caller's locale). The `database` check (`PRAGMA quick_check`) is cached for 10 minutes because it scans the whole database.

### Configuration export / import (SA)
`GET /admin/config/export[?download=1]` (`download` must be `0|1|true|false`, else 400) -> `{ format: "krevia-config", version: 1, exported_at, panel_version, mode, settings: { <key>: value }, hooks: [...], secrets_omitted: ["mail.smtp_pass", ...], checksum }`. Contains branding texts, general/security/mail (without password)/notification settings and hooks; never images, secrets, users, accounts or the state of other modules. `checksum` = SHA-256 of the canonical JSON of `{settings, hooks}`. `?download=1` adds `Content-Disposition: attachment; filename="krevia-config-<date>.json"`.
`POST /admin/config/import` body `{ "config": <export document>, "apply": false }` -> `{ applied, dry_run, sections: [ { name, changes: [ { key, from, to } ], errors: [ ] } ], skipped: [ { key, reason } ], total_changes, errors }`. **Dry run by default**; with `apply: true` everything is validated first and nothing changes when any section has errors (400). Wrong `format`, newer `version`, missing `settings`, or a checksum mismatch (when a checksum is present) -> 400. Settings owned by other modules are listed under `skipped` and never written. A security section whose IP allowlist would lock the importer out -> 400. Re-importing the same file is a no-op (`total_changes: 0`). Validation done before anything is written also covers cross-field rules: a mail section with `transport: smtp` needs a host, and `smtp_user` without an SMTP password already stored on this server is an error (exports never carry the password); importing more hooks than the limit of 100 is an error. On apply the OS step (timezone, via the general section) runs first, then every database change (branding, security, mail, notification rules, hooks) is written in one transaction. Hooks are matched by (event, script_path): existing ones are updated, new ones created. Audited as `settings.config.import`. Rate limited (30/min).

## Background timers
| Timer | Interval | Action |
|---|---|---|
| `watch-failures` | 60 s (and at start) | Detects newly failed jobs / failed outbox mail and dispatches `job.failed` / `mail.failed` notices |
| `retention` | 6 h (and at start) | Deletes `audit_log` older than `retention_audit_days` (0 = keep), `system_commands`, finished `jobs`, non-queued `mail_outbox` per their retention days, and hook runs older than 90 days; audited as `settings.retention.prune` (system) when something was deleted |

## Audit actions written
`settings.branding.update|logo|favicon|logo_remove|favicon_remove`, `settings.general.update`, `settings.security.update|revoke_sessions`, `settings.mail.update|test|resend|outbox_purge`, `settings.notifications.update|test`, `settings.hook.create|update|delete|test`, `settings.audit.export`, `settings.command_log.export|prune`, `settings.job.retry|cancel|prune`, `settings.config.export|import`, `settings.retention.prune`.

## Core changes made for this module
`server/src/core/auth.ts`: (1) `security.admin_ip_allowlist` is enforced in `authenticate` for non-customer users (sessions and API tokens); (2) `security.require_2fa_staff` / `require_2fa_customers` are enforced in `requireUser` (403 `two_factor_required`, exempt: `/api/auth|me|meta|branding`).

## Linux requirements

The module is mostly application logic inside the panel process (runs as root, `KP_MODE=linux`). It needs very little from the OS.

| Item | Details |
|---|---|
| apt packages | none beyond the panel base (`systemd` for `systemctl`/`timedatectl`, `tzdata`, `coreutils` for `timeout`). Optional for the status checks: the services of the other modules (`nginx mariadb-server postfix dovecot-core bind9 php8.5-fpm`) |
| Services | none created by this module. Health reads `systemctl is-active` of `nginx mariadb postfix dovecot named php<default_php>-fpm` (on Ubuntu 26.04 BIND runs as `named.service`; `bind9` is only an alias) |
| Files / dirs written | `<dataDir>/branding/{logo,favicon}.<ext>` (mode 0640, dir created on demand; `<dataDir>` default `/var/lib/krevia`). Everything else is stored in the panel SQLite database (tables `settings_hooks`, `settings_hook_runs`; keys `panel`, `notification_rules`, `settings_state` in `settings`) |
| Commands run | `timedatectl set-timezone <IANA zone>` (General settings, only when the timezone changes); `systemctl is-active <unit>` (health); hook scripts as `timeout --kill-after=5s <N>s <script>` (absolute path, no arguments, stdin JSON). Commands are allow-listed: `timedatectl` and `systemctl` by core, `timeout` by this module |
| One-time installer steps | create `/etc/krevia/hooks` (`install -d -m 0755 -o root -g root /etc/krevia/hooks`) as the recommended hook directory (`/usr/local/sbin` also works); make sure `/etc/krevia`, `/usr/local/sbin` and every parent are root-owned and not group/other-writable; ensure `<dataDir>` is writable by the panel (root); `timedatectl` must work (systemd-timedated) |
| Hook requirements | script owned by root, mode 0700/0755, shebang present, no symlinks, root-owned parents |
| Firewall | none. Outgoing SMTP port configured in Mail settings (587/465/25) must be allowed outbound when `transport = smtp` |
| Reverse proxy | the panel nginx vhost must forward `/api/branding/*` like the rest of `/api` and allow request bodies up to 3 MB on `/api/admin/settings/branding/*` |
| Logrotate | not needed; retention is handled by the panel (`retention_*` settings) |

## Sim-mode behaviour
- Everything works against the SQLite database and `<dataDir>/branding`; no OS is touched.
- General: a timezone change records a simulated `timedatectl` row in `system_commands` and is saved.
- Hooks: scripts are never executed; each trigger and test creates a `settings_hook_runs` row with status `simulated` and a simulated `system_commands` row; `executes: false` and a localized `note` are returned by `GET /admin/settings/hooks`. Path syntax is validated, file ownership checks are skipped (`script_ok: null`).
- Mail: with `smtp`/`sendmail` transport the test mail is stored in `mail_outbox` as `simulated`; no network connection is opened.
- Health: services are reported active (simulated); `mode: "sim"`.
- Seed (demo): Indonesian audit entries, command log rows, finished/failed jobs, outbox mails, two sample hooks with runs, notifications for the admin and the demo owner, and branding texts.
