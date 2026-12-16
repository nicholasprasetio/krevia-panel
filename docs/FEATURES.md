# Krevia Panel — Feature Map (cPanel + WHM + AdminBolt → Krevia modules)

Every feature of cPanel (customer), WHM (server/reseller admin) and AdminBolt is mapped to exactly one
Krevia module. "Hosting" = customer area `/hosting/:accountId/…` (cPanel-like, staff in scope may open it too).
"Admin" = staff area `/admin/…` (WHM-like; super admin = everything, admin = reseller limited by ACL + own customers).
Paid/proprietary integrations (CloudLinux, Imunify360, LiteSpeed, Acronis, JetBackup, Softaculous,
SpamExperts, MailChannels) are replaced by free open-source equivalents.

Linux stack (Ubuntu 26.04 LTS, everything from apt/free sources): Nginx, PHP-FPM multi-version
(Ondřej Surý PPA when available, else distro PHP), MariaDB, PostgreSQL, BIND9, Postfix, Dovecot 2.4 (+ Pigeonhole Sieve),
Rspamd (+ Redis), Roundcube, Pure-FTPd, acme.sh (Let's Encrypt/ZeroSSL), UFW, Fail2ban, ClamAV, wp-cli, Node.js, Python 3, Git.
Account layout: system user `<username>`, home `/home/<username>`, web root `public_html` (primary),
addon/sub docroots `/home/<username>/<domain>`, mail `/home/<username>/mail/<domain>/<local>/` (Maildir,
owned by the account uid so quotas and backups include it), logs `/var/log/krevia/domains/<domain>.{access,error}.log`.

---

## users — Admins, resellers & customers  (module key `users`)
Admin area only.
- **Administrators** (super admin only): list/create/edit/suspend/delete other super admins (cannot delete self or the last super admin).
- **Resellers / Admins** (super admin only, WHM *Reseller Center*, AdminBolt *Reseller Accounts*): create admin
  (name, username, email, password or auto-generate + email credentials, phone, company), **limits**
  (`max_accounts`, `disk_mb`, `bandwidth_mb`, `overselling`), **ACL privileges** editor (all registered permissions from
  `GET /api/meta/features`, grouped, with "select defaults"), suspend/unsuspend (optionally suspend all their accounts),
  delete (choose: move customers+accounts to super admin, or terminate them), usage vs limits (accounts count, disk, bw),
  login-as (POST /api/auth/impersonate/:userId).
- **Customers** (super admin: all; admin: own, perm `customers.manage`): list with search/filter/status/reseller,
  create (name, username, email, password/generate, phone, company, address, locale, assign reseller — super admin),
  edit, suspend/unsuspend (cascade to their hosting accounts optional), reset password (set or send reset email),
  delete (requires no remaining accounts or explicit terminate), view detail (profile, accounts, recent activity), login-as.
- Contacts/notes on users. Search provider for users (respect scope).
- Endpoints: `/api/admin/admins`, `/api/admin/resellers`, `/api/admin/customers` (CRUD + `/suspend`, `/unsuspend`, `/password`).

## me — Profile, security & developer settings  (module key `me`)
Personal area `/account/…`, every role.
- Profile (name, email, phone, company, address), **preferences** `PATCH /api/me/preferences { locale, theme }`.
- Change password (current password required; option to sign out other sessions).
- **Two-factor (TOTP)**: start setup → secret + otpauth URI + QR code (data URL via `qrcode`), confirm with a code,
  10 recovery codes (shown once, stored hashed), regenerate, disable (password + code).
- **Active sessions**: list (device/UA, IP, created, last seen, current), revoke one / all others.
- **API tokens** (WHM API tokens / AdminBolt API keys): name, read-only flag, IP allowlist (CIDR), restrict to accounts,
  expiry; token shown once; list/revoke. Bearer auth already supported by core `authenticate()`.
- **Notifications**: `GET /api/me/notifications?unread=1&page=`, unread count, `POST /api/me/notifications/:id/read`,
  `POST /api/me/notifications/read-all`, delete; notification preferences (email me about: security, billing, tickets, account, system).
- **Login history** (from `login_attempts`), security overview (2FA on?, last password change).

## accounts — Hosting accounts & packages  (module key `accounts`)
- **Packages / hosting plans** (WHM *Packages*, AdminBolt *Hosting Plans* + *Feature Lists*): CRUD + clone, every limit
  column of `packages`, **feature list editor** (toggle every registered feature key, grouped; stored in `disabled_features`),
  allowed PHP versions, prices (IDR monthly/yearly), public flag, sort; resellers manage their own packages
  (perm `packages.manage`), see global ones read-only; usage count per package; cannot delete a package in use (offer move).
- **Accounts** admin (WHM *Account Functions*, AdminBolt *Accounts*): list (search, status, package, reseller, owner,
  sort by disk/bw), **create wizard** (domain, username auto-suggest from domain, owner: existing customer or create new,
  package, password generate + strength, PHP version, shell, IP), view detail (overview, usage vs limits, domains,
  activity, system commands), modify (owner, reseller (super admin), notes, IP, primary domain change), **suspend/unsuspend**
  with reason, **terminate** (type the username to confirm), **change package** (upgrade/downgrade, limit check), change
  system password, shell access toggle, per-account **limit overrides**, bulk actions (suspend/unsuspend/change package),
  reseller limits enforced (max_accounts, disk/bw unless overselling), "open hosting panel" link, login-as owner.
- Customer: `GET /api/accounts` (own list), `GET /api/accounts/:id` (contract in MODULE_GUIDE §3),
  `POST /api/accounts/:id/password` (change hosting/system password).
- Search provider: accounts. Usage of quota is updated by the metrics module.

## domains — Domains, redirects, maintenance  (module key `domains`)
- Hosting (cPanel *Domains*, *Addon/Subdomains/Aliases*, *Redirects*; AdminBolt *Domains* "Served"/"Maintenance"):
  list all domains of the account (type, docroot, PHP, HTTPS, redirect, status), create addon (docroot suggestion),
  subdomain (label + parent domain), alias/parked (points to a site); edit docroot, PHP version, **force HTTPS**,
  **www / non-www** canonical, **maintenance mode** (503 page with custom message, IP allowlist), delete (keep or delete files).
  **HTTPS security headers** on every generated vhost (nosniff, SAMEORIGIN, Referrer-Policy, Permissions-Policy, plus the
  existing HSTS when force HTTPS is on). An upstream application header is kept instead of duplicated. Per-site overrides
  live in `domains.settings.security_headers`; extra `add_header` lines (a CSP) go in `/etc/nginx/snippets/krevia-site/<domain>.conf`
  and survive rebuilds.
  **Redirects**: 301/302/307/308, from domain(+path, wildcard keep-path) to URL, www handling — via vhost contributor.
  "Served" check (HTTP probe of the domain in linux mode; simulated in sim) and nginx config preview for staff.
- Admin: all domains (scoped) with filters, **domain security**: blocked domain list (super admin; e.g. bank names, own
  hostname), reserved names; move domain between accounts (super admin).
- Features: `domains`, `subdomains`, `aliases`, `redirects`.

## dns — DNS zones  (module key `dns`)
- Hosting (cPanel *Zone Editor*, *Track DNS*, *Dynamic DNS*; AdminBolt *Zone Editor*, *DNS Health*): zones of the account,
  record list with type filter + search, add/edit/delete A, AAAA, CNAME, MX, TXT, SRV, CAA, NS (delegation) with friendly
  forms per type, quick-add buttons, records managed by other modules shown read-only with a badge, reset zone to template,
  export zone file, **DNS health** (NS delegation correct?, A points to server IP?, MX present? via `node:dns`), **lookup tool**
  (A/AAAA/MX/TXT/NS/CNAME/SOA/CAA against public resolvers), **Dynamic DNS** (token URL updates an A/AAAA record).
- Admin (WHM *DNS Functions*, AdminBolt *DNS Records/Templates/Settings*): all zones (scoped, perm `dns.manage`), edit any
  zone, add zone for an account, delete zone, **DNS template** editor (default records with placeholders
  `{domain} {ip} {ipv6} {ns1} {ns2} {hostname} {mail}`) used by `createZone` (core `defaultRecords` should read it — expose
  `getDnsTemplate()`), default TTL, nameserver settings (ns1/ns2 hostnames + IPs, glue hints), **secondary DNS**
  (allow-transfer / also-notify IPs for BIND), **DNSSEC** per zone (BIND `dnssec-policy`, show DS record), zone import (BIND format).

## email — Mailboxes & mail routing  (module key `email`)
Owns Postfix virtual maps, Dovecot users/passwd-file, per-mailbox Sieve. Exports `service.ts` (see contracts).
- Hosting (cPanel *Email Accounts, Forwarders, Email Routing, Autoresponders, Default Address, Mailing Lists, Email Filters,
  Email Disk Usage, Configure Mail Client*; AdminBolt *Email Accounts, Forwarders, Autoresponders, Catch All, Email Routing,
  Mailing Lists*): mailboxes (create with password/generate, quota, list with usage %, change password/quota, suspend
  login/incoming/outgoing, delete with data), **webmail** button (Roundcube `https://<hostname>/webmail/?_user=`),
  **connect devices** (IMAP/POP3/SMTP host/ports/SSL + Thunderbird autoconfig XML, Outlook autodiscover, Apple
  `.mobileconfig` download), **forwarders** (address → addresses / pipe-free), domain forwarders, **autoresponders**
  (Sieve vacation with schedule), **default address / catch-all** (reject with message / forward / discard),
  **email filters** (per mailbox: conditions from/to/subject/header/body/size, actions folder/discard/redirect/stop),
  **email routing** per domain (local / remote MX / backup MX — auto-detect), **mailing lists** (list@domain, members,
  who can post: members/anyone/owner, reply-to), disk usage per mailbox.
- Admin: mailbox totals per account, all mailboxes search (staff scope).
- Features: `email`, `email_forwarders`, `autoresponders`, `email_filters`, `mailing_lists`, `email_routing`.

## mailops — Spam, deliverability, delivery tracking, mail server  (module key `mailops`)
Owns Rspamd config, DKIM keys, Postfix `postconf` tunables, queue operations, mail log parsing.
- Hosting (cPanel *Spam Filters, Email Deliverability, Track Delivery*; AdminBolt *Mail Delivery*): spam filter on/off,
  score threshold, move spam to Junk, auto-delete above score, allow/deny lists (address/domain); **deliverability** per
  domain: DKIM (generate/rotate key, publish TXT via `upsertManagedRecord`), SPF builder (include/ip4/ip6, -all/~all),
  DMARC builder (p=none/quarantine/reject, rua), status checks (DNS lookups) with "Repair" button; **track delivery**
  (recent deliveries for the account's domains: time, from, to, status, relay, reason; filters).
- Admin (WHM *Mail Queue Manager, Exim/Mail configuration, Email Deliverability*; AdminBolt *Mail Queue, Email Settings,
  Outbound Sending Limits, Rspamd Admin, Mail SNI*): **mail queue** (list, view, delete, hold/release, flush), mail server
  settings (max message size, RBLs, greylisting, outbound limits per mailbox/domain per hour, relay host/smarthost),
  deliverability overview for all domains, Rspamd web UI link, mail log viewer.

## databases — MySQL/MariaDB & PostgreSQL  (module key `databases`)
Exports `service.ts` (see contracts).
- Hosting (cPanel *MySQL Databases, Database Wizard, PostgreSQL, Remote MySQL, phpMyAdmin*; AdminBolt *Databases,
  Database Wizard, Database Backups, Remote MySQL*): databases `<user>_<name>` (MySQL + PostgreSQL), users `<user>_<name>`,
  privileges matrix (ALL or individual), wizard (db + user + privileges in one flow), change user password, rename? (MySQL:
  create+copy is heavy → not required), repair/check (MySQL), size per DB, **remote access hosts** (`user@host`, %,
  CIDR), **database backups** (dump → download `.sql.gz`, restore from upload), **built-in DB manager** (table list,
  structure, browse rows with pagination, run SQL with result grid, export table CSV) — in sim mode emulated with a
  per-database SQLite file in the sandbox.
- Admin (WHM *SQL Services*; AdminBolt *MySQL Settings/Health, PostgreSQL Settings/Health, Remote MySQL*): all databases
  (scoped), server health (version, uptime, connections, slow queries, sizes), MariaDB tunables (max_connections,
  innodb_buffer_pool_size, …) with presets, PostgreSQL basic settings, remote access policy (allow remote at all),
  root password rotate (super admin).
- Features: `databases`, `postgresql`, `remote_mysql`, `db_manager`.

## files — File manager, FTP, directory tools  (module key `files`)
- Hosting (cPanel *File Manager, Disk Usage, Directory Privacy, FTP Accounts, FTP Connections, Indexes, Hotlink
  Protection, Error Pages*; AdminBolt same): **file manager** (tree + list, breadcrumbs, upload multiple/drag-drop with
  progress (multipart), download, new file/folder, rename, copy/move, delete → trash with restore/empty, chmod with octal +
  checkboxes, edit text files (CodeMirror by extension, save), image preview, compress (zip/tar.gz), extract, search by
  name, show hidden toggle, select-all/bulk ops); **disk usage** (tree of sizes, largest dirs); **directory privacy**
  (password-protect a directory: users + passwords → htpasswd + nginx `auth_basic` via vhost contributor);
  **FTP accounts** (Pure-FTPd virtual users mapped to account uid, home dir inside account home, quota, change password,
  delete; FTP connection info + FileZilla config download); **FTP sessions** (list/kill); **indexes** (directory listing
  on/off per dir via vhost contributor); **hotlink protection** (allowed referrers + extensions); **error pages**
  (custom 400/401/403/404/500/502/503 HTML per domain).
- Admin: FTP server settings (TLS required, passive port range, max clients/per-IP, anonymous off).
- Features: `file_manager`, `ftp`, `directory_privacy`, `disk_usage`, `hotlink`, `error_pages`, `indexes`.

## ssl — SSL/TLS & Let's Encrypt  (module key `ssl`)
- Hosting (cPanel *SSL/TLS, SSL/TLS Status, AutoSSL*; AdminBolt *SSL Certificates*): certificate per domain status
  (issuer, expiry, covered names, auto-renew), **AutoSSL** issue/renew now (acme.sh HTTP-01 via
  `/.well-known/acme-challenge/` location contributor; covers domain + www + mail.? if DNS points here), install custom
  certificate (cert + key + CA bundle; validate key match, expiry, SAN coverage), **generate private key + CSR**
  (node-forge), self-signed certificate, delete; registers the core SSL provider so vhosts get HTTPS.
- Admin (WHM *Manage AutoSSL, SSL Storage Manager, Manage Service SSL Certificates*; AdminBolt *Certificate Providers,
  SSL Issuance History, AutoSSL per account*): provider (Let's Encrypt / ZeroSSL / staging), account email, renew window,
  enable/disable AutoSSL per account, all certificates (scoped) with expiry alerts, issuance history log, **service
  certificates** (panel hostname, mail Postfix/Dovecot SNI).
- Timer: daily renewal; notify owners before expiry. Features: `ssl`, `autossl`.

## security — Account & server security  (module key `security`)
- Hosting (cPanel *IP Blocker, SSH Access, Leech Protection, ModSecurity*; AdminBolt *IP Blockers, AI Bot Blocking*):
  **IP blocker** (IPs/CIDRs → nginx deny via contributor), **SSH keys** (list, generate ed25519/rsa (ssh-keygen via
  runLocal), import public key, authorize/deauthorize → `~/.ssh/authorized_keys`, download private key once), SSH access
  info (host/port/user, enabled by package), **AI bot blocking** per domain (GPTBot, CCBot, ClaudeBot, … user-agent deny +
  robots hints), **ModSecurity** on/off per domain (if installed), security score card (2FA, SSL coverage, blocked IPs).
- Admin (WHM *Security Center, cPHulk, Host Access Control, SSH Configuration*; AdminBolt *Firewall Rules, Fail2Ban
  (jails/filters/actions/banned/whitelist), SSH Access, Health/Security, Malware*): **firewall** (UFW status/enable, allow/deny
  rules by port/proto/source, common service presets), **Fail2ban** (jails status, banned IPs + unban, ban manually,
  whitelist, jail settings maxretry/findtime/bantime), **panel brute-force protection** (blocked IPs/users from
  `login_attempts`, unlock, whitelist/blacklist IPs for panel login), **SSH server settings** (port, PermitRootLogin,
  PasswordAuthentication), **malware scanner** (ClamAV scan account/all as job, results, quarantine/delete, schedule),
  **security advisor** (checklist with severity + fix links: root SSH, password auth, firewall, fail2ban, panel TLS,
  pending updates, world-writable files), ModSecurity global + OWASP CRS toggle.

## php — PHP management  (module key `php`)
- Hosting (cPanel *MultiPHP Manager, MultiPHP INI Editor, Select PHP Version*; AdminBolt *Multi PHP*): PHP version per
  domain (bulk), **INI editor** basic (memory_limit, upload_max_filesize, post_max_size, max_execution_time,
  max_input_vars, display_errors, date.timezone, …) with safe ranges, advanced allow-listed directives → pool contributor
  (`php_admin_value`/`php_value`), loaded extensions list per version, phpinfo-lite (version, SAPI, extensions).
- Admin (WHM *MultiPHP Manager, EasyApache*; AdminBolt *PHP Versions*): installed vs available versions, install/remove
  version + common extensions as background job (apt), default version for new accounts, per-version global php.ini
  defaults, PHP-FPM pool defaults (pm, max_children, …) and per-account overrides (staff).

## apps — App installer & WordPress manager  (module key `apps`)
- Hosting (Softaculous replacement, AdminBolt *Install/Manage WordPress*): **catalog** (WordPress, WooCommerce (WP+plugin),
  Joomla, Drupal, PrestaShop, OpenCart, phpBB, MediaWiki, Matomo, Grav, Laravel (composer), Moodle) with official free
  download URLs, version, requirements; **install wizard** (domain + path, site title, admin user/email/password,
  language, auto-create database through databases `service.ts`), install as background job (download, extract,
  configure, set permissions), **installations list** (version, URL, admin link), upgrade, delete (files + DB),
  **WordPress manager** (wp-cli: core/plugins/themes list + update, auto-update toggle, one-click admin login (temporary
  token), reset admin password, maintenance mode, debug mode, search-replace URL, clone to staging subdomain).
- Admin: catalog management (enable/disable apps, custom download mirrors), all installations (scoped).

## devtools — Applications, Git, cron, terminal  (module key `devtools`)
- Hosting (cPanel *Application Manager / Setup Node.js App / Setup Python App, Git Version Control, Cron Jobs, Terminal*;
  AdminBolt *Applications, Git, Cron Jobs, SSH Terminal*): **apps** (Node.js/Python/Ruby: domain/path, runtime version,
  app root, startup file/command, env vars, port auto-assign; systemd unit per app running as the account user;
  nginx reverse proxy via vhost contributor; start/stop/restart, logs, `npm install`/`pip install -r` as job),
  **Git** (create or clone repo (HTTPS/SSH with deploy key), branch/HEAD info, pull/update, deploy via
  `.kpanel.yml` (also reads `.cpanel.yml`) tasks, push-to-deploy hook, history of deployments), **cron jobs** (crontab
  of the account user: presets, validation (`zCron`), command, email output (MAILTO), enable/disable, run log),
  **terminal** (WebSocket `GET /api/accounts/:id/terminal` → shell as the account user; linux: PTY via `script -qfc`;
  sim: safe emulated shell over the sandbox home; requires shell access), Redis instance per account (optional).
- Admin: **root terminal** (super admin, `GET /api/admin/terminal`), runtimes installed (node/python versions), all apps.

## metrics — Statistics & monitoring  (module key `metrics`)
- Hosting (cPanel *Visitors, Errors, Bandwidth, Raw Access, Awstats replacement, Resource Usage*; AdminBolt *Visitors,
  View Stats, Not Found URLs, Access/Error Logs*): **visitors** (parse nginx access logs: hits, unique IPs, top pages,
  referrers, countries? (no GeoIP DB needed), browsers/OS from UA, status codes, 404 list, by hour/day charts),
  **bandwidth** (daily/monthly per domain), **error log** viewer (tail/search per domain), **raw access logs** download,
  **resource usage** (CPU/memory/processes/IO from the account's systemd slice/cgroup; simulated series in sim), disk usage
  summary. Timer: update `accounts.disk_used_mb / inodes_used / bandwidth_used_mb` (quota/du + log bytes).
- Admin (WHM *Server Status, Service Status, Process Manager, Bandwidth, Daily Process Log*; AdminBolt *Metrics,
  Dashboard*): live server stats (CPU, load, RAM, swap, disks, network, uptime from /proc), per-service resource use,
  **process manager** (list, kill), top accounts by disk/bw/CPU, history charts (sampled every minute into a table,
  kept 30 days).

## server — Server administration  (module key `server`)
- Admin (WHM *Server Configuration, Service Configuration, Restart Services, Software, System Health, IP Functions*;
  AdminBolt *Web Server, Change Hostname, Server Time, Resolver Configuration, Network IPs, Dedicated IP, System Updates,
  Linux Packages, Cron Jobs (system), Logs, Log Rotation, Nameservers*): **services** (status/start/stop/restart/enable for
  nginx, php*-fpm, mariadb, postgresql, postfix, dovecot, named, pure-ftpd, rspamd, redis, fail2ban, clamav, ufw),
  **server info** (OS, kernel, CPU, RAM, disks, panel version, mode), **hostname**, **timezone/NTP**, **DNS resolvers**,
  **IP addresses** (pool CRUD in `ip_addresses`, shared/dedicated, assign dedicated IP to account → rebuild vhosts),
  **system updates** (apt update + list upgradable + upgrade as job, security-only option), **package inventory**,
  **Nginx global settings** (client_max_body_size, gzip, keepalive, server_tokens, worker_connections, custom http
  include), **system cron** view, **log viewer** (syslog, nginx, php-fpm, mail, auth, panel; tail + search + download),
  **log rotation** settings, reboot server (super admin, confirm).

## settings — Panel configuration, audit & dashboard  (module key `settings`)
- Admin (WHM *Tweak Settings, Basic Setup, Contact Manager, Customization/Branding, API Shell, Update Preferences*;
  AdminBolt *General/Panel Settings, Languages, System Notifications, Operation Hooks, Activity Log, Background Jobs,
  Server Configuration Backup, Health*): **admin dashboard** `GET /api/admin/dashboard` (counts, disk/bw totals, recent
  accounts, recent activity, alerts: suspended/near quota/SSL expiring/failed jobs, quick system summary) + its web page
  at admin path `''`; **branding / white-label** (company & panel name, logo + favicon upload served at
  `GET /api/branding/logo` and `/api/branding/favicon`, primary color, login message, footer, support email/URL);
  **general** (default language, timezone, admin email, panel URL); **security policy** (password length/complexity,
  session TTL, require 2FA for staff/everyone, lockout thresholds, admin IP allowlist); **mail transport** (outbox/SMTP/
  sendmail + test email, view outbox); **notification rules** (which events notify whom); **operation hooks** (super admin:
  script path run before/after account/domain events; linux only); **audit log** (filters user/action/account/date,
  CSV export); **command log** (`system_commands`, shows what the panel ran — simulated or real); **background jobs**
  (list, detail with log, retry/cancel); **panel health check**; **configuration export/import** (settings JSON).

## backups — Backups & migrations  (module key `backups`)
- Hosting (cPanel *Backup, Backup Wizard*; AdminBolt *Backups, Database/Filesystem Backups, Import a backup*): create full
  backup (home incl. mail + databases via databases `service.ts` + DNS zones + panel metadata JSON) or partial (files /
  databases / email / DNS), list available backups (customer + scheduled), download, **restore** (full or partial; file /
  folder restore by browsing the archive; single database restore), delete own backups, limits `max_backups`.
- Admin (WHM *Backup Configuration, Backup Restoration, Transfer Tool, Restore a Full Backup/cpmove*; AdminBolt *Backup
  Destinations, Policies, Runs, Restore Jobs, Import, External Migrations*): **destinations** (local path, SFTP/rsync over
  SSH, S3-compatible with SigV4 implemented natively), **policies** (which accounts, schedule daily/weekly/monthly, time,
  retention count, type, destination, allow customer restore), **runs** history with logs, run now, **restore jobs**,
  restore a terminated account from a backup, **import cPanel backup** (`cpmove-*.tar.gz` / `backup-*.tar.gz`: homedir,
  MySQL dumps, mail, DNS zone, addon/sub domains) into a new account.

## support — Tickets, announcements, knowledge base  (module key `support`)
- Hosting/customer + Admin (AdminBolt *Support Tickets*, WHMCS-like): **tickets** (subject, department, priority, related
  account, message with attachments; thread replies; statuses open/answered/customer-reply/on-hold/closed; staff
  assignment, internal notes, canned replies; email + in-app notifications; reseller staff see their customers' tickets;
  super admin sees all; satisfaction rating), **departments** (super admin), **announcements** (staff publish news with
  audience all/customers/admins/reseller's customers, pinned, schedule; shown on hosting home & admin dashboard),
  **knowledge base** (categories + articles, markdown, public to logged-in users, search, "was this helpful").

## billing — Invoices & payments  (module key `billing`)
- Customer (`/account/billing` + hosting tile): invoices (unpaid/paid/overdue), invoice detail + printable page (company
  details from branding, PPN), **payment instructions** (bank transfer accounts configured by staff, QRIS image upload),
  upload proof of transfer, payment history.
- Admin: invoices (scoped: super admin all, resellers their customers), create manual invoice, **automatic renewal
  invoices** from account `next_due_date` + package price + billing cycle (timer), mark paid (records payment, extends
  `next_due_date`, unsuspends if suspended for non-payment), cancel/refund note, **overdue automation** (reminders N days
  before/after, auto-suspend after X days, terminate after Y days optional — all configurable), billing settings (invoice
  prefix, tax rate (PPN 11% default), currency IDR, bank accounts, due days), revenue report (monthly chart).

---

## Cross-module contracts (implement exactly these exports)

```ts
// server/src/modules/databases/service.ts  (owned by `databases`, used by `apps`, `backups`)
export type DbEngine = 'mysql' | 'postgresql';
export interface CreatedDatabase { engine: DbEngine; database: string; username: string; password: string; host: string; port: number }
export async function createDatabaseWithUser(account: AccountRow, opts?: { engine?: DbEngine; nameHint?: string }): Promise<CreatedDatabase>;
export async function dropDatabase(account: AccountRow, engine: DbEngine, database: string, opts?: { dropUsers?: boolean }): Promise<void>;
export function listAccountDatabases(account: AccountRow): { engine: DbEngine; name: string; size_mb: number }[];
/** writes a plain .sql dump to destServerPath (a server path inside the panel backup dir or the account home) */
export async function dumpDatabase(account: AccountRow, engine: DbEngine, database: string, destServerPath: string): Promise<void>;
/** creates the database if missing, then loads the .sql file */
export async function restoreDatabase(account: AccountRow, engine: DbEngine, database: string, srcServerPath: string): Promise<void>;

// server/src/modules/email/service.ts  (owned by `email`, used by `mailops`, `backups`)
export function mailRoot(account: AccountRow): string;                   // `${account.home_dir}/mail`
export function listMailDomains(account: AccountRow): string[];          // domains of the account that have mail enabled
export function listMailboxes(account: AccountRow): { id: number; address: string; local: string; domain: string; quota_mb: number; maildir: string }[];
export async function rebuildMailConfig(): Promise<void>;                 // re-render Postfix maps + Dovecot users after restores
```
