# Module `email` — Mailboxes, forwarders, autoresponders, filters, routing & mailing lists

Server module `server/src/modules/email/` (order 220). All paths are prefixed with `/api`. Auth: session cookie `kp_sid` or `Authorization: Bearer kp_...`; JSON bodies; messages are bilingual (`error.message` is already localized; locale from user / `Accept-Language`).
Spam filtering, DKIM/SPF/DMARC and the mail queue belong to module `mailops`, not here.

## Conventions

- **Errors**: `{ "error": { "code": "validation|not_found|forbidden|conflict|limit_reached|account_suspended|feature_disabled|server_error", "message": "<localized>", "fields": { "field": "msg" } } }`.
  Validation = 400 (with `fields`), duplicate address = 409, a symlink inside the account's `~/mail` tree = 409 (the panel refuses to create/write/delete through it), package limit = 403 `limit_reached`, feature not in package = 403 `feature_disabled`, suspended account write = **423**, foreign/unknown object = **404**, mail config could not be applied (rolled back) = 500.
- **Access**: `:accountId` routes use `loadAccount`: customer on a foreign account = 404; staff limited by reseller scope (out of scope = 404); super admin sees all. Customer writes on a suspended account = 423 (reads allowed). Admin routes: customer = 403, anonymous = 401.
- **Lists**: `?page=1&perPage=25&search=&sort=&order=asc|desc` (`per_page` accepted too, max 200) -> `{ items, total, page, perPage, pages }`.
- **Audit**: every mutation writes `email.*` (`mailbox.create|update|password|delete`, `forwarder.create|update|delete`, `default_address.update`, `routing.update|detect`, `autoresponder.create|update|delete`, `filter.create|update|reorder|delete`, `list.create|update|delete|members_add|member_remove`, `rebuild`). Passwords are never logged.
- **Atomic**: each mutation updates the DB, renders the live config and validates it; if validation/reload fails the files are restored, the DB change is undone and a 500 with a bilingual message is returned.
- **Passwords**: stored only as Dovecot `{SHA512-CRYPT}` hashes. A password is returned in a response **only** when the server generated it (`generate: true`) and only once.
- **Dates** (autoresponder): `"YYYY-MM-DD HH:MM"` in the server timezone (`settings.server.timezone`, default `Asia/Jakarta`); `null` = open.

### Features, limits, permissions

| Item | Key | Notes |
|---|---|---|
| Package features | `email`, `email_forwarders`, `autoresponders`, `email_filters`, `mailing_lists`, `email_routing` | Missing feature => 403 `feature_disabled` for customers. `email` also gates mailboxes, usage, webmail, client config, overview. |
| Package limits | `max_email_accounts`, `max_email_forwarders`, `max_mailing_lists` (0 = unlimited), `email_quota_mb` | `email_quota_mb` is the **per-mailbox maximum** (0 = unlimited); with a cap, quota `0` and values above the cap are rejected (400). Default quota for a new mailbox = `min(cap, 1024)`. Domain forwarders count as forwarders. Super admin bypasses limits. |
| Usage providers | `email_accounts`, `email_forwarders`, `mailing_lists`, `email_autoresponders` | Registered with core `registerUsageProvider`. |
| Admin permission | `email.manage` | default on for resellers; needed for `/admin/email/mailboxes` and `/admin/email/accounts`. |
| Super admin only | role `super_admin` | `/admin/email/status`, `/admin/email/rebuild`, `/admin/email/usage/refresh`. |
| Global search | provider `email` | mailbox addresses -> `/hosting/:accountId/email`. |

## Objects

**Mailbox**
```json
{ "id": 7, "address": "info@warungkopi.id", "local": "info", "domain": "warungkopi.id", "domain_id": 12, "quota_mb": 1024,
  "usage_mb": 612.4, "usage_percent": 59.8, "message_count": 1840, "login_enabled": true, "incoming_enabled": true, "outgoing_enabled": true,
  "has_autoresponder": false, "filters_count": 2, "usage_updated_at": "2026-12-06 09:30:00", "created_at": "...", "updated_at": "..." }
```
`quota_mb: 0` = unlimited, `usage_percent` is 0 then. `login_enabled=false` blocks IMAP/POP3/SMTP login (mail still arrives). `incoming_enabled=false` rejects inbound mail. `outgoing_enabled=false` blocks sending as this address. Usage is refreshed by `doveadm quota get` every 30 minutes and on demand.

**Forwarder** `{ "id": 3, "type": "address|domain", "source": "support@warungkopi.id" | "@warungkopi.id", "domain": "warungkopi.id", "local": "support" | "", "destinations": ["cs@warungkopi.id","budi@example.com"], "target_domain": null | "tokokopi.id", "created_at": "..." }` — for `type=domain`, `destinations` is `[]` and `target_domain` holds the target.

**Default address (per domain)** `{ "domain_id": 12, "domain": "warungkopi.id", "action": "reject|forward|discard", "target": "info@warungkopi.id"|null, "message": "Alamat tidak ada."|null, "domain_forwarder": false }`

**Routing (per domain)** `{ "domain_id": 12, "domain": "...", "routing": "auto|local|remote|backup", "detected": "local|remote|backup", "detected_at": "...", "effective": "local|remote|backup", "mailboxes": 4 }`

**Autoresponder** `{ "id": 2, "mailbox_id": 7, "address": "cs@warungkopi.id", "enabled": true, "status": "active|scheduled|expired|disabled", "subject": "...", "body": "...", "interval_days": 1, "start_at": null, "end_at": null, "created_at": "...", "updated_at": "..." }`

**Filter** `{ "id": 4, "mailbox_id": 7, "name": "Pesanan", "position": 0, "enabled": true, "match_mode": "all|any", "conditions": [Condition], "actions": [Action], "created_at": "...", "updated_at": "..." }`
- `Condition` `{ "field": "from|to|cc|subject|header|body|size", "header": "X-Spam-Flag" (only field=header), "op": "contains|not_contains|is|is_not|begins|ends|matches|over|under", "value": "..." }`. `size` accepts only `over|under` and a KB integer; other fields reject `over|under`. `matches` supports `*` and `?`. Max 10 conditions.
- `Action` `{ "type": "fileinto|redirect|discard|reject|markread|stop", "value": "Pesanan", "copy": false }`. `fileinto` value = folder (letters/digits/space/`-_/`, `/` = subfolder, created automatically); `redirect` value = e-mail (not the mailbox itself; `copy:true` keeps a local copy); `reject` value = message (cannot be combined with `fileinto`/`redirect`); `discard`/`reject` also stop processing. Max 8 actions, max 50 filters per mailbox (403 `limit_reached` beyond that). Filters run in `position` order.

**Mailing list** `{ "id": 1, "address": "pelanggan@warungkopi.id", "local": "pelanggan", "domain": "...", "domain_id": 12, "title": "Info Pelanggan", "description": "", "owner_email": "admin@warungkopi.id", "post_policy": "members|anyone|owner", "reply_to": "list|sender", "subject_prefix": "Pelanggan", "enabled": true, "members_count": 6, "created_at": "...", "updated_at": "..." }`
`subject_prefix` is written without brackets and shown as `[Pelanggan]`. Each list also owns the alias `<local>-owner@domain` -> `owner_email`. Max 500 members per list. A disabled list (or one without members) silently discards mail.
**Member** `{ "id": 9, "list_id": 1, "email": "siti@example.com", "name": "Siti", "created_at": "..." }`

## Hosting endpoints (`/api/accounts/:accountId/email/...`)

R = read (feature gate noted), W = write (423 when suspended).

### Overview, usage, device setup

| Method & path | Body / query | Response | Feature |
|---|---|---|---|
| `GET /overview` | - | `{ mailboxes:{used,limit}, forwarders:{used,limit}, lists:{used,limit}, autoresponders, filters, quota_per_mailbox_max_mb, default_quota_mb, disk_used_mb, disk_allocated_mb, domains:[{domain_id,domain,type,routing,effective_routing,mailboxes,forwarders,lists}], features:{forwarders,autoresponders,filters,lists,routing}, webmail_url, mail_host }` | `email` |
| `GET /usage` | - | `{ items:[{id,address,usage_mb,quota_mb,usage_percent,message_count,updated_at}], total_mb, quota_total_mb }` sorted by usage desc | `email` |
| `POST /usage/refresh` | - | `{ updated, ...usage }` (runs `doveadm quota get -A`) | `email` |
| `GET /mailboxes/:id/webmail` | - | `{ url, address }` — Roundcube URL with `?_user=<address>` (no password/SSO) | `email` |
| `GET /mailboxes/:id/client-config` | - | `{ address, username, domain, hostname, alternative_hostname, imap:{host,port:993,security,starttls_port:143}, pop3:{...995/110}, smtp:{...465/587}, authentication, note:{id,en}, downloads:[{kind,url}] }` | `email` |
| `GET /mailboxes/:id/client-config/:kind` | `kind = thunderbird\|outlook\|apple` (anything else = 404) | file download (`application/xml` / `application/x-apple-aspen-config`) | `email` |

### Mailboxes

| Method & path | Body / query | Response |
|---|---|---|
| `GET /mailboxes` | `?search=&domain=&sort=address\|quota\|usage\|created&order=&page=&perPage=` | paged `Mailbox[]` |
| `POST /mailboxes` (W) | `{ local, domain, password?, generate?, quota_mb? }` — `domain` must be the account's primary/addon domain; `password` or `generate:true` required; `local` = `[a-z0-9._+-]`, lower-cased | 201 `Mailbox` (+ `password` only when generated) |
| `GET /mailboxes/:id` | - | `Mailbox` |
| `PATCH /mailboxes/:id` (W) | `{ quota_mb?, login_enabled?, incoming_enabled?, outgoing_enabled? }` (at least one) | `Mailbox` |
| `POST /mailboxes/:id/password` (W) | `{ password }` or `{ generate: true }` | `{ ok: true, password? }` (generated only) |
| `DELETE /mailboxes/:id?delete_data=true` (W) | `delete_data=false` keeps the Maildir on disk | `{ ok: true }` — also removes the mailbox's filters and autoresponder |

The first mailbox of a domain also creates `autoconfig.<domain>` and `autodiscover.<domain>` CNAME records (zone owner `email`, best effort, never fails the request).

### Forwarders and default address (feature `email_forwarders`)

| Method & path | Body / query | Response |
|---|---|---|
| `GET /forwarders` | `?type=address\|domain&search=&page=&perPage=` | paged `Forwarder[]` |
| `POST /forwarders` (W) | address: `{ type?:"address", local, domain, destinations:[email,...<=20] }`; domain: `{ type:"domain", domain, target_domain }` | 201 `Forwarder`. 409 if the address exists as mailbox/forwarder/list (or domain has a catch-all forward); 400 on loops (a->b->a, self) |
| `GET /forwarders/:id` | - | `Forwarder` |
| `PUT /forwarders/:id` (W) | address: `{ destinations }`; domain: `{ target_domain }` | `Forwarder` |
| `DELETE /forwarders/:id` (W) | - | `{ ok: true }` |
| `GET /default-address` | - | `{ items: DefaultAddress[] }` (one per mail domain) |
| `PUT /default-address/:domainId` (W) | `{ action:"reject"\|"forward"\|"discard", target?, message? }` — `forward` needs `target` (a local target must exist; conflicts with a domain forwarder = 409); `message` (<=200 chars, non-ASCII characters are dropped in the SMTP reply) only for `reject`. While the domain has a domain forwarder, `reject`/`discard` are stored but not applied (every address of the domain is forwarded) | `DefaultAddress` |

### Routing (feature `email_routing`)

| Method & path | Body | Response |
|---|---|---|
| `GET /routing` | - | `{ items: Routing[] }` |
| `PUT /routing/:domainId` (W) | `{ routing: "auto\|local\|remote\|backup" }` | `Routing` — `auto` re-detects immediately |
| `POST /routing/:domainId/detect` (W) | - | `Routing + { mx:[{host,priority,ip,local}], source:"zone\|dns\|default" }` |

Effective routing: `local` = this server is the mail server (domain in `virtual_domains`); `remote` = mail is hosted elsewhere (domain removed from local maps, mailboxes kept in DB but not delivered); `backup` = this server is a secondary MX (domain in `relay_domains`, queued and relayed). Detection (`auto`): MX of the panel DNS zone if the zone is hosted here, else public DNS; no MX -> A record; all MX local -> `local` (first MX local) / `backup` (first MX remote, one local); no local MX -> `remote`; failures default to `local`. A timer re-detects `auto` domains every 15 minutes and rebuilds the maps when something changed.

### Autoresponders (feature `autoresponders`) — Sieve `vacation`

| Method & path | Body | Response |
|---|---|---|
| `GET /autoresponders` | `?search=&page=&perPage=` | paged `Autoresponder[]` |
| `POST /autoresponders` (W) | `{ mailbox_id, subject (<=200), body (<=5000), interval_days? (1-30, default 1), start_at?, end_at?, enabled? (default true) }` — one per mailbox (409), `end_at` must be after `start_at` | 201 `Autoresponder` |
| `GET /autoresponders/:id` | - | `Autoresponder` |
| `PUT /autoresponders/:id` (W) | same fields as create (full replace; `mailbox_id` cannot change) | `Autoresponder` |
| `DELETE /autoresponders/:id` (W) | - | `{ ok: true }` |

### Filters (feature `email_filters`) — Sieve

| Method & path | Body / query | Response |
|---|---|---|
| `GET /filters` | `?mailbox_id=` (optional) | `{ items: Filter[] }` ordered by mailbox, `position` |
| `GET /filters/script` | `?mailbox_id=` (required) | `{ script }` — the generated Sieve (filters + autoresponder) for transparency |
| `POST /filters` (W) | `{ mailbox_id, name (<=80), match_mode?:"all\|any", enabled?, conditions:[1..10], actions:[1..8] }` | 201 `Filter` (appended at the end) |
| `PUT /filters/:id` (W) | same as create (`mailbox_id` cannot change) | `Filter` |
| `POST /filters/reorder` (W) | `{ mailbox_id, order:[filterId,...] }` — must list every filter of the mailbox once | `{ items: Filter[] }` |
| `DELETE /filters/:id` (W) | - | `{ ok: true }` |

Autoresponder and filters of a mailbox compile into one script `<maildir>/.dovecot.sieve` (autoresponder first). A script that `sievec` refuses is rolled back and answered with 400 (`Aturan email tidak dapat dipakai oleh server...`).

### Mailing lists (feature `mailing_lists`)

| Method & path | Body / query | Response |
|---|---|---|
| `GET /lists` | `?search=&page=&perPage=` | paged `List[]` |
| `POST /lists` (W) | `{ local, domain, owner_email, title?, description?, post_policy?:"members" (default)\|"anyone"\|"owner", reply_to?:"list" (default)\|"sender", subject_prefix?, members?: (email \| {email,name})[] }` | 201 `List`. 409 if `<local>@` or `<local>-owner@` is taken |
| `GET /lists/:id` | - | `List` |
| `PATCH /lists/:id` (W) | any of `title, description, owner_email, post_policy, reply_to, subject_prefix, enabled` (at least one) | `List` |
| `DELETE /lists/:id` (W) | - | `{ ok: true }` (removes members and the list Maildir) |
| `GET /lists/:id/members` | `?search=&page=&perPage=` | paged `Member[]` |
| `POST /lists/:id/members` (W) | `{ members: (email \| {email,name})[1..500] }` — duplicates skipped | 201 `{ added, skipped, total }` |
| `DELETE /lists/:id/members/:memberId` (W) | - | `{ ok: true }` |

Post policy: `members` = only members and owner may post; `owner` = only owner; `anyone` = open. The fan-out sets `List-Id`, `List-Post`, `X-Krevia-List` (loop guard), optional `Reply-To` and `[prefix]` in the subject, drops bounces/auto-replies, then `redirect`s one copy per member.

## Admin endpoints (`/api/admin/email/...`)

| Method & path | Access | Body / query | Response |
|---|---|---|---|
| `GET /mailboxes` | `email.manage` (scoped to the reseller's accounts) | `?search=&account_id=&domain=&sort=address\|account\|quota\|usage\|created&order=&page=&perPage=` | paged `Mailbox + { account_id, account_username, account_domain }` |
| `GET /accounts` | `email.manage` (scoped) | `?search=&sort=username\|mailboxes\|usage` | paged `{ account_id, username, primary_domain, mailboxes, forwarders, lists, usage_mb, quota_mb, usage_percent }` |
| `GET /status` | super admin | - | `{ services:{postfix,dovecot}, files:[{path,exists,bytes}], totals:{mailboxes,forwarders,lists,domains,usage_mb}, last_rebuild:{at,error,changed:[paths]}, mode }` |
| `POST /rebuild` | super admin | - | 202 `{ job:{id} }` — job `email.rebuild` rewrites all maps, the Dovecot user file, Maildir skeletons and every Sieve script (idempotent; use after restores/migrations). Job result `{ files:[paths], sieve:<scripts changed>, failed:["addr: reason"] }`; a mailbox whose Maildir cannot be prepared (e.g. symlinked folder) is listed in `failed` and in `status.last_rebuild.error`, the others are still rebuilt |
| `POST /usage/refresh` | super admin | - | `{ updated }` |

## Public endpoints (no session; nginx proxies `autoconfig.*` / `autodiscover.*` to them)

| Method & path | Notes |
|---|---|
| `GET /public/email/autoconfig?emailaddress=user@domain` | Thunderbird `config-v1.1.xml`; 404 unless the domain is hosted here with non-remote routing; `Cache-Control: public, max-age=3600` |
| `POST\|GET /public/email/autodiscover` | Outlook autodiscover; address from `<EMailAddress>` XML or `?emailaddress=`; accepts `text/xml`/`application/xml` bodies |

## Events, jobs, timers, cross-module API

- Hooks: `domain.created` (primary/addon -> default settings row + rebuild), `domain.deleting` (purge mailboxes/forwarders/lists/Maildirs of that domain), `domain.deleted`, `account.suspended` / `account.unsuspended` (rebuild: mailboxes of suspended accounts get `nologin=y` and a sender REJECT; inbound mail keeps arriving), `account.deleting` (purge everything of the account, Maildirs included).
- Alias domains (`domains.type = 'alias'`) of a local mail domain are written as `@alias -> @parent` in `virtual_aliases`.
- Timers: `usage-scan` every 30 min, `routing-detect` every 15 min. Job: `email.rebuild`.
- Exports of `server/src/modules/email/service.ts` for `mailops`/`backups`: `mailRoot(account)`, `listMailDomains(account)`, `listMailboxes(account)` (`{id,address,local,domain,quota_mb,maildir}`), `rebuildMailConfig()`; plus `refreshUsage(accountId?)`, `ensureEmailDomain`, `purgeDomainMail`, `parseQuotaTable`.

## Linux requirements (Ubuntu 26.04 LTS, panel runs as root, `KP_MODE=linux`)

### Packages and services
`apt install postfix dovecot-core dovecot-imapd dovecot-pop3d dovecot-lmtpd dovecot-sieve roundcube-core` (do **not** enable ManageSieve: the panel owns each mailbox's Sieve script and would overwrite edits made elsewhere) (Postfix 3.10, **Dovecot 2.4.2**, Roundcube 1.6). Services enabled: `postfix`, `dovecot`. Panel calls `systemctl reload postfix`; `doveadm auth cache flush` after passwd changes. The module also needs the binaries `postmap`, `postfix`, `doveadm`, `/usr/bin/sievec`, `chown`, `test` (all on the panel's allow-list).

### Files and directories written by the module (all rendered from the DB, rewritten only when content changes)

| Path | Mode / owner | Content |
|---|---|---|
| `/etc/postfix/krevia/` | 0750 root:postfix | directory (set by the module on every apply and by `install.sh`/`update.sh` `harden_mail_maps`) |
| `.../virtual_domains` (+ `.db`) | 0640 root:postfix | `domain<TAB>OK` for every `local` mail domain and every alias domain whose parent is local |
| `.../virtual_mailboxes` (+ `.db`) | 0640 root:postfix | `address<TAB>domain/local/` for mailboxes and lists (recipient validation only; delivery is via LMTP) |
| `.../virtual_aliases` (+ `.db`) | 0640 root:postfix | forwarders, domain forwarders (`@a.id<TAB>@b.id`), catch-all (`@dom<TAB>target`), list owner aliases, alias-domain mapping, self-aliases that keep mailboxes working under a catch-all |
| `.../relay_domains` (+ `.db`) | 0640 root:postfix | `domain<TAB>OK` for `backup` routing |
| `.../recipient_access` (+ `.db`) | 0640 root:postfix | `address REJECT ...` for `incoming_enabled=0`; `domain REJECT <message>` / `domain DISCARD ...` for the default address with per-address `DUNNO` exceptions |
| `.../sender_access` (+ `.db`) | 0640 root:postfix | `address REJECT ...` for `outgoing_enabled=0` or suspended accounts |
| `.../sender_login` (+ `.db`) | 0640 root:postfix | `address<TAB>address` per mailbox of a local mail domain (`smtpd_sender_login_maps`): a SASL login owns only its own address as envelope sender |
| `/etc/dovecot/krevia/` | 0750 | directory |
| `/etc/dovecot/krevia/passwd` | 0640 `root:dovecot` | one line per mailbox: `addr:{SHA512-CRYPT}$6$...:uid:gid::/home/<user>/mail/<domain>/<local>::userdb_quota_storage_size=<N>M nologin=y`; lists get `addr:*:uid:gid::<maildir>::nologin=y` |
| `/home/<user>/mail/<domain>/<local>/{cur,new,tmp}` | 0700, owner = account uid:gid | Maildir (also for lists); parents `/home/<user>/mail` and `/home/<user>/mail/<domain>` 0700 |
| `<maildir>/.dovecot.sieve` (+ `.dovecot.svbin` compiled by `sievec`) | 0600, account owner | per-mailbox filters + autoresponder, or list fan-out |

Apply sequence for shared files: write changed files -> `chown root:dovecot passwd` -> `postmap hash:<file>` for each map -> `postfix check` -> `systemctl reload postfix` -> `doveadm auth cache flush`. On **any** failure all changed files are restored (and re-`postmap`ped) and an error is raised. Sieve: write -> `sievec <script>` (as the account uid); on failure the previous script is restored. Mailbox removal = `rm -rf` of the Maildir (path is verified to be exactly `/home/<user>/mail/<domain>/<local>`). Before any mkdir/chown/write/delete below a home directory every existing path component under the home is `lstat`ed and the operation is refused (409) if one is a symlink, so a customer cannot redirect root's file operations outside the home. Usage: `doveadm -f tab quota get -A` (columns `Username, Quota name, Type, Value, Limit, %`; `STORAGE` in KiB, `MESSAGE` count).

### One-time installer steps

1. **Postfix** (`postconf -e` or `main.cf`):
   ```
   virtual_mailbox_domains = hash:/etc/postfix/krevia/virtual_domains
   virtual_mailbox_maps    = hash:/etc/postfix/krevia/virtual_mailboxes
   virtual_alias_maps      = hash:/etc/postfix/krevia/virtual_aliases
   relay_domains           = hash:/etc/postfix/krevia/relay_domains
   virtual_transport       = lmtp:unix:private/dovecot-lmtp
   smtpd_recipient_restrictions = check_recipient_access hash:/etc/postfix/krevia/recipient_access, permit_mynetworks, permit_sasl_authenticated, reject_unauth_destination
   # recipient_access only ever returns REJECT / DISCARD / DUNNO (never OK), so placing it first cannot open a relay
   smtpd_sasl_type = dovecot
   smtpd_sasl_path = private/auth
   smtpd_sasl_auth_enable = yes   # only on submission/smtps (master.cf), not on port 25
   ```
   `master.cf`: enable `submission` (587, STARTTLS) and `smtps` (465, wrapper mode), each with `-o smtpd_sasl_auth_enable=yes -o smtpd_tls_auth_only=yes -o smtpd_sender_restrictions=$krevia_submission_sender_restrictions`, where `main.cf` has `smtpd_sender_login_maps = hash:/etc/postfix/krevia/sender_login` and `krevia_submission_sender_restrictions = reject_sender_login_mismatch, check_sender_access hash:/etc/postfix/krevia/sender_access, permit_sasl_authenticated`. **Sender policy** of authenticated submission (587/465 and webmail, which sends through 465 with the mailbox login): the envelope sender must be the login's own address (an address missing from `sender_login`, e.g. `someone@example.net`, counts as not owned: `553 5.7.1 ... not owned by user`); Postfix skips that check for the null sender `<>` and never reads the header From, so the rspamd prefilter installed by `configure_mail_sender_policy` (`/etc/rspamd/local.d/rspamd.lua`, see `mailops.md`) additionally requires every header From address to equal the login (case-insensitive, display names allowed), also for `<>`: otherwise `554 5.7.1` after DATA. Roundcube identities keep the login address (`identities_level`) and its "Bounce" action (resend with the original From) is disabled. Unauthenticated mail (port 25, sendmail/PHP `mail()`, Sieve, forwarders, lists) is not subject to it. Keep `sender_access` **off** port 25 so inbound mail from such addresses is not rejected. Create the empty maps once (`touch` + `postmap`) so Postfix starts before the first rebuild, or run the `email.rebuild` job during install. `mydestination` must not contain hosted domains.
2. **Dovecot 2.4** (`/etc/dovecot/conf.d/`; 2.4 syntax, verify with `doveconf -n`). Changes against the Ubuntu 26.04 defaults:
   ```
   # dovecot.conf: keep dovecot_config_version = 2.4.0 (package default) or the installed version; add:
   dovecot_storage_version = 2.4.0
   protocols = imap pop3 lmtp

   # 10-mail.conf: the Ubuntu default is mbox in /var/mail. Home and Maildir come from the passwd-file.
   mail_driver = maildir
   mail_path = %{home}
   mail_inbox_path = %{home}     # NOT empty: an empty value delivers into a '.INBOX' sub-folder (verified on Dovecot 2.4.2)
   mailbox_list_layout = maildir++
   mail_home =                   # userdb always returns home
   first_valid_uid = 1000

   # 10-auth.conf: comment out "!include auth-system.conf.ext" (no IMAP login for system users), then:
   passdb passwd-file {
     passwd_file_path = /etc/dovecot/krevia/passwd
     default_password_scheme = SHA512-CRYPT
   }
   userdb passwd-file {
     passwd_file_path = /etc/dovecot/krevia/passwd
   }

   # 10-master.conf
   service auth { unix_listener /var/spool/postfix/private/auth { mode = 0660  user = postfix  group = postfix } }
   service lmtp { unix_listener /var/spool/postfix/private/dovecot-lmtp { mode = 0600  user = postfix  group = postfix } }

   # quota: the plugin must be loaded globally, otherwise `doveadm quota get -A` (usage scan) fails
   mail_plugins { quota = yes }
   protocol imap { mail_plugins { imap_quota = yes } }
   quota_storage_size = 0        # 0 = unlimited; per-user value comes from userdb_quota_storage_size in the passwd file
   quota "User quota" { driver = count }

   # 20-lmtp.conf: Ubuntu ships auth_username_format = %{user | username | lower}, which strips the
   # domain and breaks every lookup of user@domain. Replace it:
   protocol lmtp {
     auth_username_format = %{user | lower}
     mail_plugins { sieve = yes }
   }

   # 90-sieve.conf: one panel-generated script per mailbox/list, a plain file (no ManageSieve)
   sieve_script personal {
     driver = file
     path = ~/.dovecot.sieve
   }
   sieve_extensions { editheader = yes }   # needed by the mailing-list script
   sieve_max_redirects = 600      # default 4; a list redirects once per member (max 500)
   sieve_max_actions = 650        # default 32
   sieve_redirect_envelope_from = recipient
   sieve_vacation_min_period = 1d
   ```
   The home of every Dovecot user is its Maildir (`/home/<user>/mail/<domain>/<local>`), so `~/.dovecot.sieve` and the compiled `~/.dovecot.svbin` live in the Maildir root (Maildir++ only treats sub-*directories* starting with `.` as folders). The passwd-file extra fields `userdb_quota_storage_size=<N>M` (per-user quota) and `nologin=y` (login blocked for disabled mailboxes, suspended accounts and list users) are standard Dovecot fields. TLS: certificate of the server hostname (`ssl_server_cert_file` / `ssl_server_key_file`, or the panel-issued certificate). Listen on `imaps 993`, `pop3s 995`, `imap 143`, `pop3 110` (STARTTLS). `sievec` is run by the panel as the account uid/gid; check with `doveconf -n` and `doveadm user info@<domain>` (must show the home and `quota_storage_size`).
3. **Roundcube**: serve `/usr/share/roundcube` under the webmail URL (`settings.server.webmail_url`, default `https://<hostname>/webmail/`), `imap_host = ssl://localhost:993`, `smtp_host = ssl://localhost:465`, `username_domain` unset (users log in with the full address). Do not enable the Roundcube `managesieve` plugin (filters and vacation are managed in the panel).
4. **DNS/TLS**: `mail.<domain>`/server hostname with an A record; `autoconfig.<domain>` and `autodiscover.<domain>` CNAMEs are created by the module on the first mailbox and are proxied by nginx (port 80, the SSL module writes `00-krevia-acme.conf`) to `/api/public/email/autoconfig` (GET, path `/mail/config-v1.1.xml`) and `/api/public/email/autodiscover` (POST `/autodiscover/autodiscover.xml`, add header `x-kp-client: autodiscover`). SPF/DKIM/DMARC records are owned by `mailops`.
5. **Firewall**: open TCP 25, 465, 587, 143, 993, 110, 995 (4190/ManageSieve stays closed). Port 25 is public inbound only.
6. After install run `POST /api/admin/email/rebuild` (or restart the panel) and check `GET /api/admin/email/status`.

## Sim mode (`KP_MODE=sim`, tests, demo)

Same code path with a virtual filesystem: all files above are written to the sandbox (`sys.readFile` shows them), commands (`postmap`, `postfix check`, `systemctl reload postfix`, `doveadm ...`, `chown`) are recorded in `system_commands` as simulated, `sievec` is simulated too (script validity is not actually checked), `doveadm quota get -A` is synthesized from the stored usage values, `postfix`/`dovecot` report `active`, routing detection uses the panel DNS zone only (default `local`). `npm run seed` / demo mode seeds account `kreviademo` with 6 mailboxes (`info`, `admin`, `penjualan`, `cs`, `keuangan`, `budi`), an addon-domain mailbox if one exists, 3 forwarders, a `reject` default address, an autoresponder on `cs@`, 3 filters, and the list `pelanggan@` with 6 members; `kreviabeta` gets 3 mailboxes (`info`, `pesanan`, `sari`) + 2 forwarders and `kreviazeta` 3 mailboxes (`admin`, `finance`, `hrd`) + 2 forwarders. Seeding is idempotent per account (skipped when the account already has mailboxes). All demo mailboxes share one demo password (`DEMO_MAIL_PASSWORD` in `server/src/modules/email/seed.ts`; `npm run seed` prints it). Seeding is refused in linux mode.

**Map visibility.** The lookup tables list every mailbox, alias and sender login of the server, so they are `0640 root:postfix` (the directory `0750 root:postfix`): a tenant with shell or PHP access cannot enumerate other customers' addresses. `postmap` gives the `.db` the owner and mode of its source file. Postfix opens its tables as root before dropping privileges (group `postfix` covers re-opens). Dovecot does not read these files; its user file `/etc/dovecot/krevia/passwd` is `0640 root:dovecot`. `update.sh` migrates older installs (`harden_mail_maps`), including the `.db` files and `sni_map`/`sasl_passwd` (`0600 root`).
