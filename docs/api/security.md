# security — API & Linux requirements

Module key `security` (server: `server/src/modules/security/`, tests: `server/test/security.test.ts`).
Covers: IP blocker, SSH keys, AI-bot blocking, ModSecurity (per site + global), UFW firewall, Fail2ban, panel brute-force
protection, SSH server settings, ClamAV malware scanner, security advisor.

All routes are under `/api`. JSON in/out. Errors: `{ "error": { "code", "message", "fields?" } }` (message localised).
Dates are `YYYY-MM-DD HH:MM:SS` UTC. Lists: `{ items, total, page, perPage, pages }` (query `page`, `perPage`, `search`, `sort`, `order`, `status`).
Every mutation is audited as `security.<area>.<action>`.

## 1. Features, permissions, settings

| Kind | Key | Meaning |
|---|---|---|
| feature | `security` | IP blocker, AI bots, ModSecurity, malware (hosting area). Package can disable it (customer gets 403). |
| feature | `ssh` | SSH access info + SSH keys (hosting area). |
| admin permission | `security.malware` (default on) | reseller may scan / clean the accounts they manage. Everything else under `/admin/security/*` is **super admin only** (403 otherwise). |
| usage keys | `blocked_ips`, `ssh_keys` | `accountUsage()` counters. |
| settings (`getSetting`) | `security_modsec` `{enabled, mode: On\|DetectionOnly, crs, paranoia 1-4, anomaly_threshold}` | global ModSecurity |
| | `security_ssh` `{port, permit_root_login: yes\|prohibit-password\|no, password_authentication, max_auth_tries}` | sshd drop-in (also used for the account SSH info and the Fail2ban sshd port) |
| | `security_firewall` `{enabled, default_incoming, default_outgoing, logging}` | UFW state cache |
| | `security_bruteforce` `{enabled, ip_max_failures, window_minutes, block_minutes, notify_staff}` | panel login guard |
| | `security_malware` `{schedule: off\|daily\|weekly, hour, auto_quarantine, max_filesize_mb, notify_staff, last_scheduled_at}` | scanner |

Auth integration: `core/loginguard.ts` (`registerLoginGuard`, `runLoginGuards`). `modules/auth` `POST /auth/login` calls
`runLoginGuards({ ip, username, req })` before the password check: a guard may throw (deny list: 403, blocked IP: 429) or return `{ whitelisted: true }` (skips the built-in IP throttle).

Common rules for hosting routes (`/accounts/:accountId/security/…`): foreign / unknown account -> **404**; package disables feature -> **403** (customers only);
write on a suspended account -> **423** (customers only); staff (super admin, or reseller for accounts they manage) may use them too.

## 2. Hosting area — `/api/accounts/:accountId/security`

### Overview / score card (feature `security`)
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/overview` | – | `{ score 0-100, grade "A"-"E", checks: [{ key, status: ok\|warn\|fail\|info, weight, title:{id,en}, detail:{id,en}, link\|null }], counts: { blocked_ips, ssh_keys, ai_sites, modsec_sites, open_threats }, ssh: { enabled, port }, modsecurity_available, malware_schedule }` |

Check keys: `2fa`, `ssl`, `https_redirect`, `modsecurity` (only when globally on), `ai_bots`, `ssh_keys` (only with shell access), `malware`.

### IP blocker (feature `security`) — contributes `deny <ip>;` lines to every vhost of the account
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/blocked-ips?search&page&perPage&sort=ip\|created_at\|note&order` | – | `{ items: [{ id, account_id, ip, note, created_by, created_at }], total, page, perPage, pages, limit: 1000 }` |
| POST | `/blocked-ips` (201) | `{ ip, note? }` — `ip` = IPv4/IPv6, CIDR (`192.0.2.0/24`, normalised to the network address) or range `a.b.c.d-e.f.g.h` (<= 64 CIDR blocks) | `{ items: [added rows], skipped: [{ ip, reason: "duplicate" }] }`. 400 invalid / catch-all (`0.0.0.0/0`, `/3` and wider) / loopback / server IP; 409 single IP already blocked; 403 limit (1000). nginx reload failure rolls the rows back. |
| DELETE | `/blocked-ips/:id` | – | `{ ok: true }` (404 unknown) |
| POST | `/blocked-ips/remove` | `{ ids: number[] (1-500) }` | `{ ok: true, removed }` |

### SSH (feature `ssh`)
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/ssh` | – | `{ enabled (package shell access), host, ip_address, port, username, password_login, authorized_keys_path, authorized_count, key_count, max_keys: 20, command: "ssh -p 22 user@host" }` |
| GET | `/ssh/keys` | – | `{ items: [Key], external: [{ fingerprint, type, bits, comment, has_options }], limit: 20 }` — `Key = { id, name, type: "ssh-ed25519"\|"ssh-rsa"\|…, bits, fingerprint "SHA256:…", public_key, origin: generated\|imported, authorized, private_available, created_at }`. `external` = lines in authorized_keys not created through the panel. |
| POST | `/ssh/keys/generate` (201) | `{ name (letters/digits/._- max 40), type: ed25519\|rsa = ed25519, bits: 2048\|3072\|4096 = 3072, passphrase? (>=5), authorize = true }` | `Key` (with `private_available: true`). 409 name exists, 403 limit. Private key is staged root-only for one download (max 24 h). |
| POST | `/ssh/keys/import` (201) | `{ name, public_key (ONE line), authorize = true }` | `Key`. 400 invalid / has options (`command=`…) / RSA < 2048; 409 name or fingerprint exists; 403 limit. |
| GET | `/ssh/keys/:keyId/public` | – | `{ name, filename: "<name>.pub", fingerprint, public_key }` |
| POST | `/ssh/keys/:keyId/private` | `{}` | one-time reveal: `{ name, filename, private_key, warning }`; the staged copy is deleted. Second call 404. |
| POST | `/ssh/keys/:keyId/authorize` | `{}` | `{ …Key, authorized: true, changed }` (idempotent) |
| POST | `/ssh/keys/:keyId/deauthorize` | `{}` | `{ …Key, authorized: false, changed }` |
| DELETE | `/ssh/keys/:keyId` | – | `{ ok: true }` (also removes it from authorized_keys) |
| POST | `/ssh/external/remove` | `{ fingerprint: "SHA256:…" }` | `{ ok: true }` (404 if not in file) |

### AI bot blocking (feature `security`) — per site: user-agent `return 403` + `X-Robots-Tag: noai, noimageai`
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/ai-bots` | – | `{ catalog: [{ key, name, vendor, purpose: training\|assistant\|search, robots_only }], presets: { training: key[], all: key[] }, domains: [{ id, name, type, enabled, bots: key[], robots_hint }] }` |
| PUT | `/ai-bots/:domainId` | `{ enabled, bots: key[], robots_hint = true }` | `{ id, name, type, enabled, bots, robots_hint }`. 400 unknown bot / enabled with no bots; 404 domain of another account. `robots_only` bots (Google-Extended, Applebot-Extended) have no user-agent and only appear in robots.txt. |
| POST | `/ai-bots/apply-all` | same as PUT | `{ ok: true, domains }` — applies to every site of the account (all-or-nothing, rolled back if nginx fails) |
| GET | `/ai-bots/:domainId/robots-txt` | – | `{ domain, robots_txt, note }` ready to paste into `robots.txt` |

### ModSecurity (feature `security`) — per site
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/modsecurity` | – | `{ available (globally on + installed), mode, crs, domains: [{ id, name, type, enabled, disabled_rules: number[] }] }` |
| PUT | `/modsecurity/:domainId` | `{ enabled, disabled_rules?: number[] (rule ids, max 50) }` | `{ id, name, enabled, disabled_rules }`. 409 when the provider has not enabled ModSecurity. |
| GET | `/modsecurity/events` | – | `{ items: [{ id, occurred_at, host, client_ip, uri, rule_id, message, severity, action, account_id }] }` (last 100 for the account's domains) |

### Malware (feature `security`)
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/malware?status&search&page&perPage` | – | `{ installed, schedule, open_threats, last_scan: Scan\|null, running_scan: Scan\|null, items: [Threat], total, page, perPage, pages }` |
| GET | `/malware/scans` | – | `{ items: [Scan] }` (last 30, own + completed full scans) |
| POST | `/malware/scan` (202) | `{}` | `{ scan: Scan, job: { id, status, progress, … } }` — poll `GET /api/jobs/:id`. 429 when a customer rescans within 10 min; 409 when a scan is already running. |
| POST | `/malware/threats/:threatId/:action` | `{}` — action = `quarantine` \| `delete` \| `ignore` \| `restore` | `Threat`. `restore` is staff only (customer 403). 409 when the state does not allow it (already handled / target exists). |

`Scan = { id, scope: account\|all, account_id, account, trigger: manual\|schedule, status: queued\|running\|done\|failed, job_id, accounts_scanned, files_scanned, infected, error, started_at, finished_at, created_at }`
`Threat = { id, account: { id, username }, path, relative_path, signature, size, status: found\|quarantined\|deleted\|ignored\|restored, found_at, handled_at, scan_id }`

## 3. Admin area — `/api/admin/security` (super admin unless noted)

### Firewall — `/firewall`
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/firewall` | – | `{ enabled, default_incoming, default_outgoing, logging, installed, rule_count, protected: { ssh_port, panel_port }, presets: [{ key: ssh\|web\|panel\|dns\|mail\|ftp\|mysql\|postgresql, label:{id,en}, rules: [{ proto, port }], applied }], your_ip }` |
| GET | `/firewall/rules?search&page&perPage` | – | `{ items: [Rule], … }` — `Rule = { id, action: allow\|deny\|reject\|limit, proto: any\|tcp\|udp, port: "22"\|"30000:30100"\|null, source: "any"\|ip\|cidr, comment, preset, origin: panel\|system, created_by, created_at }` (`system` = found in UFW, created outside the panel) |
| POST | `/firewall/rules` (201) | `{ action, proto = any, port?, source = any, comment?, force? }` | `Rule`. 400 invalid port/source, range without tcp/udp, neither port nor source; 409 duplicate, or a deny that would cut the admin's own IP (resend with `force: true`). |
| DELETE | `/firewall/rules/:id` | – | `{ ok: true }`. 409 when removing the last rule that keeps the SSH or panel port open while the firewall is on. |
| POST | `/firewall/enable` | `{}` | status `{ enabled, default_incoming, default_outgoing, logging, installed }` (also returned by disable/defaults/logging). Opens SSH + web + panel ports first, sets defaults, `ufw --force enable`. 409 if UFW missing. |
| POST | `/firewall/disable` | `{ confirm: true }` | status. 400 without confirm. |
| POST | `/firewall/reload` | `{}` | `{ ok: true }` |
| PUT | `/firewall/defaults` | `{ incoming?, outgoing? }` (`deny\|allow\|reject`) | status. 409 when denying incoming without SSH/panel allow rules. |
| PUT | `/firewall/logging` | `{ level: off\|low\|medium\|high\|full }` | status |
| POST | `/firewall/presets/:key` | `{}` | `{ ok, added, rules }` (404 unknown key) |
| DELETE | `/firewall/presets/:key` | – | `{ ok: true, removed }` |

### Fail2ban — `/fail2ban`
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/fail2ban` | – | `{ installed, active, config_file, your_ip, jails: [{ name, label, description, enabled, running, maxretry, findtime, bantime, currently_failed, currently_banned, total_banned }], totals: { banned, whitelist } }`. Jails: sshd, recidive, nginx-http-auth, nginx-botsearch, nginx-bad-request, postfix, dovecot, roundcube-auth, pure-ftpd, mysqld-auth, named-refused. |
| PUT | `/fail2ban/jails/:name` | `{ enabled?, maxretry? 1-100, findtime? s, bantime? s (-1 = permanent) }` | jail object; writes + validates (`fail2ban-client -t`) + reloads, rolls the file back on failure. 404 unknown jail; 409 Fail2ban not installed. |
| GET | `/fail2ban/bans?jail&search&page&perPage` | – | `{ items: [{ jail, ip, banned_at, expires_at\|null }], total, … }` (400 unknown `jail`) |
| POST | `/fail2ban/bans` (201) | `{ ip (single IP), jail = "sshd", reason?, force? }` | `{ jail, ip, banned_at }`. 400 bad IP / CIDR / jail unknown or disabled; 409 whitelisted/loopback, the admin's own IP without `force`, or Fail2ban not installed. |
| POST | `/fail2ban/unban` | `{ ip, jail? }` | `{ ok: true }` (all jails when `jail` omitted; 400 unknown jail). Jail names are always checked against the catalogue before they reach `fail2ban-client`. |
| GET | `/fail2ban/whitelist` | – | `{ items: [{ id, ip, note, created_by, created_at }], your_ip }` |
| POST | `/fail2ban/whitelist` (201) | `{ ip (IP or CIDR), note? }` | row. 409 duplicate / Fail2ban not installed. Written to `ignoreip` and reloaded; current bans of the range are lifted. |
| DELETE | `/fail2ban/whitelist/:id` | – | `{ ok: true }` |

### Panel brute-force protection — `/panel`
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/panel` | – | `{ settings, builtin: { login_max_attempts, lockout_minutes }, stats: { blocked_ips, locked_users, failures_24h, successes_24h, allow_entries, deny_entries }, your_ip }` |
| PUT | `/panel/settings` | `{ enabled?, ip_max_failures? 3-1000, window_minutes? 1-1440, block_minutes? 1-10080, notify_staff? }` | settings |
| GET | `/panel/blocks` | – | `{ items: [{ ip, source: auto\|builtin, failures, usernames, blocked_at, expires_at\|null }] }` |
| POST | `/panel/unlock-ip` | `{ ip }` | `{ ok, blocks, attempts }` — releases the block and clears the recent failures of the IP |
| GET | `/panel/locked-users` | – | `{ items: [{ id, username, name, role, locked_until, failed_logins }] }` |
| POST | `/panel/unlock-user` | `{ userId }` | `{ ok: true }` |
| GET | `/panel/ips?status=allow\|deny&search` | – | `{ items: [{ id, ip, list, note, expires_at, created_by, created_at }], total, … }` |
| POST | `/panel/ips` (201) | `{ ip (IP/CIDR), list: allow\|deny, note?, expires_in_minutes?, force? }` | row. 409 duplicate or a deny matching the admin's own IP without `force`. `allow` also releases an active block. |
| DELETE | `/panel/ips/:id` | – | `{ ok: true }` |
| GET | `/panel/attempts?status=success\|failed&search` | – | `{ items: [{ id, username, user_id, ip, success, reason, user_agent, created_at }], total, … }` (from `login_attempts`) |
| GET | `/panel/offenders` | – | `{ items: [{ ip, failures, users, last_at, blocked }] }` (top 20, last 24 h) |

Login behaviour (the client IP is compared in every spelling auth may have stored it: raw `req.ip`, plain, and IPv4-mapped `::ffff:a.b.c.d`): deny list -> 403 "Alamat IP Anda diblokir…"; allow list -> never blocked; otherwise `>= ip_max_failures` failed logins (any username) within `window_minutes` -> row in `sec_panel_blocks` for `block_minutes`, 429 until expiry; staff notified when `notify_staff`.

### SSH server — `/ssh-server`
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/ssh-server` | – | `{ installed, settings: { port, permit_root_login, password_authentication, max_auth_tries }, config_file, your_ip, root_key_present, firewall_enabled, warnings: [{id,en}], options }` |
| PUT | `/ssh-server` | `{ port? (22 or 1024-65535), permit_root_login?, password_authentication?, max_auth_tries? 1-10, confirm? }` | same as GET. Writes the drop-in, `sshd -t`, reload (restart when the port changes; the new port is opened in UFW first and the Fail2ban sshd jail port is rewritten). 400 invalid port; 409 reserved port (80, 443, 25, 3306, the panel port, …) or lock-out risk (password login off without a key in `/root/.ssh/authorized_keys`, root login `no`) unless `confirm: true`. Failure restores the previous file. |

### ModSecurity (global) — `/modsecurity`
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/modsecurity` | – | `{ settings, installed, packages: ["libnginx-mod-http-modsecurity","modsecurity-crs"], domains_enabled, config_file }` |
| PUT | `/modsecurity` | `{ enabled?, mode?: On\|DetectionOnly, crs?, paranoia? 1-4, anomaly_threshold? 1-100 }` | `{ settings, installed: true }`. Writes `main.conf` (+ the http-level include when enabled), `nginx -t`, rebuilds the vhosts that use it, reloads nginx; restores both files and the setting on failure. 400 nginx rejected; 409 if packages missing. |
| GET | `/modsecurity/events?limit (1-500, default 100)` | – | `{ items: [event] }` (all accounts) |

### Malware — `/malware` (staff with `security.malware`; rows scoped with `accountScope`, a reseller only sees/handles their own customers)
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/malware` | – | `{ installed, packages, settings, stats: { found, quarantined, deleted, ignored }, last_scan: Scan\|null, running_scan: Scan\|null, quarantine_dir }` (a reseller only sees full scans and scans of accounts they manage) |
| PUT | `/malware/settings` | `{ schedule?, hour? 0-23, auto_quarantine?, max_filesize_mb? 1-500, notify_staff? }` (super admin) | `{ settings }` |
| POST | `/malware/signatures/update` | `{}` (super admin) | `{ ok, output }` — runs `freshclam` |
| POST | `/malware/scans` (202) | `{ scope: account\|all = account, account_id? }` — `all` is super admin only | `{ scan, job }` (400 account_id missing, 404 account out of scope, 409 already running) |
| GET | `/malware/scans?page&perPage` | – | `{ items: [Scan], total, … }` |
| GET | `/malware/scans/:id` | – | `Scan & { threats: [Threat] }` |
| GET | `/malware/threats?status&accountId&search&page&perPage` | – | `{ items: [Threat], total, … }` |
| POST | `/malware/threats/:id/:action` | `{}` — `quarantine\|delete\|restore\|ignore` | `Threat` (404 outside scope; 409 wrong state, restore target exists / folder gone, or file > 40 MB on quarantine — delete it instead) |
| POST | `/malware/threats/bulk` | `{ ids: number[] (1-200), action }` | `{ results: [{ id, ok, status?, error? }], done, failed }` |

### Advisor — `/advisor`
| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/advisor?refresh=1` | – | `{ score, grade, counts: { fail, warn, ok, info }, checks: [{ key, severity: critical\|high\|medium\|low\|info, status: ok\|warn\|fail\|info, title, detail, link\|null, fix: { key, label }\|null }], generated_at }` |
| POST | `/advisor/fix` | `{ fix: key }` | `{ ok: true, score, grade, checks }`. Fix keys: `ssh_root_prohibit`, `firewall_enable`, `fail2ban_sshd`, `panel_bruteforce_on`, `malware_schedule`; 400 unknown. |

Check keys: `ssh_root`, `ssh_password`, `ssh_port`, `firewall`, `fail2ban`, `panel_bruteforce`, `panel_tls`, `staff_2fa`, `admin_allowlist`, `updates` (apt-get -s upgrade; security updates -> fail), `world_writable`, `modsecurity`, `malware`.
The two slow probes (`updates`, `world_writable`) are cached in memory for 15 minutes; `?refresh=1` re-runs them.

## 4. Linux requirements (Ubuntu 26.04, panel runs as root, `KP_MODE=linux`)

**apt packages:** `openssh-server openssh-client ufw fail2ban rsyslog clamav clamav-freshclam libnginx-mod-http-modsecurity modsecurity-crs` (nginx is installed by the core; `rsyslog` provides `/var/log/mail.log`/`auth.log` for jails that do not use the journal; `base64` from coreutils is used by the quarantine helpers). `clamav-daemon` is not needed (the panel uses `clamscan`).
**Services:** `ssh` (and `ssh.socket` on Ubuntu), `fail2ban` (enabled + started), `clamav-freshclam` (enabled; keeps signatures current), `ufw` (enabled by the panel only when the admin turns the firewall on — never at install time). PATH of the panel service must contain `/usr/sbin:/sbin` (`sshd`, `ufw`, `fail2ban-client`).

**Command allow-list** (`allowCommands`): `sshd ufw fail2ban-client clamscan freshclam ssh-keygen dpkg-query apt-get find systemctl nginx tail sh`.

**Files / directories written by the panel**

| Path | Mode / owner | Content |
|---|---|---|
| `/etc/ssh/sshd_config.d/00-krevia.conf` | 0644 root | `Port`, `PermitRootLogin`, `PasswordAuthentication`, `MaxAuthTries` (loaded first; requires `Include /etc/ssh/sshd_config.d/*.conf` at the top of `sshd_config` — Ubuntu default). Validated with `sshd -t`. |
| `/etc/fail2ban/jail.d/krevia.local` | 0644 root | `[DEFAULT] ignoreip = …` + one section per catalogue jail (`enabled`, `maxretry`, `findtime`, `bantime`; `port` + `backend = systemd` for sshd; `backend = auto` + `logpath` for the file-based jails: nginx-http-auth `/var/log/krevia/domains/*.error.log`, nginx-botsearch / nginx-bad-request `/var/log/krevia/domains/*.access.log`, roundcube-auth `/var/log/roundcube/errors.log`, recidive `/var/log/fail2ban.log`; the others use the distro default backend and stock filters). Validated with `fail2ban-client -t`, applied with `fail2ban-client reload` (service enabled/restarted when it was not running). |
| `/etc/nginx/krevia/modsec/main.conf` | 0644 root (dir created on demand) | `Include /etc/modsecurity/modsecurity.conf`, `SecRuleEngine On\|DetectionOnly`, JSON audit log settings; with CRS: `Include /etc/modsecurity/crs/crs-setup.conf` (must come first — CRS 3.3 rule 901001 denies every request without it), `SecAction id:900000 … setvar:tx.paranoia_level=<1-4>`, `SecAction id:900110 … inbound/outbound_anomaly_score_threshold`, `Include /usr/share/modsecurity-crs/rules/*.conf`. |
| `/etc/nginx/conf.d/krevia-modsec.conf` | 0644 root | only while ModSecurity is enabled: `modsecurity_rules_file /etc/nginx/krevia/modsec/main.conf;` at `http {}` level, so the rule set is parsed once for all vhosts. Validated with `nginx -t`; removed (after the sites dropped `modsecurity on`) when disabled. |
| `/etc/nginx/sites-enabled/kp-<domain>.conf` | core | the `security` vhost contributor (order 10) adds inside `server {}`: `deny <ip>;`, `if ($http_user_agent ~* "(GPTBot\|…)") { return 403; }`, `add_header X-Robots-Tag "noai, noimageai" always;`, `modsecurity on;` and optionally `modsecurity_rules 'SecRuleRemoveById …';`. Vhosts are re-rendered by core `rebuildSite/rebuildAccount` (nginx -t + reload, rollback on failure). |
| `/home/<user>/.ssh/` + `authorized_keys` | 0700 / 0600 owner = account | Append-only, as the account uid/gid (never root-owned files in a home). A panel key is added only when its key body is not already in the file, on its own line, preceded by `# krevia-panel`. If the file has no trailing newline, one is written first so the new key is not glued onto the last line. Revoking a panel key deletes that marker and the following line only. Lines the panel did not add are kept. If the file exists but cannot be read, it is not written. `/root/.ssh` (`authorized_keys`, `id_rsa`, `id_ed25519`, and the rest) is never created, truncated, or replaced: on Dewacloud that directory is the platform SSH Gate / Web SSH key. |
| `/var/lib/krevia/ssh-private/<accountId>/<keyId>` | 0600 root (dir 0700) | staged private key, deleted on first reveal, purged after 24 h by a timer. |
| `/var/lib/krevia/quarantine/<accountId>/<threatId>-<name>.quarantined` | 0600 root (dir 0700) | quarantined malware (copied out, then the original is removed). |
| `/var/log/krevia/modsec_audit.log` | `www-data:adm` 0640 (pre-created by the installer) | written by the nginx workers through ModSecurity (JSON, one transaction per line); the panel reads the last 3000 lines (`tail`). |

**Commands run (always as argument arrays, no shell):**
- `sshd -t`; `systemctl reload ssh` (port change: `systemctl daemon-reload`, `restart ssh.socket`, `restart ssh`); `ssh-keygen -t ed25519|rsa -f <tmp> -N <pass> -C <comment>` (real, also in sim).
- `ufw status verbose`, `ufw show added`, `ufw allow|limit <port>[/tcp|udp]` or `ufw allow|limit from <src> to any [port <p>] [proto tcp|udp] comment <c>`, deny/reject as `ufw prepend deny|reject …` (placed before the allow rules, works for IPv6 too), `ufw --force delete …`, `ufw default <deny|allow|reject> incoming|outgoing`, `ufw logging <level>`, `ufw --force enable`, `ufw disable`, `ufw reload`.
- `fail2ban-client -t | reload | ping | status | status <jail> | get <jail> banip --with-time | set <jail> banip|unbanip <ip> | unban <ip>`.
- `clamscan --recursive --infected --max-filesize=<n>M --max-scansize=<4n>M --cross-fs=no --follow-dir-symlinks=0 --follow-file-symlinks=0 <home> [<home> …]` — up to 25 homes per run, because clamscan loads the whole signature database on every start (exit 0 clean, 1 infected, 2 error; only `FOUND` lines inside a scanned home are accepted); `freshclam`.
- `apt-get -s upgrade` (advisor), `find /home -xdev -maxdepth 8 -type f -perm -0002 …` (advisor), `dpkg-query -W libnginx-mod-http-modsecurity`, `nginx -t`.
- Quarantine/delete/restore: the path must be inside the home and its real parent directory must stay inside it; every read/remove/create **inside the home runs as the account uid/gid** (`sh -c` with fixed scripts: `base64 -- <file>` to copy it out, `rm -f -- <file>`, `base64 -d > <tmp>; chmod 644; mv -n <tmp> <file>` to restore without overwriting), so a symlink swapped in by the customer can never make root touch files outside the home. Files larger than 40 MB cannot be quarantined (delete instead). The quarantine directory itself is handled by root.
- `ssh-keygen` receives the optional passphrase as the `-N` argument (never logged: `sensitive`).

**One-time installer steps**
1. Install the apt packages above; `systemctl enable --now fail2ban clamav-freshclam`; run `freshclam` once.
2. `install -d -m 0700 /var/lib/krevia/ssh-private /var/lib/krevia/quarantine /var/lib/krevia/tmp`; `install -d -m 0751 /var/log/krevia` (nginx workers must reach the audit log); `install -o www-data -g adm -m 0640 /dev/null /var/log/krevia/modsec_audit.log`; `install -d /etc/nginx/krevia/modsec`.
3. ModSecurity: `cp /etc/modsecurity/modsecurity.conf-recommended /etc/modsecurity/modsecurity.conf` (the panel overrides `SecRuleEngine`/audit settings after including it); make sure `/etc/nginx/modules-enabled/50-mod-http-modsecurity.conf` (from the package) and `/etc/modsecurity/crs/crs-setup.conf` (from `modsecurity-crs`) exist, and that `/etc/nginx/nginx.conf` includes `/etc/nginx/conf.d/*.conf` inside `http {}` (Ubuntu default). `main.conf` and `conf.d/krevia-modsec.conf` are only created when the admin enables ModSecurity.
4. Make sure `/etc/ssh/sshd_config` contains `Include /etc/ssh/sshd_config.d/*.conf` (before other directives) and that no earlier drop-in sets `PasswordAuthentication`/`Port` (cloud-init's `50-cloud-init.conf` sorts after `00-krevia.conf`, so ours wins).
5. Do **not** enable UFW in the installer; the admin does it from the panel (baseline rules for SSH, web and the panel port are added first).

**Firewall ports (baseline presets the panel can open):** SSH `security_ssh.port` (22), web 80/443, panel 2087 (`KP_PORT`), DNS 53 tcp+udp, mail 25 465 587 143 993 110 995 4190, FTP 21 + passive range from setting `ftp` (default 30000:30100), MariaDB 3306, PostgreSQL 5432.

**Timers (in-process):** `panel-prune` (10 min: expired allow/deny entries, old block rows), `ssh-private-purge` (hourly), `malware-schedule` (15 min: starts the scheduled full scan when `schedule`/`hour` are due). Job type: `security.malware.scan`.

**Hooks:** `account.deleting` removes DB rows, staged SSH private keys and the quarantine folder of the account; `domain.deleting` removes the per-site settings.

## 5. Sim-mode behaviour (`KP_MODE=sim`, default)
- All files above are written under `data/sandbox/…`; all commands are only recorded in `system_commands` (`ufw`, `fail2ban-client`, `sshd -t`, `systemctl`, `nginx -t`, `freshclam`, …). `ssh-keygen` really runs (pure-Node fallback when missing), so generated keys are real.
- Firewall state follows the stored setting (`ufw status` is rendered from it). Fail2ban bans live in table `sec_f2b_bans` (jail status/ban list are synthesised from it). ModSecurity events come from `sec_modsec_events`.
- ModSecurity: `main.conf` and `/etc/nginx/conf.d/krevia-modsec.conf` are written to the sandbox; `nginx -t` is recorded.
- Malware: `clamscan` is replaced by a real walk of the sandboxed home that detects the EICAR test string (`Win.Test.EICAR_HDB-1`) and common PHP webshell markers (`Php.*`); quarantine/restore/delete move real sandbox files.
- Advisor: `apt-get -s upgrade` (cached 15 min like in linux) returns two fake pending updates (one security); the world-writable check finds nothing; HTTPS check reports `info`.
- `seed()` inserts demo data for `kreviademo`: 3 blocked IPs, 2 SSH keys (one authorized), AI-bot blocking + ModSecurity on the primary site, ModSecurity events, 3 scan history rows, one open threat (real EICAR file) and one quarantined file; plus firewall rules (UFW on), 5 Fail2ban bans + whitelist, panel allow/deny entries and two blocked IPs.

## 6. Not covered by this module
- cPanel *Leech Protection* (per-user login-sharing limits on password-protected folders) is not implemented: the protected
  folders and their htpasswd users belong to the `files` module (directory privacy). Hotlink protection is in `files` too.

## Malware scan output hardening

clamscan prints file names raw, so a name containing a newline can forge `<path>: <signature> FOUND` lines. Hits are therefore only accepted when the path is clean (no control characters or `..`), lies inside a scanned home (owner by longest home prefix), is a regular file (lstat, not a symlink) whose real path is still inside that home, and is reported again by a second `clamscan --file-list` run over exactly the verified paths. Unconfirmed hits are discarded.
