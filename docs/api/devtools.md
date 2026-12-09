# devtools — Applications, Git, cron, Redis, web terminal

Server module `server/src/modules/devtools/`. Everything is mounted under `/api`. Errors use the core shape
`{ "error": { "code", "message", "fields?" } }` with the message already localised.
Common statuses: `400` validation (`fields` per input), `401` not logged in, `403` forbidden / feature disabled
(`code: feature_disabled`) / package limit (`code: limit_reached`), `404` not found **or foreign account**,
`409` conflict (duplicate, busy, git failure), `423` account suspended (writes), `429` too many terminal sessions.

## 1. Summary

| Item | Value |
|---|---|
| Feature keys (package can disable) | `nodeapps` (Node.js/Python/Ruby apps), `git`, `cron`, `terminal`, `redis` |
| Package limits used | `max_apps`, `max_cron_jobs`, `shell_access` (terminal) |
| Usage keys provided | `apps`, `cron_jobs` (merged into `GET /api/accounts/:id` -> `usage`) |
| Admin permissions | `devtools.manage` (default on; view customer apps, redis and cron in reseller scope; starting/stopping them needs `devtools.terminal`), `devtools.terminal` (default **off**; resellers may open customer terminals) |
| Settings key `devtools` | `port_min` 20000, `port_max` 29999, `terminal_idle_minutes` 30 (0 = never), `terminal_max_per_account` 3, `redis_max_mb` 512, `hook_public_url` "", `hook_local_url` "", `git_timeout_minutes` 10, `deploy_timeout_minutes` 15, `extra_runtimes` [] |
| Jobs (poll `GET /api/jobs/:id`) | `devtools.app.install`, `devtools.git.clone`, `devtools.git.pull`, `devtools.git.deploy` |
| Timers | `terminal-idle` (60 s), `app-health` (2 min, linux: refresh running/failed), `maintenance` (6 h: prune deployments to 50 per repo, terminal history 90 d, cron runs 60 d) |
| Audit actions | `devtools.app.{create,update,delete,start,stop,restart,install,run_script,env_reveal}`, `devtools.git.{key_create,key_delete,repo_create,repo_clone,repo_update,repo_delete,pull,deploy,hook_enable,hook_disable,webhook,deploy_failed}`, `devtools.cron.{create,update,delete,run,settings}`, `devtools.redis.{enable,update,start,stop,restart,reset_password,flush,disable}`, `devtools.terminal.{open,root_open,close,kill}`, `devtools.settings.update` |

Hosting endpoints start with `/api/accounts/:accountId` (call it `A`). Customers: own accounts only (foreign -> 404).
Staff (super admin; reseller for accounts with `reseller_id = me`) may use them too. Writes need an active account (423 otherwise).
Lists accept `page`, `perPage` (max 200), `search`, `status`, `sort`, `order` and return `{ items, total, page, perPage, pages }`.
Secrets (env values flagged `secret`, deploy-key private keys, Redis password, webhook token) are never returned after creation,
except where marked "one-time" / "reveal".

## 2. Applications (feature `nodeapps`)

App object: `{ id, account_id, name, runtime: "node"|"python"|"ruby", runtime_version: "22", domain_id, domain, url_path: "/api",
url: "http://krevia-demo.id/api/", app_root: "apps/api-toko", startup_file, start_command, mode: "production"|"development", port: 20000,
env: [{key, value: "••••••••" (when secret), secret}], enabled, autostart, status: "running"|"stopped"|"failed", unit: "kp-app-<user>-<id>.service"|null,
last_started_at, last_install_at, created_at, updated_at }` (+ `warnings: [Msg]` on create/get/patch).

| Method & path | Body / query | Response |
|---|---|---|
| GET `A/apps/runtimes` | – | `{ items: [{runtime, version, full_version, binary, default}], defaults: {node:"app.js", python:"app.py", ruby:"app.rb"} }` |
| GET `A/apps` | `search` (name/domain), `status`, `runtime`, paging | list + `limit` (0 = unlimited), `used` |
| POST `A/apps` -> 201 | `{ name, runtime, runtime_version?, domain_id, url_path="/", app_root, startup_file?, start_command?, mode="production", env?: [{key,value,secret?}], autostart=true, scaffold=true, start=false }` | app (+ `start_error` when `start:true` failed; the app stays created) |
| GET `A/apps/:id` | – | app |
| GET `A/apps/:id/env` | – | `{ items: [{key, value (clear), secret}], mask }` (explicit reveal; audited as `devtools.app.env_reveal`; **403 for read-only API tokens**) |
| PATCH `A/apps/:id` | any of `name, runtime_version, domain_id, url_path, app_root, startup_file, start_command, mode, env, enabled, autostart, restart` (`restart:false` = do not restart a running app after changing runtime fields). An env item with `value: "••••••••"` keeps the stored secret | app |
| DELETE `A/apps/:id` | `?delete_files=1` also removes the app folder and the Python venv | `{ ok: true }` |
| POST `A/apps/:id/{start,restart,stop}` | – | app (409 with the last log lines when the process dies right after start) |
| GET `A/apps/:id/status` | – | `{ status, port, last_started_at }` |
| GET `A/apps/:id/logs` | `?lines=200` (10-1000) | `{ source: "journal"|"file", lines: [string] }` |
| POST `A/apps/:id/install` -> 202 | – | `{ job }` — `npm ci/install` (node, `--omit=dev` in production), venv + `pip install -r requirements.txt` (python), `bundle install` (ruby) |
| POST `A/apps/:id/run-script` -> 202 | `{ script }` (node only, `[A-Za-z0-9:_.-]{1,64}`, not starting with `-`) | `{ job }` — `npm run <script> --if-present` |
| GET `A/devtools` | – | landing summary `{ apps:{used,limit,running}, git:{repos,keys}, cron:{used,limit}, redis:{enabled}, terminal:{shell_access}, mask }` (no feature gate) |

Rules: URL path is `/` or `/seg/seg` (letters, digits, `.`, `_`, `~`, `-`; never `/.well-known`); an app on `/` takes over the whole domain (PHP/static
disabled for that vhost; a warning is returned). `domain_id` must be a non-alias domain of the account. `app_root` may only contain letters, digits, space, `.`, `_`, `-`, `@`, `+` and `/` (no segment starting with `-` or with leading/trailing spaces; `%` is refused because it is a systemd specifier). `(domain, url_path)` and `name` (case-insensitive) are unique
(409). `app_root` is relative to the home, may not leave it, may not be a panel folder (`.ssh`, `.krevia`, `mail`, `tmp`, ...). Port is auto-assigned from `port_min..port_max`
(unique, not currently listening). Create limit: `max_apps`. Deleting a domain stops its apps and sets `domain_id: null`, `enabled: false`.
Suspending an account stops running apps (flag `resume_on_unsuspend`) and removes the proxy; unsuspending restarts them. A package change rewrites the units of all apps (new `MemoryMax`/`CPUQuota`/`TasksMax` apply at the next start/restart).

## 3. Git (feature `git`)

Repo object: `{ id, name, path, remote_url, branch, key_id, key_name, auto_deploy, status: "cloning"|"ready"|"error", error, head_sha, head_short, head_subject,
last_deploy_at, last_deploy_status, push_url (create-mode repos: ssh/https push address or null), created_at, updated_at, deploying }`.
`GET A/git/repos/:id` adds `current_branch, branches:{local,remote}, dirty_files, commits[10], deploy_config, hook:{enabled,url_template}, missing`.

| Method & path | Body / query | Response |
|---|---|---|
| GET `A/git/keys` | – | `{ items: [{ id, name, public_key, fingerprint, created_at, used_by: [{id,name}] }] }` (max 20) |
| POST `A/git/keys` -> 201 | `{ name }` — ed25519 key in `~/.ssh/kp_<rand>` (mode 600, owned by the user) | key object (public part only) |
| DELETE `A/git/keys/:id` | `?force=1` to delete a key that repos use (409 otherwise) | `{ ok: true }` |
| GET `A/git/repos` | `search`, `status`, paging | list |
| POST `A/git/repos` | `{ name, mode: "create"|"clone", path?="repositories/<name>", remote_url? (clone), branch="main", key_id? }` | `create` -> 201 repo (`git init -b <branch>`, `receive.denyCurrentBranch=updateInstead`); `clone` -> 202 `{ repo, job }`. https:// URLs, or `git@host:o/r.git` / `ssh://` (needs `key_id`). `file://`, option-like values, hosts not starting with a letter/digit, loopback/private hosts are refused (linux: the host name is also resolved and refused when any address is private/loopback/link-local). Max 25 repos |
| GET `A/git/repos/:id` | – | repo detail |
| PATCH `A/git/repos/:id` | `{ name?, branch?, key_id? }` (branch switch refused with uncommitted changes or a running deployment) | repo |
| DELETE `A/git/repos/:id` | `?delete_files=1` also removes the working folder | `{ ok: true }` |
| POST `A/git/repos/:id/pull` -> 202 | – (needs a remote; fetch + fast-forward only; refuses a dirty tree) | `{ job }` |
| POST `A/git/repos/:id/deploy` -> 202 | `{ pull?: boolean }` (default: pull when a remote exists) | `{ job }`; runs the tasks of `.kpanel.yml` (else `.cpanel.yml`) as the user inside the repo (`KP_REPO`, `KP_BRANCH`, `KP_COMMIT` exported); refuses a dirty tree; one deployment per repo at a time |
| GET `A/git/repos/:id/commits` | `?limit=20` (1-100) | `{ items: [{sha, short, author, date, subject}], head }` |
| GET `A/git/repos/:id/config` | – | `{ file, valid, tasks: [string], errors: [Msg] }` |
| GET `A/git/repos/:id/deployments` | paging | `{ items: [{ id, repo_id, trigger: "manual"|"webhook"|"push", status: "running"|"success"|"failed", from_sha, to_sha, branch, commit_subject, tasks_run, started_at, finished_at }], total, … }` |
| GET `A/git/repos/:id/deployments/:deploymentId` | – | deployment + `log` |
| POST `A/git/repos/:id/hook` | – enable push-to-deploy | `{ enabled: true, token, url, note }` **one-time** (only the sha256 is stored). Repos with a remote: paste `url` as GitHub/GitLab webhook (push events). Server-side repos: also writes `.git/hooks/post-receive` (curl to `hook_local_url`) |
| DELETE `A/git/repos/:id/hook` | – | `{ enabled: false }` (removes the hash and the post-receive hook) |
| POST `/api/hooks/devtools/git/:token` | public (no cookie, no CSRF header); body is the GitHub/GitLab push payload | `200 {ok, ignored, reason:"other_branch"}` (push to another branch), `200 {ok,pong}` (GitHub ping), `202 {ok, queued: true, job_id}`, `202 {queued:false, reason:"busy"}` (busy / <3 s since the last hit), `404` (unknown/disabled token), `403` (`feature_disabled`: the package no longer includes `git`), `423` suspended |

`.kpanel.yml` format (`.cpanel.yml` identical):
```yaml
deployment:
  tasks:
    - export DEPLOYPATH=/home/kreviademo/public_html/toko
    - /bin/mkdir -p $DEPLOYPATH
    - /bin/cp -R * $DEPLOYPATH
```
Tasks run in one `bash -e -o pipefail` script (linux). A failed deployment notifies the account owner. The account owner must keep the tree clean (commit or discard) before deploying.

## 4. Cron jobs (feature `cron`)

Job object: `{ id, name, schedule, command, output: "mail"|"discard"|"log", enabled, last_run_at, last_exit_code, log_path (".krevia/cron/job-<id>.log" when output=log), warnings: [Msg], created_at, updated_at }`.

| Method & path | Body | Response |
|---|---|---|
| GET `A/cron` | `search` (name/command), `status=enabled|disabled`, paging | `{ items, total, …, presets: [{key, schedule, label:{id,en}}], limit, used, mailto, effective_mailto }` |
| GET `A/cron/crontab` | – | `{ content (the real crontab), foreign (number of non-panel lines) }` |
| PUT `A/cron/settings` | `{ mailto: "" or email }` (empty = account owner's email) | `{ mailto, effective_mailto }` |
| POST `A/cron` -> 201 | `{ name?="", schedule (5 fields or @daily/@hourly/...), command (1 line, <=2000), output="mail", enabled=true }` | job. Limit `max_cron_jobs` |
| GET / PATCH / DELETE `A/cron/:id` | PATCH: any of `name, schedule, command, output, enabled` | job / job / `{ ok: true }` |
| POST `A/cron/:id/run` | – run now as the user (120 s timeout) | `{ id, cron_id, trigger, exit_code, output, duration_ms, started_at, success }` |
| GET `A/cron/:id/runs` | – | `{ items: [last 20 manual runs] }` |
| GET `A/cron/:id/log` | `?lines=200` | `{ available, path, lines }` |

The panel owns only the lines it marks. Generated crontab (user lines above are preserved byte for byte):
```
#KP:mailto
MAILTO="andi@example.id"
#KP:1 Backup harian
0 2 * * * exec >>/home/u/.krevia/cron/job-1.log 2>&1; cmd
#KP:4 off Disabled job
#*/30 * * * * exec >>/dev/null 2>&1; cmd
```
`output: "mail"` lines contain only the command. The leading `exec` redirect covers every command of an `a && b; c` chain and keeps working when the command ends with a `# comment`. `%` in commands is escaped by the panel (`%`). Every change rewrites the full crontab through `crontab -u <user> -`; if the system rejects it the DB change is rolled back (409).
While an account is suspended all panel lines are commented out; unsuspend restores them.

## 5. Redis per account (feature `redis`)

| Method & path | Body | Response |
|---|---|---|
| GET `A/redis` | – | `{ enabled: false, max_mb, default_mb }` or `{ enabled: true, status: "running"|"stopped", maxmemory_mb, socket_path, connect: { socket, host, port, url_template }, unit, created_at, updated_at, max_mb, stats: { used_memory_mb, keys, uptime_seconds, connected_clients }|null }` |
| POST `A/redis` -> 201 | `{ maxmemory_mb = 64 }` (16..`redis_max_mb`, 400 otherwise) | overview + `password` **one-time** + `password_note` (409 if already enabled) |
| PATCH `A/redis` | `{ maxmemory_mb }` (16..`redis_max_mb`) | overview (a running instance is restarted) |
| POST `A/redis/{start,stop,restart}` | – | overview |
| POST `A/redis/reset-password` | – | `{ password, password_note }` one-time |
| POST `A/redis/flush` | – | `{ ok: true }` (FLUSHALL; 409 when stopped or when Redis refuses the command) |
| DELETE `A/redis` | – (stops and removes the unit and config; the data directory `~/.krevia/redis` is kept) | `{ ok: true }` |

Instance listens on a unix socket only (`port 0`, `unixsocketperm 700`), `allkeys-lru`, password required.

## 6. Web terminal (feature `terminal`, package `shell_access`)

`GET /api/accounts/:accountId/terminal` — with `Upgrade: websocket` it opens the terminal; a plain GET returns `{ websocket: true, path, mode: "linux"|"sim", shell_access, active, max_sessions, idle_minutes }`.
Authorisation runs **before** the upgrade (HTTP errors): 401, 404 foreign account, 403 (no shell access in the package / read-only API token / reseller without `devtools.terminal` / `Origin` host != `Host`), 423 suspended, 429 session limit.
Browsers send the session cookie automatically; non-browser clients may use an API token. Customers need `accountLimits(account).shell_access`.

Frames are JSON text messages.

| Direction | Frame |
|---|---|
| client -> server | `{"type":"input","data":"ls\r"}` (raw keystrokes, UTF-8, <= 64 KiB), `{"type":"resize","cols":120,"rows":30}` (accepted; linux PTY size is fixed at spawn: `COLUMNS=120 LINES=30`), `{"type":"ping"}` |
| server -> client | `{"type":"ready","mode","scope":"account"|"root","shell":"/bin/bash","session":"<id>","user"}`, `{"type":"output","data":"..."}`, `{"type":"pong"}`, `{"type":"error","message"}` (bad frame), `{"type":"exit","code":0,"reason":"exit|client|idle|suspended|deleted|shell_revoked|admin|overflow|server_error|shutdown","message":"<Indonesian text>"}` followed by close code 1000 |

Sessions end on `exit` in the shell, idle time (`terminal_idle_minutes`), account suspension/deletion, revoked shell access (package change), admin kill, or output backlog > 8 MiB.

| Method & path | Who | Response |
|---|---|---|
| GET `A/terminal/sessions` | account member | `{ items: [{ id, account_id, user_id, username, scope, mode, ip, bytes_in, bytes_out, started_at, ended_at, end_reason, active }], total, … }` |
| DELETE `A/terminal/sessions/:sessionId` | account member (writes) | `{ ok: true }` closes a live session (404 if not active) |

## 7. Admin (WHM-like)

| Method & path | Who | Request / response |
|---|---|---|
| GET `/api/admin/devtools/overview` | `devtools.manage` (scoped) | `{ apps:{total,running,failed}, repos:{total,auto_deploy}, cron:{total,enabled}, redis:{total,running}, terminals:{active}, runtimes }` |
| GET `/api/admin/devtools/runtimes` | `devtools.manage` | `?refresh=1` re-detects. `{ items: [{runtime, version, full_version, binary, default, apps}], missing: [{runtime, version, apps}] }` (`missing` = versions apps use that are no longer installed) |
| GET `/api/admin/devtools/apps` | `devtools.manage` (reseller sees own accounts) | `search` (app/domain/user), `status`, `runtime`, `accountId`, `sort` (`name,account,status,runtime,created`), paging; items are app objects + `account: {id, username}` |
| POST `/api/admin/devtools/apps/:id/{start,stop,restart}` | `devtools.terminal` (same gate as `/api/accounts/:id/apps/:id/*`: the start command runs as the customer) | app + `account` (404 outside scope, 423 when starting on a suspended account) |
| GET / PUT `/api/admin/devtools/settings` | super admin | GET `{ settings, defaults }`; PUT partial (strict keys): `port_min/port_max` (>=1024, range >= 100 ports), `terminal_idle_minutes` 0-1440, `terminal_max_per_account` 1-20, `redis_max_mb` 16-65536, `hook_public_url` / `hook_local_url` (http(s) URL or ""), `git_timeout_minutes`, `deploy_timeout_minutes`, `extra_runtimes: [{runtime, version "20", binary "/abs/path"}]` (<= 20) -> `{ settings }` |
| GET `/api/admin/terminal` | super admin | websocket (same protocol; `scope:"root"`, root shell; max 5 live) or plain GET info `{ websocket, path, mode, active, idle_minutes }` |
| GET `/api/admin/terminal/sessions` | super admin | root-terminal history (`?scope=all` for every terminal session) |
| DELETE `/api/admin/terminal/sessions/:sessionId` | super admin | kill a live session of any account |

Global search (`GET /api/search?q=`) returns `app` and `git` items within the user's scope.

## 8. Linux requirements (Ubuntu 26.04, panel runs as root, `KP_MODE=linux`)

**apt packages**: `nginx`, `git`, `openssh-client` (ssh-keygen/ssh), `cron`, `util-linux` (`runuser`, `script`; preinstalled), `bash`, `curl`, `systemd`,
`nodejs npm` (distro Node; extra versions under `/opt/krevia/node/<major>/bin/node`), `python3 python3-venv python3-pip`, `ruby ruby-bundler` (optional),
`build-essential` (native npm/pip modules), `redis-server` (binary only; see below).
**One-time installer steps**
1. `systemctl disable --now redis-server` (the panel runs one private instance per account; the distro unit would only waste memory/port 6379).
2. `mkdir -p /etc/krevia-run/apps /etc/krevia-run/redis` (0755 root; the panel also creates them). Keep `/etc/systemd/system` writable by root (default).
3. Make sure `systemctl daemon-reload` works and `cron.service` is enabled; local mail (Postfix `sendmail`) is needed for cron `MAILTO`.
4. Optional: extra Node versions in `/opt/krevia/node/<major>/` (tarballs from nodejs.org); then list nothing else — they are auto-detected. Other interpreters: add under `extra_runtimes` in settings.
5. Set `hook_public_url` when the panel is reached through another origin than `https://<server hostname>:<panel port>`, and `hook_local_url` only if the panel does not listen on `127.0.0.1:<panel port>` over plain HTTP.
6. The reverse proxy in front of the panel must pass WebSocket upgrades for `/api/` (`proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade"; proxy_http_version 1.1;`) and preserve `Host`.

**Files written by the module**

| Path | Content / mode |
|---|---|
| `/etc/systemd/system/kp-app-<user>-<appId>.service` | `User=<user>`, `Group=<user>`, `WorkingDirectory=<home>/<app_root>`, `EnvironmentFile=/etc/krevia-run/apps/kp-app-<user>-<appId>.env`, `ExecStart=/bin/bash /etc/krevia-run/apps/kp-app-<user>-<appId>.sh`, `Restart=on-failure`, `NoNewPrivileges`, `PrivateTmp`, `ProtectSystem=full`, `MemoryMax`/`CPUQuota`/`TasksMax` from the package (`memory_mb`, `cpu_percent`, `max_processes`) — 0644 |
| `/etc/krevia-run/apps/kp-app-<user>-<appId>.env` | `PORT`, `HOST=127.0.0.1`, mode vars, user env (0600 root) |
| `/etc/krevia-run/apps/kp-app-<user>-<appId>.sh` | wrapper: cd root, PATH (runtime dir, venv, node_modules/.bin), `exec` runtime/startup file or custom command (0755 root) |
| nginx vhost (`/etc/nginx/sites-*/kp-<domain>.conf`, rendered by core `webserver`) | `registerVhostContributor('devtools-apps')`: `location / { proxy_pass http://127.0.0.1:<port>; ... Upgrade/Connection headers, 120 s timeouts, client_max_body_size 64m }` for path `/` (PHP disabled), or `location ^~ /path/` + `location = /path` for sub paths. No contribution while the account is suspended or the app is disabled |
| `/etc/krevia-run/redis/<user>.conf` | `port 0`, `unixsocket <home>/.krevia/redis/redis.sock`, `unixsocketperm 700`, `maxmemory`, `allkeys-lru`, `requirepass` (0600, owner = user) |
| `/etc/systemd/system/kp-redis-<user>.service` | `User=<user>`, `ExecStart=/usr/bin/redis-server /etc/krevia-run/redis/<user>.conf`, `Type=notify` |
| `<home>/.krevia/redis/`, `<home>/.krevia/cron/job-<id>.log`, `<home>/.ssh/kp_<rand>[.pub]` | user-owned data (key 0600) |
| user crontab via `crontab -u <user> -` | spool `/var/spool/cron/crontabs/<user>` (see section 4) |
| `<repo>/.git/hooks/post-receive` | only for server-side repos with push-to-deploy |
| app folder `<home>/<app_root>/` (+ `sample` startup file and `package.json` when `scaffold`), Python venv `<home>/.krevia/venv/<appId>` | user-owned |

**Commands run** (all via `execFile`, never a shell string): `systemd-analyze verify <unit>` (a rejected unit rolls the files back), `systemctl daemon-reload | enable | disable | start | stop | restart | reset-failed <unit>`,
`systemctl is-active` / `journalctl -u <unit> -n <N> --no-pager` (status and logs), `runuser -u <user> -- env -i HOME=… PATH=… <cmd>` for everything executed as the customer
(`npm ci|install|run`, `python -m venv`, `pip install -r`, `bundle install`, `git clone|fetch|merge --ff-only|init|log|status|switch`, `ssh-keygen -t ed25519`, deployment tasks via
`/bin/bash --noprofile --norc -e -o pipefail -c`, cron "run now" via `/bin/sh -c`, `redis-cli -s <socket>` with `AUTH <password>` + `INFO`/`FLUSHALL` written to **stdin** (never in argv/env, `sensitive: true`), and for every file/folder the panel creates, reads or deletes inside a home: `mkdir -p`, `chmod <mode>`, `tee <file>` (content on stdin), `tail -c <max> <file>`, `rm -f|-rf` — always as the account user after a realpath check that the path stays inside the home, so a symlink planted by the customer can never make root write, chown, read or delete outside it), `crontab -u <user> -l | - | -r`, `ss -ltn` (find free ports),
`curl` (post-receive hook). Git runs with `GIT_TERMINAL_PROMPT=0`, `GIT_ALLOW_PROTOCOL=https:ssh`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_SSH_COMMAND='ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=20 [-i <key> -o IdentitiesOnly=yes]'`.
Terminal: the panel `spawn`s `runuser -u <user> -- script -qfc "/bin/bash -l" /dev/null` with a minimal environment (`HOME USER LOGNAME SHELL PATH LANG TERM=xterm-256color COLUMNS=120 LINES=30`; no panel secrets);
the root terminal spawns `script -qfc "/bin/bash -l" /dev/null`. Sessions are killed with SIGHUP, then SIGKILL after 3 s.
**Firewall**: no new public ports. App ports (`20000-29999`) listen on `127.0.0.1` only and must stay closed externally; the webhook uses the panel's existing HTTPS port.
**Boot**: units are `enable`d (when `autostart`) so systemd restarts apps and Redis without the panel; the panel only reconciles status every 2 minutes.

## 9. Sim mode (default on Windows/dev/demo)

* All files are written into the sandbox through `sys` (units, env, wrapper, redis conf, crontab at `/var/spool/cron/crontabs/<user>`, vhost via core); every `systemctl`/`crontab`/`runuser` call is recorded in `system_commands` and answers success.
* Runtimes are simulated: Node 22 + 24, Python 3.14 + 3.12, Ruby 3.4. Start/stop only flips the status; logs come from a per-app file written by the panel; `npm install`/`pip` produce simulated output (marker files).
* Git is real but local: `git` runs in the sandbox, hardened because it executes on the panel host: `GIT_CONFIG_GLOBAL` = an empty panel file, `GIT_CONFIG_NOSYSTEM=1`, `GIT_ATTR_NOSYSTEM=1`, `GIT_CEILING_DIRECTORIES` = parent of the home, `-c core.fsmonitor=false -c core.hooksPath=<empty> -c diff.external= -c core.attributesFile=<empty> -c protocol.allow=never ...`, `--no-textconv --no-ext-diff` for log/show/diff, and repositories whose `.git/config` contains program-running settings (`[filter]`, `[diff]`, `[include]`, `[alias]`, `fsmonitor`, `textconv`, `hooksPath`, `sshCommand`, `pager`, `editor`, `worktree`, ...) or whose `.git` is a file/linked worktree are refused (409 on API calls, exit 1 in the emulated shell). "Clone" creates a repository with a README, `index.html`, a sample `.kpanel.yml` and one commit; "pull" adds a changelog commit.
  SSH keys are really generated (`ssh-keygen`, or a pure-Node fallback).
* Deployment tasks and cron "run now" run in an emulated, sandbox-confined shell (`help pwd cd ls cat head tail echo mkdir touch rm cp mv env whoami id hostname uname date clear exit php -v node -v npm -v python3 -V ruby -v` and read-only `git` sub-commands; `;` and `&&` supported; `cp -r` never follows symlinks; pipes are refused (exit 2) and unknown binaries answer "command not found" (exit 127; skipped with a note inside deployments)).
* The web terminal runs the same emulated shell behind a line editor (backspace, Ctrl-C/D/L/U, history with up/down). The root terminal is an emulated root shell confined to the sandbox.
* Redis stats are simulated. Seed data (`npm run seed`): 3 apps (2 running), 1 repo with 3 deployments and a deploy key, 4 cron jobs (1 disabled, run history), Redis 64 MB for `kreviademo`.

## Reseller permissions (security review)

Staff of role `admin` (reseller) need `devtools.manage` to view apps, redis and cron; every **write** on `nodeapps`, `git`, `cron` and the **terminal** runs code as the customer's system user and therefore needs `devtools.terminal` (default off). A reseller with `permissions = []` gets 403 on all of them; super admins are unrestricted, customers are limited by their package.
