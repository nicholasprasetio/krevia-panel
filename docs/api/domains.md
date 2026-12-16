# Module `domains` — Domains, redirects & maintenance

Server module `server/src/modules/domains/`. All paths are prefixed with `/api`. Auth: session cookie `kp_sid` or `Authorization: Bearer kp_...`.
Mutations require the CSRF/JSON conventions of the core (JSON bodies). Messages are bilingual; the locale comes from the user/`Accept-Language`.

## Conventions

- **Errors**: `{ "error": { "code": "validation|not_found|forbidden|conflict|limit|suspended|feature_disabled|domain_blocked|domain_foreign_parent|...", "message": "<localized>", "fields": { "field": "message" } } }`.
- **Access**: `:accountId` routes use `loadAccount`: a customer on a foreign account gets **404**, staff are limited by reseller scope (out of scope = 404). Customer writes on a suspended account = **423**. Customers need package feature `domains`, `subdomains` or `aliases` (any one) for the domain routes, and `redirects` for the redirect routes (otherwise 403 `feature_disabled`). Staff bypass features.
- **Lists**: `?page=1&perPage=25&search=&sort=&order=asc|desc&status=` -> `{ items, total, page, perPage, pages }` (perPage max 200). Search is a case-insensitive substring match. Module-specific filters are validated: an unknown `type`/`kind`, a non-numeric `domain_id`/`account_id` or a `0|1` flag with another value -> 400 `validation`.
- **Read-only API tokens** may call every `GET` route; any other method (including the read-like `POST /domains/:id/check` and `POST /redirects/test`) answers 403 (core rule).
- **Warnings**: mutating domain endpoints return `warnings: string[]` (non-fatal errors from other modules reacting to core events, e.g. DNS/SSL cleanup). Show them as a toast list.
- Every mutation writes an audit entry (`domains.*`).

### Permissions / features

| Item | Key | Notes |
|---|---|---|
| Features (package) | `domains` (addon), `subdomains`, `aliases`, `redirects` | limits: `max_domains`, `max_subdomains`, `max_aliases` (0 = unlimited; a super admin bypasses limits) |
| Admin permission | `domains.manage` | default on for admin (reseller) role; needed for `/admin/domains`, `/admin/domains/stats` |
| Super admin only | role `super_admin` | blocklist CRUD/check, move domain |

### Objects

**Domain**
```json
{ "id": 12, "account_id": 3, "name": "warungkopi.id", "type": "primary|addon|subdomain|alias", "parent_id": null, "parent_name": null,
  "document_root": "public_html", "php_version": null, "effective_php_version": "8.5", "force_https": false, "www_mode": "both|www|non-www",
  "ssl_enabled": true, "status": "active", "state": "active|maintenance|suspended",
  "maintenance": { "enabled": false, "started_at": null }, "redirect_count": 2,
  "url": "https://warungkopi.id", "created_at": "2026-12-06 09:00:00", "updated_at": "..." }
```
`document_root` is relative to the account home. For an `alias` it shows the parent site's root and `php_version` is `null` (aliases follow their site). `state` of an alias follows its site.

**Redirect**
```json
{ "id": 5, "domain_id": 12, "domain_name": "warungkopi.id", "source_path": "/promo", "source_url": "warungkopi.id/promo*",
  "destination": "https://tokokopi.id/promo", "status_code": 301, "wildcard": true, "www_handling": "both|only_www|no_www",
  "enabled": true, "note": "Kampanye lama", "created_at": "...", "updated_at": "..." }
```

## Hosting endpoints (`/api/accounts/:accountId/...`)

### Domains

| Method & path | Body / query | Response | Access |
|---|---|---|---|
| `GET /domains` | `?type=primary\|addon\|subdomain\|alias&search=&status=maintenance&sort=name\|type\|created_at\|redirects&order=` | `{ items: Domain[], total, page, perPage, pages, summary }` | customer (feature) / staff |
| `GET /domains/suggest` | `?type=addon\|subdomain&name=<domain>` | `{ document_root: "toko.id", path: "/home/kreviademo/toko.id" }` | idem |
| `GET /domains/:domainId` | - | Domain + `subdomains: string[]`, `aliases: string[]`, `site_id`, `site_name`, `maintenance` (full settings, `null` for alias), `nginx_conf` (staff only) | idem |
| `POST /domains` | see below | 201 Domain + `warnings` | write |
| `PATCH /domains/:domainId` | `{ document_root?, php_version? (string\|null), force_https?, www_mode? }` (>=1 field) | Domain + `warnings` | write |
| `DELETE /domains/:domainId` | `?delete_files=1` or body `{ "delete_files": true }` (`true\|false\|1\|0\|"true"\|"false"`, other values -> 400) | `{ ok, removed: string[], warnings }` | write |
| `POST /domains/:domainId/check` | - | Probe result (below) | read |
| `GET /domains/:domainId/nginx` | - | `{ domain, site, path, config }` | **staff only** (customer 403) |

`summary` = `{ primary_domain, used: { addon, subdomain, alias }, limits: { addon, subdomain, alias }, redirects, php_versions: string[], account_php_version, server_ip, nameservers: string[] }`. Use `used/limits` for "3 of 10" meters and `php_versions` for the PHP dropdown.

**POST /domains** body: `type` (required: `addon|subdomain|alias`), then:

| type | fields |
|---|---|
| `addon` | `name` (required), `document_root?` (default from `/domains/suggest`), `php_version?`, `www_mode?` |
| `subdomain` | `parent_id` (primary or addon id, required), `label` **or** `name` (full name, must end with `.<parent>`), `document_root?`, `php_version?` |
| `alias` | `parent_id` (site id, not another alias, required), `name` (required). No docroot/PHP (400 if sent). |
| all | `override_blocklist?` (super admin only) |

Rules: names are lowercased/IDN-validated (`zDomain`); blocklist + reserved names checked first (403 `domain_blocked`, details `{ pattern, kind }`); addon/alias under a domain owned by another account -> 409 `domain_foreign_parent`; subdomain labels `www, mail, webmail, autoconfig, autodiscover, ns1, ns2` reserved (non-super-admin); duplicates -> 409; package limit -> 403 `limit`; docroot validation (relative, `[A-Za-z0-9._-/]`, no `..`, no symlink escape, first segment not hidden or in `mail,etc,logs,tmp,ssl,cgi-bin-private`) -> 400. If applying `php_version`/`www_mode` fails, the freshly created domain is rolled back.

**PATCH rules**: aliases cannot be patched (400, edit the parent). `www_mode` is invalid for subdomains. `force_https` on a domain without SSL is saved and a warning says it only takes effect once a certificate exists. A failed nginx test restores the previous DB values and nginx files (error returned).

**DELETE rules**: primary domain -> 400. Deleting a site also removes its subdomains/aliases (listed in `removed`). With `delete_files` the docroots are removed, but if any is still used by another domain -> 409 and nothing is changed. Without `delete_files` files stay on disk.

**Probe result** (`POST /domains/:id/check`):
```json
{ "domain": "warungkopi.id", "checked_at": "2026-12-06 09:10:00", "simulated": true,
  "state": "ok|redirect|maintenance|suspended|error", "served": true,
  "dns": { "ips": ["203.0.113.20"], "expected": ["203.0.113.20"], "points_here": true, "error": null },
  "http":  { "status": 200, "location": null, "server": "nginx", "time_ms": 12, "error": null },
  "https": { "status": 200, "location": null, "server": "nginx", "time_ms": 14, "error": null,
             "cert": { "valid_to": "2027-03-01 00:00:00", "issuer": "Let's Encrypt", "trusted": true, "error": null } },
  "issues": [ { "level": "info|warning|error", "code": "dns_unresolved|dns_elsewhere|suspended|maintenance|https_without_ssl|cert_untrusted|http_error|http_5xx|http_404", "message": "<localized>" } ] }
```
`https` is `null` when the domain has no SSL. UI: show a green "Served" badge when `served && dns.points_here !== false`, list `issues` by level.

### Maintenance mode (per site; aliases follow their site)

| Method & path | Body | Response |
|---|---|---|
| `GET /domains/:domainId/maintenance` | - | Maintenance view (alias -> 400) |
| `PUT /domains/:domainId/maintenance` | `{ enabled: boolean (required), title?: string\|null (<=100), message?: string\|null (<=1000), allow_ips?: string[] (IPv4/IPv6/CIDR, <=50), retry_after_minutes?: 1..10080 }` | Maintenance view |
| `PUT /domains/maintenance` | same body + `domain_ids?: number[]` (<=200) or `all?: true` | `{ enabled, results: [{ id, name, ok, error? }] }` (aliases skipped; 400 if nothing selected; `error` is the localized message of a site that failed, the other sites are still applied) |

Maintenance view: `{ domain_id, domain, enabled, title, message, allow_ips, retry_after_minutes, started_at, started_by, effective_title, effective_message, preview_html, client_ip }`. Omitted fields keep their previous value; `title/message` empty or null reset to the Indonesian defaults. `client_ip` is the caller's IP: offer a "add my IP" button. `preview_html` is a complete HTML document to show in an iframe `srcdoc`. Visitors outside `allow_ips` get HTTP **503** with `Retry-After`; ACME `/.well-known/acme-challenge/` stays reachable. A suspended account always shows the core suspended page instead.

### HTTPS security headers (per site; aliases follow their site)

| Method & path | Body | Response |
|---|---|---|
| `GET /domains/:domainId/security-headers` | - | Security-headers view (alias -> 400) |
| `PUT /domains/:domainId/security-headers` | at least one of `enabled?: boolean`, `x_content_type_options?`, `x_frame_options?`, `referrer_policy?`, `permissions_policy?` | Security-headers view |

Each header field is a string (override, 1..400 chars, charset `A-Za-z0-9 .,_=()/*:+-`), `false` (do not send that header), or `null` (back to the default). `enabled: false` drops the four default headers. HSTS is not part of this switch: it follows **force HTTPS** and is sent only on the HTTPS server (`max-age=31536000`, no `includeSubDomains`).

View: `{ domain_id, domain, enabled, headers: { <key>: { value, effective, default } }, hsts: { enabled, value, follows: "force_https" }, snippet: { path, present } }`. `value` is the stored override (`null` = default, `false` = off). `effective` is what the next rebuild emits (`null` = header omitted).

Defaults: `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: accelerometer=(), camera=(), geolocation=(), gyroscope=(), interest-cohort=(), magnetometer=(), microphone=(), midi=(), payment=(), usb=()`.

`snippet.path` is `/etc/nginx/snippets/krevia-site/<domain>.conf`. The panel never writes that file. When it exists at rebuild time it is included from the HTTPS server. Use it for headers the four fields cannot express (a Content-Security-Policy). The file must be `add_header` directives only: nginx does not inherit `add_header` into a location that sets its own, so the panel includes the file again there, and a `location` or `proxy_pass` in the snippet fails `nginx -t` (the rebuild rolls back).

### Redirects (feature `redirects`)

| Method & path | Body / query | Response |
|---|---|---|
| `GET /redirects` | `?domain_id=&enabled=0\|1&search=&sort=domain\|source\|destination\|status_code\|created_at&order=` | paginated `Redirect[]` |
| `POST /redirects` | `{ domain_id, source_path="/", destination, status_code=301, wildcard=false, www_handling="both", enabled=true, note? }` | 201 Redirect |
| `GET /redirects/:redirectId` | - | Redirect |
| `PATCH /redirects/:redirectId` | any subset of the POST fields | Redirect |
| `DELETE /redirects/:redirectId` | - | `{ ok: true }` |
| `POST /redirects/bulk` | `{ action: "enable"\|"disable"\|"delete", ids: number[] (1..200) }` | `{ ok, affected }` |
| `POST /redirects/test` | `{ url: "http://warungkopi.id/promo/a" }` | `{ matched, status_code, location, redirect_id }` |

Rules:
- `status_code` in `301, 302, 307, 308`. `domain_id` can be a site or alias domain of the account (subdomain redirects match only that host).
- `source_path`: normalised to a leading `/`, no trailing slash, no `//`, charset `A-Za-z0-9._~-/%+@:,=!*()`, no query string. Exact rules match the path (+ any query string, trailing slash optional). `wildcard: true` matches the path and everything below it and appends the remainder to the destination (`/blog` -> `https://x.id/artikel` makes `/blog/a?b=1` go to `https://x.id/artikel/a?b=1`); root wildcard `/` redirects the whole site (except ACME challenges).
- `destination`: absolute `http(s)://` URL (no credentials) or a site-relative path starting with `/`. Wildcard destinations must not contain `?`/`#`. Loops (destination equals source on the same host) -> 400.
- `www_handling`: `both` (host with and without `www.`), `only_www`, `no_www`. Ignored for subdomains.
- Uniqueness per `(domain_id, source_path, www_handling, wildcard)` -> 409. Max 100 rules per domain (setting `domains.max_redirects_per_domain`) -> 403 `limit`.
- Precedence (most specific first): longer path, exact before wildcard, explicit www before `both`, lower id.
- Every change re-renders the affected site(s) nginx config (both sites when a rule moves to another domain, every touched site for bulk actions); if `nginx -t` fails for any of them the DB change is undone (in a transaction), the already re-rendered sites are rendered again with the old rules and the error is returned.

## Admin endpoints (`/api/admin/domains...`)

| Method & path | Access | Body / query | Response |
|---|---|---|---|
| `GET /admin/domains` | permission `domains.manage`, scoped by `accountScope` (reseller: own accounts only; super admin: all) | `?type=&account_id=&ssl=0\|1&force_https=0\|1&status=active\|maintenance\|suspended&search=&sort=name\|type\|account\|owner\|created_at\|redirects&order=` (search: domain, account username, owner username/name/email) | paginated `Domain` + `account: { id, username, status }`, `owner: { id, username, name }`, `reseller_id` |
| `GET /admin/domains/stats` | idem | - | `{ total, by_type: { primary, addon, subdomain, alias }, ssl_enabled, force_https, maintenance, suspended, redirects }` |
| `GET /admin/domains/blocklist` | super admin | `?search=&kind=domain\|exact\|keyword` | paginated `{ id, pattern, kind, reason, builtin, created_by, created_at }` + `reserved: { exact: string[], domain: string[], suffix: string[] }` |
| `POST /admin/domains/blocklist` | super admin | `{ pattern, kind="domain", reason="" }` | 201 entry (409 if exists, 400 if invalid) |
| `DELETE /admin/domains/blocklist/:id` | super admin | - | `{ ok: true }` |
| `POST /admin/domains/blocklist/check` | super admin | `{ name }` | `{ name, blocked, match: { source: "blocklist\|reserved", pattern, kind, reason } \| null }` |
| `POST /admin/domains/:domainId/move` | super admin | `{ account_id, parent_id? (required for subdomain/alias, a site of the target account), document_root?, move_files=false }` | `{ ok, domain: { id, name, type, account_id, document_root }, moved_with: string[], notes: string[], warnings }` |

Blocklist semantics: `domain` blocks the name and every subdomain of it (`bca.co.id` blocks `login.bca.co.id`), `exact` only that name, `keyword` any name containing the keyword. Patterns are lowercased, scheme/path/`www.`/`*.` stripped. Built-in entries (`builtin: true`: Indonesian banks, e-wallets, marketplaces, `go.id`, `mil.id`, global brands) are inserted once at first start and may be deleted. **Reserved** names (cannot be removed): the server hostname (and subdomains), `ns1`/`ns2` of server settings, special-use suffixes (`localhost, local, localdomain, internal, lan, home.arpa, invalid, onion, in-addr.arpa, ip6.arpa`). Customers hitting the list get 403 `domain_blocked`; super admins may pass `override_blocklist: true` on create.

**Move**: primary domains cannot be moved (400); target must be `active` (423 otherwise) and not the source account; target package limits are checked including the moved children (subdomains/aliases move along); with `move_files` the docroot is renamed into the target home (409 if the destination is not empty or the folder is shared with another domain), otherwise the target gets a fresh empty docroot. Preferences (PHP version, force HTTPS, www mode, maintenance settings) and redirects are carried over; the DNS zone is recreated with defaults and SSL/mail/other services are cleaned up by their own modules (`notes` lists this). Subdomains whose folder lies inside the moved docroot keep their relative folder under the new docroot (with `move_files`); other children get a fresh default folder (`<subdomain name>`) and their old files stay in the source home. On failure (best effort) the domains created on the target are removed, moved files are moved back, the domain + children are recreated on the source with their preferences, maintenance settings and redirects, and an audit entry `domains.move_failed` is written before the error is returned.

Other modules can import `assertDomainAllowed(name, { override? })` and `checkDomainBlocked(name)` from `server/src/modules/domains/index.ts` (primary-domain creation in `accounts`).

## Data model (`schema.sql`)

`domain_redirects(id, account_id, domain_id, source_path, destination, status_code, wildcard, www_handling, enabled, note, created_at, updated_at)` with unique index `(domain_id, source_path, www_handling, wildcard)`; `domain_blocklist(id, pattern UNIQUE NOCASE, kind, reason, builtin, created_by, created_at)`. Maintenance lives in the core `domains.settings` JSON under key `maintenance`. Setting `domains` = `{ builtin_blocklist_loaded, max_redirects_per_domain }`. Hooks: `domain.deleting` / `account.deleting` clean redirects. Usage provider `redirects` counts rules per account. Global search provider `domains`.

## Linux requirements

| Item | Value |
|---|---|
| Packages (apt) | `nginx` (1.28), `php8.5-fpm` (+ extensions from the PHP module), `acl`, `dnsutils` (optional, diagnostics). No extra packages beyond core. |
| Services | `nginx.service` enabled; `php8.5-fpm.service` enabled. Panel runs as root (`KP_MODE=linux`). |
| Files written (via core webserver) | `/etc/nginx/sites-enabled/kp-<site-domain>.conf` (one per site; aliases are extra `server_name`s of the same file), `/etc/php/<ver>/fpm/pool.d/kp-<user>.conf`, `/var/log/krevia/domains/<domain>.{access,error}.log`, docroots `/home/<user>/<docroot>` (default `public_html`, `<domain>`, subdomain: `<domain>`), DNS zone via the `dns` module. Nothing in `/etc/nginx/conf.d` is touched by this module. |
| Included `sites-enabled/*.conf` | `/etc/nginx/nginx.conf` must contain `include /etc/nginx/sites-enabled/*.conf;` inside `http {}`. Per-site `geo` blocks (maintenance) are emitted at `http {}` level because the site files are included there. |
| Commands run | `nginx -t` (validate) then `systemctl reload nginx` (via `sys.service`) after every domain/redirect/maintenance change; `mkdir`/`chown -R <user>` for new docroots; `mv -T -- <from> <to>` fallback (cross-filesystem) + `chown -R <target user>` when moving files between accounts; PHP-FPM pool rewrite and reload (core) when `php_version` changes. On validation failure the previous conf is restored, nginx is reloaded again, and the DB change is rolled back. |
| Generated nginx (maintenance) | `geo $kp_mt_<id> { default 1; <allowed-cidr> 0; }` at http level; in `server {}`: `set $kp_mx_<id> $kp_mt_<id>;` `if ($uri ~ "^/\.well-known/acme-challenge/") { set $kp_mx_<id> 0; }` `if ($kp_mx_<id>) { return 503; }` `error_page 503 @kp_maint_<id>;` and `location @kp_maint_<id> { add_header Retry-After <seconds> always; add_header Cache-Control "no-store" always; return 503 "<html>"; }`. HTML is escaped (`& < > " ' $ \ %`, CR/LF/CRLF to `<br>`, other control characters to a space; the page is always a single line), so user text cannot break out of the nginx string. The named location sets its own `add_header`, which drops server-level headers, so the panel repeats the HTTPS security headers (and any server-level `add_header`, such as `X-Robots-Tag`) inside it. |
| Generated nginx (HTTPS security headers) | Only the TLS server block. Above it, one `map` per header (`volatile`): `""` -> the panel default, `default` -> `$upstream_http_<header>` so a FastCGI or proxied application that already set the header keeps its value. In `server`: `fastcgi_hide_header` and `proxy_hide_header` for that header (so the upstream copy is not sent twice) and `add_header <Name> "$kp_sec_<id>_<domainId>" always;`. Headers: `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, and `Strict-Transport-Security` when force HTTPS is on. Plain HTTP is unchanged (a force-HTTPS site still only redirects). Per-site overrides are `domains.settings.security_headers`. If `/etc/nginx/snippets/krevia-site/<domain>.conf` exists it is included. Existing vhosts pick this up on the next rebuild (SSL install/renew, PHP heal, domain edit) or for every account: `cd /opt/krevia-panel && KP_ENV_FILE=/etc/krevia/krevia.env node server/src/cli/rerender-vhosts.ts` (`deploy/update.sh` runs that). Hand-written lines inside `kp-*.conf` are replaced; move a custom CSP into the snippet file before rebuilding, then remove a manual `conf.d` map that set the same headers. `server_tokens off` stays in the global nginx config. |
| Generated nginx (redirects) | `set $kp_u "$host$request_uri";` then one line per rule, most specific first: `if ($kp_u ~ "^(?:www\.)?example\.com/promo/?(?:\?.*)?$") { return 301 "https://dest"; }` (wildcard: `^host/path([/?].*)?$` -> `"dest$1"`; relative destinations become `$scheme://$host/path`). Only `return` inside `if` at server level. Whole-site wildcard excludes `/.well-known/acme-challenge/`. |
| One-time installer steps | 1) install nginx + php-fpm; 2) ensure `include /etc/nginx/sites-enabled/*.conf;`, remove `sites-enabled/default`; 3) `mkdir -p /var/log/krevia/domains`; 4) a default catch-all `server { listen 80 default_server; listen 443 ssl default_server; ssl_reject_handshake on; return 444; }` so unknown hosts are not served from another customer's site; 5) `nginx -t && systemctl enable --now nginx`. Optional: logrotate for `/var/log/krevia/domains/*.log`. |
| Served check (`/check`) | Resolves A/AAAA with the system resolver (4 s timeout) and requests `http://127.0.0.1:80/` and `https://127.0.0.1:443/` with `Host: <domain>` / SNI (5 s timeout, certificate chain evaluated, `rejectUnauthorized=false`). The panel host must be able to reach its own ports 80/443 on loopback and resolve DNS. |
| Firewall | inbound TCP 80 and 443 (also UDP 443 if HTTP/3 is enabled by the SSL/webserver module); DNS 53 tcp/udp belongs to the `dns` module. |
| Domain move | Needs `mv` (GNU coreutils, for `-T`) and `chown`; same filesystem gives an atomic rename(2), otherwise `mv` copies and removes. |

## Sim mode (`KP_MODE=sim`)

- `sys.*` writes into `data/sandbox`: nginx confs under `data/sandbox/etc/nginx/sites-enabled/kp-<domain>.conf` (same name as on Linux) (readable via `GET .../nginx` for staff), docroot directories and pool files; `nginx -t` / `systemctl reload nginx` are recorded as rows in `system_commands` (`command`, `args`) and always succeed.
- `POST .../check` returns `simulated: true`: DNS "points here", HTTP status computed from the same rules as nginx (503 for maintenance/suspended, redirect status + `Location` for matching redirects, 301 to `https://` when force-HTTPS and SSL, www canonicalisation), otherwise 200.
- `POST /redirects/test` uses the same JS matcher as the real rule set, so it is accurate in both modes.
- Demo seed: for `kreviademo` (customer `demo`): addon `tokoandi.id` (non-www), alias `tokoandi.example` (wildcard redirect to the main domain), subdomains `katalog.` (PHP 8.3), `shop.` (maintenance mode on with IP allowlist and a disabled redirect) and `blog.krevia-demo.id`, plus seasonal/old-URL redirects; other demo accounts get addons (`kopikita.example`, `batikpesona.example` with www mode, `warungsatepak-har.id`), subdomains and aliases. Seeding is idempotent.

## Domain policy outside this module

`assertDomainAssignable(accountId|null, name, { override })` (exported from `security.ts` / `index.ts`) bundles `assertDomainAllowed` + `assertNotUnderForeignDomain` and is also called by account creation (`accounts`), backup restore/import and apps staging. Proposed core change: call it from `core/provision.ts` `createAccount`/`createDomain` (see security-core-requests.md).
