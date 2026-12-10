# Module `dns` — DNS zones, templates, health, lookup, Dynamic DNS, secondary DNS & DNSSEC

Server module `server/src/modules/dns/` (zones/records themselves live in core `core/dns.ts`, BIND9 backend). All paths are prefixed with `/api`.
Auth: session cookie `kp_sid` (or bearer token); mutations need the `x-kp-client` / JSON conventions of the core. Messages are bilingual (`error.message` follows the user locale, then `Accept-Language`).

## Conventions

- **Errors**: `{ "error": { "code": "validation|bad_request|unauthorized|forbidden|not_found|conflict|limit_reached|account_suspended|feature_disabled|too_many_requests", "message": "<localized>", "fields"?: { "field": "message" } } }`. Status: 400/401/403/404/409/423 (suspended)/429.
- **Access**
  - `/accounts/:accountId/dns/...`: `loadAccount` — customer on a foreign account = **404**; reseller only for accounts they manage (else 404); suspended account: reads OK, every write **423**; package feature disabled = **403 feature_disabled**. A zone that is not owned by `:accountId` is **404**.
  - `/admin/dns/...`: needs permission `dns.manage` (default on for `admin`/reseller role; super admin always). Resellers see/manage only zones of their accounts (out of scope = 404). Customers = **403**. Routes marked *SA* need role `super_admin` (resellers get 403).
- **Lists**: `?page=1&perPage=25&search=&sort=&order=asc|desc` -> `{ items, total, page, perPage, pages }`.
- **Managed records** (`managed_by` not null: `system` = template/NS/MX/…, `ddns`, `email`, `ssl`, other modules) are **read-only for customers** (`editable:false`, 403/409 on write). Staff (admin/reseller/super) may edit them. Records a customer made have `managed_by: null`.
- Every zone mutation: write DB -> render zone file -> `named-checkzone` -> `rndc reload`; on any failure the DB is restored (no half-applied state) and a 400 explains. Serial is bumped automatically (`YYYYMMDDnn`).
- **Audit actions**: `dns.record.create|update|delete|bulk_delete`, `dns.zone.create|update|delete|import|reset|preset|export`, `dns.dnssec.enable|disable|remove`, `dns.ddns.create|update|rotate|delete` (+ system-written `dns.ddns.update`), `dns.template.update|reset`, `dns.settings.update`, `dns.secondary.update`, `dns.glue.create`, `dns.rebuild`.

### Features / permissions / limits

| Item | Key | Notes |
|---|---|---|
| Package feature | `dns` | zone editor, health, lookup, export (hosting routes) |
| Package feature | `dns_ddns` | Dynamic DNS (also checked on the public token URL) |
| Usage (accounts module) | `dns_zones`, `dns_records`, `dns_ddns` | counts per account |
| Admin permission | `dns.manage` | all `/admin/dns` routes |
| Setting `max_records_per_zone` | default 1000 (0 = unlimited) | exceeded -> 403 `limit_reached` |
| Setting `ddns_max_per_account` | default 10 (0 = unlimited) | exceeded -> 403 `limit_reached` |
| Global search | provider `dns` | zone names (`/hosting/:id/dns?zone=ID`, `/admin/dns?zone=ID`) |

## Objects

**Zone** (`zoneSummary`)
```json
{ "id": 4, "name": "warungkopi.id", "account_id": 1, "account": { "id": 1, "username": "kreviademo" },
  "serial": 2026120601, "ttl": 14400,
  "soa": { "mname": "ns1.krevia.id", "email": "hostmaster@warungkopi.id", "serial": 2026120601, "refresh": 3600, "retry": 600, "expire": 1209600, "minimum": 300 },
  "records": { "total": 14, "managed": 11, "custom": 3 },
  "dnssec": { "enabled": false, "state": "off|pending|active|unsigning" },
  "ddns_count": 0,
  "health": { "status": "ok|warn|fail", "checked_at": "2026-12-06 09:00:00", "simulated": false } ,
  "nameservers": ["ns1.krevia.id", "ns2.krevia.id"], "created_at": "...", "updated_at": "..." }
```
`health` is `null` until the first check. `records.managed` = records of system/other modules, `custom` = customer records.

**Record**
```json
{ "id": 31, "zone_id": 4, "name": "app", "fqdn": "app.warungkopi.id", "type": "A", "content": "203.0.113.77", "ttl": 300, "priority": null,
  "data": { "...": "structured parts of content, see below" },
  "managed_by": null, "managed_label": null, "editable": true, "created_at": "...", "updated_at": "..." }
```
- `name` is relative (`@` = apex, `*` wildcard allowed). Types editable through the API: `A AAAA CNAME MX TXT SRV CAA NS` (core also stores `PTR`, `ALIAS`).
- `data` per type: `MX {priority,target}`, `SRV {priority,weight,port,target}`, `CAA {flags,tag,value}`, `CNAME/NS {target}`, others `{content}`.
- Hostnames in `content` are stored as FQDN with trailing dot.

**Record write body** (POST/PUT; PUT accepts any subset): `name`, `type`, `ttl` (60–604800, default zone/server TTL) and **either** `content` **or** structured fields:

| Type | Fields | Rules |
|---|---|---|
| A / AAAA | `content` | valid IPv4 / IPv6 |
| CNAME | `content` or `target` | not at same name as any other record; not to itself |
| MX | `priority` (0–65535), `target` | |
| TXT | `content` (<=4096; long values are split into 255-byte strings automatically) | |
| SRV | `priority`, `weight`, `port`, `target`; name must look like `_svc._tcp` | |
| CAA | `flags` (0–255), `tag` (`issue\|issuewild\|iodef`), `value` | |
| NS | `target` | customers: only at a subdomain (delegation); apex NS = staff only |

Further rules: exact duplicates -> 409; CNAME vs other record at same name -> 400; the last apex NS can never be deleted (400); name+zone <= 253 chars.

## Hosting routes — `/accounts/:accountId/dns`

| Method & path | Perm | Description |
|---|---|---|
| `GET /meta` | feature `dns` | `{ types: [{type,label,fields,example,name_hint?,note?}], ttl_options:[60,300,600,1800,3600,14400,43200,86400], default_ttl, nameservers:{ns1,ns2,ns1_ip,ns2_ip}, server_ip, max_records_per_zone, lookup_types, resolvers:[{key,label}], presets:[...] }` — drives the record forms |
| `GET /zones` | `dns` | own zones (`search`, paging; sort by name `order=asc\|desc`) -> list of **Zone** |
| `GET /zones/:zoneId` | `dns` | **Zone** |
| `GET /zones/:zoneId/records` | `dns` | `?type=A,MX` (letters/commas; unknown types ignored; other characters = 400) `&managed=user\|managed\|all&search=&sort=name\|type\|content\|ttl\|updated\|created&order=&page&perPage` -> `{items:[Record], total,..., types:{A:3,MX:1}}`. Search matches name, FQDN and content. Default order: NS, A, AAAA, CNAME, MX, TXT, other |
| `POST /zones/:zoneId/records` | `dns` write | create -> **201 Record** |
| `GET /zones/:zoneId/records/:recordId` | `dns` | one record (404 if not in this zone) |
| `PUT /zones/:zoneId/records/:recordId` | `dns` write | partial update -> Record. Empty body = 400. Managed record = 403 for customer |
| `DELETE /zones/:zoneId/records/:recordId` | `dns` write | `{ok:true}` |
| `POST /zones/:zoneId/records/bulk-delete` | `dns` write | `{ids:[1..200]}` -> `{ok,deleted}`; unknown id = 404, nothing deleted; managed/last apex NS = error, nothing deleted |
| `POST /zones/:zoneId/reset` | `dns` write | `{dry_run?:bool, confirm?:bool, keep_custom?:bool}`. `dry_run` -> `{dry_run:true,will_remove,will_add,kept}`. Without `confirm:true` -> 400 that states the counts. Real run -> `{ok, removed, added}` (counts): removes system records (+ customer records unless `keep_custom`) and installs the current template (admin template, see below) |
| `GET /zones/:zoneId/export` | `dns` | BIND zone file as `text/plain` attachment `<zone>.zone`; `?format=json` -> `{filename, content}` |
| `GET /zones/:zoneId/presets` | `dns` | `{items:[{key,label,description,params:[{key,label,placeholder?,required,options?}]}]}` — quick-add buttons |
| `POST /zones/:zoneId/presets/:key` | `dns` write | `{params:{...}}` -> `{ok, added:[recordId...], notes:[localized strings, e.g. replaced MX / SPF extended]}`. Keys: `google-workspace`, `microsoft-365`, `zoho-mail` (replace apex MX + extend SPF), `spf-include {include}`, `dmarc {policy:none\|quarantine\|reject, rua?}`, `letsencrypt-caa`, `site-verification {value, name?}`. Unknown key = 404 (malformed key = 400). System-managed MX/_dmarc blocks the preset (409/403 with an explanation) |
| `GET /zones/:zoneId/health` | `dns` | DNS health. Cached 15 min (`cached:true`); `?refresh=1` re-checks (max 6/min/zone, else 429). Persisted so `Zone.health` can show it |
| `GET /zones/:zoneId/dnssec` | `dns` | `{zone, enabled, state:"off\|pending\|active\|unsigning", keys:[DNSKEY], ds:[DS], bind_status: null (customers) \| string (staff), instructions}` — customers see the DS records to paste into their registrar |
| `GET /lookup?name=&type=A&resolver=google` | `dns` | see *Lookup* |
| `GET /ddns` | `dns_ddns` | `{items:[Ddns], limit:{used,max}, zones:[{id,name}], url_template}` |
| `POST /ddns` | `dns_ddns` write | `{zone_id, name ("@" ok), type:"A"\|"AAAA", ttl?(30–86400), description?}` -> **201 Ddns + `token` + `update_url`** (token is shown only this once; only a sha256 is stored) |
| `PATCH /ddns/:ddnsId` | `dns_ddns` write | `{enabled?, ttl?, description?}` (ttl change also updates the live record) |
| `POST /ddns/:ddnsId/rotate` | `dns_ddns` write | new token (old one stops working immediately) -> Ddns + `token` |
| `DELETE /ddns/:ddnsId` | `dns_ddns` write | deletes the entry **and** its managed record |

### Health report (`GET .../health`)

```json
{ "zone": "warungkopi.id", "status": "ok|warn|fail", "simulated": false, "checked_at": "2026-12-06 09:00:00", "cached": false,
  "checks": [ { "key": "delegation", "status": "ok|warn|fail|skip", "title": "Delegasi nameserver", "message": "<localized>", "details": { } } ] }
```
Check keys (in this order): `delegation` (public NS == our ns1/ns2), `nameserver_ips` (ns1/ns2 resolve), `soa` (public serial == panel serial), `a_record` (apex A/AAAA points to the account/server IP), `www`, `mx` (present and every MX host resolves), `spf` (exactly one), `dmarc`, `lint` (MX/NS pointing to a CNAME), `dnssec` (only for signed zones: DS at parent matches our keys). Overall status = worst check (`skip` ignored). Uses `node:dns` `Resolver` (1.1.1.1). If a resolver does not answer, that check is `warn` with `details.error` (never 500). Sim mode answers from the panel DB (`simulated:true`, foreign hosts get a documentation IP 192.0.2.x).

### Lookup (`GET .../lookup`, `GET /admin/dns/lookup`)

Query: `name` (required; scheme/path stripped, IDN -> punycode, `_dmarc` style labels OK), `type` (one of `A AAAA MX TXT NS CNAME SOA CAA SRV PTR`, comma list, or `ALL`), `resolver` (`google`|`cloudflare`|`quad9`; `local` = 127.0.0.1 BIND, **staff only**). Max 60 lookups/min/user (429).
```json
{ "name": "warungkopi.id", "resolver": "google",
  "results": [ { "name": "warungkopi.id", "type": "A", "resolver": "google", "status": "ok|nodata|nxdomain|error",
    "answers": [ { "value": "203.0.113.20", "ttl": 300 } ], "simulated": false, "source": "network|local|unavailable", "took_ms": 41, "message": null } ] }
```
MX answers add `priority, exchange`; SOA adds `nsname, hostmaster, serial, refresh, retry, expire, minttl`; CAA adds `flags, tag, caa_value`; SRV adds `priority, weight, port, target`. `type=ALL` = A AAAA MX TXT NS CNAME SOA CAA.

### Ddns object
```json
{ "id": 1, "zone_id": 4, "zone": "warungkopi.id", "name": "kantor", "hostname": "kantor.warungkopi.id", "type": "A", "ttl": 60, "description": "Router kantor",
  "enabled": true, "token_hint": "…a9f2", "last_ip": "198.51.100.12", "last_update_at": "...", "last_client_ip": "198.51.100.12", "update_count": 12, "created_at": "..." }
```

## Public Dynamic DNS endpoint (no session, no CSRF header)

`GET /api/dns/ddns/:token?ip=<addr>[&format=text]` — `ip` falls back to `myip`, `ipv4`/`ipv6` (matching the entry type) and finally the caller's IP (behind the trusted proxy). Token format `kpddns_...`.

| Result | Meaning |
|---|---|
| 200 `{ok:true,changed:bool,ip,hostname,type,ttl}` | `format=text` -> `good <ip>` (changed) / `nochg <ip>` |
| 400 | wrong family (IPv6 for an A entry…), loopback/multicast/link-local/invalid IP |
| 403 | entry disabled / feature `dns_ddns` off |
| 404 | unknown or rotated token (20 bad tokens/min/IP then 429) |
| 423 | account suspended |
| 429 | more than 30 updates/min per entry |

The record is written with `managed_by='ddns'` (customers cannot edit it) and the zone is re-applied only when the value or TTL changed.

## Admin routes — `/admin/dns` (`dns.manage`)

| Method & path | Perm | Description |
|---|---|---|
| `GET /meta` | dns.manage | same as hosting meta (`resolvers` includes `local`) |
| `GET /overview` | dns.manage | `{zones, records, signed_zones, ddns_entries, unhealthy, rebuild_pending}` (scoped to the reseller's accounts) |
| `GET /zones` | dns.manage | `?search=` (zone, account username, owner name) `&account_id= &dnssec=1 &server=1 &status=unhealthy &sort=name\|records\|updated\|created\|account` -> items `{id,name,account_id,account:{id,username}\|null,owner:{username,name}\|null,serial,ttl,record_count,dnssec:{enabled,state},health:{status,checked_at}\|null,updated_at,created_at}`. `server=1` = zones without account (super admin only) |
| `POST /zones` | dns.manage | `{name, account_id?, ip?, template?:true, import_content?}` -> **201 Zone**. Resellers must pass an `account_id` they manage; super admin may omit it (server zone, e.g. the nameserver domain). Name already exists = 409; name below a zone of another account = 409; name is a hosting domain (`domains` row) of another account (or of any account when creating a server zone) = 409. `template:false` creates only apex NS. `import_content` = BIND zone file merged in (rolled back = zone deleted on error) |
| `GET /zones/:zoneId` (Zone), `GET/POST /zones/:zoneId/records`, `GET/PUT/DELETE /zones/:zoneId/records/:recordId`, `POST /zones/:zoneId/records/bulk-delete`, `GET /export`, `GET /presets`, `POST /presets/:key`, `GET /health`, `GET /dnssec`, `POST /reset` | dns.manage | same shapes as hosting routes (`/admin/dns/zones/:zoneId/...`) but `editable` is true for managed records and `apex NS` may be changed. |
| `PUT /zones/:zoneId` | dns.manage | SOA: `{email?:"hostmaster@dom", ttl?, refresh?(300–2419200), retry?(60–604800), expire?(3600–4838400), minimum?(60–259200)}` at least one field; bumps serial -> Zone |
| `DELETE /zones/:zoneId` | dns.manage | `?force=1`. A zone of a hosting domain (`domains` row) -> 409 unless `force`. Removes the zone file, the `named.conf.krevia` entry, BIND leftovers (`db.<zone>.jnl/.signed/.signed.jnl/.jbk`) and the zone's DNSSEC keys in `/var/cache/bind` -> `{ok}` |
| `POST /zones/:zoneId/import` | dns.manage | `{content (<=900k), mode:"merge\|replace" (default merge), dry_run?:bool, import_ns?:bool}` -> `{dry_run,mode,parsed,added,duplicates,removed,kept_managed,skipped:[{line,text,reason}],soa,preview:[...]}`. Idempotent; apex NS/SOA from the file ignored unless `import_ns`; managed records survive `replace` |
| `PUT /zones/:zoneId/dnssec` | dns.manage | `{enabled:bool, remove_now?:bool}` -> `{changed, warnings:[], ...DnssecStatus}`. Enable: `dnssec-policy "default"` (ECDSAP256) + `inline-signing yes`. Disable: first `unsigning` (policy `insecure`, remove DS at registrar, wait >= 24 h), then call again with `enabled:false, remove_now:true` (or pass `remove_now:true` at once). Idempotent |
| `GET /lookup` | dns.manage | see Lookup |
| `GET /template` | **SA** | `{is_default, records:[{name,type,content,ttl,priority,locked}], placeholders:[{key,description}], types, preview:[...for contoh.com]}` |
| `PUT /template` | **SA** | `{records:[{name,type,content,ttl?,priority?,locked?:true}] (1–100)}`; placeholders `{domain} {ip} {ipv6} {ns1} {ns2} {hostname} {mail}` (`{mail}` = `mail.<domain>`; lines with an empty `{ipv6}` are skipped; an A-line whose `{ip}` is IPv6 becomes AAAA; `ip4:{ip}` in SPF becomes `ip6:` for IPv6). `locked:true` (default) -> `managed_by='system'` (read-only for customers), `false` -> customer editable. Validation errors name the line (`Baris 2 (A x): ...`); needs >=1 apex NS. Affects only **new** zones and *reset to template* |
| `POST /template/reset` | **SA** | back to built-in default (same as core `builtinDefaultRecords`) |
| `POST /template/preview` | **SA** | `{records?, domain?:"contoh.com", ip?}` -> `{domain, records:[expanded]}` without saving |
| `GET /settings` | **SA** | `{default_ttl, ns1, ns2, ns1_ip, ns2_ip, server_ip, hostname, max_records_per_zone, ddns_max_per_account, ddns_ttl, rebuild_pending, glue:[GlueHint], defaults:{...}}` |
| `PUT /settings` | **SA** | any of `default_ttl(60–604800), ns1, ns2 (must differ), ns1_ip, ns2_ip ("" clears), max_records_per_zone(0–100000), ddns_max_per_account(0–1000), ddns_ttl(30–86400)` -> settings + `warnings`. Changing ns1/ns2 sets `rebuild_pending:true` and remembers the replaced hostnames: existing zones keep the old apex NS until `POST /rebuild`. `default_ttl` only applies to new zones/records. Changing NS IPs rewrites `named.conf.krevia` (rolled back on `named-checkconf` failure) |
| `POST /nameservers/glue` | **SA** | for nameservers that live inside a zone hosted here, creates the missing A/AAAA record (`managed_by='system'`) -> `{ok, created:[hostnames], glue:[GlueHint]}`; idempotent |
| `GET /secondary` | **SA** | `{allow_transfer, also_notify, include_nameserver_ips, effective:{allow_transfer,also_notify}, nameserver_ips, server_ip, zones}` |
| `PUT /secondary` | **SA** | `{allow_transfer?:[IP\|CIDR], also_notify?:[IP], include_nameserver_ips?:bool}` (max 30 each; invalid entry = 400). `include_nameserver_ips` adds ns1_ip/ns2_ip when they differ from this server. Rewrites `named.conf.krevia` for **all** zones -> `{...secondary, warnings}`; rolled back on failure |
| `GET /secondary/config` | **SA** | `{zones, primary_ip, content}` — a ready-made `named.conf` snippet (`type secondary; primaries {...}`) to paste on the secondary server; `?format=text` -> plain text |
| `POST /rebuild` | **SA** | **202** `{job:{id,type:"dns.rebuild"}}`: for every zone, apex NS records that still name a replaced nameserver are swapped for the current ns1/ns2 (`managed_by='system'`, serial bumped; zones that use other nameservers are untouched), then every zone file + the zone list are re-rendered and validated (a zone that fails is restored in the DB and reported). Clears `rebuild_pending` when nothing failed. Job result `{zones, failed:[names], ns_updated}` |

**GlueHint**: `{nameserver, role:"ns1\|ns2", ip, hosted_zone:string\|null, has_record, needs_registrar_glue, hint:"<localized>"}` — when `needs_registrar_glue` the admin must register the host as "child nameserver" at the registrar of the parent domain.

**DnssecStatus** keys: `DNSKEY {flags,protocol,algorithm,key_tag,public_key}`, `DS {key_tag,algorithm,digest_type(2=SHA-256,4=SHA-384),digest,record:"<name>. IN DS ..."}`. `state:"pending"` = BIND still generating keys (poll again in a few seconds).

## Jobs, timers & hooks

- Job `dns.rebuild` (see above). Timer `zones-conf-drift` (every 6 h): rewrites `named.conf.krevia` if it drifted from the DB and removes BIND leftovers of deleted zones.
- Hooks `domain.deleted`, `account.deleted`: core deletes the zones; the module then removes the journals / inline-signing copies (`/etc/bind/krevia/db.<zone>.*`) and DNSSEC keys (`/var/cache/bind/K<zone>.+NNN+NNNNN.{key,private,state}`) of zones that no longer exist. Only names with a leftover `db.<zone>*` file are touched, so keys of zones configured outside the panel are never removed.
- The module registers with core: `registerDefaultRecordsProvider` (admin template -> used by `createZone` of domains/accounts modules), `registerZoneConfProvider` (per-zone `allow-transfer`, `also-notify`, DNSSEC lines), search provider, usage providers. Other modules keep using `core/dns.ts` (`upsertManagedRecord` etc.); their records show as managed here.

## Linux requirements (Ubuntu 26.04 LTS, BIND 9.20)

**Packages**: `apt install bind9 bind9-utils bind9-dnsutils` (named, `named-checkzone`, `named-checkconf`, `rndc`, `dig`). Service `named` (alias `bind9`) enabled + started. Panel runs as root.

**One-time installer steps**
1. `install -d -o bind -g bind -m 0755 /etc/bind/krevia` (panel also does `mkdir` on start). Zone files `db.<zone>` are written `0644 owner bind`.
2. In `/etc/bind/named.conf.local` add exactly once: `include "/etc/bind/named.conf.krevia";` (the panel creates/rewrites `/etc/bind/named.conf.krevia`, `0644`, header `// Generated by Krevia Panel — do not edit.`).
3. `/etc/bind/named.conf.options`: `recursion no; allow-recursion { none; }; allow-query { any; }; allow-transfer { none; }; listen-on { any; }; listen-on-v6 { any; }; dnssec-validation auto;`. (Authoritative-only: never an open resolver. DNSSEC signing needs no extra option: the panel emits `dnssec-policy "default"; inline-signing yes;` per zone.)
4. `rndc` must work locally: Ubuntu creates `/etc/bind/rndc.key` and a `controls` channel on 127.0.0.1:953 by default; verify `rndc status`.
5. AppArmor (inline signing writes `.signed`/`.jnl` next to the zone file and keys in `/var/cache/bind`): append to `/etc/apparmor.d/local/usr.sbin.named` the line `/etc/bind/krevia/** rwk,` then `apparmor_parser -r /etc/apparmor.d/usr.sbin.named`.
6. `systemctl enable --now named`; keep the clock synced (`systemd-timesyncd`/chrony) — DNSSEC signatures depend on it.
7. Panel settings: `server.ns1/ns2` hostnames and `ns1_ip/ns2_ip` (+ `server.ip_address`) must be set; registrar must delegate customer domains to ns1/ns2 (glue needed when ns* sits under a domain served here — see `glue` hints).

**Firewall**: allow inbound `53/udp` and `53/tcp` (TCP needed for large/DNSSEC answers and AXFR). `953/tcp` stays on loopback only. Allow `53/tcp` from secondary servers listed in `allow_transfer`. Outbound `53/udp+tcp` for the panel's lookups/health (node:dns to 1.1.1.1/8.8.8.8/9.9.9.9) and `dig @1.1.1.1 DS`.

**Files the module writes**

| Path | Content | Validated by |
|---|---|---|
| `/etc/bind/krevia/db.<zone>` | rendered zone (SOA + records), mode 0644 owner bind | `named-checkzone <zone> <file>`; previous content restored on failure |
| `/etc/bind/krevia/db.<zone>.jnl`, `.signed`, `.signed.jnl` | written by BIND itself (inline signing / journals); removed by the panel when the zone is deleted | - |
| `/var/cache/bind/K<zone>.+013+<tag>.{key,private,state}` | DNSSEC keys created by BIND (`dnssec-policy default`); removed by the panel when the zone is deleted | - |
| `/etc/bind/named.conf.krevia` | one `zone "<z>" { type primary; file ...; allow-transfer {..}; also-notify {..}; [dnssec-policy ...; inline-signing yes;] };` per zone | `named-checkconf /etc/bind/named.conf`; previous file restored on failure |

**Commands run** (all via `sys.exec`, `allowFail` where BIND may be down -> warning instead of error): `named-checkzone <zone> <file>`, `named-checkconf /etc/bind/named.conf`, `rndc reload <zone>` (record changes), `rndc reconfig` (zone added/removed, secondary/DNSSEC changes), `dig @127.0.0.1 +noall +answer <zone> DNSKEY` (published keys), `dig +short @1.1.1.1 <zone> DS` (DS at parent), `rndc dnssec -status <zone>` (staff view).

**Operational notes**: DNSSEC keys are created/rolled by BIND (`dnssec-policy default`, CSK ECDSAP256SHA256) in `/var/cache/bind`; back that directory up with the zone files (backup module). After enabling DNSSEC the customer must publish the DS at the registrar; do not remove the DS before the `unsigning` phase finishes. Deleting a zone (admin route, domain/account removal) removes `db.<zone>`, its journals/`.signed` copies and its keys in `/var/cache/bind` automatically (see hooks).

## Simulation mode (`KP_MODE=sim`, default for dev/demo/tests)

- Same API and validation; BIND is not touched. Files are written into the sandboxed filesystem (`sys.readFile('/etc/bind/krevia/db.<zone>')`, `/etc/bind/named.conf.krevia`), commands are recorded in the `system_commands` table (`named-checkzone`, `named-checkconf`, `rndc ...`, `dig ...`) and succeed.
- Lookup: names of zones hosted in the panel are answered from the DB (`source:"local"`, `simulated:true`); others try the real network and, if unreachable, return `status:"error"`, `source:"unavailable"`, `simulated:true` with an explanatory message (never 500).
- Health: answers from the DB, foreign hosts resolve to a documentation IP; `simulated:true`.
- DNSSEC: deterministic fake ECDSA P-256 key per zone so DS records look real; `bind_status` returns a sample text for staff.
- Demo seed (`seed(ctx)`): zones for the domains of the first five demo accounts, extra records (CNAME toko, DMARC, Google verification TXT, CAA, SRV `_sip._tcp`, blog A; all six for `kreviademo`, three for the first domain of the others), one Dynamic DNS host `kantor.<first domain>` for `kreviademo` with its `managed_by='ddns'` A record (198.51.100.45, 37 updates; random token that is never shown, rotate it to get a usable URL), and one health history row per zone in the real report shape. Idempotent.
