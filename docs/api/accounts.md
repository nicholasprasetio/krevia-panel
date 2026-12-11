# Module `accounts` — Hosting accounts & packages

Server module `server/src/modules/accounts/` (files: `index.ts` customer routes + search providers, `admin.ts` admin account routes, `packages.ts` package routes, `service.ts` shared logic, `password.ts`, `seed.ts`, `schema.sql`). All paths are prefixed with `/api`. Auth: session cookie `kp_sid` or `Authorization: Bearer kp_...`. JSON bodies. Messages are bilingual (`{id,en}` internally, localized in responses).

## Conventions

- **Errors**: `{ "error": { "code": "validation|not_found|forbidden|conflict|limit_reached|account_suspended|...", "message": "<localized>", "fields": { "field": "msg" }, ...extra } }`. Status: 400 validation, 403 forbidden, 404 not found / out of scope, 409 conflict, 403 reseller limit (code `limit_reached`), 423 suspended account write.
- **Access**: `:accountId` (customer area) uses `loadAccount`: a customer on a foreign account gets **404**; staff are limited by reseller scope (`accounts.reseller_id = admin.id`), out of scope = 404; customer writes on a suspended account = **423**. `/api/admin/*` needs role `super_admin` or `admin` (reseller); a customer gets **403**.
- **Lists**: `?page=1&perPage=25&search=&sort=&order=asc|desc&status=` -> `{ items, total, page, perPage, pages }` (perPage max 200). Search = case-insensitive substring.
- **Warnings**: mutating account endpoints return `warnings: [...]` (non-fatal errors from other modules reacting to core events such as DNS/SSL/mail cleanup). Show as a toast list.
- Every mutation writes an audit entry (`accounts.*`, `packages.*`).
- Booleans accept `true|false|1|0|"1"|"true"`.

### Permissions

| Key | Needed for | Default |
|---|---|---|
| `accounts.create` | POST `/admin/accounts` | admin (reseller) |
| `accounts.edit` | PATCH account, shell, rebuild | admin |
| `accounts.suspend` | suspend, unsuspend, bulk suspend/unsuspend | admin |
| `accounts.terminate` | DELETE account | admin |
| `accounts.password` | change system password (admin route) | admin |
| `accounts.package` | change package, bulk change_package | admin |
| `accounts.limits` | PUT limit overrides | admin |
| `accounts.impersonate` | `links.impersonate` is non-null | super admin / granted |
| `packages.manage` | create/update/delete/clone/reorder packages | admin |
| `customers.manage` | create a new customer inside the create-account wizard (`new_owner`) | admin |

A super admin has every permission. Reseller limits (`users.limits`): `max_accounts`, `disk_mb`, `bandwidth_mb`, `overselling`, `allowed_packages[]`. Without `overselling`, the sum of disk/bandwidth of all the reseller's accounts (package limit + overrides; unlimited counts as exceeding) may not exceed the cap; breach = **403** `limit_reached`. A super admin may bypass with `ignore_reseller_limits: true`; a reseller never can.

## Objects

**Account contract** (`GET /accounts/:accountId`, MODULE_GUIDE section 3)
```json
{ "id": 1, "username": "kreviademo", "primary_domain": "kreviademo.id", "status": "active|suspended|provisioning|error",
  "suspend_reason": null,
  "owner": { "id": 4, "username": "demo", "name": "Demo Pelanggan", "email": "demo@..." },
  "reseller": { "id": 2, "username": "nusantara", "name": "..." } , "package": { "id": 2, "name": "Premium" },
  "php_version": "8.5", "allowed_php_versions": ["8.5"], "ip_address": "203.0.113.20", "home_dir": "/home/kreviademo",
  "shell_access": false, "created_at": "...", "next_due_date": "2027-01-06",
  "limits": { "disk_mb": 25600, "bandwidth_mb": 256000, "inodes": 600000, "max_domains": 10, "...every LIMIT_KEY": 0 },
  "usage": { "disk_mb": 1210, "inodes": 18000, "bandwidth_mb": 5400, "domains": 2, "subdomains": 4, "aliases": 0, "email_accounts": 5, "databases": 3, "...other modules' usage providers": 0 },
  "features": ["domains", "email", "..."],
  "server": { "hostname": "server1.krevia.id", "ns1": "ns1.krevia.id", "ns2": "ns2.krevia.id" } }
```
`limits` = package limits with account overrides applied; `0` = unlimited. `features` = every registered feature key minus the package's `disabled_features`. `reseller` is `null` when the account belongs directly to the server owner.

**Admin detail** = contract plus:
```json
{ "notes": "...", "overrides": { "disk_mb": 40960 }, "limit_sources": { "disk_mb": "override", "bandwidth_mb": "package", "...": "package" },
  "uid": 1001, "gid": 1001, "suspended_at": null, "billing_cycle": "monthly", "usage_updated_at": "...",
  "package_detail": { "...Package" },
  "domains": [ { "id": 1, "name": "kreviademo.id", "type": "primary", "parent_id": null, "document_root": "public_html", "php_version": null, "ssl_enabled": true, "status": "active" } ],
  "links": { "hosting": "/hosting/1", "impersonate": "/api/auth/impersonate/4 | null" } }
```
`links.hosting` = the customer-side route ("open hosting panel"). `links.impersonate` is the auth-module endpoint ("log in as owner"; null without permission). Call it with **POST** (`POST /api/auth/impersonate/:userId`, owned by the auth module); it is not a navigable GET link.

**List item** (customer and admin lists)
```json
{ "id": 1, "username": "kreviademo", "primary_domain": "kreviademo.id", "status": "active", "suspend_reason": null, "suspended_at": null,
  "owner": { "id": 4, "username": "demo", "name": "...", "email": "..." }, "reseller": { "id": 2, "username": "...", "name": "..." } ,
  "package": { "id": 2, "name": "Premium" }, "php_version": "8.5", "ip_address": "...", "shell_access": false,
  "disk_used_mb": 1210, "disk_limit_mb": 25600, "inodes_used": 18000, "bandwidth_used_mb": 5400, "bandwidth_limit_mb": 256000,
  "usage_updated_at": "...", "billing_cycle": "monthly", "next_due_date": "2027-01-06", "created_at": "..." }
```
(`reseller` and `package` may be `null`.)

**Package**
```json
{ "id": 2, "owner_id": null, "name": "Premium", "description": "...", "disk_mb": 25600, "bandwidth_mb": 256000, "inodes": 600000,
  "max_domains": 10, "max_subdomains": 100, "max_aliases": 20, "max_email_accounts": 100, "email_quota_mb": 3072, "max_email_forwarders": 200,
  "max_mailing_lists": 10, "max_emails_per_hour": 750, "max_databases": 40, "max_ftp_accounts": 20, "max_cron_jobs": 30, "max_apps": 5, "max_backups": 10,
  "cpu_percent": 300, "memory_mb": 3072, "max_processes": 180, "io_weight": 150,
  "shell_access": true, "disabled_features": ["terminal"], "php_versions": ["8.5"], "price_monthly": 69000, "price_yearly": 690000,
  "is_public": true, "sort_order": 25, "created_at": "...", "updated_at": "...",
  "scope": "global|reseller", "owner": null, "accounts_count": 12, "editable": true }
```
Limits: `0` = unlimited (`io_weight` 0 = system default, else 1-10000). `php_versions` empty = all installed versions. `disabled_features` = feature keys switched off (feature list editor). Prices are IDR integers.

## Customer endpoints (any role, scoped)

| Method & path | Notes |
|---|---|
| `GET /accounts` | Own accounts (staff: accounts in their scope; an API token bound to one account lists only that account). Query: list params, `status`, `package_id`. Sort keys: `created, username, domain, status, disk, bandwidth, disk_pct, due, package, owner, reseller` (default `domain`). Returns list items. |
| `GET /accounts/:accountId` | Account contract. |
| `POST /accounts/:accountId/password` | Body `{ "password"?, "generate"?: true, "current_password" }`. Customers must send their own panel password as `current_password` (not required when staff impersonates). Provide `password` OR `generate:true`. Returns `{ ok, password? (only when generated), warnings }`. Rate limit 30 / 15 min. Policy: min length from settings, must not contain the username (unless >=14 chars). 423 when suspended. |

## Admin: accounts (`/admin/accounts`)

| Method & path | Perm | Body / query -> response |
|---|---|---|
| `GET /admin/accounts` | staff | List params + `status`, `package_id`, `owner_id`, `php_version`, `reseller_id` (super admin; `none` = no reseller). Default sort `created desc`. -> list items |
| `GET /admin/accounts/stats` | staff | `{ total, by_status:{active,suspended,provisioning,error}, disk_used_mb, bandwidth_used_mb, near_disk_quota (>=90%), by_package:[{package_id,name,count}], reseller? (admin only: capacity) }` |
| `GET /admin/accounts/meta` | staff | Wizard data (`?reseller_id=` for super admin): `{ server:{ip_address,php_versions,default_php,hostname,ns1,ns2}, ips:[{address,is_shared,available,account_id,note}], packages:[Package + allowed_php_versions] (assignable only), password_policy:{min_length}, can:{create,edit,suspend,terminate,password,package,limits,impersonate,manage_customers,change_reseller}, resellers:[{id,username,name,company,capacity}] (super admin) \| reseller: capacity (admin) }`. `capacity` = `{ limits:{max_accounts,disk_mb,bandwidth_mb,overselling}, allocated:{accounts,disk_mb,bandwidth_mb,unlimited_disk,unlimited_bandwidth}, remaining:{accounts,disk_mb,bandwidth_mb} }` (`null` remaining = unlimited). |
| `GET /admin/accounts/owners` | staff | Customer picker. `?search=&reseller_id=` -> `{ items:[{id,username,name,email,company,reseller_id,account_count}] }` (max 30; active customers only; a reseller sees his own customers). |
| `GET /admin/accounts/suggest-username` | staff | `?domain=example.id` -> `{ username, valid:true, available:true }`; or `?username=abc` -> `{ username, valid, available, reason }`. Username rules: 3-16 chars, `[a-z][a-z0-9]`, not reserved. |
| `POST /admin/accounts` | `accounts.create` | Create wizard. Body: `domain` (req), `package_id` (req), exactly one of `owner_id` \| `new_owner:{username,email,name,password?,phone?,company?}` (needs `customers.manage`), `username?` (default auto), `reseller_id?` (super admin; default = the owner's reseller / acting reseller), `password?` (default generated), `php_version?`, `shell_access?` (default package), `ip_address?` (must be registered; dedicated IPs exclusive), `notes?`, `next_due_date? (YYYY-MM-DD)`, `billing_cycle?`, `send_welcome?` (default true), `send_credentials?` (include passwords in the welcome mail), `ignore_reseller_limits?`. -> **201** `{ account: AdminDetail, password: "<generated or null>", owner_created: {id,username,password:null\|"<generated>"}\|null, warnings }`. Errors: 409 domain/username taken, 403 limit_reached, 400 validation/package not assignable. Rolls back everything (and a freshly created customer) on failure. |
| `POST /admin/accounts/bulk` | suspend/unsuspend: `accounts.suspend`; change_package: `accounts.package` | `{ action: "suspend"\|"unsuspend"\|"change_package", ids:[1..100], reason?, package_id?, force?, clear_overrides?, ignore_reseller_limits? }` -> `{ action, results:[{id,username,ok,error?}], succeeded, failed }` (always 200; per-item failures in `results`). |
| `GET /admin/accounts/:id` | staff | Admin detail. |
| `GET /admin/accounts/:id/domains` | staff | `{ items:[domain rows] }` |
| `GET /admin/accounts/:id/activity` | staff | Paged audit entries of the account: `{ items:[{id,user_id,username,impersonator_id,action,target,details,ip,created_at}], ... }` |
| `GET /admin/accounts/:id/commands` | super admin | Paged `system_commands` log: `{ items:[{id,command,args,exit_code,output,simulated,duration_ms,created_at}] }` |
| `PATCH /admin/accounts/:id` | `accounts.edit` | Any of: `notes` (null clears), `ip_address`, `owner_id`, `reseller_id` (super admin only; null = none), `primary_domain`, `php_version` (must be allowed by the package), `next_due_date` (null clears), `billing_cycle`, `ignore_reseller_limits`. -> `{ account, warnings }`. Moving owner/reseller re-parents the customer when the account is their only tie; 409 if the customer has accounts under another reseller or the package belongs to another reseller. IP/PHP change rebuilds the web config and reverts on failure. 409 while `provisioning`. |
| `POST /admin/accounts/:id/suspend` | `accounts.suspend` | `{ reason?, notify_owner? (default true) }` -> `{ account, warnings }` |
| `POST /admin/accounts/:id/unsuspend` | `accounts.suspend` | `{ notify_owner? }` -> `{ account, warnings }`. **Suspension lock**: when the latest suspension of the account was done by a super admin (also while impersonating), a reseller gets **403** `forbidden`; only a super admin can lift it. The same rule applies per item in bulk `unsuspend`. |
| `DELETE /admin/accounts/:id` | `accounts.terminate` | Body (or query) `{ "confirm": "<username>" }` required, else 400 with `fields.confirm`. Irreversible: files, mail, databases, DNS removed. -> `{ ok:true, warnings }`. Audit entry survives with `account_id = null`. |
| `GET /admin/accounts/:id/package-check` | staff | `?package_id=<id, required>&clear_overrides=` (400 when `package_id` is missing/not a positive integer or the package is not visible) -> `{ ok, direction:"upgrade\|downgrade\|same\|new", violations:[{key,usage_key,usage,limit}], reseller:{ok,error?}\|null, php_version_will_change, from:{id,name}\|null, to:{id,name}, can_assign }` — use before the change dialog. |
| `POST /admin/accounts/:id/package` | `accounts.package` | `{ package_id, force?, clear_overrides?, ignore_reseller_limits? }` -> `{ account, warnings, php_version_changed:"8.4"\|null, unchanged }`. 409 `violations` when current usage exceeds the new limits and `force` is not set. Reseller capacity re-checked. PHP version moves to an allowed one if the old one is not allowed. |
| `POST /admin/accounts/:id/password` | `accounts.password` | Same body/response as the customer endpoint; no `current_password` needed. Optional `panel_too: true` also makes it the owner's panel login password (owner must be a customer; a reseller only for its own customers, else 400 `fields.panel_too` and nothing changes); ends the owner's sessions and API tokens. Response adds `panel_too`. |
| `POST /admin/accounts/:id/shell` | `accounts.edit` | `{ enabled }` -> `{ account }` |
| `GET /admin/accounts/:id/limits` | staff | `{ overrides:{}, package:{...limits}\|null, effective:{...limits} }` |
| `PUT /admin/accounts/:id/limits` | `accounts.limits` | `{ overrides: { "disk_mb": 40960, "max_databases": null, "shell_access": 1 }, ignore_reseller_limits? }`. Replaces the whole override set; `null` values remove an override. Keys: every limit key + `shell_access`. Reseller capacity enforced. -> `{ account, warnings }` |
| `POST /admin/accounts/:id/rebuild` | `accounts.edit` | Re-applies quota/cgroup limits, vhost and PHP pool; clears `error` status. -> `{ account }` |

## Admin: packages (`/admin/packages`)

Visibility: super admin sees all; a reseller sees his own packages (editable) plus global public packages (read-only, filtered by `limits.allowed_packages` when set). Editing a global package as a reseller = 403 (use clone).

| Method & path | Perm | Body / query -> response |
|---|---|---|
| `GET /admin/packages` | staff | List params + `scope=global\|mine\|reseller`, `owner_id` (super admin), `public=1`. Sort keys `name, disk, price, created, order, accounts` (default `order` = `sort_order` ascending, then name). Items = Package with `editable`. For a reseller, `accounts_count` counts only **his own** accounts (also on global packages); for the super admin it counts all accounts. |
| `GET /admin/packages/features` | staff | Feature list editor data: `{ groups:[{key, features:[{key,label,description}]}], limits:[{key,group,unit,label:{id,en}}], php_versions, default_php }`. Render one toggle per feature; toggled-off keys go into `disabled_features`. |
| `POST /admin/packages` | `packages.manage` | Body: `name` (req, 2-60) + any Package field above (`owner_id` super admin only; resellers always own). -> **201** Package. 409 duplicate name per owner; 400 unknown feature key / PHP version not installed; 403 limit_reached when a reseller package exceeds the reseller's own caps (without overselling). |
| `PUT /admin/packages/order` | `packages.manage` | `{ ids:[...] }` -> `{ ok, updated }` (sets `sort_order` 0,10,20...; ignores packages you cannot edit). |
| `GET /admin/packages/:id` | staff | Package (404 when not visible; `accounts_count` scoped as in the list). |
| `PATCH /admin/packages/:id` | `packages.manage` | Partial Package -> Package (+ `applied`). On a reseller-owned package, raising `disk_mb`/`bandwidth_mb` (or making it unlimited) is refused with **403** `limit_reached` when the accounts already using it would push the reseller's total allocation over `users.limits` (without `overselling`); lowering is always allowed. Changed limits/PHP/features/shell are re-applied to every account using it: <=25 accounts synchronously (`applied:{applied,failed:[{id,error}]}`), more via background job `accounts.package.reapply` (`applied:{job:{id}}`). |
| `DELETE /admin/packages/:id` | `packages.manage` | `?move_to=<packageId>` (or body; must be a positive integer, else 400). 409 `{accounts_count, can_move:true}` when accounts still use it and no `move_to`; with `move_to` accounts are moved first (stops at the first failure, package is kept). -> `{ ok, moved }` |
| `POST /admin/packages/:id/clone` | `packages.manage` | `{ name?, owner_id? }` -> **201** Package (default name "<name> (salinan)"; clone of a global package by a reseller becomes his own, private). |
| `GET /admin/packages/:id/accounts` | staff | Accounts using the package (list params, scoped) -> list items. |

## Search providers

| Type | Matches | Result |
|---|---|---|
| `account` | username, primary domain, owner name/username, any domain of the account (scoped; min 2 chars) | `{type:"account", title:<domain>, subtitle:"user · package · owner · ditangguhkan", url:"/admin/accounts/:id" (staff) \| "/hosting/:id" (customer)}` |
| `package` | name (staff only) | `{type:"package", title:<name>, subtitle:"Paket hosting · 25600 MB", url:"/admin/packages/:id"}` |

## Events emitted (via core provisioning)
`account.created`, `domain.created`, `account.updated` (`changes`), `account.suspended`, `account.unsuspended`, `account.deleting`, `account.deleted`, `account.package_changed`, `account.password_changed`, `user.created` (new owner). Other modules react (DNS zone, mail domain, SSL, quotas, backups, billing).

## Linux requirements

Target Ubuntu 26.04 LTS, panel runs as root, `KP_MODE=linux`. Panel never edits `/etc/passwd` directly; it only runs the commands below.

**apt packages**: `passwd` (useradd/usermod/userdel/chpasswd; preinstalled), `procps` (pkill), `quota` (setquota, quotacheck, quotaon), `systemd`, `nginx`, `php8.5-fpm` (+ other installed PHP-FPM versions listed in `server.php_versions`), `libc-bin` (getent).

**One-time installer steps**
1. Enable user quotas on the filesystem that holds `/home`: add `usrquota` to its mount options in `/etc/fstab` (ext4; on XFS use `uquota`), `mount -o remount /home`, then `quotacheck -cugm /home` (ext4) and `quotaon -v /home`; make sure `quota.service`/`quotaon` is enabled at boot (`systemctl enable --now quota`). If quotas are unavailable `setquota` fails softly (`allowFail`) and accounts still work, but disk limits are then enforced only by the metrics module's usage checks.
2. Ensure group `www-data` exists (nginx runs as it; docroot is group `www-data` so nginx can read).
3. systemd must run user slices (default). The panel writes drop-ins and runs `systemctl daemon-reload`; limits apply from the user's next login/process start (`systemctl set-property` is not used).
4. `/etc/nginx/sites-enabled/`, `/var/log/krevia/domains/`, `/etc/php/<v>/fpm/pool.d/` must exist and be writable by root (created by the nginx/php-fpm packages and the installer).
5. No firewall ports are opened by this module (80/443 by webserver/ssl module).

**Per-account layout and commands (create)**
| Step | Command / file |
|---|---|
| user | `useradd --create-home --home-dir /home/<u> --shell /usr/sbin/nologin --user-group --comment "Krevia <domain>" <u>` (`/bin/bash` when shell enabled) |
| password | `chpasswd` (stdin `user:pass`, logged as sensitive/redacted) |
| home | `/home/<u>` mode `0711` owner `<u>`; subdirs `logs` `0750`, `tmp` `0700`, `.krevia` `0700`, `backups` `0700`; `public_html` mode `2750` owner `<u>:www-data` with a welcome `index.html` `0644` |
| quota | `setquota -u <u> <kb> <kb> <inodes> <inodes> -a` (`0` = unlimited) |
| cgroup limits | `/etc/systemd/system/user-<uid>.slice.d/50-krevia.conf` (`[Slice]` with `CPUQuota=`, `MemoryMax=`, `TasksMax=`, `IOWeight=`; header `# Managed by Krevia Panel`), then `systemctl daemon-reload` |
| DNS zone | via dns module (`dns.createZone`) |
| web | `/etc/nginx/sites-enabled/kp-<domain>.conf` (validated with `nginx -t`, reload, previous file restored on failure), `/etc/php/<ver>/fpm/pool.d/kp-<user>.conf` (pool `[kp-<user>]`, socket `/run/php/kp-<user>-<ver>.sock`, `php<ver>-fpm` reload) |

| Operation | Commands |
|---|---|
| suspend | `usermod --lock <u>` + `usermod --expiredate 1 <u>` (lock alone does not stop SSH public-key logins; unsuspend clears both), `pkill -KILL -u <u>`, vhost rebuilt to serve the suspended page (HTTP 503) |
| unsuspend | `usermod --unlock <u>`, vhost rebuilt |
| change package | recompute quota + slice drop-in (`setquota`, `daemon-reload`), rewrite PHP pools (`php<v>-fpm` reload) |
| set shell | `usermod --shell /bin/bash\|/usr/sbin/nologin <u>` (SSH login additionally requires the security module's sshd rules) |
| change password | `chpasswd` |
| change PHP / IP / primary domain | web config rebuild (pool move to the new version's `pool.d`, old pool removed; vhost rewritten) |
| terminate | `account.deleting` event, remove vhosts and pools, DNS zones, slice drop-in, `pkill -KILL -u <u>`, `userdel --remove <u>`, remove `/home/<u>` if still present |

All operations are idempotent: re-running create after failure is safe (rollback removes web config and the DB row; a pre-existing Linux user makes the username unavailable), `rebuild` re-applies everything for an account in `error` state. Usernames are checked against `getent passwd` as well as the database (no collisions with system users).

## Sim-mode behaviour (`KP_MODE=sim`, default on Windows/dev/demo)
- No real command runs: every command above is recorded in `system_commands` (`simulated=1`, visible to the super admin via `GET /admin/accounts/:id/commands`), files (home layout, welcome page, nginx vhost, PHP pool, slice drop-in) are written into the sandbox (`data/sandbox/...`) via `sys`, uid/gid = `1000 + account id`.
- Passwords are validated and acknowledged but never stored in the sandbox. Mail (welcome email) goes to the mail outbox.
- Everything else (limits, reseller capacity, bulk actions, package re-apply, search) behaves identically to Linux mode.

## Demo seed
`seed(ctx)` adds packages (Premium, Trial 7 Hari, a reseller package "Nusantara UMKM Plus"), several Indonesian demo tenants under the demo reseller and customers (`ctx.accounts[0]` = `kreviademo`, owned by customer `demo`), notes, overrides, usage figures, due dates and an activity trail. Idempotent.

## Security hardening (reseller power)

- **Domain policy on account creation.** `POST /admin/accounts` (and the backup "restore terminated account" / cPanel import routes in `backups`) run `assertDomainAssignable`: the panel hostname, name servers, special-use suffixes and the domain blocklist answer `403 domain_blocked`; a name below a domain that belongs to another account answers `409 domain_foreign_parent`. Only a super admin bypasses this.
- **Resource ceilings.** For a reseller (role `admin`) the keys `cpu_percent`, `memory_mb`, `max_processes`, `inodes`, `max_emails_per_hour` may not be `0` (= unlimited) nor exceed the server-wide ceiling (`io_weight` only the ceiling; `0` = system default). Violations answer `403` (limit error) on `PUT /admin/accounts/:id/limits` (`overrides`), `POST /admin/packages` and `PATCH /admin/packages/:id`. Super admins are not limited.
- `GET /admin/settings/reseller-ceilings` / `PUT /admin/settings/reseller-ceilings` (super admin only) read / patch the ceilings `{ cpu_percent, memory_mb, max_processes, inodes, max_emails_per_hour, io_weight }` (defaults 400, 16384, 1000, 5000000, 2000, 1000). Stored in the `reseller_ceilings` setting.
- **Shell access.** Enabling shell (`POST /admin/accounts/:id/shell {enabled:true}`, a `shell_access` override, `shell_access` on a reseller package, `shell_access:true` on account creation) needs the new reseller privilege `accounts.shell` (not granted by default; super admins always may). Disabling is always allowed. Otherwise `403`.
