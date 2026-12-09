# ssl — SSL/TLS manager, AutoSSL and service certificates

Module `ssl` (`server/src/modules/ssl/`). Hosting area `/api/accounts/:accountId/ssl/...`, admin area `/api/admin/ssl/...`.
Conventions of `MODULE_GUIDE.md` apply: JSON, errors `{ "error": { "code", "message" } }` (message in the request locale, Indonesian default), lists `{ items, total, page, perPage, pages }` with `?page&perPage&search&sort&order&status`.

## Concepts

- One certificate per **web site** (primary, addon, subdomain). `alias` domains are served by the certificate of their parent site (status shows `covered_by`); aliases cannot be targeted directly (400).
- `kind`: `autossl` (Let's Encrypt/ZeroSSL, auto-renewed), `custom` (customer-supplied, CA signed), `selfsigned`.
- `status` (derived): `valid`, `expiring` (< `expiring_days`), `expired`, `selfsigned`, `none` (status list only).
- `scope`: `domain` (customer sites) or `service` (panel / mail host certificates, super admin).
- Installing a certificate sets `domains.ssl_enabled=1` and rebuilds the nginx vhost via core (`registerSslProvider`); deleting reverts it. Force-HTTPS stays a domains-module setting.
- Simulated certificates (`simulated: true`) come from the sim-mode fake CA ("Krevia Simulated CA"); the UI should label them "Simulasi / Simulated".
- AutoSSL names per site: site name, `www.` (if `include_www`, not for subdomains), names of its alias domains (+ their `www.`), and `mail.<site>` (if `include_mail`, primary/addon only). Names whose DNS does not point to this server are dropped (reported in the history message); if the **primary** name does not resolve here the run fails with a DNS message.
- AutoSSL failure back-off: after n consecutive failures the daily timer waits `min(6*2^(n-1), 168)` hours for that site (manual runs ignore it).

### Permissions

| Area | Rule |
| --- | --- |
| Hosting `/accounts/:id/ssl/*` | Owner customer, the managing reseller, super admin (`loadAccount`). Foreign account -> 404. Feature `ssl` (all endpoints), feature `autossl` additionally for AutoSSL run / per-domain toggle (package without it -> 403). Writes on a suspended account by the customer -> 423. |
| Admin `/admin/ssl/*` (overview, certificates, accounts, history, renew, run) | Admin permission `ssl.manage` (super admin always). Data is scoped: reseller sees only own accounts; foreign account -> 404. Customer -> 403. |
| Settings, services (`/admin/ssl/settings`, `/admin/ssl/services*`) | `super_admin` only (reseller/customer -> 403). |

Admin permission added: `ssl.manage` ("Kelola SSL/TLS pelanggan"). Features added: `ssl`, `autossl`. Usage provider `ssl_certs` (count of certificates per account).

## Objects

**Certificate** (`serializeCert`)
```json
{ "id": 7, "scope": "domain", "account_id": 1, "domain_id": 3, "domain": "krevia-demo.id", "service": null,
  "kind": "autossl", "provider": "letsencrypt", "names": ["krevia-demo.id", "www.krevia-demo.id"],
  "subject_cn": "krevia-demo.id", "issuer_cn": "R11", "issuer_org": "Let's Encrypt",
  "serial": "03A1...", "fingerprint_sha256": "AB12...", "key_type": "ec", "key_bits": 256,
  "not_before": "2026-12-01 10:00:00", "not_after": "2027-03-01 10:00:00", "days_left": 84,
  "status": "valid", "auto_renew": true, "simulated": false, "chain_complete": true,
  "last_renewed_at": null, "last_error": null, "created_at": "...", "updated_at": "...",
  "files": { "fullchain": "/etc/krevia/ssl/krevia-demo.id/fullchain.pem", "privkey": ".../privkey.pem" } }
```
`files` only in admin responses. `provider`: `letsencrypt | letsencrypt_staging | zerossl | custom | self`. `status` `selfsigned` is returned for every self-signed certificate that is not expired.

**History entry**: `{ id, account_id, account?, domain_id, domain, action: "issue|renew|install|selfsigned|delete|check", kind, provider, status: "success|failed|skipped", message, detail, names[], not_after, simulated, source: "user|admin|timer|event", created_at }`. `message` follows the request locale; `detail` is the tail of the acme.sh output (failures).

**Job**: standard job object (`{ job: { id, status, progress, message, log, result, error, ... } }`), poll `GET /api/jobs/:id`.

## Hosting area endpoints

All under `/api/accounts/:accountId/ssl`.

| Method + path | Purpose | Body / query | Response |
| --- | --- | --- | --- |
| `GET /status` | SSL/TLS Status: every domain with certificate state | `?search&status=valid\|expiring\|expired\|selfsigned\|none&page&perPage` | `{ items:[{ domain_id, domain, type, site_domain, covered_by, ssl_enabled, force_https, status, certificate: Certificate\|null, autossl:{ excluded, names[] } }], total,page,perPage,pages, summary:{ total,valid,expiring,expired,selfsigned,none }, autossl:{ feature_enabled, global_enabled, account_enabled, blocked_reason: string\|null, provider, provider_label, provider_trusted, renew_days_before, job: Job\|null } }` |
| `GET /certificates` | Installed certificates (SSL Storage Manager) | `?search&sort=domain\|not_after\|kind&order&page&perPage` | `{ items: Certificate[], total, ... }` |
| `GET /certificates/:certId` | Certificate detail + PEM texts | | `Certificate & { certificate_pem, chain_pem, fullchain_pem }` (never the private key) |
| `PATCH /certificates/:certId` | Toggle automatic renewal (AutoSSL certs only; others 400) | `{ "auto_renew": bool }` | Certificate |
| `DELETE /certificates/:certId` | Remove certificate; site reverts to HTTP only | | `{ "ok": true }` |
| `GET /domains/:domainId/dns-check` | DNS readiness for AutoSSL | | `{ domain, ready, items:[{ name, ok, reason: "ok\|no_record\|wrong_ip\|lookup_failed", addresses[], expected[], message: string\|null, assumed? }] }` |
| `PUT /domains/:domainId/autossl` | Exclude / include one domain in AutoSSL (feature `autossl`) | `{ "enabled": bool }` | `{ domain_id, domain, enabled }` |
| `POST /autossl` | Run AutoSSL now (feature `autossl`), background job | `{ domain_ids?: int[<=50], force?: bool, replace_custom?: bool }` | `202 { job }`; `{ job, already_running: true }` when one is already running. 409 when AutoSSL is disabled globally / for the account / account suspended |
| `POST /install` | Install a custom certificate | `{ domain_id, certificate, private_key?, key_id?, ca_bundle?, also_apply_to?: int[<=25] }` | `201 Certificate & { applied_to: string[], warnings: string[] }` |
| `POST /selfsigned` | Generate + install a self-signed certificate | `{ domain_id, names?: string[<=20], days?: 1..3650 (365), key_bits?: 2048\|3072\|4096, organization?, organization_unit?, city?, state?, country?: 2 letters, email? }` | `201 Certificate` |
| `GET /keys` | Private keys generated in the panel | | `{ items:[{ id, account_id, name, key_type, key_bits, fingerprint, created_at, csr_count }] }` (never the PEM) |
| `POST /keys` | Generate an RSA key (max 25/account) | `{ name: 1..60, bits: 2048\|3072\|4096 }` | `201 { id, account_id, name, key_type, key_bits, fingerprint, csr_count:0, created_at, private_key }` — **the PEM is returned only here** |
| `DELETE /keys/:keyId` | Delete key (and its CSRs, one transaction) | | `{ ok }` |
| `GET /csrs` / `GET /csrs/:csrId` | List (no PEM) / detail with `csr_pem` | | `{ items:[{ id, key_id, common_name, names[], organization, country, created_at }] }` / row + `names[]` + `csr_pem` |
| `POST /csrs` | Create a CSR (max 50/account) | `{ common_name (may be *.domain), names?: string[<=20], key_id?, key_bits?: 2048 (when no key_id), organization?, organization_unit?, city?, state?, country?, email? }` | `201 { id, key_id, common_name, names, csr_pem, ..., private_key? }` (`private_key` only when a new key was generated) |
| `DELETE /csrs/:csrId` | Delete CSR | | `{ ok }` |
| `GET /history` | Issuance history of the account | `?status=success\|failed\|skipped&search=<domain>&page&perPage` | `{ items: History[], total, ... }` |

`POST /install` validation (all 400 with Indonesian message): no certificate in the text; CA certificate pasted; expired; certificate does not cover the domain (`*.` wildcards honoured); private key unreadable (PKCS#1, PKCS#8, encrypted keys rejected); key does not match the certificate. If neither `private_key` nor `key_id` is given, the account's stored keys are searched for a matching one (CSR flow); none -> 400. The chain is built from the pasted text + `ca_bundle`; an incomplete chain is installed with a `warnings[]` entry. `kind` becomes `selfsigned` when the pasted certificate is self-signed, else `custom`. A valid custom certificate is never replaced by AutoSSL unless `replace_custom: true` (the daily timer replaces it only once expired).

Errors: 400 validation, 403 feature/limit (`limit_reached` for key/CSR limits), 404 foreign account/object, 409 AutoSSL blocked, 423 suspended.

## Admin endpoints

Prefix `/api/admin/ssl`.

| Method + path | Who | Purpose | Body / query | Response |
| --- | --- | --- | --- | --- |
| `GET /overview` | `ssl.manage` | Dashboard cards | | `{ counts:{ total, valid, expiring, expired, selfsigned, autossl, custom, simulated, sites_without_certificate, failed_last_7_days }, autossl:{ enabled, provider, provider_label, acme_sh_installed: bool (always true in sim), last_run_at, last_run_summary } }` |
| `GET /certificates` | `ssl.manage` | All certificates in scope | `?search (domain, names, account, owner)&status=valid\|expiring\|expired\|selfsigned&kind=autossl\|custom\|selfsigned&accountId&expires_within=<days>&sort=domain\|not_after\|kind\|account\|created&order&page&perPage` | `{ items:[Certificate(+files) & { account:{ id, username, primary_domain, owner } }], total, ... }` |
| `DELETE /certificates/:certId` | `ssl.manage` | Remove a certificate | | `{ ok }` |
| `POST /certificates/:certId/renew` | `ssl.manage` | Re-issue now (job). Custom certificates -> 409 | | `202 { job }` |
| `POST /autossl/run` | `ssl.manage` | AutoSSL for all accounts (super admin), the reseller's accounts (reseller) or one account; includes service certificates + expiry notices when global | `{ account_id?: int }` | `202 { job }`; job result = `{ issued, renewed, failed, skipped, notified, services }` |
| `GET /accounts` | `ssl.manage` | Accounts with AutoSSL switch | `?search&status=enabled\|disabled&sort=username\|domain\|certificates` | `{ items:[{ id, username, primary_domain, status, owner, sites, certificates, autossl_enabled, autossl_feature }], total, ... }` |
| `PUT /accounts/:accountId/autossl` | `ssl.manage` | Enable/disable AutoSSL for an account | `{ enabled: bool }` | `{ account_id, username, autossl_enabled }` |
| `GET /history` | `ssl.manage` | History in scope (super admin also sees service/panel entries without account) | `?status&action&accountId&search` | `{ items: History[] (with account), total, ... }` |
| `GET /settings` | super admin | Settings | | `{ provider, account_email, key_type, renew_days_before, expiring_days, notify_days[], autossl_enabled, include_www, include_mail, issue_new_domains, max_issue_per_run, zerossl_eab_kid, has_zerossl_eab_hmac, panel_hostname, mail_hostname, providers:[{ key, label, server, trusted }], key_types[], state:{ last_run_at, last_run_summary, registered[] } }` |
| `PUT /settings` | super admin | Partial update (all keys optional) | `provider: letsencrypt\|letsencrypt_staging\|zerossl`, `account_email` (email or ""), `key_type: ec-256\|ec-384\|rsa-2048\|rsa-4096`, `renew_days_before` 7..60 (30), `expiring_days` 1..60 (14), `notify_days` int[0..90] (14,7,3,1), `autossl_enabled` (true), `include_www` (true), `include_mail` (false), `issue_new_domains` (true), `max_issue_per_run` 1..500 (25), `zerossl_eab_kid` (<=200), `zerossl_eab_hmac` (<=400, write-only; both or neither; base64/base64url characters `A-Z a-z 0-9 _ - + / =`, must not start with `-`), changing `provider`/`account_email`/EAB clears `state.registered` (acme.sh registers again), `panel_hostname`, `mail_hostname` (plain host name or "" = server hostname) | same as GET |
| `GET /services` | super admin | Panel + mail service certificates | | `{ items:[{ service:"panel\|mail", label, hostname, configured_hostname, directory, files, certificate: Certificate\|null }], wiring:{ acme_snippet, acme_catchall, dovecot_sni_conf, postfix_sni_map, postfix_sni_configured: bool\|null } }` |
| `POST /services/:service/issue` | super admin | AutoSSL for the service host (job) | `{ hostname? }` (plain host name, no wildcard; default = configured service hostname) | `202 { job }` (result = Certificate) |
| `POST /services/:service/install` | super admin | Install custom certificate | `{ certificate, private_key, ca_bundle?, hostname? }` | `201 Certificate & { warnings[] }` |
| `POST /services/:service/selfsigned` | super admin | Self-signed fallback | `{ hostname?, days? (365) }` | `201 Certificate` |
| `DELETE /services/:service` | super admin | Remove the certificate (404 if none). The DB row is deleted, but the files in `_service/<service>/` are replaced by a **self-signed placeholder** (issuer org "Krevia Panel (placeholder)", 10 years) because the panel vhost and Postfix reference those paths; the service is reloaded | | `{ ok }` |
| `POST /services/apply` | super admin | Reload nginx (`nginx -t` first) and re-render the SNI files (Dovecot/Postfix reloaded only when they changed) | | `{ ok, mail_hosts, changed }` |
| `GET /services/sni-preview` | super admin | Generated Dovecot/Postfix SNI text | | `{ hosts, dovecot_conf, postfix_sni_map }` |

`:service` is `panel` or `mail` (else 400). Service `hostname` values must be plain host names (no `*.`, no paths; else 400). Service certificate files live in `/etc/krevia/ssl/_service/<service>/`; the panel nginx vhost (installer) must reference `_service/panel/fullchain.pem|privkey.pem`, mail uses `_service/mail` as the Dovecot/Postfix default certificate.

## Automation

| Trigger | Behaviour |
| --- | --- |
| Timer `autossl-daily` (hourly tick, runs a cycle when the last one is > 23 h old) | For active accounts: issue missing certificates (primary/addon/subdomain with DNS here), renew AutoSSL certificates with <= `renew_days_before` days (and those lacking newly added www/alias names), replace expired custom certificates, replace self-signed ones; respects `max_issue_per_run`, per-domain/per-account switches, back-off. Then renews service certificates, sends expiry notices, prunes history > 180 days, stores `ssl_state`. |
| Event `domain.created` | If `autossl_enabled` and `issue_new_domains`: queues job `ssl.autossl` 3 minutes later (DNS must propagate; checked again before contacting the CA). |
| Events `domain.deleting/deleted`, `account.deleting` | Remove certificates, files, keys, CSRs, prefs; rebuild mail SNI. |
| Expiry notices | In-app notification + e-mail to the owner when days left crosses a `notify_days` threshold (once per threshold); AutoSSL certificates with auto-renew only once <= 7 days (renewal evidently failing). Super admins are notified for service certificates. |
| Job types | `ssl.autossl` (`{ summary:{issued,renewed,skipped,failed}, results:[{ domain_id, domain, status, message, message_en, cert_id, names }] }`), `ssl.cycle`, `ssl.service`. |

Audit actions: `ssl.selfsigned`, `ssl.install`, `ssl.delete`, `ssl.update`, `ssl.issue`/`ssl.renew` (system), `ssl.autossl_run`, `ssl.autossl_run_all`, `ssl.autossl_domain`, `ssl.autossl_account`, `ssl.key_create`, `ssl.key_delete`, `ssl.csr_create`, `ssl.csr_delete`, `ssl.settings`, `ssl.service_issue|install|selfsigned|delete|apply`. Global search provider `ssl` (certificate names, link `/hosting/:accountId/ssl`).

## Linux requirements

**Packages (Ubuntu 26.04):** `apt install acme.sh nginx openssl curl` (acme.sh 3.1.2 is a distro package; it must be in `PATH` as `acme.sh`), mail stack `postfix` (3.10), `dovecot-core` (2.4). The panel always calls acme.sh with its own `--home /var/lib/krevia/acme.sh` and renews certificates itself (daily timer), so no acme.sh cron job/timer is needed: if the package ships one it only looks at `/root/.acme.sh` and is harmless, but the installer may disable it.

**Services / ports:** nginx reachable from the internet on TCP 80 (HTTP-01 challenge — must not be blocked or redirected for `/.well-known/acme-challenge/`) and 443; mail TLS on 25/465/587, 143/993, 110/995 (opened by the mail modules); outbound HTTPS (443) to the CA (`acme-v02.api.letsencrypt.org`, `acme-staging-v02.api.letsencrypt.org`, `acme.zerossl.com`) and outbound DNS for the readiness check.

**Directories and files written by the panel (root):**

| Path | Mode | Content |
| --- | --- | --- |
| `/etc/krevia/ssl/<domain>/{fullchain.pem,privkey.pem}` | dir 0700, key 0600, chain 0644 (also `cert.pem`, `chain.pem`) | site certificate |
| `/etc/krevia/ssl/_service/{panel,mail}/…` | same | service certificates |
| `/etc/krevia/ssl/_keys/<accountId>/<keyId>.pem` | dir 0700, 0600 | customer-generated private keys (never in the DB) |
| `/var/lib/krevia-acme/.well-known/acme-challenge/` | 0755 (root) | the **only** HTTP-01 webroot, for every name (sites, aliases, www, mail.*, panel host). Core renders `location ^~ /.well-known/acme-challenge/ { root /var/lib/krevia-acme; default_type text/plain; }` in the port-80 server of every site vhost (also when Force-HTTPS or suspended). acme.sh (root) never writes into a customer home. |
| `/var/lib/krevia/acme.sh/` | 0700 | acme.sh home (`--home`) |
| `/var/lib/krevia/acme-stage/<name>/` | 0700, removed afterwards | staging of `--install-cert` output |
| `/var/log/krevia/acme.log` | dir 0750 | acme.sh log (`--log`) |
| `/etc/krevia/ssl/` | 0711 | root of all certificate directories (created on start in linux mode, together with `/var/lib/krevia/acme.sh`, `/var/lib/krevia/acme-stage`, `/var/log/krevia`) |
| `/etc/nginx/snippets/krevia-acme.conf` | 0644 | `location ^~ /.well-known/acme-challenge/ { root /var/lib/krevia-acme; ... }` — include it in the port-80 server block of the **panel hostname** vhost |
| `/etc/nginx/conf.d/00-krevia-acme.conf` | 0644 | port-80 `server` for `~^(mail|smtp|imap|pop|pop3|autoconfig|autodiscover)\..+$` serving the snippet; it also proxies `/mail/config-v1.1.xml` and `/autodiscover/autodiscover.xml` (port 80 only) to the email module's public autoconfig/autodiscover endpoints through the panel upstream `krevia_panel_backend` |
| `/etc/dovecot/conf.d/99-krevia-sni.conf` | 0644 | `ssl_server_cert_file`/`ssl_server_key_file` default (only while a `mail` service certificate exists) + one `local_name <host> { ssl_server_cert_file = …  ssl_server_key_file = … }` block per mail host (Dovecot 2.4 syntax). Hosts: names of the mail service certificate + `mail.|smtp.|imap.|pop.|pop3.<domain>` (or the domain itself) from site certificates of domains that have mail; every host must be a plain normalised host name, anything else from a certificate SAN is dropped. |
| `/etc/postfix/krevia/sni_map` (+ `sni_map.db` from `postmap -F`, chmod 0600 — it embeds the private keys) | 0600 | `<host> <privkey> <fullchain>` lines |
| site vhosts | | rendered by core `webserver.ts` (`listen 443 ssl; ssl_certificate /etc/krevia/ssl/<site>/fullchain.pem; ssl_certificate_key …/privkey.pem`) through the registered SSL provider |

Both SNI files carry a `# certificates: <hash>` comment derived from the fingerprints of the certificates they reference, so a renewal (same hosts, new certificate) re-runs `doveconf -n` + `postmap -F` + reloads — `postmap -F` copies the PEM contents into the `.db`, and Dovecot reads certificate files only on reload.

**One-time installer steps:**
1. `apt install acme.sh` (plus nginx/postfix/dovecot from their modules). Create `/etc/krevia/ssl` (0711), `/var/lib/krevia-acme/.well-known/acme-challenge` (0755), `/var/lib/krevia/acme.sh` (0700), `/var/log/krevia` (the panel also creates them on start in linux mode and writes `/etc/nginx/snippets/krevia-acme.conf` + `/etc/nginx/conf.d/00-krevia-acme.conf`, validated with `nginx -t`).
2. Before nginx first starts with the panel vhost, create a self-signed placeholder in `/etc/krevia/ssl/_service/panel/{fullchain.pem,privkey.pem}` and `/etc/krevia/ssl/_service/mail/{fullchain.pem,privkey.pem}` (e.g. `openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "/CN=<hostname>" -keyout privkey.pem -out fullchain.pem`, key 0600) — or call `POST /admin/ssl/services/<svc>/selfsigned` once the panel runs.
3. Panel vhost: `ssl_certificate /etc/krevia/ssl/_service/panel/fullchain.pem; ssl_certificate_key /etc/krevia/ssl/_service/panel/privkey.pem;` and `include snippets/krevia-acme.conf;` in its port-80 server block.
4. Postfix: `postconf -e "smtpd_tls_chain_files = /etc/krevia/ssl/_service/mail/privkey.pem, /etc/krevia/ssl/_service/mail/fullchain.pem"` and `postconf -e "tls_server_sni_maps = hash:/etc/postfix/krevia/sni_map"`; create an empty map once (`install -d /etc/postfix/krevia && install -m 600 /dev/null /etc/postfix/krevia/sni_map && postmap -F hash:/etc/postfix/krevia/sni_map`) so Postfix starts before the panel renders it.
5. Dovecot 2.4: keep `!include conf.d/*.conf` in `/etc/dovecot/dovecot.conf`; `99-krevia-sni.conf` sorts last, so do not set `ssl_server_cert_file`/`ssl_server_key_file` in a later file (the distro `10-ssl.conf` default stays the fallback while no mail service certificate exists).
6. Set `panel_hostname`/`mail_hostname` in the SSL settings and issue the service certificates (`POST /admin/ssl/services/panel/issue`, `.../mail/issue`).

**Commands run by the panel** (all via the `sys` allow-list; write -> validate -> reload; previous files restored on failure):

| Command | When |
| --- | --- |
| `acme.sh --home /var/lib/krevia/acme.sh --issue --server <letsencrypt\|letsencrypt_test\|zerossl> --accountemail <email> --keylength <ec-256\|ec-384\|2048\|4096> --force --no-color --log /var/log/krevia/acme.log -d <name> -w /var/lib/krevia-acme [-d … -w /var/lib/krevia-acme]` | issuance / renewal (same shared webroot for every name) |
| `acme.sh --home … --install-cert -d <primary> --fullchain-file <stage>/fullchain.pem --key-file <stage>/privkey.pem [--ecc]` | export result |
| `acme.sh --home … --register-account --server zerossl -m <email> [--eab-kid … --eab-hmac-key …]` | ZeroSSL only, once per provider+email (again after the credentials change); logged as `[redacted]` |
| `acme.sh --home … --remove -d <name> [--ecc]` | certificate deleted |
| `nginx -t` then `systemctl reload nginx` | after every vhost change; on failure the old certificate files, DB row and `ssl_enabled` flag are restored |
| `doveconf -n`, `postmap -F hash:/etc/postfix/krevia/sni_map`, `postfix check`, `systemctl reload dovecot`, `systemctl reload postfix` | mail SNI rebuild after every certificate install/renew/delete (serialised; both files rolled back when a check fails) |
| `postconf -h tls_server_sni_maps` | wiring check in `GET /services` |

Certificates are verified (key matches, covers the host, chain built) before the live site is touched. Re-issuing the same state is idempotent (no reload when files are unchanged).

## Sim mode (KP_MODE=sim, also demo)

- No network and no acme.sh: DNS is checked against the panel's own zones (a host without a zone is assumed to point here); issuance creates a **self-signed-chain certificate from a simulated CA** (`/etc/krevia/ssl/_sim-ca`, issuer "Krevia Simulated CA"), `simulated=true`, in about 0.3 s. Everything else (files via `sys`, nginx vhost with `listen 443 ssl`, `system_commands` rows for `nginx -t`, `postmap`, `postfix check`, `doveconf -n`, jobs, history, notifications, expiry flow) behaves as on Linux.
- `ssl_certs.simulated` and `history.simulated` are exposed so the UI can show a "simulated" badge.
- Seed (`ctx.accounts`): demo accounts get a mix of valid AutoSSL certificates, one expiring-soon, one expired, one custom, one self-signed, a few failed/skipped history entries, and panel/mail service certificates (mail host `mail.krevia.id`), so the SSL pages and admin overview look alive.

## Database

Tables: `ssl_certs` (scope domain|service), `ssl_history`, `ssl_keys`, `ssl_csrs`, `ssl_account_prefs`, `ssl_domain_prefs`. Settings keys `ssl` and `ssl_state` (in `settings`). No key material is stored in SQLite.
