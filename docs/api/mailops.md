# Module `mailops` — Spam filter, deliverability, delivery tracking, mail queue & mail server settings

Server module `server/src/modules/mailops/` (order 230, after `email`). All paths are prefixed with `/api`. Auth: session cookie `kp_sid` or `Authorization: Bearer kp_...`. JSON in/out, messages are bilingual (`{ "id": "...", "en": "..." }` objects inside payloads, localised strings in `error.message`).

## 1. Conventions, features, permissions

- **Errors**: `{ "error": { "code", "message", "fields?" } }`. 400 validation (`fields` = per-field messages), 401, 403 (feature disabled / role), 404 (also: customer on a foreign account), 409 conflict, 423 suspended account write, 500 `server` when a service rejected a config (the previous config is restored automatically).
- **Account routes** (`/accounts/:accountId/...`): customer owner, its reseller and the super admin. Foreign account -> **404**. Writes on a suspended account -> **423** for customers. Read-only API tokens may only `GET`.
- **Lists**: `?page=&perPage=(max 200)&search=&order=asc|desc` -> `{ items, total, page, perPage, pages }`.
- **Query strings are validated** (zod): an unknown enum value or a malformed date answers 400 with `fields` (e.g. `kind`, `live`, `status`, `direction`, `from`, `to`, `queue`, `sort`, `account_id`).
- Every mutation writes an audit entry `mailops.*`.

| Item | Key | Notes |
|---|---|---|
| Package features (customer) | `spam_filter`, `email_deliverability`, `track_delivery` | group `email`; staff bypass the check |
| Admin permission | `mailops.manage` | default on for resellers (role `admin`): deliverability overview/repair + delivery tracking of *their own* accounts |
| Super admin only | role `super_admin` | queue, mail server settings, outbound limits, Rspamd, log viewer, overview, apply |
| Setting (`mailops`) | see section 4 | edited through `PUT /admin/mail/settings` |
| Background job | `mailops.repair` | bulk repair, `payload: { domainIds: number[] }`, progress per domain |
| Timers | `delivery-log` (60 s, on start), `apply-config` (6 h, on start), `maintenance` (6 h) | log ingestion (+ sim traffic), re-render all config, purge retired DKIM keys / old deliveries / expired sim queue |
| Events handled | `domain.created/deleting/deleted`, `account.deleting/deleted/package_changed/updated` | `domain.created` (primary/addon) -> DKIM key + SPF + DMARC when setting `auto_dkim` is on; deletions remove keys, rules and limits; `account.deleting` also unlinks the account from its delivery rows (account ids may be reused) |

Spam targets: `""` = whole account, `"@domain"` = one domain, `"local@domain"` = one mailbox (must belong to the account). Priority mailbox > domain > account > defaults (threshold 6, move to Junk on, auto delete off at 15).

## 2. Hosting area (customer + staff in scope)

### 2.1 Spam filter — feature `spam_filter`

| Method & path | Body | Response |
|---|---|---|
| `GET /accounts/:id/spam` | – | overview (below) |
| `PUT /accounts/:id/spam` (write) | `{ target?: "", enabled?, threshold?: 1..30, move_to_junk?, auto_delete?, auto_delete_score?: 1..100 }` — omitted fields inherit the current effective value; `auto_delete_score` must be > `threshold` | overview. 400 for unknown target, 423 suspended |
| `DELETE /accounts/:id/spam?target=` (write) | – | overview (target goes back to inheriting) |
| `GET /accounts/:id/spam/lists?kind=allow|deny|all&search=&page=` | – | `{ items: [{ id, account_id, kind, pattern, note, created_at }], total, ... }` |
| `POST /accounts/:id/spam/lists` (write) | `{ kind: "allow"|"deny", pattern: "a@b.id"|"@b.id"|"b.id"|"*@b.id", note? }` or `{ kind, patterns: [..<=50], note? }` | single: `201` row (or `200` `{...row, existing: true}`); bulk: `{ items, skipped: [pattern] }` |
| `DELETE /accounts/:id/spam/lists/:listId` (write) | – | `{ ok: true }` |
| `POST /accounts/:id/spam/test` | `{ sender, recipient? }` | `{ outcome: "disabled|allowed|blocked|filtered", message: Msg, list_match: {kind, pattern}|null, settings: {...} }` |

Patterns are normalised (`*@x.id` and `x.id` -> `@x.id`, lower case). Max 500 list entries per account (403 `limit`; a bulk add is all-or-nothing: if it does not fit, nothing is added). A pattern in the other list -> 409. Blocking one of the account's own domains -> 400. An allow-list entry always wins over a block-list entry.

Overview:
```json
{ "defaults": { "enabled": true, "threshold": 6, "move_to_junk": true, "auto_delete": false, "auto_delete_score": 15 },
  "limits": { "threshold_min": 1, "threshold_max": 30, "list_max": 500 },
  "targets": [
    { "target": "", "kind": "account", "label": { "id": "Seluruh akun", "en": "Whole account" }, "enabled": true, "threshold": 5, "move_to_junk": true,
      "auto_delete": false, "auto_delete_score": 15, "source": "account|default", "custom": true },
    { "target": "@warungkopi.id", "kind": "domain", "label": "warungkopi.id", "source": "domain|account|default", "custom": false, "...": "same value fields" },
    { "target": "info@warungkopi.id", "kind": "mailbox", "label": "info@warungkopi.id", "source": "mailbox|domain|account|default", "custom": true, "...": "" } ],
  "lists": { "allow": 3, "deny": 3 } }
```

### 2.2 Email deliverability — feature `email_deliverability`

`:domainId` = id of a primary/addon domain of the account (else 404).

| Method & path | Body | Response |
|---|---|---|
| `GET /accounts/:id/deliverability?live=1` | – | `{ items: Report[] }` one per mail domain. `live=1` (Linux only) queries real DNS instead of the panel's own zone |
| `GET /accounts/:id/deliverability/:domainId?live=0` | – | `Report` (live DNS check by default on Linux) |
| `PUT /accounts/:id/deliverability/:domainId/spf` (write) | `{ a?: true, mx?: true, include_server_ip?: true, includes?: string[<=10] (e.g. "_spf.google.com"), ip4?: string[<=20] (addr or CIDR), ip6?: string[<=20], policy?: "fail"|"softfail"|"neutral" }` | `{ value, published, note: Msg|null, report }` (400 if > 10 DNS lookups or > 450 chars) |
| `PUT /accounts/:id/deliverability/:domainId/dmarc` (write) | `{ policy?: "none|quarantine|reject", subdomain_policy?: ...|null, pct?: 1..100, rua?: email[<=5], ruf?: email[<=5], adkim?: "r|s", aspf?: "r|s" }` | `{ value, published, note, report }` |
| `POST /accounts/:id/deliverability/:domainId/dkim` (write) | `{ bits?: 1024|2048|4096, selector?: "^[a-z0-9-]{1,32}$" }` | `201 { key: { selector, bits, host, value }, published, note, report }`; 409 if DKIM is already active |
| `POST /accounts/:id/deliverability/:domainId/dkim/rotate` (write) | same | `{ key, previous: { selector, retire_after }|null, published, note, report }` — the old key stays published until `retire_after` (setting `dkim_grace_days`), then is purged |
| `DELETE /accounts/:id/deliverability/:domainId/dkim` (write) | – | `{ ok: true, removed: n }` (keys, files, DNS records, signing config) |
| `POST /accounts/:id/deliverability/:domainId/repair` (write) | – | `{ fixed: [{ item: "dkim|spf|dmarc", action: Msg }], note, report }` — idempotent: creates the DKIM key, one valid SPF, a DMARC (`p=none`) |

`note` is non-null when the domain has no zone in this panel (external DNS): `published=false`; show `report.records` for manual copy.

`Report`:
```json
{ "domain_id": 12, "domain": "warungkopi.id", "account_id": 3, "zone": { "name": "warungkopi.id", "local": true }, "live": false,
  "mail_server": { "hostname": "server1.krevia.id", "ip": "203.0.113.20" },
  "dkim": { "status": "ok|warning|error|missing|external", "issues": [{ "level": "error|warning|info", "message": Msg }], "current": ["v=DKIM1; ..."],
            "selector": "default", "bits": 2048, "published": true, "host": "default._domainkey.warungkopi.id", "value": "v=DKIM1; k=rsa; p=...",
            "keys": [{ "selector": "default", "status": "active|retired|pending", "bits": 2048, "created_at": "...", "retire_after": null }] },
  "spf":   { "status": "ok", "issues": [], "current": ["v=spf1 ..."], "config": { "a": true, "mx": true, "include_server_ip": true, "includes": [], "ip4": [], "ip6": [], "policy": "softfail" }, "expected": "v=spf1 a mx ip4:203.0.113.20 ~all" },
  "dmarc": { "status": "ok", "issues": [], "current": ["v=DMARC1; p=none; rua=mailto:postmaster@warungkopi.id"], "config": { "policy": "none", "subdomain_policy": null, "pct": 100, "rua": ["postmaster@warungkopi.id"], "ruf": [], "adkim": "r", "aspf": "r" }, "expected": "v=DMARC1; p=none; rua=mailto:postmaster@warungkopi.id" },
  "overall": "ok|warning|error|missing|external",
  "records": [{ "purpose": "dkim|spf|dmarc", "host": "_dmarc.warungkopi.id", "type": "TXT", "value": "..." }] }
```
The private DKIM key is never returned.

### 2.3 Track delivery — feature `track_delivery`

| Method & path | Response |
|---|---|
| `GET /accounts/:id/track-delivery?status=sent,deferred,bounced,rejected,expired&direction=inbound|outbound|local&domain=&search=&from=YYYY-MM-DD&to=YYYY-MM-DD&page=&perPage=&order=` | `{ items: Delivery[], total, page, perPage, pages, summary: { sent, deferred, bounced, rejected, expired } }` newest first; `summary` ignores the `status` filter. Invalid status/date -> 400 |
| `GET /accounts/:id/track-delivery/:rowId` | `Delivery` + `related: Delivery[]` (other recipients of the same queue id) |

```json
{ "id": 41, "queue_id": "4F7A2C91B0", "message_id": "abc@warungkopi.id", "time": "2026-12-07 08:15:02", "direction": "outbound",
  "from": "info@warungkopi.id", "to": "budi@example.com", "orig_to": null, "status": "bounced", "relay": "mx.example.com", "delay": 1.8,
  "dsn": "5.1.1", "reason": "host ... said: 550-5.1.1 The email account ... does not exist", "hint": { "id": "Alamat email tujuan tidak ditemukan...", "en": "..." },
  "size": 2048, "attempts": 1, "sender_account_id": 3, "recipient_account_id": null }
```
Parsed lines: `smtp/lmtp/local/virtual/error/relay/pipe` deliveries, `qmgr` from/expired, `cleanup` message-id, `smtpd`/`postscreen` `NOQUEUE: reject` / `milter-reject`. A row exists per (queue id, recipient); a later `sent` replaces `deferred` (attempts+1), a `sent` row is never downgraded. `hint` is null for `sent`. Rows are visible to the account of the sender **and** of the recipient. Retention: setting `log_retention_days`.

## 3. Admin area

### 3.1 Super admin only (`requireRole super_admin`, else 403)

| Method & path | Body / query | Response |
|---|---|---|
| `GET /admin/mail/overview` | – | `{ mode, checks: [{ key, ok, label: Msg, detail }], queue: { total, incoming, active, deferred, hold, maildrop, corrupt }, deliveries_24h: {sent,...}, dkim: { domains, with_dkim }, applied: { at, error, changed[] }, rspamd_url }`. Checks: `rspamd, postfix, dovecot, milter, sieve_before, redis, maillog` |
| `GET /admin/mail/settings` | – | `{ settings, applied }` (section 4; relay has `has_password`, never the password) |
| `PUT /admin/mail/settings` | partial settings (section 4) | `{ settings, applied }`. Re-renders Rspamd and Postfix; on failure the previous settings and files are restored and a 500 is returned |
| `POST /admin/mail/apply` | `{ force?: bool }` | `{ ok, changed: [path\|name], applied }` re-render + validate + reload everything |
| `GET /admin/mail/queue?queue=all|incoming|active|deferred|hold|maildrop|corrupt&search=&domain=&sort=arrival|size|sender&order=&page=&perPage=` | – | `{ items: QueueItem[], total, page, perPage, pages, counts: { total, deferred, hold, ... } }` |
| `GET /admin/mail/queue/:queueId` | – | `{ queue_id, headers: [{name,value}], body (<=64 KB), truncated, envelope, size, item }` — audited (`mailops.queue.view`); 404 unknown, 400 bad id |
| `POST /admin/mail/queue/actions` | `{ action: "delete|hold|release|requeue|deliver", ids?: string[<=5000], matching?: { queue?, search?, domain? } }` (ids win; `matching` resolves server side) | `{ done: [id], failed: [{ queue_id, error: Msg }], matched }` |
| `POST /admin/mail/queue/flush` | – | `{ ok, delivered: number\|null }` (`postqueue -f`) |
| `POST /admin/mail/queue/purge` | `{ queue: "deferred|hold|all", confirm: true }` | `{ ok, removed: number\|null }` (400 without `confirm`) |
| `GET /admin/mail/limits` | – | `{ defaults: { per_mailbox_per_hour, per_domain_per_hour, use_package_limits }, overrides: [{ id, scope, target, per_hour, note }], package_limits: [{ domain, per_hour, account_id, account }] }` |
| `PUT /admin/mail/limits` | `{ scope: "mailbox|domain", target, per_hour: 0..1000000 (0 = unlimited), note? }` | override row (upsert; 404 unknown mailbox/domain) |
| `DELETE /admin/mail/limits/:limitId` | – | `{ ok: true }` |
| `GET /admin/mail/rspamd` | – | `{ running, version, web_url, controller_password_set, stats: { scanned, ham, spam, greylisted, rejected, learned } }` |
| `POST /admin/mail/rspamd/password` | `{ password: 10..128 chars, no quotes/backslash/newline }` | `{ ok: true }` — sets the Rspamd web UI password (hash only) |
| `GET /admin/mail/log?lines=10..2000&search=&level=all|problems&program=smtpd` | – | `{ file, size, lines: string[] }` last lines of `/var/log/mail.log` |

`QueueItem`: `{ queue_id, queue, arrival, age_s, size, sender, recipients: [{ address, reason }], recipient_count, reason }`. Queue ids must match `^[0-9A-Za-z]{6,24}$`. Outbound limit semantics: `use_package_limits` makes each package's `max_emails_per_hour` the per-domain limit of its account's domains; explicit overrides win; defaults apply to everything else; 0 = no limit. Mail SNI (per-domain TLS certificates for SMTP/IMAP) is owned by module `ssl`.

### 3.2 Reseller + super admin (`requirePerm mailops.manage`, scoped to own accounts via `accountScope`)

| Method & path | Response |
|---|---|
| `GET /admin/mail/deliveries?account_id=&status=&direction=&domain=&search=&from=&to=&page=&perPage=&order=` | same shape as 2.3, restricted to the reseller's accounts (super admin: everything incl. unknown domains) |
| `POST /admin/mail/log/refresh` | `{ lines, parsed, stored, rotated, pruned }` ingest the mail log now |
| `GET /admin/mail/deliverability?search=&account_id=&status=ok,warning,error,missing&page=&perPage=` | `{ items: [{ domain_id, domain, account_id, account_username, overall, dkim: {status, selector}, spf: {status}, dmarc: {status}, zone_local }], total, page, perPage, pages, summary: { ok, warning, error, missing } }` |
| `POST /admin/mail/deliverability/:domainId/repair` | `{ fixed, report }` (404 outside scope) |
| `POST /admin/mail/deliverability/repair` `{ domain_ids?: number[] }` | `202 { queued, job }` repairs the given (or all problematic) domains in scope as job `mailops.repair`; `{ ok: true, queued: 0 }` when nothing to do |

## 4. Setting `mailops` (`GET/PUT /admin/mail/settings`)

```json
{ "greylisting": false, "greylist_score": 4, "add_header_score": 6, "reject_score": 15,
  "rbls": [{ "name": "spamhaus_zen", "host": "zen.spamhaus.org", "enabled": true, "weight": 4 }],
  "max_message_size_mb": 50, "queue_lifetime_days": 5,
  "relay": { "enabled": false, "host": "", "port": 587, "username": "", "tls": "encrypt|may|none", "has_password": false },
  "outbound": { "per_mailbox_per_hour": 300, "per_domain_per_hour": 1000, "use_package_limits": true },
  "auto_dkim": true, "dkim_bits": 2048, "dkim_grace_days": 7, "log_retention_days": 30, "defaults": { "...": "factory values" } }
```
`PUT` accepts any subset (nested objects merge). Ranges: scores 1..100 (`add_header_score < reject_score`, `greylist_score <= add_header_score`), `max_message_size_mb` 1..512, `queue_lifetime_days` 1..30, `rbls` <= 20 (unique `^[a-z0-9_]{2,30}$` names, weight 0.1..10), limits 0..1,000,000, `log_retention_days` 7..365. `relay.password`: string = set, `null` = remove, omitted = keep (stored only in `sasl_passwd`). Relay enabled requires `host`.

## 5. Linux requirements (Ubuntu 26.04 LTS, panel runs as root, `KP_MODE=linux`)

### Packages and services
`apt install rspamd redis-server dovecot-sieve rsyslog` (plus `postfix`, `dovecot-*` from module `email`). Services that must run: `rspamd`, `redis-server`, `postfix`, `dovecot`, `rsyslog`. Rspamd user `_rspamd`. No new firewall ports (Rspamd 127.0.0.1:11332 milter and 127.0.0.1:11334 web UI, Redis 127.0.0.1:6379 are local only; SMTP 25/465/587 belong to `email`).

### Files written by the module (rendered from the DB, rewritten only when content changes)
| Path | Mode / owner | Content |
|---|---|---|
| `/etc/rspamd/local.d/settings.conf` | 0644 | per account/domain/mailbox spam actions + allow/deny blocks (`kp_a<accountId>...`, priorities 10/12/14, deny 20, allow 30) |
| `/etc/rspamd/local.d/dkim_signing.conf` | 0644 | one `domain { "<d>" { selector; path } }` entry per active key. `sign_authenticated = true`, `sign_local = false`, `allow_username_mismatch = false`: only mail submitted with SMTP AUTH whose login domain equals the From domain is signed, so no customer can obtain a signature for another customer's domain. Within its own domain the check alone would still sign a header From of another mailbox; the installer's sender policy (`local.d/rspamd.lua`, setup step 1) rejects such mail before signing. Website mail (PHP `mail()`/sendmail) is not signed; sites should send through authenticated SMTP (e.g. WP Mail SMTP with a mailbox of the domain) |
| `/etc/rspamd/local.d/ratelimit.conf` | 0644 | `rates { kp_mailbox_*, kp_domain_* }` per hour buckets; selectors `user.lower[.in|.not_in(...)]` and `user.lower.regexp('.*@(.*)').last[.in|.not_in(...)]` (authenticated users only) |
| `/etc/rspamd/local.d/{greylist,actions,rbl,groups,milter_headers}.conf` | 0644 | greylisting on/off, reject/add_header/greylist scores, RBL list, RBL symbol weights, `X-Spam*` headers |
| `/etc/rspamd/local.d/worker-controller.inc` | 0640 root | only after `POST /admin/mail/rspamd/password`: bind 127.0.0.1:11334 + password hashes |
| `/var/lib/rspamd/dkim/<domain>.<selector>.key` | 0640 `_rspamd` (dir 0750) | PKCS#8 RSA private key (generated by the panel with Node crypto) |
| `/etc/dovecot/krevia/sieve-before/00-krevia-spam.sieve` (+ `.svbin`) | 0644 root | global script: `X-Spam: Yes` / `X-Spam-Flag: YES` / `X-Spam-Status: Yes...` -> `fileinto :create "Junk"` unless the mailbox/domain turned that off |
| `/etc/postfix/krevia/mailops.cf` | 0644 (inside the 0750 root:postfix directory) | reference copy of the Postfix parameters managed here (not read by Postfix) |
| `/etc/postfix/krevia/sasl_passwd` (+ `.db`) | 0600 root | `[host]:port user:password` — only while a relay with credentials is enabled |

Every file set is written, validated (`rspamadm configtest`, `sievec`, `postconf -e` + `postfix check`) and then activated (`systemctl reload rspamd|postfix`); on any failure all changed files (and `postconf` values) are restored and the services reloaded again. Writers are serialised.

### Commands run
`rspamadm configtest`, `rspamadm pw --encrypt -p <pw>` (sensitive), `rspamadm --version`, `rspamc stat`, `systemctl reload rspamd|postfix`, `systemctl is-active rspamd|postfix|dovecot`, `/usr/bin/sievec <file>`, `postconf -h <names>`, `postconf -e name=value...` (`message_size_limit`, `maximal_queue_lifetime`, `bounce_queue_lifetime`, `relayhost`, `smtp_tls_security_level`, `smtp_sasl_auth_enable`, `smtp_sasl_password_maps`, `smtp_sasl_security_options`, `smtp_sasl_tls_security_options`, `smtp_tls_wrappermode` — `yes` when the relay port is 465, which also forces `smtp_tls_security_level=encrypt`; an IPv6 relay host is written as `[ipv6:addr]:port`, the same key is used in `sasl_passwd`), `postfix check`, `postmap hash:/etc/postfix/krevia/sasl_passwd`, `postqueue -j | -f | -i <id>`, `postsuper -d|-h|-H|-r -` (ids on stdin), `postsuper -d ALL [deferred|hold]`, `postcat -q <id>`, `doveconf -n`, `postconf -h smtpd_milters`, `redis-cli ping`. User supplied values are never put on a shell line; queue ids are validated (`^[0-9A-Za-z]{6,24}$`).

### One-time installer steps
1. **Rspamd milter** — `/etc/rspamd/local.d/worker-proxy.inc`: `milter = yes; timeout = 120s; bind_socket = "127.0.0.1:11332"; upstream "local" { default = yes; self_scan = yes; }`. Postfix: `smtpd_milters = inet:127.0.0.1:11332`, `non_smtpd_milters = $smtpd_milters`, `milter_protocol = 6`, `milter_default_action = accept`, `milter_mail_macros = i {mail_addr} {client_addr} {client_name} {auth_authen}`; on the `submission`/`smtps` services in `master.cf` add `-o milter_macro_daemon_name=ORIGINATING` (DKIM signing of outgoing mail needs authenticated mail to pass the milter). **Sender policy**: the installer also writes `/etc/rspamd/local.d/rspamd.lua` (`configure_mail_sender_policy` in `deploy/lib/configure.sh`, re-applied by `update.sh`, rspamd reloaded only when the file changed; the panel never writes it). This prefilter rejects authenticated mail (`{auth_authen}` -> `task:get_user()`) unless every address of every header From equals the SASL login (case-insensitive, display names free; a message without From is refused too, except from local clients, which get one from Postfix cleanup before the milter sees the message): `554 5.7.1 Alamat From pada header harus sama dengan login SMTP Anda / The header From address must match your SMTP login`, symbol `KREVIA_AUTH_FROM_MISMATCH`. Postfix itself only checks the envelope sender and lets the null sender `<>` through, which stays allowed with the own From. Mail without a SASL login (port 25, sendmail/PHP `mail()`, Sieve, forwarders, lists, panel notifications) is not affected. Own Lua rules belong in `/etc/rspamd/rspamd.local.lua`.
2. **Redis for Rspamd** (rate limits, greylisting): `/etc/rspamd/local.d/redis.conf` -> `servers = "127.0.0.1";`.
3. **Controller**: `/etc/rspamd/local.d/worker-controller.inc` is created by the panel; proxy the UI in nginx: `location /rspamd/ { proxy_pass http://127.0.0.1:11334/; proxy_set_header Host $http_host; allow <admin IPs>; deny all; }` on the panel host (URL shown as `web_url`).
4. **Dovecot 2.4 global Sieve** (`/etc/dovecot/conf.d/90-sieve.conf`; Sieve plugin enabled for LMTP by `email`):
   ```
   sieve_script before {
     type = before
     driver = file
     path = /etc/dovecot/krevia/sieve-before
   }
   ```
   then `systemctl reload dovecot` (verify with `doveconf -n`). The directory is created by the panel; the script is compiled with `sievec` by the panel.
5. **Mail log**: Postfix must log to `/var/log/mail.log` (rsyslog `mail.* -/var/log/mail.log`; RFC3339 or classic timestamps are both parsed) and logrotate must keep `mail.log.1` (the panel reads the remainder of `mail.log.1` after rotation). The panel reads incrementally (offset kept in table `mailops_state`).
6. Create `/etc/postfix/krevia/` (done by `email`); mailops adds `mailops.cf` / `sasl_passwd` there.

## 6. Sim mode (`KP_MODE=sim`, Windows/dev/demo)

All files land in `data/sandbox/...`; all commands are recorded in `system_commands` (`rspamadm configtest`, `sievec`, `postconf`, `postsuper`, ...) and return simulated success. Everything is fully usable:
- **Spam / DKIM / limits / settings**: same files as on Linux in the sandbox (RSA keys are real); DNS records are written to the panel's own zones.
- **Delivery tracking**: the timer `delivery-log` (and the seed) appends realistic Postfix lines (sent, deferred then sent, bounced, `NOQUEUE` rejects, spamhaus/milter rejects, local) to the sandboxed `/var/log/mail.log`, which is parsed by the *same* parser as on a real server. Tests may append their own lines (`deliveries.appendLogLines`) and call `refreshDeliveries()`.
- **Mail queue**: table `mailops_sim_queue` replaces `postqueue -j`; hold/release/requeue/delete modify it; `deliver`/`flush` deliver deterministic subsets and log the result (visible in tracking); messages older than `queue_lifetime_days` are logged as `expired`.
- **Rspamd info / health checks**: simulated (running, version `Rspamd 3.8.1`, statistics derived from the delivery log; all checks OK). `GET /admin/mail/log` reads the sandbox log.
- `seed()` fills `kreviademo` with spam settings and allow/block lists, DKIM/SPF/DMARC for the first demo domains, a domain limit override, ~420 deliveries over 7 days and 4 queued messages (3 deferred, 1 on hold).
