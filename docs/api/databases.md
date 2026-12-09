# databases — MariaDB & PostgreSQL provisioning, remote access, backups and built-in DB manager

Module `databases` (`server/src/modules/databases/`). Hosting area `/api/accounts/:accountId/databases/...`, admin area `/api/admin/databases/...`.
Conventions of `MODULE_GUIDE.md` apply: JSON, errors `{ "error": { "code", "message" } }` (message in the request locale, Indonesian default; validation errors add `fields`), lists `{ items, total, page, perPage, pages }` with `?page&perPage&search&sort&order`, mutations need header `x-kp-client`.

## Concepts

- Engines: `mysql` (MariaDB 11.8) and `postgresql` (18). Every object name is **`<accountUsername>_<suffix>`**, total ≤ 32 chars, suffix `[a-z0-9][a-z0-9_]*`. Request bodies take the suffix; the full name is also accepted (prefix stripped, case-insensitive). The server adds the prefix: `POST {name:"toko"}` on `kreviademo` creates `kreviademo_toko`. `meta.prefix` / `meta.max_name_length` give the UI everything for live validation (max suffix length = `32 - prefix.length`).
- A database user is a separate object (cPanel model); users and databases of an account are linked by a **privilege matrix** (`db_grants`). A user can only be granted databases of the same account **and** same engine. The *wizard* creates database + user + grant in one call.
- Privileges: MariaDB `ALTER, ALTER ROUTINE, CREATE, CREATE ROUTINE, CREATE TEMPORARY TABLES, CREATE VIEW, DELETE, DROP, EVENT, EXECUTE, INDEX, INSERT, LOCK TABLES, REFERENCES, SELECT, SHOW VIEW, TRIGGER, UPDATE`; PostgreSQL `SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, CREATE, TEMPORARY`. `"ALL"` is accepted and returned when the full set is selected. Input is case-insensitive, deduplicated and returned in canonical order; unknown -> 400. Granting replaces the previous set (idempotent).
- Passwords are **never stored in plain text**: `db_users.password_hash` holds the engine-native verifier (MariaDB `mysql_native_password` hash `*HEX40`, PostgreSQL `SCRAM-SHA-256$...`). The hash is what is sent to the server (`IDENTIFIED VIA mysql_native_password USING '<hash>'` / `PASSWORD 'SCRAM-SHA-256$...'`), so plaintext never reaches `system_commands`, audit logs or the DB. Statements that carry a hash are logged as `["[redacted]"]`. Responses never contain passwords (exception: `POST /admin/databases/root-password` returns the new one once).
- **Remote access** is per account and engine (`db_remote_hosts`) and applies to every user of that engine in the account: MariaDB gets one `'user'@'<host>'` account per host (created/removed/locked together with the `localhost` one, grants mirrored); PostgreSQL gets `host <db> <user> <cidr> scram-sha-256` lines in a generated `krevia_hba.conf`. Host syntax: IPv4/IPv6, IPv4 CIDR `/8../32` (< /16 only when `allow_any_host`), pattern `192.168.%` (≥ 2 octets unless `allow_any_host`), hostname, `%` (only when `allow_any_host`). `localhost` is always on. CIDR is normalised (`10.1.2.3/24` -> `10.1.2.0/24`).
- **DB manager** (phpMyAdmin/pgAdmin replacement, JSON API): table list, structure (columns, indexes, foreign keys, CREATE statement), row browser (pagination, sort, full-text-ish search), SQL console (multi-statement scripts, stops at the first error, ≤ 100 statements, results capped by `policy.manager_max_rows` — rows are streamed and everything past the cap is discarded, so a huge `SELECT *` cannot exhaust panel memory —, timeout `policy.manager_timeout_s`), CSV export. On Linux it connects as the internal login `kpm-<databaseId>` that holds privileges on exactly that one database (MariaDB `GRANT ALL ON <db>.*`, `MAX_USER_CONNECTIONS 5`; PostgreSQL role member of the database owner role, `CONNECTION LIMIT 5`, `CONNECT` only on that database), so a customer can never read other databases — even with `SET ROLE`, `\c` or cross-database queries. Its password is derived (`HMAC(config.secret, "kpm:<engine>:<id>")`), never stored.
- Backups are gzip'd plain-SQL dumps (`mariadb-dump --single-transaction` / `pg_dump --no-owner --no-privileges --clean --if-exists`) created by background jobs; at most `policy.backup_keep` per database (automatic `pre-restore` backups are pruned first, manual ones must be deleted by the user -> 403). Restore and import never pipe the file to a `mysql`/`psql` client: the panel splits the SQL itself and runs it through the confined manager connection (so dumps containing `USE other_db`, `CREATE DATABASE`, `GRANT`... fail instead of escaping). MariaDB `DEFINER=user@host` clauses are stripped before execution, so views/triggers/routines are recreated with the confined login as definer.
- Cross-module contract (`service.ts`, used by `apps` and `backups`): `createDatabaseWithUser(account, {engine?, nameHint?})` -> `{engine, database, username, password, host, port}` (database + same-named user with ALL, unique name `<acct>_<hint>[n]`, password 20 random chars, nothing logged), `dropDatabase(account, engine, name, {dropUsers?})` (unknown = no-op), `listAccountDatabases(account)`, `dumpDatabase(account, engine, name, destServerPath)` (plain `.sql`), `restoreDatabase(account, engine, name, srcServerPath)` (creates the database if missing and the name is `<acct>_...`, accepts `.sql` and `.sql.gz`).
- Hooks/jobs: hook `account.deleting` -> `dropEverything` (databases, users, remote hosts, backups, uploads). Jobs `databases.backup`, `databases.restore`, `databases.sync`. Timer `size-scan` every 30 min refreshes `size_bytes`/`tables_count`.
- Package limit `max_databases` (0 = unlimited) counts databases of both engines; usage provider `databases`. Features: `databases` (MariaDB objects), `postgresql` (PostgreSQL objects), `remote_mysql` (remote access, both engines), `db_manager` (DB manager). For customers the module is open when **at least one** of `databases` / `postgresql` is enabled (a PostgreSQL-only package works); every object of a disabled engine -> 403, both disabled -> 403 on every hosting endpoint. Disabled feature -> 403 for customers, staff bypass. Admin permission `databases.manage` ("Kelola database pelanggan", default on).

### Permissions

| Area | Rule |
| --- | --- |
| Hosting `/accounts/:id/databases/*` | Owner customer, managing reseller, super admin (`loadAccount`). Foreign account -> 404; an object id from another account -> 404. Customers need `databases` **or** `postgresql` for every endpoint, `databases` for any MariaDB object, `postgresql` for any PostgreSQL object; `remote_mysql` for `/remote*`; `db_manager` for `/manager/*`. Writes on a suspended account -> **423** (reads allowed). Reseller scope = accounts with `reseller_id = me`. |
| Admin `GET/DELETE /admin/databases`, `/users`, `/remote-hosts` | Admin permission `databases.manage` (super admin always). Scoped: reseller sees only own accounts, foreign id -> 404. Customer -> 403. |
| Server-wide (`health`, `settings`, `policy`, `service/*/restart`, `root-password`, `sync`, `orphans`) | `super_admin` only (reseller/customer -> 403). |

Status codes: 400 validation, 401, 403 (permission / feature disabled / package limit / policy), 404, 409 (name exists), 423 (suspended), 500 (database server unreachable or rejected command — message is generic, details only in the panel log).

## Objects

**Database** (`dbView`)
```json
{ "id": 1, "engine": "mysql", "name": "kreviademo_toko", "charset": "utf8mb4", "collation": "utf8mb4_unicode_ci",
  "size_bytes": 4096, "tables_count": 0, "size_updated_at": "2026-12-06 11:48:20", "created_at": "2026-12-06 11:48:20",
  "users": [ { "user_id": 3, "username": "kreviademo_shop", "privileges": ["INSERT", "SELECT"] } ] }
```
`charset`/`collation` are `utf8mb4` / `utf8mb4_unicode_ci` by default for MariaDB (allowed: `utf8mb4` {`utf8mb4_unicode_ci`, `utf8mb4_general_ci`, `utf8mb4_unicode_520_ci`, `utf8mb4_bin`}, `latin1` {`latin1_swedish_ci`, `latin1_general_ci`}, `ascii` {`ascii_general_ci`}; see `meta.engines[].charsets`); PostgreSQL is always UTF8 (`charset: "UTF8"`, `collation: null`).

**User** (`userView`)
```json
{ "id": 3, "engine": "mysql", "username": "kreviademo_shop", "locked": false, "password_changed_at": "2026-12-06 11:50:00",
  "created_at": "...", "databases": [ { "database_id": 1, "name": "kreviademo_toko", "privileges": ["ALL"] } ] }
```

**Remote host** `{ "id": 1, "engine": "mysql", "host": "203.0.113.7", "kind": "ip|cidr|wildcard|hostname|any", "note": "Kantor Jakarta", "created_at": "..." }`

**Backup** `{ "id": 4, "database_id": 1, "engine": "mysql", "database": "kreviademo_toko", "file_name": "mysql-kreviademo_toko-20261206-114800-ab12.sql.gz", "size_bytes": 1234, "status": "creating|ready|failed", "kind": "manual|pre-restore", "note": null, "error": null, "created_at": "..." }`

**Connection info** `{ "host": "localhost", "port": 3306, "remote_host": "server1.krevia.id", "remote_port": 3306 }` (`remote_host` = panel server hostname setting; port 5432 for PostgreSQL).

**Job** — core job object (`{ id, type, status, progress, message, ... }`); poll `GET /api/jobs/:id`.

## Hosting area endpoints (`/api/accounts/:accountId/databases`)

| Method & path | Body / query | Response |
| --- | --- | --- |
| `GET /meta` | – | `{ prefix, max_name_length, limits: { max_databases, used }, features: { databases, postgresql, remote_mysql, db_manager }, engines: [ { engine, label, enabled, privileges[], charsets \| null, host, port, remote_host, remote_port } ], policy: { allow_remote, allow_any_host, max_remote_hosts, backup_keep, max_upload_mb, manager_max_rows }, phpmyadmin_url \| null }` |
| `GET /` | `?engine=mysql\|postgresql&search&sort=name\|size\|created\|engine&order&page&perPage` | paged **Database** (search = name, LIKE wildcards escaped) |
| `POST /` | `{ engine?="mysql", name, charset?, collation? }` | 201 **Database**. 403 limit/feature, 409 exists, 400 bad name/charset |
| `GET /:dbId` | – | **Database** + `connection` |
| `DELETE /:dbId` | `?drop_users=1` (also deletes users that are left without any database) | `{ ok, dropped_users: [username] }` |
| `POST /:dbId/refresh` | – | **Database** with fresh size/tables |
| `POST /:dbId/maintenance` | `{ action: "check"\|"repair"\|"optimize" }` (MariaDB only, else 400) | `{ action, ok, results: [ { table, status, message } ] }` |
| `POST /wizard` | `{ engine?, database, username, password, privileges?=["ALL"], charset?, collation? }` | 201 `{ database, user, connection }`. 409 if the user exists; on any failure everything created is rolled back |
| `GET /users` | `?engine&search&order&page&perPage` | paged **User** |
| `POST /users` | `{ engine?, username, password }` (password: core `zPassword` policy) | 201 **User** |
| `POST /users/:userId/password` | `{ password }` | `{ ok }` — updates the verifier on every host variant |
| `POST /users/:userId/lock` | `{ locked: boolean }` | **User** — MariaDB `ACCOUNT LOCK/UNLOCK`, PostgreSQL `NOLOGIN/LOGIN` |
| `DELETE /users/:userId` | – | `{ ok }` — revokes grants, drops server user(s) |
| `PUT /:dbId/privileges` | `{ user_id, privileges: ["SELECT", ...] \| ["ALL"] }` | `{ database_id, user_id, username, privileges }` |
| `DELETE /:dbId/privileges/:userId` | – | `{ ok }` |
| `GET /remote` | `?engine` | `{ items: [Remote host], allowed, allow_any_host, max_hosts, connection: { mysql, postgresql } }` (feature `remote_mysql`) |
| `POST /remote` | `{ engine?, host, note? }` | 201 **Remote host**. 403 policy `allow_remote=false` or `max_remote_hosts` reached, 409 duplicate, 400 invalid/too wide |
| `DELETE /remote/:hostId` | – | `{ ok }` |
| `GET /backups` | `?database_id&search&page&perPage` | paged **Backup** (newest first) |
| `POST /:dbId/backups` | `{ note? }` | 202 `{ job, backup }` (`backup.status` = `creating` until the job is `done`). 403 when `backup_keep` reached |
| `GET /backups/:backupId/download` | – | `application/gzip` attachment. 409 if not `ready`, 404 if the file vanished |
| `DELETE /backups/:backupId` | – | `{ ok }` (also removes the file) |
| `POST /backups/:backupId/restore` | `{ pre_backup?=true }` | 202 `{ job, database }` — recreates the database if it was deleted; job result `{ statements }` |
| `POST /:dbId/import` | `multipart/form-data`: `file` (`.sql`, `.sql.gz`, `.gz`; ≤ `max_upload_mb`), optional field `pre_backup` (`0` disables the safety backup) | 202 `{ job }`. 400 wrong type / empty / invalid gzip / too large |

DB manager (`/:dbId/manager/...`, feature `db_manager`; `GET`s are allowed on suspended accounts, `query` is a write):

| Method & path | Body / query | Response |
| --- | --- | --- |
| `GET /tables` | – | `{ database, engine, items: [ { name, type: "table"\|"view", engine, rows, size_bytes, collation, comment, updated_at } ] }` |
| `GET /tables/:table` | – | `{ table, type, engine, rows, size_bytes, collation, comment, columns: [ { name, type, nullable, key: "PRI"\|"UNI"\|"MUL"\|"", default, extra, comment, pk } ], indexes: [ { name, unique, primary, columns[], type } ], foreign_keys: [ { name, columns[], ref_table, ref_columns[] } ], create_sql }`. Unknown table -> 404 (names are always checked against the table list, never concatenated blindly) |
| `GET /tables/:table/rows` | `?page&perPage≤500&sort=<column>&order=asc\|desc&search` (search = substring in any column, wildcards escaped; unknown sort column ignored) | `{ table, type, columns: [ { name, type, pk, nullable } ], rows: [[...]], total, page, perPage, pages, sort, order }`. `perPage` is clamped to `policy.manager_max_rows` |
| `POST /query` | `{ sql (≤ 1 MB), max_rows? }` | `{ ok, results: [ { statement, columns?, rows?, affected?, insert_id?, truncated?, duration_ms?, error?, error_code? } ] }` — HTTP 200 even when a statement fails (`ok:false`, last result has `error`). 400 when empty / > 100 statements. Cells are JSON-safe (numbers/strings/null, big ints as strings, blobs as `"0x<first 32 bytes hex>… (n bytes)"`, strings truncated at 20 000 chars, dates as `YYYY-MM-DD HH:MM:SS`) |
| `GET /tables/:table/export.csv` | – | streamed `text/csv; charset=utf-8` (UTF-8 BOM, CRLF, RFC 4180 quoting), ≤ `policy.export_max_rows` rows, `Content-Disposition: attachment; filename="<db>-<table>.csv"` |

## Admin endpoints (`/api/admin/databases`)

| Method & path | Who | Body / query | Response |
| --- | --- | --- | --- |
| `GET /` | `databases.manage` (scoped) | `?engine&search (name/account/domain)&sort=name\|size\|created\|account\|engine&order&page&perPage` | paged `{ id, engine, name, charset, collation, size_bytes, tables_count, size_updated_at, created_at, account_id, account_username, primary_domain, owner_username }` + `totals: { mysql: { databases, size_bytes }, postgresql: {...} }` (for the filtered scope) |
| `GET /users` | `databases.manage` | `?engine&search` | paged `{ id, engine, username, locked, created_at, password_changed_at, account_id, account_username, databases }` |
| `GET /remote-hosts` | `databases.manage` | `?search` | paged `{ id, engine, host, note, created_at, account_id, account_username }` |
| `DELETE /:dbId` | `databases.manage` (scoped) | `?drop_users=1` | `{ ok, dropped_users }` |
| `GET /health` | super admin | – | `{ mysql: Health, postgresql: Health, checked_at }`; `Health = { engine, running, version, uptime_s, connections, max_connections, slow_queries, queries_total, size_bytes, databases, error? }` (`running:false` + `error` when the server cannot be contacted) |
| `GET /settings` | super admin | – | `{ policy, presets: [ { key: "small"\|"medium"\|"large"\|"xlarge", label, ram, mysql: {...}, postgresql: {...} } ], engines: [ { engine, preset, values, tunables: [ { key, type: "int"\|"size"\|"bool"\|"float", dynamic, min, max, label, description, value } ] } ] }` |
| `PUT /settings/:engine` | super admin | `{ preset?: "small"..\|"custom", values?: { key: number\|string("512M","2G")\|boolean } }` (preset first, then values -> preset becomes `custom`) | engine entry as above + `{ restart_required, restart_keys[] }`. 400 unknown preset/setting/out of range (`fields`), 400 if the server rejects the config (previous file is restored) |
| `PUT /policy` | super admin | any of `allow_remote, allow_any_host, max_remote_hosts (1-500), backup_keep (1-50), max_upload_mb (1-10240), manager_max_rows (10-100000), manager_timeout_s (1-600), export_max_rows (100-5e7)` | `{ policy, restart_required }`. Changing `allow_remote` rewrites bind-address/listen_addresses and `krevia_hba.conf` |
| `POST /service/:engine/restart` | super admin | – | `{ ok }` (`systemctl restart mariadb\|postgresql`) |
| `POST /root-password` | super admin | `{ engine, password? }` (random 24 chars if omitted) | `{ engine, user: "root"\|"postgres", password, note }` — shown **once**. The panel keeps working through unix-socket auth |
| `POST /sync` | super admin | – | 202 `{ job }` — re-creates missing databases, users, grants, manager logins and `krevia_hba.conf` from the panel tables (job result `{ databases, users, grants }`) |
| `GET /orphans` | super admin | – | `{ mysql: [name], postgresql: [name] }` databases that exist on the server but are not tracked (read-only; empty in sim) |

Audit actions: `databases.create|delete|wizard|backup.create|backup.done|backup.download|backup.delete|backup.restore|restore.done|import|check|repair|optimize|user.create|user.password|user.lock|user.delete|grant|revoke|remote.add|remote.remove|manager.query|manager.export|admin.delete|settings|policy|service.restart|root_password|sync`.

## Linux requirements

**Packages (Ubuntu 26.04):** `apt install mariadb-server mariadb-client postgresql postgresql-client` (MariaDB 11.8, PostgreSQL 18). Panel dependencies `mysql2` and `pg` are npm modules of the panel (no `mysql`/`psql` CLI is needed for customer data, but `psql`, `pg_dump`, `mariadb`, `mariadb-dump`, `mariadbd` must be in `PATH`; the panel runs as **root**).

**Services / ports:** `mariadb`, `postgresql` enabled and running. Local sockets: `/run/mysqld/mysqld.sock`, `/var/run/postgresql/.s.PGSQL.5432`. TCP 3306 / 5432 only when `policy.allow_remote` is true (default false: both engines listen on localhost only until the administrator enables remote access) — the panel switches `bind-address` (`0.0.0.0` / `127.0.0.1`) and `listen_addresses` (`'*'` / `'localhost'`) itself, but **does not touch the firewall**: the installer should open 3306/tcp and 5432/tcp (rate-limited, e.g. `ufw limit` or nftables `ct state new limit rate 20/minute`) only if remote access is wanted; per-user source filtering is done by MariaDB host-qualified accounts and `pg_hba`. The PostgreSQL manager login connects through `127.0.0.1:5432`, so keep Ubuntu's default `host all all 127.0.0.1/32 scram-sha-256`.

**Remote access and the firewall:** enabling `allow_remote` only changes the listen addresses (restart the engines afterwards); ufw denies incoming traffic by default, so the administrator must also allow the customer source addresses on 3306 / 5432 (Security > Firewall). Verified on Linux: with a ufw allow rule for the registered address a real remote login works for MariaDB (`user`@`host` grant) and PostgreSQL (`krevia_hba.conf`).

**Authentication of the panel itself (no stored root password):**
- MariaDB: `root@localhost` uses the default `unix_socket` plugin; the panel (root) connects with `mysql2` over `/run/mysqld/mysqld.sock` as `root`.
- PostgreSQL: panel root -> role `postgres` via peer map. One-time: `/etc/postgresql/18/main/pg_ident.conf` add the two lines `krevia  root  postgres` and `krevia  postgres  postgres` (the second keeps the `postgres` OS user working for Ubuntu maintenance tools); `pg_hba.conf` replace the first rule `local all postgres peer` by `local  all  postgres  peer map=krevia`. The same applies to `pg_dump` (backups) which also runs as root with `-U postgres`. All admin work runs `psql -X -q -v ON_ERROR_STOP=1 -h /var/run/postgresql -U postgres -d <db> -f -` (script on stdin, so statements never appear in the process list), `PGCONNECT_TIMEOUT=5`.
- Root password rotation (`POST /root-password`) executes `ALTER USER 'root'@'localhost' IDENTIFIED VIA unix_socket OR mysql_native_password USING '<hash>'` / `ALTER ROLE postgres PASSWORD '<scram>'`.

**Files and directories written by the panel (root):**

| Path | Mode | Content |
| --- | --- | --- |
| `/etc/mysql/mariadb.conf.d/60-krevia.cnf` | 0644 | `[mysqld]` + `bind-address` + tuned variables (see `GET /settings`). Candidate is first written to a temp file and validated with `mariadbd --defaults-file=<candidate> --verbose --help` (`--defaults-file` must be the first argument; only the candidate is read); invalid -> 400, previous file kept. Dynamic variables are also applied live with `SET GLOBAL`; others set `restart_required` |
| `/etc/postgresql/18/main/conf.d/60-krevia.conf` | 0644 postgres | `listen_addresses` + tuned parameters; validated via `pg_file_settings` (`applied`/`error`) after `pg_reload_conf()`, restored on error. Needs `include_dir = 'conf.d'` (Ubuntu default) |
| `/etc/postgresql/18/main/krevia_hba.conf` | 0640 postgres | generated `host "<db>" "<user>" <cidr> scram-sha-256` line per (granted unlocked user × remote host). Validated with `SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL`, previous content restored on error, then `systemctl reload postgresql`. **One-time:** append `include_if_exists krevia_hba.conf` to `pg_hba.conf` (before the catch-all `host all all ...` lines) |
| `/var/lib/krevia/db-backups/<accountId>/<mysql\|pgsql>-<db>-<YYYYMMDD-HHMMSS>-<rand>.sql.gz` | dir 0700, file 0600 | database backups (dir created on demand) |
| `/var/lib/krevia/db-uploads/<accountId>/<rand>.sql[.gz]` | dir 0700, file 0600 | staged imports, deleted after the job |

Create `/var/lib/krevia/db-backups` and `/var/lib/krevia/db-uploads` (0700, root) in the installer; make sure their filesystem has room for the largest dump (+ temp uncompressed copy).

**Commands run (all through `sys.exec`/`sys.service`, logged in `system_commands`):**
- MariaDB (via `mysql2`, statements identifiers quoted with backticks, strings escaped): `CREATE DATABASE <db> CHARACTER SET <cs> COLLATE <co>`; `CREATE USER IF NOT EXISTS 'u'@'<host>' IDENTIFIED VIA mysql_native_password USING '<hash>'` + `ALTER USER ... USING '<hash>'` (idempotent, every host); `REVOKE ALL PRIVILEGES ON \`db\`.* FROM ...` then `GRANT <privs> ON \`db\`.* TO ...` (LIKE wildcards `_ % \` in the db name are escaped); `ALTER USER ... ACCOUNT LOCK|UNLOCK`; `DROP USER IF EXISTS`; `DROP DATABASE IF EXISTS`; manager login `'kpm-<id>'@'localhost' WITH MAX_USER_CONNECTIONS 5` with `GRANT ALL PRIVILEGES ON \`db\`.*`; sizes from `information_schema.tables`; health from `SHOW GLOBAL STATUS`; maintenance `CHECK|REPAIR|OPTIMIZE TABLE`; backups `mariadb-dump --socket=/run/mysqld/mysqld.sock --user=root --single-transaction --quick --routines --events --triggers --hex-blob --default-character-set=utf8mb4 --result-file=<tmp> -- <db>` then gzip in-process.
- PostgreSQL (via `psql`): owner role `kpo-<dbId>` (`NOLOGIN`), `CREATE DATABASE "<db>" OWNER "kpo-<id>" ENCODING 'UTF8' TEMPLATE template0`, `REVOKE ALL ON DATABASE ... FROM PUBLIC`, inside the database `ALTER SCHEMA public OWNER TO "kpo-<id>"; REVOKE ALL ON SCHEMA public FROM PUBLIC`; users are `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '<scram>'`; `ALL` = `GRANT kpo-<id> TO user` + `ALTER ROLE user IN DATABASE db SET role = 'kpo-<id>'` (objects stay owned by the database owner role); partial privileges use `GRANT ... ON ALL TABLES/SEQUENCES IN SCHEMA public` + `ALTER DEFAULT PRIVILEGES FOR ROLE kpo-<id>`; revoke = `REASSIGN OWNED / DROP OWNED / REVOKE`; delete = `DROP DATABASE ... WITH (FORCE)`; backups `pg_dump -h /var/run/postgresql -U postgres --no-owner --no-privileges --clean --if-exists --encoding=UTF8 -f <tmp> -d <db>`.
- `systemctl reload postgresql` after `krevia_hba.conf` changes; `systemctl restart mariadb|postgresql` on admin request.

**Safety rules implemented:** every name passes `^[a-z][a-z0-9]{2,15}_[a-z0-9][a-z0-9_]{0,30}$` (≤ 32) before reaching SQL **and** is quoted with `mysql.escapeId/escape` / `pg.escapeIdentifier/escapeLiteral`; per-account lock serialises limit check + provisioning; every create rolls back panel row and server objects when the server step fails; operations are idempotent (`IF NOT EXISTS`, `DROP ... IF EXISTS`, `sync` job repairs drift); a MariaDB user created on the server but unknown to the panel is never touched.

**One-time installer steps:**
1. `apt install mariadb-server postgresql`; `systemctl enable --now mariadb postgresql`; harden MariaDB non-interactively (drop anonymous users and the `test` database, keep `root@localhost` on `unix_socket`). `skip-name-resolve` is optional (remote accounts are IP/CIDR based; hostname-based remote hosts need name resolution to stay on).
2. Configure PostgreSQL peer map and the `include_if_exists krevia_hba.conf` line as described above; harden the default databases with `REVOKE CONNECT ON DATABASE postgres, template1 FROM PUBLIC;` (customer roles can then only connect to databases they were granted); `systemctl reload postgresql`.
3. Create the two directories above; open 3306/5432 in the firewall if remote access is offered.
4. Start the panel and run `POST /api/admin/databases/sync` (or the `databases.sync` job) once; choose a tuning preset via `PUT /api/admin/databases/settings/mysql` and `/postgresql` matching the server RAM.
5. phpMyAdmin is optional: set `server.phpmyadmin_url` and the UI links to it; the built-in manager needs nothing extra.

## Sim mode (KP_MODE=sim, also demo)

- Panel tables are the source of truth. Every server command is still issued through `sys.exec` and recorded in `system_commands` with `simulated=1` (`mariadb`, `psql`, `mariadb-dump`/`pg_dump`, `mariadbd`, `systemctl`) so the UI can show them; sensitive statements are `["[redacted]"]`, and `psql` scripts (stdin) are not logged (only the target database in `-d`).
- Each database is emulated by a SQLite file `/var/lib/krevia/sim-db/<mysql|postgresql>/<name>.sqlite` in the sandbox (`node:sqlite`, executed in a worker thread with timeouts). The DB manager, CSV export, backups (SQLite-flavoured dump), restore and import work for real on these files. The console accepts SQLite SQL; `ATTACH/DETACH`, write PRAGMAs, extension loading and `VACUUM` are refused, so the emulation is as confined as the Linux login. Restore and import of uploaded files run under the same authorizer (an `ATTACH` in an uploaded dump makes the job fail; it can never create or read files outside the database). MariaDB conveniences are translated (`SHOW TABLES`, `SHOW COLUMNS/INDEX FROM x`, `DESCRIBE x`).
- Config files are written into the sandbox exactly like on Linux (`60-krevia.cnf`, `60-krevia.conf`, `krevia_hba.conf`); validation commands are recorded and succeed. `GET /health` returns plausible live-looking numbers; `orphans` is empty; restart only logs the command.
- Demo seed (`npm run seed`, sim only): `kreviademo` gets `kreviademo_toko` (online-shop data: produk, pelanggan, pesanan, pesanan_item — Indonesian names/cities/products, Rupiah prices), `kreviademo_wp` (WordPress-like tables), PostgreSQL `kreviademo_analitik`, 4 users (one read-only reporting user), 2 remote hosts and 2 backups (one 6 days old); the other demo accounts get one small `<account>_web` database each.

## Database (panel tables, `schema.sql`)

`db_databases(id, account_id, engine, name, charset, collation, size_bytes, tables_count, size_updated_at, created_at, UNIQUE(engine,name))`, `db_users(id, account_id, engine, username, password_hash, locked, password_changed_at, created_at, UNIQUE(engine,username))`, `db_grants(database_id, user_id, privileges JSON, created_at)`, `db_remote_hosts(id, account_id, engine, host, note, created_at, UNIQUE(account_id,engine,host))`, `db_backups(id, account_id, database_id, engine, db_name, file, size_bytes, status, kind, note, error, created_at)`. Settings keys: `databases` (policy), `databases_tuning` (per-engine preset + values).
