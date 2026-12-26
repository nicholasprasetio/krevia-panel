# Ubuntu 26.04 LTS package baseline (probed 2026-12-06 in WSL distro "KreviaTest")

| Component | Package | Candidate version |
|---|---|---|
| Web server | nginx | 1.28.3 |
| PHP (distro) | php8.5-fpm / php-fpm | 8.5.4 — **only 8.5 in the distro**; other versions need `ppa:ondrej/php` |
| MariaDB | mariadb-server | 11.8.6 |
| PostgreSQL | postgresql | 18 |
| DNS | bind9 | 9.20.24 |
| MTA | postfix | 3.10.6 |
| IMAP/POP3/LMTP/Sieve | dovecot-core, -imapd, -pop3d, -lmtpd, -sieve, -managesieved | **2.4.2** (2.4 config syntax!) |
| Spam | rspamd | 3.8.1 (+ redis-server 8.0.5) |
| Webmail | roundcube-core | 1.6.11 |
| FTP | pure-ftpd | 1.0.50 |
| Firewall | ufw | 0.36.2 |
| Brute force | fail2ban | 1.1.0 |
| Antivirus | clamav, clamav-daemon | 1.5.4 |
| Quotas | quota | 4.09 |
| htpasswd | apache2-utils | 2.4.66 |
| Node.js | nodejs / npm | 22.22.1 / 9.2.0 (panel itself needs Node ≥ 24 → NodeSource or official tarball) |
| Python | python3-venv | 3.14.3 |
| Composer | composer | 2.9.5 |
| ModSecurity | libnginx-mod-http-modsecurity, modsecurity-crs | 1.0.3 / 3.3.8 |
| Stats | goaccess | 1.9.4 |
| ACME | acme.sh (distro package!), certbot | 3.1.2 / 4.0.0 |
| Misc | rsync, openssh-server, unzip | 3.5.2 / 10.2p1 / 6.0 |

## Ubuntu 24.04 LTS (noble) - differences (verified 2026-12-13 on a Dewacloud Virtuozzo container)

| Component | Source on 24.04 | Version | Note |
|---|---|---|---|
| nginx | Ubuntu | 1.24.0 | no `http2 on;` (needs 1.25.1): `KP_NGINX_HTTP2_LISTEN=1`, HTTP/2 on the `listen` line (core/webserver.ts `tlsListen`) |
| PHP 8.5 | ppa:ondrej/php | 8.5.13 | same `php8.5-*` package names |
| Dovecot | repo.dovecot.org ce-2.4-latest (pinned) | 2.4.5 | CE base config differs: installer `dovecot_ce_base` loads local.conf, drops PAM passdb, Ubuntu namespace/special-use, no ManageSieve |
| acme.sh | upstream 3.1.2 tarball (SHA-256 pinned) | 3.1.2 | `/opt/acme.sh` + wrapper `/usr/local/bin/acme.sh` |
| rspamd | Ubuntu | 3.8.1 | same as 26.04 |
| Roundcube | Ubuntu | 1.6.6 | logs PHP 8.5 deprecations (harmless); webmail smoke checks pass |
| redis-server | Ubuntu | 7.0.15 | cannot read RDB v12 written by 26.04's Redis: an app cache moved from 26.04 starts empty |
| MariaDB / PostgreSQL / BIND | Ubuntu | 10.11 / 16 / 9.18 | |

Smoke test (`deploy/smoke-test.sh`) on 24.04: 80/80. Image quirks fixed by the installer: stale numeric owners of
`/etc/bind` + `/var/cache/bind` (named did not start), Node.js tarball extracted with the builder's uid 1001.

## Installer (deploy/install.sh) - what it configures on top of the packages

Verified on Ubuntu 26.04.1 in WSL distro "KreviaTest" (see `docs/INSTALL.md` for the operator guide, `deploy/smoke-test.sh` for the real-Linux API smoke test).

| Area | Installer result |
|---|---|
| Node.js | official tarball (SHA-256 checked against `SHASUMS256.txt`) in `/opt/node/<ver>`, `/opt/node/current`, linked into `/usr/local/bin` (default major 26, minimum 24) |
| Panel | `/opt/krevia-panel` (rsync, `npm ci`, web build, `npm prune --omit=dev`), unit `krevia-panel.service` (root, `EnvironmentFile=/etc/krevia/krevia.env`, log `/var/log/krevia/panel.log`, `PrivateTmp`, `LockPersonality`, `ProtectKernelModules`; no `ProtectSystem`/`NoNewPrivileges` because provisioning writes `/etc` and `/home`) |
| Front proxy | `/etc/nginx/conf.d/10-krevia-panel.conf`: panel TLS port -> `unix:/run/krevia/panel.sock` (`KP_SOCKET`; only nginx's group can enter `/run/krevia`, `X-Forwarded-For` is trusted only on that socket) plus `11-krevia-panel-hooks.conf` (loopback listener on 127.0.0.1:12087: one regex location `^/api/hooks/devtools/git/<token>$`, `proxy_pass` rebuilds the upstream URI from the captured token so raw-URI tricks never reach another route, XFF overwritten with the peer), WebSocket upgrade, `client_max_body_size 2048m`; hostname vhost on 80/443 (ACME snippet, Roundcube at `/webmail/`); `00-krevia-default.conf` catch-all (444) so unknown hosts never reach a customer site |
| First admin | `server/src/cli/create-admin.ts` (generated password only in `/root/krevia-initial-admin.txt`); `POST /api/auth/setup` is refused in linux mode unless `KP_SETUP_TOKEN` (>= 16 chars, header `x-kp-setup-token`) is set |
| PHP-FPM | stock `www.conf` renamed; `krevia-system.conf` pool (`/run/php/krevia-system.sock`, socket `www-data` 0660 so nginx can connect) serves Roundcube and runs as the unprivileged system user `kp-webmail` (not `www-data`: www-data is nginx's user and can enter the panel socket directory and read tenant docroots). `/usr/local/sbin/krevia-webmail-perms` (also an apt Post-Invoke hook) hands Roundcube's config, temp, log and sqlite files to `kp-webmail`; customer pools are `kp-<user>.conf` |
| Postfix | `smtpd_sender_login_maps = hash:/etc/postfix/krevia/sender_login` (written by the email module: mailbox -> its own login) + `reject_sender_login_mismatch` on `submission` (587) and `smtps` (465) via `krevia_submission_sender_restrictions`; rspamd milter `127.0.0.1:11332` |
| Dovecot 2.4 | `/etc/dovecot/local.conf` (loaded after `conf.d`): Maildir in the account home, `mail_inbox_path = %{home}` (an empty value delivers into `.INBOX`), `mailbox_list_layout = maildir++`, passwd-file passdb/userdb, LMTP + auth sockets in the Postfix spool, quota plugin, Sieve (personal + global `before`); `auth-system.conf.ext` include commented out |
| sshd | `/etc/ssh/sshd_config.d/20-krevia-hosting.conf`: `Match Group kp-noshell` (hosting accounts with `shell_access=0`, kept in sync by provisioning and by `update.sh`) gets no TCP/streamlocal/agent forwarding, no tunnel, no TTY, `ForceCommand /usr/sbin/nologin`; SFTP is served by the panel's own FTP/SFTP stack. The installer does not write `/root/.ssh/authorized_keys` or platform identity files (`id_rsa`, `id_ed25519`, …); Dewacloud SSH Gate and Web SSH depend on the key the platform put there |
| rspamd | `local.d/{redis,worker-proxy.inc,dkim_signing}.conf` (`actions.conf`: `rewrite_subject` is omitted, it must stay below `reject`); Redis only for rspamd: `krevia-rspamd-redis.service` (127.0.0.1:6379, `/etc/redis/krevia-rspamd.conf`); distro `redis-server` disabled |
| BIND | `/etc/bind/krevia`, `include "/etc/bind/named.conf.krevia";`, authoritative-only options, AppArmor local rule `/etc/bind/krevia/** rwk,` |
| Databases | MariaDB anonymous users/test DB removed (root stays `unix_socket`); PostgreSQL `pg_ident` map `krevia`, `include_if_exists krevia_hba.conf`, `REVOKE CONNECT ... FROM PUBLIC` on `postgres`/`template1` |
| FTP | Pure-FTPd `conf/*` (PureDB, ChrootEveryone, UnixAuthentication, TLS optional with `/etc/ssl/private/pure-ftpd.pem`, passive 30000-30100), `auth/50pure` + `auth/65unix`, `70pam` removed |
| System | `usrquota` on the filesystem of `/home` (fstab + remount + quotacheck/quotaon; skipped with a warning where unsupported, e.g. WSL); `/proc` mounted `hidepid=2,gid=procview` (logind gets `SupplementaryGroups=procview`); wp-cli (SHA-512 verified) in `/usr/local/bin/wp`; fail2ban jails sshd, krevia-panel, postfix, dovecot, pure-ftpd; ClamAV signatures via `freshclam` before `clamav-daemon` starts; ufw rules (22, 80, 443, panel port, 21 + 30000-30100, 25/465/587, 110/995/143/993, 53 tcp+udp; 3306/5432 closed) |

Additional packages used by the installer: `acme.sh`, `composer`, `quota`, `rsync`, `xz-utils`, `python3-venv`, `build-essential`, `libnginx-mod-http-modsecurity`, `modsecurity-crs`, `roundcube-sqlite3` (Roundcube database via dbconfig, no MariaDB password needed).

Known package issue: Roundcube 1.6.11 redeclares `array_first()` (native in PHP 8.5) and crashes every page. `deploy/lib/configure.sh` guards it with `function_exists` through `/usr/local/sbin/krevia-roundcube-patch` and re-applies it after every apt run (`/etc/apt/apt.conf.d/99krevia-roundcube-patch`); drop both once Ubuntu ships a fixed package.

## Hardening notes (follow-up round)

- **Mail maps**: `/etc/postfix/krevia` is `0750 root:postfix`; the lookup tables and their `.db` are `0640 root:postfix` (`harden_mail_maps`, also written by the email module). `sni_map` and `sasl_passwd` stay `0600 root`.
- **App and Redis units**: wrapper scripts, env files and Redis configs live in `/etc/krevia-run/{apps,redis}` (0755, readable by the account user). `update.sh` runs `migrate_run_etc`: it moves files from the old `/etc/krevia/{apps,redis}`, repoints `kp-app-*`/`kp-redis-*` units, reloads systemd and restarts units that were `failed`.
- **ACME webroot**: every vhost serves `/.well-known/acme-challenge/` from `/var/lib/krevia-acme`. `update.sh` re-renders all vhosts with `node server/src/cli/rerender-vhosts.ts` (same code path as the panel, `nginx -t` + rollback per account).
- **PHP default**: the panel keeps `server.php_versions`/`default_php` in step with the PHP versions dpkg really has; new accounts fall back to the newest installed version.
