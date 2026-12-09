# backups — Account backups, schedules, destinations, restore & cPanel import

Module `backups` (`server/src/modules/backups/`). Hosting area `/api/accounts/:accountId/backups/...`, admin area `/api/admin/backups/...`.
Conventions of `MODULE_GUIDE.md` apply (JSON, errors `{ "error": { "code", "message", "fields?" } }`, lists `{ items, total, page, perPage, pages }`, long work = job `202 { job }`, dates `YYYY-MM-DD HH:MM:SS` UTC). Poll jobs with `GET /api/jobs/:id` (`status`, `progress`, `message`, `log`, `result`, `error`; job errors are Indonesian text).

## Concepts

- **Backup** = one `tar.gz` per account stored on the server under `KP_BACKUP_DIR` (`/var/backups/krevia/<accountId>/<user>-<type>-<YYYYMMDD-HHMMSS>-<rand>.tar.gz`, root, 0600). Layout: `manifest.json` (first member: account, domains, DNS zones+records, mailboxes with password hashes, forwarders, database list + grants), `databases/<engine>-<name>.sql` (plain dumps via `databases` `dumpDatabase`), `homedir/…` (home incl. mail, numeric owners preserved). Excluded from `homedir`: top-level `backups/`, `tmp/`, `logs/` + user `excludes`.
- **Types** (`type`): `full` (files+mail+databases+DNS+metadata), `files` (home without `mail/`), `databases`, `email` (`homedir/mail` + mailbox/forwarder metadata), `dns` (zones only).
- **Kinds** (`kind`): `manual` (customer/staff on demand), `scheduled` (created by a policy), `uploaded` (customer uploaded an own archive), `import` (reserved). `manual` + `uploaded` count against package limit `max_backups` (customers only; staff bypass); scheduled backups never count.
- **Visibility**: scheduled backups have `customer_visible` = policy `allow_customer_restore`. Invisible backups answer 404 to customers (staff see all).
- **Destinations**: `local` (path on the server), `sftp` (SSH key + rsync/scp), `s3` (S3-compatible, AWS SigV4 implemented natively, multipart upload > 100 MB with 64 MB parts). A policy copies each archive to its destination after creating it (`keep_local=false` deletes the local copy; the backup stays restorable/downloadable — the archive is fetched back into `.cache/` on demand and removed afterwards).
- **Secrets** (S3 secret key, SSH private key) are AES-256-GCM sealed in `backup_destinations.secrets` (key derived from the panel secret) and never returned by the API. `GET` shows `has_secret` and, for SFTP, the public key.
- **Restores never touch other accounts**: files are extracted to a root-owned staging dir, sanitised (devices/escaping symlinks removed, setuid stripped), handed to the account and copied into the home **as the account uid/gid** (`cp -a`); database names must start with `<username>_`; DNS zones/domains must belong to the account. One backup/restore per account at a time (409 otherwise).
- **Untrusted archive content**: uploaded archives and cPanel tarballs are treated as hostile. Mailbox/forwarder rows are rebuilt from a validated local part + a domain **owned by the account** (address in the manifest is ignored), password hashes must be one `{SCHEME}value` passwd-file field (printable ASCII, no `:`/whitespace; otherwise the mailbox is restored with login disabled and a warning), forwarder destinations must be email addresses or `@domain` (max 20); domain names must pass `zDomain` and document roots may only contain `A-Z a-z 0-9 . _ @ + ~ -` segments (invalid domains are skipped, invalid docroots fall back to the default) — nothing from an archive can reach nginx/BIND/Postfix/Dovecot configs unvalidated. SQL dumps run through the confined `databases` restore (no `USE other_db`). Re-created addon/sub/alias domains always pass the core registration policy (`createDomain` without `skipPolicy`, also for super-admin restores and cPanel imports): the panel hostname, ns1/ns2, blocklisted names and names under another account's domain are skipped with a warning; domains the account still owns are not re-created at all. Only the new account's primary domain follows `prepareNewAccount` (super-admin override allowed).
- **Orphans**: when an account is terminated its backups survive (`account_id = null`, `orphaned_at` = termination time, `username`/`primary_domain` kept) and can recreate the account. Purged `orphan_retention_days` after the termination (`orphaned_at`). Recreating the account re-links the chosen backup plus the other orphan backups of the **same** terminated account (same username and same original owner) and moves their `owner_id`/`reseller_id` to the new account.
- Permissions: `backups.manage` (default on for resellers: policies/runs/backups/restores of their own accounts, restoring terminated accounts of their customers), `backups.import` (default off: cPanel import into new accounts). Read-only API tokens can call every `GET` but get 403 on any mutation. Feature key `backups` (package can disable). Usage provider `backups`. Settings key `backups` (below).
- Audit actions: `backups.create|delete|download|upload|restore|restore_files|restore_database|restore_account|credentials_reveal|policy_create|policy_update|policy_delete|policy_run|destination_create|destination_update|destination_delete|destination_test|settings|import|import_upload|import_delete|import_fetch` (+ system `backups.created|restored|run`).

### Settings (`GET/PUT /admin/backups/settings`, super admin)
```json
{ "enabled": true, "min_free_mb": 1024, "notify_on_failure": true, "notify_email": "", "default_retention": 7, "import_max_gb": 100, "orphan_retention_days": 30 }
```
`enabled=false` blocks customer-initiated backups (403; staff can still create backups) **and pauses all scheduled policy runs** (the scheduler keeps moving `next_run_at`; "run now" still works); `min_free_mb`: new backups, uploads and import uploads fail (500) when the backup volume has less free space; `PUT` takes any subset.

## Objects

**Backup**
```json
{ "id": 12, "account_id": 1, "username": "kreviademo", "primary_domain": "krevia-demo.id", "type": "full", "kind": "manual", "status": "ready",
  "size_bytes": 4812931, "sha256": "…", "note": "Sebelum update tema", "error": null, "customer_visible": true,
  "includes": { "files": true, "mail": true, "dns": true, "databases": [ { "engine": "mysql", "name": "kreviademo_toko" } ], "domains": ["krevia-demo.id"], "mailboxes": 3 },
  "has_local": true, "has_remote": false, "remote_state": "none", "destination": null, "created_at": "…", "finished_at": "…" }
```
`status`: `creating|ready|failed`. `remote_state`: `none|uploaded|failed`. Staff views add `policy_id, run_id, created_by, remote_error, orphan, owner_id, reseller_id`. Server file paths are never exposed.

**Restore** `{ id, backup_id, account_id, username, kind (full|files|databases|email|dns|file|database|account|import), items, status (queued|running|done|partial|failed), job_id, result, has_credentials, requested_by, created_at, started_at, finished_at, log? }` — `result`: `{ files:{copied,skipped}, databases:[{name,ok,error?}], mail:{mailboxes,forwarders}, dns:{zones,records}, domains:{created,skipped}, warnings:[string] }`.

**Destination** `{ id, name, type, config, has_secret, enabled, reseller_visible, last_test_at, last_test_ok, last_test_message, created_at, updated_at }`; `config`: local `{path}`; sftp `{host,port,username,remote_dir,use_rsync,public_key?,known_hosts?,fingerprint?}`; s3 `{endpoint?,region,bucket,prefix,access_key,path_style}`.

**Policy** `{ id, name, owner:{id,username,role}, scope (all|accounts), account_ids, exclude_account_ids, accounts_count, type, schedule (daily|weekly|monthly), weekday (0=Sunday), monthday (1-31, clamped to month end), time "HH:MM" (server time zone), retention (1-365 kept per account), destination:{id,name,type}|null, destination_id, keep_local, allow_customer_restore, notify_on_failure, enabled, last_run_at, last_status, next_run_at, created_at, updated_at }`.

**Run** `{ id, policy_id, policy_name, trigger (scheduled|manual), status (queued|running|done|partial|failed), total, ok_count, failed_count, bytes, job_id, created_at, started_at, finished_at, log? }`.

## Hosting endpoints — `/api/accounts/:accountId/backups`
Auth: owner customer, managing reseller, super admin (`loadAccount`, feature `backups`); foreign account or foreign backup id → 404; writes on a suspended account → 423 (customers).

| Method & path | Body / query | Response |
|---|---|---|
| `GET /` | `?type=&kind=&status=&search=&page=&perPage=` (search in note/username; unknown `type`/`kind`/`status` values → 400) | `{ items:[Backup], total, page, perPage, pages, limit:{max,used} }` (`max` 0 = unlimited) |
| `GET /summary` | — | `{ total, ready, total_bytes, last_backup, next_scheduled_at, scheduled_policies, limit:{max,used}, busy, types }` |
| `POST /` | `{ type?: "full", note?: ≤200, databases?: [{engine:"mysql"\|"postgresql", name}], excludes?: ["public_html/cache"] }` | `202 { job, backup }` (`backup.status` creating). 403 limit/disabled, 409 busy, 400 bad type/exclude, 500 low disk |
| `GET /:id` | — | Backup + `restores:[Restore]` |
| `GET /:id/download` | — | `application/gzip` attachment (remote-only backups are fetched first). 409 not ready |
| `DELETE /:id` | — | `{ ok:true, warning? }` (warning when the remote copy could not be deleted). Customers cannot delete `scheduled` (403); 409 while creating |
| `GET /:id/browse` | `?path=public_html&search=` (`path` ≤ 1000 chars, relative, no `..` → else 400) | `{ path, parent, items:[{name,path,type:"file"\|"dir"\|"symlink",size,modified}], truncated }` (home tree inside the archive; for remote-only backups the archive is fetched once and its index kept locally, later browsing does not download again) |
| `POST /:id/restore` | `{ parts?: ["files","databases","email","dns"], overwrite?: true, databases?: [{engine,name}] }` (default = everything in the backup) | `202 { job, restore:{id} }` |
| `POST /:id/restore/files` | `{ paths: ["public_html/index.php","public_html/css"] (1-200, relative, no `..`), overwrite?: false, into?: "restored" }` | `202 { job, restore:{id} }`; `into` restores below that home subfolder; missing paths → warning |
| `POST /:id/restore/database` | `{ engine?: "mysql", name, as?: "<user>_copy" }` | `202`; 404 database not in backup, 400 name not prefixed with the account username |
| `GET /restores`, `GET /restores/:restoreId` | `?status=&page=&perPage=` / — | paginated Restores / detail with `log` (restore history of the account) |
| `POST /upload` | multipart `file` (`.tar.gz`, ≤ 1 GB) + optional field `note` | `201 Backup` (`kind: "uploaded"`); the archive must be a Krevia backup **of this account** (else 400) |

Restore semantics (recreated mailbox/forwarder rows are inserted in one transaction; a failed restore reports `status:"failed"` with `result.error`): `files` merges into the home (existing files of the same name are replaced when `overwrite`, nothing is deleted); `databases` creates the database if missing then loads the dump (existing tables follow the dump's `DROP/CREATE`); `email` restores `homedir/mail`, missing mailboxes/forwarders (rows) and calls `rebuildMailConfig()`; `dns` replaces **user-managed** records of each zone with the backed-up ones (system-managed records stay). Restoring `full` into a live account never deletes extra files.

## Admin endpoints — `/api/admin/backups`
`P` = `backups.manage` (super admin always; reseller scoped to own accounts/policies, foreign ids → 404), `I` = `backups.import`, `S` = super admin only. Customers → 403.

| Method & path | Who | Body / query | Response |
|---|---|---|---|
| `GET /summary` | P | — | `{ backups, total_bytes, orphans, failed_24h, policies, destinations, last_run, disk_free_bytes (S only) }` |
| `GET/PUT /settings` | S | see Settings | settings object |
| `GET /destinations` | P | — | S: `{items:[Destination]}`; reseller: `{items:[{id,name,type}]}` (enabled + `reseller_visible` only) |
| `POST /destinations` | S | `{ name, type, config, enabled?, reseller_visible? }` — local `{path}` (absolute; denied: `/`, `/etc`, `/usr`, `/bin`, `/sbin`, `/lib*`, `/boot`, `/proc`, `/sys`, `/dev`, `/run`, `/home`, `/root`, `/var/lib`, `/var/www`, `/var/log`, `/var/spool`, `/var/mail`, `/tmp`, `/var/tmp`, `/snap`, `/opt/krevia` and everything below them, `..`, whitespace and shell metacharacters); sftp `{host, port?=22, username, remote_dir?, use_rsync?=true, private_key? (PEM) \| generate_key?}`; s3 `{endpoint?, region?, bucket, prefix?, access_key, secret_key, path_style?}` | `201 Destination` (+ `generated_public_key` for a newly generated SSH key). 409 name used, 400 invalid. SSRF guard: S3 endpoints / SFTP hosts on link-local or cloud-metadata addresses (`169.254.0.0/16`, `fe80::/10`, `fd00:ec2::254`, `100.100.100.200`, `metadata.google.internal`, `0.0.0.0`, `::`) are refused (also in numeric forms such as `http://2852039166`); only `http:`/`https:` endpoints; S3 HTTP redirects are never followed (a 3xx answer is an error) |
| `PUT /destinations/:id` | S | any of `name, enabled, reseller_visible, config` (secrets kept unless resent; type immutable) | Destination |
| `DELETE /destinations/:id` | S | — | `{ok}`; 409 while used by policies/backups |
| `POST /destinations/:id/test` | S | `{ accept_host_key?: boolean }` | `{ ok, message, needs_host_key, fingerprint }`. SFTP: first call (no pinned host key) returns `needs_host_key:true` + fingerprint; call again with `accept_host_key:true` to pin it (`known_hosts` stored in the destination, `StrictHostKeyChecking=yes` afterwards). Test = write/read/delete a probe file |
| `GET /destinations/:id/files` | S | — | `{ items:[{key,size,modified}] }` (`.tar.gz`/`.tgz` objects, for fetching cPanel backups) |
| `GET /policies` | P | — | `{ items:[Policy] }` (own policies; super admin all) |
| `POST /policies` | P | `{ name, scope?:"all", account_ids?, exclude_account_ids?, type?:"full", schedule?:"daily", weekday?, monthday?, time?:"02:00", retention?:7, destination_id?, keep_local?:true, allow_customer_restore?:true, notify_on_failure?:true, enabled?:true }` | `201 Policy`. `scope:"all"` = all accounts of the owner (super admin: every account; reseller: own). Reseller: account ids must be in scope, destination must be `reseller_visible` |
| `GET/PUT/DELETE /policies/:id` | P (owner) | PUT merges the given fields | Policy / `{ok}` (history kept) |
| `POST /policies/:id/run` | P (owner) | — | `202 { run, job }`; 409 already running, 400 no accounts |
| `GET /runs`, `GET /runs/:id` | P | `?policyId=&status=&search=` (search in policy name) | paginated Runs / Run + `log` + `backups:[Backup]` |
| `GET /backups` | P | `?accountId=&type=&kind=&status=&orphan=1&policyId=&search=` (invalid values → 400) | paginated staff-view Backups (reseller: `reseller_id` = self) |
| `GET /backups/:id`, `DELETE /backups/:id`, `GET /backups/:id/download` | P | — | Backup + restores / `{ok}` / archive |
| `POST /backups/:id/restore-account` | P (+ resellers only for own customers) | `{ owner_id, package_id, username?, domain?, password? }` (defaults: backup's username/domain, random password) — only for orphan backups | `202 { job, restore:{id} }`. Creates the account (`createAccount`), then restores domains, files, mail, databases (users recreated with NEW passwords), DNS; backup re-linked to the new account. 409 username/domain taken or original account still exists |
| `GET /restores`, `GET /restores/:id` | P | `?status=&search=` (search in username) | Restores (restore-jobs list; reseller: own requests/accounts) |
| `POST /restores/:id/credentials` | P | — | **One-time** `{ account_password, db_users:[{engine,username,password}] }`; afterwards 404 |
| `GET /import/inbox` | I | — | `{ items:[{name,size,modified}], directory }` (super admin: `KP_BACKUP_DIR/inbox`, reseller: `…/inbox/u<userId>`) |
| `POST /import/upload` | I | multipart `file` `.tar.gz/.tgz` ≤ 1 GB (larger: scp into the inbox dir) | `201 {name,size}` |
| `DELETE /import/inbox/:name` | I | — | `{ok}` |
| `POST /import/inbox/from-destination` | S | `{ destination_id, key }` | `201 {name}` (copies a tarball from S3/SFTP/local into the inbox) |
| `POST /import/analyze` | I | `{ file }` | `202 { job }`; `job.result` = `{ top, cpanel_user, suggested_username, main_domain, ip, plan, addon_domains:[{domain,subdomain,docroot}], sub_domains:[{name,docroot}], parked_domains, databases:[{name}], db_users:[{username,databases:[{name,privileges}]}], mailboxes:[{address,quota_mb,has_password}], forwarders:[{address,destinations}], dns_zones, files, uncompressed_bytes, warnings }` |
| `POST /import` | I | `{ file, owner_id, package_id, username, domain, password?, keep_source?:false }` | `202 { job, restore:{id} }`; job result `{ account_id, username, restore_id, warnings }`. Owner must be a customer (reseller: own customer), package assignable by the actor and within reseller capacity; archive size ≤ `import_max_gb` and ≤ package disk quota |

### cPanel import mapping
Accepts `cpmove-<user>.tar.gz` and `backup-<date>_<user>.tar.gz` (top folder auto-detected). `homedir/` → home (skipping `etc, .cpanel, .cphorde, logs, access-logs, tmp, ssl, .trash, …`; `mail/<domain>/<user>` Maildirs kept, cPanel default mailbox skipped); `userdata/main` + `userdata/<domain>` → addon domains (docroot relative to home), subdomains, parked domains → aliases; `mysql/<db>.sql` → MariaDB databases renamed `<cpuser>_x` → `<newuser>_x` (≤32 chars); `mysql.sql` GRANTs → users recreated with **new random passwords** (returned once; app configs such as `wp-config.php` must be updated); `homedir/etc/<domain>/shadow|quota` → mailboxes (`$6$/$5$/$1$/$2` hashes converted to Dovecot `{SHA512-CRYPT}` etc., so passwords keep working); `va/<domain>` → forwarders (pipes and `:fail:` dropped; `*` → catch-all `@domain`); `dnszones/<zone>.db` → extra records only (SOA/NS/MX, SPF, DKIM, DMARC and cPanel names are skipped; A records on the old server IP are rewritten to the new IP; existing name+type default records win). Symlinks pointing outside the account and special files are dropped.

## Linux requirements

**apt packages** (all in Ubuntu 26.04 main): `tar` (GNU; verified 1.35 on 26.04), `gzip`, `coreutils` (GNU `cp` ≥ 9.3 for `--update=none`; on 26.04 `cp` resolves to GNU coreutils 9.7 `/usr/bin/gnucp` — keep it that way, the panel was not tested with the Rust `uutils` cp), `openssh-client` (`ssh`, `scp`, `ssh-keyscan`, `ssh-keygen`), `rsync`. Database tools (`mariadb-dump`, `mariadb`, `pg_dump`, `psql`) come from the `databases` module requirements. No new daemons; scheduling uses the panel's own 60 s timer (no cron).

**Directories** (created by the module at start, installer should pre-create/mount):
| Path | Owner / mode | Purpose |
|---|---|---|
| `/var/backups/krevia` (`KP_BACKUP_DIR`) | root 0700 | archives `<accountId>/…tar.gz` (+ `.idx` browse index, `.partial` while writing, `remote-<backupId>.idx` browse index of remote-only backups), `inbox/` (cPanel imports), `inbox/u<id>/`, `.cache/` (remote archives fetched for restore/download, purged after 6 h). **Mount a dedicated, large volume here**; backups are not counted in account quotas |
| `/var/lib/krevia-backup-work` | root 0755 | staging dirs `backup-<id>-*`, `restore-<id>-*`, `import-<id>-*`, `analyze-*` (root 0700; only while the account-user `cp` runs a stage is 0711 with its `homedir/` 0700 owned by the account, so other users can never read staged dumps or files; removed after use; needs free space ≈ size of the largest restore/import), `keys/` 0700 for temporary SSH key + known_hosts files (deleted after each operation) |

**Commands run as root** (`sys.exec`, no shell): `tar --create --gzip --file <x>.partial --numeric-owner --warning=no-file-changed --ignore-failed-read -C <stage> manifest.json [databases] --anchored --exclude=./backups --exclude=./tmp --exclude=./logs [--exclude=./mail] '--transform=s,^\./,homedir/,' '--transform=s,^\.$,homedir,' -C /home/<user> . ` (exit 0/1 accepted; type `email` archives `./mail` instead of `.`, types `databases`/`dns` omit the home part; symlinks in the home are stored as links, never followed; this exact command line was verified with GNU tar 1.35 on Ubuntu 26.04), `ssh-keygen -q -t ed25519 -N '' -C … -f <tmp>`, `ssh-keyscan -T 10 -t ed25519,ecdsa,rsa -p <port> -- <host>`, `ssh-keygen -lf /dev/stdin`, `ssh -p <port> -i <key> -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=<kh> -o IdentitiesOnly=yes -o ConnectTimeout=15 -o ServerAliveInterval=30 <user>@<host> '<mkdir -p|rm -f|find …>'`, `rsync -e 'ssh …' --partial --chmod=F600 -- <src> <user>@<host>:<dest>` (or `scp -q -P <port> …` when `use_rsync=false`), `chown -R -h <uid>:<gid> -- <stage>/homedir`. **As the account uid/gid** (`sys.exec` `uid/gid`): `mkdir -p -- <dest>`, `cp -a [--update=none] -- <src> <dest>` (restores into the home). Archive extraction/listing is done in-process (npm `tar`, root, `preserveOwner:false`), then sanitised. Database dumps/restores go through `databases` (`dumpDatabase`/`restoreDatabase`), mail through `email` (`rebuildMailConfig`), DNS through `core/dns` (`applyZone` → `named-checkzone`/reload).

**Remote targets**: SFTP — the remote user needs write access to `remote_dir` and `rsync` on the remote host (or set `use_rsync=false`); add the shown public key to `~/.ssh/authorized_keys`; restrict it with `restrict,command=…` only if rsync/scp are allowed. S3 — bucket must exist; credentials need `s3:PutObject/GetObject/DeleteObject/ListBucket/AbortMultipartUpload`; works path-style (default with custom endpoint) or virtual-hosted (AWS).

**One-time installer steps**: `install -d -m 0700 /var/backups/krevia /var/backups/krevia/inbox`, `install -d -m 0755 /var/lib/krevia-backup-work`, set `KP_BACKUP_DIR=/var/backups/krevia` in the panel environment file, make sure `/var/backups/krevia` is on a separate disk/mount with `noexec,nodev,nosuid` if possible, install the apt packages above. Optional: logrotate not needed (logs live in the DB).
**Firewall**: no inbound ports. Outbound: TCP 22 (or the custom SFTP port) to SFTP destinations, TCP 443 (or the custom endpoint port) to S3 endpoints.
**Time zone**: schedules run in `settings.server.timezone` (default `Asia/Jakarta`; falls back to `UTC` if invalid).

## Jobs & timers
Jobs: `backups.create`, `backups.restore`, `backups.recreate`, `backups.run`, `backups.analyze`, `backups.import`. Timers: `scheduler` (60 s: queue due policies, move `next_run_at`, never two concurrent runs of one policy), `housekeeping` (hourly: orphan retention, stale `.cache`). On start, rows left `creating/queued/running` by a crash are marked failed. Hook `account.deleting`: backups are kept as orphans (`orphaned_at` set; a backup still `creating` is marked failed), the account is removed from policy selections and exclusion lists (one transaction). Upgrades: a database created before `orphaned_at` existed gets the column on start (`ALTER TABLE`). A failed run notifies the policy owner and super admins (panel notification) and mails `notify_email`.

## Sim-mode behaviour (`KP_MODE=sim`, default)
- Archives are real `tar.gz` files created with the npm `tar` package in `data/backups/` (home content read from the sandbox `data/sandbox/home/<user>`), the equivalent `tar`/`cp`/`chown`/`ssh`/`rsync` commands are recorded in `system_commands` (not executed). Restores extract and copy for real inside the sandbox.
- SFTP and S3 destinations are emulated in `data/sandbox/var/lib/krevia/backup-remote/<type>-<id>/` (uploads, retention, remote deletes, restore from remote work). S3 endpoints on loopback (or `KP_BACKUPS_NET=1`) are contacted for real, so SigV4/multipart can be tested against MinIO or a local fake server. SFTP tests pretend a host key (`SHA256:simulated…`) and return a generated ed25519 key pair (key generated in-process).
- Databases/mail/DNS use the sim behaviour of their own modules; the demo seed creates 3 destinations (local, S3, disabled SFTP), 3 policies, 9 real archives, run history and a restore record for `kreviademo`.

## Security hardening

- Restoring mail rows from a manifest (uploaded archives, cPanel imports) honours `max_email_accounts` / `max_email_forwarders` (extra rows are skipped with a warning), clamps `quota_mb` to the package email quota, and only keeps password hashes of known crypt schemes with bounded work factor (`{SHA512-CRYPT}`/`{SHA256-CRYPT}` rounds <= 100000, `{BLF-CRYPT}` cost 4-12, `{ARGON2ID}`/`{ARGON2I}` m <= 65536, t <= 6, p <= 4, `{MD5-CRYPT}`); other hashes are replaced by a locked one and the mailbox is restored without a password.
- Restored/imported domains run the domain policy (panel hostname, blocklist, names under another tenant's domain are skipped with a warning); creating an account from a backup/import (`POST .../restore-account`, `POST .../import`) answers `403 domain_blocked` / `409 domain_foreign_parent` for such primary domains unless the actor is a super admin.
