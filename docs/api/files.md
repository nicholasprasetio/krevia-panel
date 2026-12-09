# Module `files` — File manager, disk usage, FTP, directory privacy, indexes, hotlink, error pages

Server module: `server/src/modules/files/`. All routes are mounted under `/api`. Errors use the standard
`{ error: { code, message, fields? } }` shape (`message` localised). Codes used here: `validation` (400), `bad_request` (400),
`unauthorized` (401), `forbidden` (403), `feature_disabled` (403), `limit_reached` (403), `not_found` (404), `conflict` (409),
`account_suspended` (423), `server_error` (500).

## 1. Summary

| Item | Value |
|---|---|
| Feature keys (package can disable) | `file_manager`, `disk_usage`, `ftp`, `directory_privacy`, `indexes`, `hotlink`, `error_pages` (group `files`) |
| Reseller permission | `files.ftp` (default on) — see FTP accounts/sessions of their customers in `/admin/ftp/*` |
| Package limits used | `max_ftp_accounts`, `disk_mb` (writes/uploads/extract refuse beyond quota), `inodes` |
| Usage counters registered | `ftp_accounts`, `privacy_dirs` |
| Setting key | `ftp` (`tls`, `passive_min`, `passive_max`, `max_clients`, `max_per_ip`, `max_idle_minutes`, `anonymous` (always false), `force_passive_ip`) |
| Jobs | `files.copy`, `files.compress`, `files.extract` (poll `GET /api/jobs/:id`) |
| Timer | `trash-purge` every 6 h: deletes trash items older than 30 days |
| Events handled | `account.suspended` / `account.unsuspended` (block/allow FTP users), `account.deleting` (drop FTP users, htpasswd, error pages, rows), `domain.deleting` (drop its FTP users + error pages) |

Conventions: every `path` is **relative to the account home** (`""` = home), `/` separated. The API rejects absolute paths, `..`, NUL, backslashes,
and the reserved top-level folders `.trash` and `.krevia`. Symlinks that resolve outside the home are refused (403). Customers need the feature
enabled in the package (staff bypass); every mutation needs the account to be active for customers (suspended → 423, reads still work). A foreign
`accountId` answers 404. `A = /api/accounts/:accountId`.

Query strings and route ids are validated too: an unknown `sort`/`order`, a non-numeric or out-of-range `page`/`perPage`/`limit`, a flag
other than `1|0|true|false`, or a non-positive id (`:id`, `:userId`, `:ftpId`, `:domainId`, `:pid` < 2) answers 400 `validation`.

Web-facing tools (privacy, indexes) only accept real folders **inside a site document root** (`public_html`, addon/subdomain docroots) whose names use
only `A-Za-z0-9._~-` (nginx regex safe); other folders answer 400 with a hint to rename.

## 2. Endpoints — file manager (`file_manager`)

Who: customer owner, reseller of the account, super admin. All paths below are `GET/POST … A/files/<x>`.

| Method + path | Body / query | Response |
|---|---|---|
| `GET A/files/list` | `path`, `hidden=1`, `search`, `sort=name\|size\|mtime\|type`, `order=asc\|desc`, `page`, `perPage` (≤1000, default 200) | `{ path, parent, breadcrumbs:[{name,path}], items:[Entry], total, page, perPage, pages, folders, files }` — folders always first |
| `GET A/files/tree` | `path`, `hidden` | `{ path, items:[{name,path,has_children}] }` (folders only, lazy tree) |
| `GET A/files/stat` | `path` | `Entry` |
| `GET A/files/search` | `path` (base), `q` (substring, or glob with `*`/`?`; required), `hidden`, `limit` (1-500, default 200) | `{ path, query, items:[Entry], truncated }` |
| `GET A/files/content` | `path` | `{ path, name, content, size, mtime, mtime_ms, mode, encoding }` — ≤2 MB, 400 for binary files |
| `PUT A/files/content` | `{ path, content, expected_mtime_ms?, create? }` | `{ ok, path, size, mtime_ms, created }` — atomic write; `expected_mtime_ms` mismatch → 409; missing file without `create` → 404 |
| `POST A/files/create` | `{ path, content? }` | 201 `Entry`; 409 when the name exists |
| `POST A/files/mkdir` | `{ path }` | 201 `Entry` (creates parents) |
| `POST A/files/upload?path=&overwrite=1` | `multipart/form-data`, optional text fields `path` / `overwrite` (only honoured before the first file part, override the query), field(s) `file` (up to 50 files, 1 GB each; filename may contain `dir/name` for folder uploads) | 201 `{ uploaded:[{name,path,size}], skipped:[{name,reason}] }`; 409 if nothing was stored |
| `GET A/files/download` | `path`, `inline=1` (images/pdf/video/audio/text only, sandboxed CSP) | file stream, `content-disposition`, `Range` supported (206/416) |
| `POST A/files/rename` | `{ path, new_name, overwrite? }` | `Entry` |
| `POST A/files/move` | `{ paths:[…≤500], destination, overwrite? }` | `{ ok, moved:[{from,to}] }`; name clashes → 409 with `error.conflicts:[path]` |
| `POST A/files/copy` | `{ paths, destination, overwrite?, background? }` | `{ ok, copied, files, dirs, skipped, bytes }`, or **202** `{ job }` when `background` or the copy is large (>64 MB) |
| `POST A/files/delete` | `{ paths, permanent? }` | `{ ok, deleted:[{path,trash_id?}], failed:[{path,error}], permanent }` — default moves to trash |
| `POST A/files/chmod` | `{ paths, mode:"755", recursive?, apply_to?:"all\|files\|dirs" }` | `{ ok, changed, mode:"0755" }` — octal ≤0777, no setuid/setgid/sticky |
| `POST A/files/compress` | `{ paths, destination?, format:"zip"\|"tar.gz", overwrite? }` (same parent folder; default destination `<parent>/<name>.zip`) | 202 `{ job }`; job result `{ ok, path, size, format, items }`. 400 if the destination lies inside a folder being compressed |
| `POST A/files/extract` | `{ path, destination?, overwrite? }` (.zip .tar.gz .tgz .tar) | 202 `{ job }`; result `{ ok, destination, bytes, files }`. Zip-slip, absolute entries and symlink entries are skipped |
| `GET A/files/trash` | `search`, `page`, `perPage` (≤200, default 50) | `{ items:[{id,name,original_path,is_dir,size,deleted_at}], total, …, total_size, retention_days:30 }` |
| `POST A/files/trash/restore` | `{ ids:[…], overwrite?, restore_to? }` | `{ ok, restored:[{id,path}] }`; target exists → 409 |
| `POST A/files/trash/empty` | `{ ids? }` (omit = everything) | `{ ok, purged, freed_bytes }` |

`Entry`: `{ name, path, type:"dir"|"file"|"link", size, mtime, mtime_ms, mode:"0644", perms:"-rw-r--r--", mime, kind, editable, hidden, target?, broken? }`.

Safety rules: the home itself and every folder that is or contains a site docroot cannot be deleted/moved/renamed (400/409); a folder cannot be moved or
copied into itself; quota (`disk_mb`, `inodes`) is checked by the panel before edits/creates/uploads/copies and on the finished archive of a compress
(403 `limit_reached`); for extract the sim mode checks the archive's declared size, linux relies on the filesystem quota because `unzip`/`tar` run as
the account user. Files are chowned to the account uid/gid (group follows a setgid parent such as `public_html`). The panel-owned `~/.trash` is never
followed if the user replaced it with a symlink (the link is removed and a real folder recreated).

### Disk usage (`disk_usage`)

| Method + path | Response |
|---|---|
| `GET A/files/disk-usage?path=` | `{ path, total_bytes, total_files, items:[{name,path,type,bytes,files,percent}] (largest first), truncated, account:{limit_mb,used_mb,inodes_limit,inodes_used,updated_at} }` |
| `GET A/files/disk-usage/largest?limit=20` | `{ total_bytes, files:[{path,bytes}], dirs:[{path,bytes}], truncated }` |

## 3. Endpoints — FTP (`ftp`)

Pure-FTPd virtual users `name@domain` (lower-case login, unique server-wide), mapped to the account uid/gid, chrooted to `directory`. The account's own
system user (`account.username`) can also log in (Unix auth) and is returned as `main`.

| Method + path | Who | Body | Response |
|---|---|---|---|
| `GET A/ftp/accounts` | account | query `search`, `sort=login\|directory\|quota_mb\|created_at`, `order`, `page`, `perPage` | `{ items:[Ftp], total, page, perPage, pages, main:{login,directory:"",quota_mb:0,status} }` |
| `POST A/ftp/accounts` | account (write) | `{ name (email local part), domain? (default primary; must be a domain of the account), password (strong), directory? (default "public_html", created if missing), quota_mb? (0 = unlimited) }` | 201 `Ftp`. 409 duplicate login; 403 `limit_reached` beyond `max_ftp_accounts` |
| `PATCH A/ftp/accounts/:ftpId` | account (write) | `{ password?, directory?, quota_mb? }` | `Ftp` |
| `DELETE A/ftp/accounts/:ftpId` | account (write) | — | `{ ok:true }` (home files are kept) |
| `GET A/ftp/connection` | account | — | `{ host, host_alt, ip, port:21, protocol:"FTPES"\|"FTP", protocol_label, tls, passive_ports:"30000-30100", main_login, home, max_per_ip }` |
| `GET A/ftp/accounts/:ftpId/filezilla` | account | — | FileZilla `.xml` (site manager import, no password) download |
| `GET A/ftp/main/filezilla` | account | — | same for the main account |
| `GET A/ftp/sessions` | account | — | `{ items:[{pid,login,state,file,peer,elapsed_seconds,local_port,current_bytes,total_bytes,percent}], total }` |
| `DELETE A/ftp/sessions/:pid` | account (write) | — | `{ ok }`; 404 if the pid is not a session of this account |

`Ftp` = `{ id, name, domain, login, directory, quota_mb, status:"active"|"suspended", created_at }`. Passwords are never returned or logged.

### Admin FTP

| Method + path | Who | Body | Response |
|---|---|---|---|
| `GET /admin/ftp/settings` | super admin | — | `{ settings:FtpSettings, status:{active,tls_certificate_present,total_accounts} }` |
| `PUT /admin/ftp/settings` | super admin | `{ tls:"disabled"\|"optional"\|"required", passive_min, passive_max (1024-65535, ≥10 ports), max_clients, max_per_ip (≤max_clients), max_idle_minutes, force_passive_ip ("" or IP) }` | `{ settings, restarted:true }` |
| `GET /admin/ftp/accounts` | perm `files.ftp` (scoped to reseller's customers) | `search`, `page`, `perPage` | `{ items:[Ftp + account_id, account_username], total, … }` |
| `GET /admin/ftp/sessions` | perm `files.ftp` (scoped) | — | `{ items:[Session + account_id], total }` |
| `DELETE /admin/ftp/sessions/:pid` | perm `files.ftp` (scoped) | — | `{ ok }` |

## 4. Endpoints — web tools

### Directory privacy (`directory_privacy`)

| Method + path | Body | Response |
|---|---|---|
| `GET A/privacy` | — | `{ items:[Priv], total }` |
| `POST A/privacy` | `{ path, label?, users?:[{username,password}] }` (path must be a folder inside a docroot, not the home) | 201 `Priv`; 409 already protected |
| `PATCH A/privacy/:id` | `{ label?, enabled? }` | `Priv` |
| `DELETE A/privacy/:id` | — | `{ ok }` (removes htpasswd file + nginx directives) |
| `POST A/privacy/:id/users` | `{ username (A-Za-z0-9._-, ≤32), password (strong) }` | 201 `Priv`; 409 duplicate; ≤50 users |
| `PATCH A/privacy/:id/users/:userId` | `{ password }` | `Priv` |
| `DELETE A/privacy/:id/users/:userId` | — | `Priv` |

`Priv` = `{ id, path, label, enabled, protected (enabled && has users), users:[{id,username,created_at}], locations:[{domain,url}], created_at, updated_at }`.
A folder with no users is stored but **not enforced** (`protected:false`) so the owner is never locked out by a half-finished setup. Password hashes (`$apr1$`) are never returned.

### Indexes (`indexes`)

| Method + path | Body | Response |
|---|---|---|
| `GET A/indexes` | — | `{ default_mode:"off", items:[{id,path,mode:"on"\|"off",updated_at,locations}], docroots:[{domain,path}], total }` |
| `GET A/indexes/effective?path=` | — | `{ path, mode, inherited_from, explicit }` |
| `PUT A/indexes` | `{ path, mode:"on"\|"off"\|"default" }` (`default` removes the rule) | `{ path, mode, explicit, locations }` |

Rules are inherited by sub-folders; the deepest rule wins. Default is `off` (nginx `autoindex off`).

### Hotlink protection (`hotlink`) — one setting per account, applied to all its sites

| Method + path | Body | Response |
|---|---|---|
| `GET A/hotlink` | — | `{ enabled, allowed_urls:[host], extensions:[ext], allow_direct, redirect_url, own_domains, default_extensions, updated_at }` |
| `PUT A/hotlink` | `{ enabled, allowed_urls?:[host or URL (normalised to host, wildcard prefix stripped)], extensions?:[…] (empty → jpg,jpeg,gif,png,bmp,webp), allow_direct? (default true = requests without Referer allowed), redirect_url? (http/https, null = answer 403) }` | same as GET |

Own domains (and their sub-domains) are always allowed. Executable extensions (`php`, `phtml`, `phar`, `cgi`, `pl`, `py`, `sh`, …) are refused (400).

### Error pages (`error_pages`)

| Method + path | Body | Response |
|---|---|---|
| `GET A/error-pages` | — | `{ codes:[{code,title:Msg}], domains:[{domain_id,domain,pages:[{code,custom,updated_at}]}] }` — codes 400 401 403 404 500 502 503; alias domains excluded |
| `GET A/error-pages/:domainId/:code` | — | `{ domain_id, domain, code, custom, content, default_content, updated_at }` |
| `PUT A/error-pages/:domainId/:code` | `{ content: html (1-100 000 chars) }` | `{ domain_id, domain, code, custom:true, content }` |
| `DELETE A/error-pages/:domainId/:code` | — | `{ ok }` (back to the nginx/PHP default; idempotent) |

Audit actions: `files.upload/create/mkdir/edit/rename/move/copy/delete/delete_permanent/chmod/compress/extract/trash_restore/trash_empty`,
`files.ftp_create/ftp_update/ftp_delete/ftp_kill/ftp_settings`, `files.privacy_create/privacy_update/privacy_delete/privacy_user_add/privacy_user_password/privacy_user_delete`,
`files.indexes_set`, `files.hotlink_set`, `files.error_page_set/error_page_reset`.

## 5. Linux requirements (Ubuntu 26.04, panel runs as root, `KP_MODE=linux`)

**Packages:** `pure-ftpd` (with `pure-ftpd-common`; PureDB backend is built in), `zip`, `unzip`, `tar` (archives; run **as the account uid/gid**),
`openssl`, `ufw`, `nginx` (from the web stack). Copy/move/delete/chmod/upload/edit are done in-process by the panel (no `cp`/`mv`).

**Services:** `pure-ftpd` enabled + started (`systemctl enable --now pure-ftpd`). It has no reload and no config test: the panel restarts it after writing
config and checks `systemctl is-active`; on failure it restores all previous files and restarts again.

**Files and directories written by the panel**

| Path | Owner / mode | Content |
|---|---|---|
| `/etc/pure-ftpd/conf/TLS` | root 0644 | `0` disabled, `1` optional, `2` required |
| `/etc/pure-ftpd/conf/PassivePortRange` | | `<min> <max>` (default `30000 30100`) |
| `/etc/pure-ftpd/conf/MaxClientsNumber`, `MaxClientsPerIP`, `MaxIdleTime` | | numbers (idle in minutes) |
| `/etc/pure-ftpd/conf/NoAnonymous` | | `yes` (anonymous FTP is never allowed) |
| `/etc/pure-ftpd/conf/ChrootEveryone` | | `yes` |
| `/etc/pure-ftpd/conf/PureDB` | | `/etc/pure-ftpd/pureftpd.pdb` |
| `/etc/pure-ftpd/conf/UnixAuthentication` | | `yes` (lets the account's own system user log in) |
| `/etc/pure-ftpd/conf/DontResolve` | | `yes` |
| `/etc/pure-ftpd/conf/ForcePassiveIP` | | public IP; file removed when blank |
| `/etc/pure-ftpd/conf/Umask` | | `133 022` |
| `/etc/pure-ftpd/conf/MinUID` | | `1000` |
| `/etc/pure-ftpd/pureftpd.passwd`, `/etc/pure-ftpd/pureftpd.pdb` | root 0600 | virtual users, maintained only through `pure-pw … -m` |
| `/etc/nginx/krevia/htpasswd/<account>/<dirId>.htpasswd` | `root:www-data` 0640, dir 0750 | `user:$apr1$…` lines, one file per protected folder, **outside the home** |
| `/etc/nginx/krevia/errorpages/<account>/<domainId>/kp-error-<code>.html` | root 0644 | custom error page |
| `/etc/nginx/sites-enabled/kp-<domain>.conf` | root | rendered by core `webserver.ts`; this module contributes through `registerVhostContributor('files', …, order 60)` (see below) |

**Commands run (all via `execFile`, no shell):** archives (uid/gid of the account, 30 min timeout): `zip -r -q -y <dir>/.kp-tmp-<rand>.zip <names…>` (cwd = parent folder,
names starting with `-` are passed as `./name`), `tar -czf <dir>/.kp-tmp-<rand>.tar.gz -C <parent> -- <names…>` (temp file next to the destination, then renamed),
`unzip -q -o|-n <archive> -d <dest>`, `tar -xf <archive> -C <dest> --no-same-owner --no-same-permissions [--skip-old-files]`;
`ln -sfn ../conf/PureDB /etc/pure-ftpd/auth/50pure` and `ln -sfn ../conf/UnixAuthentication /etc/pure-ftpd/auth/65unix` (each settings save, idempotent);
`pure-pw useradd <login> -u <uid> -g <gid> -d <abs dir> [-N <quotaMB>] -m` (password on stdin, twice),
`pure-pw passwd <login> -m`, `pure-pw usermod <login> [-d dir] [-N quota] -m`, `pure-pw usermod <login> -R 0.0.0.0/0,::/0 -m` (suspend; retried with `-R 0.0.0.0/0` if the build rejects the IPv6 mask) / `-R '' -m` (unsuspend),
`pure-pw userdel <login> -m`, `pure-ftpwho` (parsed, pipe format), `kill -TERM <pid>`, `systemctl restart|is-active pure-ftpd`, `ufw allow <min>:<max>/tcp comment krevia-ftp-passive`
(+ delete of the previous range), `getent group www-data`. nginx validation/reload is done by core (`nginx -t` + reload, automatic rollback). Passwords are
never placed in arguments or logs.

**nginx directives contributed to every vhost** (per site, from DB state):
- `top` (http level): `map $uri $kp_ab_<domainId> { default off; ~^/\.well-known/acme-challenge/ off; ~^/<dir>(?:/|$) "<realm>"; … }` and
  `map $uri $kp_af_<domainId> { default ""; ~^/<dir>(?:/|$) /etc/nginx/krevia/htpasswd/<account>/<id>.htpasswd; … }` (deepest folder first);
- `server`: `auth_basic $kp_ab_<id>; auth_basic_user_file $kp_af_<id>;` (only when at least one enforced folder exists; a variable value `off`
  disables auth), `error_page <code> /kp-error-<code>.html;` (when custom error pages exist). **No** `fastcgi_intercept_errors`/`proxy_intercept_errors`:
  error responses produced by the application itself (WordPress REST API JSON, theme 404 templates) pass through; the custom pages cover errors nginx
  generates (missing static files, 401 of directory privacy, 502/503 when PHP-FPM is down, …);
- `locations`: `location ~ ^/<dir>(?:/.*)?/$ { try_files $uri/ /index.php?$args; autoindex on|off; autoindex_exact_size off; autoindex_localtime on; }`
  (the `try_files` keeps pretty URLs ending in `/` working: only real folders are listed, everything else goes to the front controller like the
  default `location /`) + `location = /<dir> { return 301 $scheme://$host/<dir>/$is_args$args; }`;
  `location ~* \.(?:jpg|png|…)$ { valid_referers [none blocked] <own domains + *.own> <allowed + *.allowed>; if ($invalid_referer) { return 403|302 <url>; } expires 30d; try_files $uri =404; }`;
  `location = /kp-error-<code>.html { root /etc/nginx/krevia/errorpages/<account>/<domainId>; internal; auth_basic off; }`.
The `http` context must `include /etc/nginx/sites-enabled/*.conf;` (core) so the `map` blocks are legal at that level.

**One-time installer steps**
1. `apt install -y pure-ftpd pure-ftpd-common zip unzip tar openssl ufw`.
2. `install -d -m 0755 /etc/nginx/krevia /etc/nginx/krevia/htpasswd /etc/nginx/krevia/errorpages` (the panel also creates them on demand).
3. `install -m 0600 /dev/null /etc/pure-ftpd/pureftpd.passwd && pure-pw mkdb` (creates the empty PDB).
4. TLS certificate: `openssl req -x509 -nodes -newkey rsa:2048 -sha256 -days 3650 -subj "/CN=<server hostname>" -keyout /etc/ssl/private/pure-ftpd.pem -out /etc/ssl/private/pure-ftpd.pem && chmod 600 /etc/ssl/private/pure-ftpd.pem`
   (the panel refuses `tls` ≠ `disabled` while this file is missing; the ssl module may later replace it with the hostname's Let's Encrypt chain concatenated key+cert).
5. Write the default config once through the API (`PUT /api/admin/ftp/settings` with the defaults) or let the installer create the `conf/*` files listed above, then `systemctl enable --now pure-ftpd`.
6. Auth backends (Debian `pure-ftpd-wrapper` only enables a backend through a symlink in `/etc/pure-ftpd/auth/`):
   `ln -sfn ../conf/PureDB /etc/pure-ftpd/auth/50pure && ln -sfn ../conf/UnixAuthentication /etc/pure-ftpd/auth/65unix` (the panel re-creates both on
   every settings save). Remove `/etc/pure-ftpd/auth/70pam` (PAM is not used) and any MySQL/LDAP/PostgreSQL link.
7. Firewall: `ufw allow 21/tcp comment krevia-ftp` and `ufw allow 30000:30100/tcp comment krevia-ftp-passive` (the panel re-applies the passive range when changed). Behind NAT, set `force_passive_ip`.
8. Quotas: per-FTP-user `quota_mb` is enforced by Pure-FTPd itself (`-N`); no kernel quota is needed. The package `disk_mb` limit is enforced by the panel for file-manager writes and by the core usage scan.

**Ownership model:** every file created through the file manager (upload, create, mkdir, copy, extract, restore) is `lchown`ed to the account uid/gid (never root);
new files in a setgid parent (e.g. `public_html`, group `www-data`) keep the parent group. Trash lives in `~/.trash/<id>/<name>` (inside the account quota), metadata in the `files_trash` table.

## 6. Sim-mode behaviour

- The home lives in the sandbox (`data/sandbox/home/<account>`); the file manager works for real on it (including symlink refusal, archives, trash, chmod), so the UI is fully usable.
- `pure-pw`, `kill`, `ufw`, `ln`, `systemctl`, `zip`, `unzip`, `tar` calls are only recorded in `system_commands` (archives are then really built/extracted in the sandbox with adm-zip / node-tar; symlink entries and zip-slip names are skipped) (arguments visible; passwords go through stdin and are never logged); the `/etc/pure-ftpd/conf/*` files are written into the sandbox.
- FTP sessions are simulated: deterministic, believable sessions (some uploading) for the account's FTP logins; killing one removes it; suspended/deleted users lose theirs.
- nginx vhosts (including privacy/indexes/hotlink/error-page directives), htpasswd files and error-page files are really rendered into the sandbox under `/etc/nginx/...`; `nginx -t` is simulated as OK.
- `seed()` also creates one FTP user `webdev@<primary domain>` (quota 1024 MB, `public_html`) for every other non-suspended demo account.
- `seed()` (demo accounts[0] = kreviademo): realistic Indonesian site files (`public_html`, `dokumen`, archives), two trash items, three FTP users (`toko`, `desainer`, `cadangan`), a protected folder `public_html/area-klien` with two users, directory indexes on `unduhan`, hotlink protection (google/facebook/instagram allowed), and a custom 404 page.

## Security hardening

- `GET .../files/search?q=`: `*` and `?` wildcards are matched by a linear-time matcher (no RegExp). More than 6 `*` or a pattern longer than 100 characters answers `400`. The walk is still capped at 200-500 results, 100000 entries and 8 s.
- Root-run operations on tenant paths (TOCTOU, B11): the final path component is opened with `O_NOFOLLOW` and the inode is compared with the validated one (download, text read, chmod, copy source); the real parent directory is re-validated right before each rename/copy/mkdir/delete. A swapped symlink answers `403`. Residual risk: a parent directory swapped between that last check and the syscall. Closing it fully needs the operations to run with the account's uid/gid (child process via `runuser` or a setuid helper); archive create/extract already do (`archive.ts`).

## Run-as-account file operations (B11)

In linux mode the panel never mutates tenant paths as root. Every write goes through `runuser -u <account> --` with a fixed
command set and `--` before the paths: save/create/upload stream the bytes into a `.kp-tmp-*` file with `tee` (`sys.writeAs`,
quota counted while streaming), then `chmod` + `mv -T` as the user; mkdir (`mkdir -m`), copy (`cp -R -P --preserve=mode,timestamps -T`,
planned and quota-checked in-process first, symlinks copied as links and never followed), rename/move (`mv -T`), delete
(`rm -rf --one-file-system`), chmod (batched per mode), trash/restore/purge and the final rename of a new archive all run as the
account. zip/unzip/tar already run with the account uid/gid. A tenant-planted symlink or rename race can therefore only reach
files the tenant could touch anyway. One exception: a directory whose setgid bit must survive although its group is not the
account's own group (document roots, group `www-data`) is chmodded through an O_NOFOLLOW descriptor whose inode must match the
validated one (the kernel would clear the bit for a non-member). In sim mode the same operations run in-process in the sandbox.

