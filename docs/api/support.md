# Module `support` — Tickets, departments, announcements & knowledge base

Server module `server/src/modules/support/`. All paths are prefixed with `/api`. Auth: session cookie `kp_sid` or `Authorization: Bearer kp_...`.
JSON in/out (except the attachment upload, which is `multipart/form-data`). Messages are bilingual `{ id, en }` resolved server-side from the user locale.

## Conventions

- **Errors**: `{ "error": { "code", "message": "<localized>", "fields": { "<field>": "<message>" } } }`. Codes used: `validation` (400, zod field errors in `fields`), `bad_request` (400, business rule, no `fields`), `csrf` (403, missing `X-KP-Client` header on a cookie-authenticated mutation), `unauthorized` (401), `forbidden` (403), `limit_reached` (403), `feature_disabled` (403), `not_found` (404), `conflict` (409), `account_suspended` (423), `too_many_requests` (429).
- **Lists**: `?page=1&perPage=25&search=&sort=&order=asc|desc&status=` -> `{ items, total, page, perPage, pages }` (perPage max 200). Search is a case-insensitive substring match; `%` and `_` are literal.
- **Dates**: `YYYY-MM-DD HH:MM:SS` UTC. Input dates (`starts_at`, `ends_at`) accept ISO 8601 (`2026-12-20T10:00:00+07:00`), `YYYY-MM-DD HH:MM[:SS]` (read as UTC) or `YYYY-MM-DD`; `null`/`""` clears.
- **Text is plain / markdown stored raw**. Ticket messages, announcement bodies and KB bodies are returned exactly as typed (NUL bytes stripped). **The web must escape ticket messages and render markdown with raw HTML disabled.**
- **PATCH semantics**: omitted fields keep their value.
- **Read-only API tokens** may call every `GET`; other methods answer 403 (core rule).
- **Account-bound API tokens** (`api_tokens.account_id` set) only reach tickets linked to that hosting account (list, summary, detail, replies, attachment downloads; anything else is 404). `POST /support/tickets` with such a token files the ticket against that account when `account_id` is omitted; another `account_id` answers 403.
- `POST /announcements/:id/dismiss` and `POST /kb/articles/:ref/feedback` are personal UI state and are **not** audited; every other mutation is.
- Every mutation writes an audit entry `support.*` (see "Audit actions").
- Ticket numbers are `KP-` + 6 digits (`KP-000123`); `search` also matches the number or the plain id.

### Features / permissions / settings

| Item | Key | Notes |
|---|---|---|
| Package feature | `support` | Gates the account-linked ticket routes (`/accounts/:accountId/support/...`) and `account_id` on `POST /support/tickets` for customers. Staff bypass. Tickets **without** an account are always allowed. |
| Reseller privilege | `support.manage` | Default on for new resellers (admins). Needed to handle tickets of own customers, canned replies and announcements. Without it a reseller is a plain requester (sees only tickets he opened himself; they go to the super admin). Super admin always has it. |
| Usage counter | `support_tickets` | Open tickets of an account (shown in `accountUsage`). |
| Panel setting | `support` | `GET/PUT /admin/support/settings` (below). |

**Roles**: *requester* = customer, or a reseller on his own tickets. *Handler* = super admin, or reseller with `support.manage` on tickets of his own customers (`users.parent_id = reseller`) or of accounts he manages (`accounts.reseller_id`). A reseller who is the requester of a ticket is a requester on that ticket (cannot edit/assign it); the super admin handles everything.

**Settings** (`support`): `{ "max_open_tickets": 20, "auto_close_days": 7, "reopen_days": 14, "scan_attachments": true, "email_notifications": true }`
`max_open_tickets` = active (not closed) tickets per user, 0 = unlimited. `auto_close_days`: tickets in `answered` with no customer reply are closed after N days, 0 = never. `reopen_days`: a requester may reply to / reopen a closed ticket for N days, 0 = always.

### Objects

**Ticket** (list item; the detail adds `messages`, `events`, `can`)
```json
{ "id": 41, "number": "KP-000041", "subject": "Website lambat setelah update", "status": "open|answered|customer-reply|on-hold|closed",
  "priority": "low|normal|high|urgent",
  "department": { "id": 1, "name": "Dukungan Teknis" }, "account": { "id": 1, "username": "kreviademo", "primary_domain": "krevia-demo.id" },
  "requester": { "id": 4, "name": "Andi Pratama", "username": "demo", "email": "andi@tokoandi.example", "role": "customer" },
  "assignee": { "id": 1, "name": "Super Admin" }, "escalated": false, "escalated_at": null,
  "reply_count": 2, "last_reply_at": "2026-12-08 09:12:00", "last_reply_by": "customer|staff|system",
  "rating": null, "rating_comment": null, "rated_at": null, "closed_at": null, "created_at": "...", "updated_at": "..." }
```
`department`, `account`, `assignee` may be `null`. `reply_count` counts public replies (not the first message, not internal notes).

**Ticket detail** = ticket + 
```json
{ "messages": [ { "id": 7, "author": { "id": 4, "name": "Andi Pratama" }, "author_role": "customer|staff|system", "body": "...", "internal": false,
                  "created_at": "...", "attachments": [ { "id": 3, "filename": "layar.png", "mime": "image/png", "size": 20480, "created_at": "..." } ] } ],
  "events": [ { "id": 1, "type": "status|assign|department|priority|escalate|rating", "user": { "id": 1, "name": "..." }, "detail": { "from": "open", "to": "answered" }, "created_at": "..." } ],
  "can": { "reply": true, "internal_note": false, "close": true, "reopen": false, "rate": false, "assign": false, "edit": false, "escalate": false, "delete": false } }
```
`events` and `internal: true` messages exist **only for handlers**. `can.*` drives the buttons. `author` is `null` for system messages (auto-close).

**Status machine**: new -> `open`; handler reply -> `answered`; requester reply -> `customer-reply`; handler may reply with `status` = `open|answered|on-hold|closed` in the same call; `close`/`reopen`: reopen by a requester -> `customer-reply`, by a handler -> `open`. An internal note changes nothing. A handler's first public reply on an unassigned ticket assigns it to him (`assign` event, `auto: true`).

## Endpoints

"Any" = any logged-in user (customer, reseller, super admin). `{t}` = ticket id. Scope = the rules in "Roles" above; a ticket outside scope answers **404**.

### Tickets

| Method | Path | Who | Body / query | Response |
|---|---|---|---|---|
| GET | `/support/summary` | any | - | `{ by_status: {open,answered,"customer-reply","on-hold",closed}, total, active, awaiting_staff }` + for handlers `unassigned, assigned_to_me, escalated, urgent, satisfaction: { average, count }` |
| GET | `/support/tickets` | any (scoped) | `status` = `open|answered|customer-reply|on-hold|closed|active|awaiting|all`, `priority`, `department_id`, `account_id`, `requester_id`, `assignee` = `me|none|<id>`, `escalated=1`, `mine=1`, `search`, `sort` = `last_reply|created|updated|subject|status|priority` (default `last_reply`, default order desc), `page`, `perPage` | `{ items: Ticket[], total, page, perPage, pages, counts: { total, open, answered, "customer-reply", "on-hold", closed } }` (`counts` ignores filters except account). Invalid filter values (unknown `status`/`priority`, non-numeric ids, `assignee` other than `me|none|<id>`, `escalated`/`mine` other than `0|1`) answer **400**; empty values are ignored. |
| POST | `/support/tickets` | any | `{ subject (3-200), message (1-20000), department_id?, priority? = normal, account_id?, attachments?: number[] (<=5), user_id? }` | **201** Ticket detail. `user_id` = staff opens the ticket on behalf of a customer in scope (status `answered`, assigned to the staff, customer notified); the account must belong to that customer. |
| GET | `/accounts/:accountId/support/tickets` | owner / reseller / super admin | list filters as above | same list, only tickets linked to the account. Foreign account 404; feature off 403. |
| POST | `/accounts/:accountId/support/tickets` | owner / reseller / super admin | same body (`account_id` is forced) | **201** Ticket detail. Suspended account (customer) **423**. |
| GET | `/support/tickets/{t}` | in scope | - | Ticket detail |
| POST | `/support/tickets/{t}/replies` | in scope | `{ message, attachments?: number[], internal?: false, status?: "open|answered|on-hold|closed" }` | **201** Ticket detail. `internal` and any status except `closed` are handler-only (403). A requester on a ticket closed more than `reopen_days` ago gets 409. |
| PATCH | `/support/tickets/{t}` | handler | `{ subject?, department_id?, priority?, status?: "open|answered|on-hold|closed", assignee_id?: number\|null }` | Ticket detail. Assignee must be an active super admin, or a `support.manage` reseller who is the requester's reseller; a reseller may only assign to himself. Closing notifies the requester. |
| POST | `/support/tickets/{t}/close` | requester or handler | - | Ticket detail; 409 if already closed |
| POST | `/support/tickets/{t}/reopen` | requester or handler | - | Ticket detail; 409 if not closed or the window passed (requester) |
| POST | `/support/tickets/{t}/rating` | requester only | `{ rating: 1-5, comment?: string<=1000 }` | Ticket detail. Only when `answered` or `closed` (else 409); can be changed. Rating <= 2 notifies the handlers. |
| POST | `/support/tickets/{t}/escalate` | reseller handler | `{ note?: string<=2000 }` | Ticket detail (`escalated: true`). The note becomes an internal message; every super admin is notified. 409 if already escalated; 403 for super admin/customers. |
| DELETE | `/support/tickets/{t}` | super admin | - | `{ ok: true }` (messages, events, attachment rows and files are removed) |
| GET | `/support/staff` | handler | - | `{ items: [{ id, name, username, role }] }` possible assignees (super admin: all super admins + resellers with `support.manage`; reseller: himself). Customers 403. |

### Attachments (max 10 MB, max 5 per message, never web-served)

Flow: `POST /support/attachments` (each file) -> ids -> pass `attachments: [ids]` to create ticket / reply. Unsent uploads older than 24 h are deleted by a timer; max 20 unsent uploads per user (429).

| Method | Path | Who | Body / query | Response |
|---|---|---|---|---|
| GET | `/support/attachment-rules` | any | - | `{ max_bytes: 10485760, max_per_message: 5, extensions: ["png","jpg",...] }` |
| POST | `/support/attachments` | any | `multipart/form-data`, field `file` (one file) | **201** `{ id, filename, mime, size, created_at }`. 400 for type not allowed, content not matching the extension (magic-number check), empty, > 10 MB, or virus found. |
| DELETE | `/support/attachments/:id` | uploader | - | `{ ok: true }` - only for unsent uploads |
| GET | `/support/attachments/:id/download` | uploader (unsent) / anyone who may see the message (internal-note files: handlers only) | `?inline=1` (images only) | file stream. Headers: `Content-Disposition: attachment; filename="..."; filename*=UTF-8''...`, `Content-Type: application/octet-stream` (the real type only for `inline=1` images), `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Cache-Control: private, no-store`. Not found / not allowed = 404. |

Allowed extensions: `png jpg jpeg gif webp pdf zip gz tgz docx xlsx pptx odt ods doc xls txt log csv json md sql`. Everything else (html, svg, php, js, exe, no extension...) is refused. The web must use `fetch` + the session cookie (or a plain link) - the URL needs auth; for image previews fetch with `?inline=1` and create an object URL.

### Departments

| Method | Path | Who | Body | Response |
|---|---|---|---|---|
| GET | `/support/departments` | any | - | `{ items: [{ id, name, description, is_default }] }` active departments only, for the "Department" select |
| GET | `/admin/support/departments` | super admin | - | `{ items: [{ id, name, description, email, is_active, is_default, sort_order, created_at, ticket_count, open_count }] }` |
| POST | `/admin/support/departments` | super admin | `{ name (2-80, unique, case-insensitive), description?, email? (copy of new-ticket mails), is_active? = true, is_default? = false, sort_order? }` | **201** department. Setting `is_default` clears the old default. |
| PATCH | `/admin/support/departments/:id` | super admin | any subset of the above | department. The last active department cannot be deactivated (409). `is_default: true` on an inactive department (or together with `is_active: false`) answers 400. |
| DELETE | `/admin/support/departments/:id?move_to=<id>` | super admin | - | `{ ok, moved }`. If tickets use it, `move_to` (an active other department) is required (409 otherwise). The last department cannot be deleted. A default is re-elected automatically. |

A fresh install is seeded (on module init) with: Dukungan Teknis (default), Tagihan & Pembayaran, Penjualan, Laporan Penyalahgunaan (Abuse).

### Canned replies (permission `support.manage`)

| Method | Path | Who | Body | Response |
|---|---|---|---|---|
| GET | `/admin/support/canned-replies` | handler | - | `{ items: [{ id, title, body, department_id, shared, mine, updated_at }] }` own + shared |
| POST | `/admin/support/canned-replies` | handler | `{ title (2-120), body (1-10000), department_id?, shared? }` | **201**. `shared: true` (visible to all staff) is super-admin only (403). |
| PATCH / DELETE | `/admin/support/canned-replies/:id` | owner (shared: super admin) | subset | object / `{ ok: true }`. Another staff member's reply = 404; shared reply by a reseller = 403. |

The UI inserts `body` into the reply box; there is no server-side templating.

### Settings (super admin)

| Method | Path | Who | Body | Response |
|---|---|---|---|---|
| GET | `/admin/support/settings` | super admin | - | `{ max_open_tickets, auto_close_days, reopen_days, scan_attachments, email_notifications }` (defaults merged) |
| PUT | `/admin/support/settings` | super admin | any subset: `max_open_tickets` 0-1000, `auto_close_days` 0-365, `reopen_days` 0-3650, `scan_attachments` bool, `email_notifications` bool | the full settings object after the change |

### Announcements

| Method | Path | Who | Body / query | Response |
|---|---|---|---|---|
| GET | `/announcements` | any | `?include_dismissed=1`, `?limit=20` | `{ items: [{ id, title, body, level: "info|success|warning|danger", pinned, audience, author: { id, name }, starts_at, ends_at, created_at, updated_at, dismissed }] }` - **active only** (published, started, not ended), audience-filtered, ordered pinned first then newest. Dismissed items are omitted unless pinned or `include_dismissed=1` (they carry `dismissed: true`). Used by the hosting home and the admin dashboard. |
| POST | `/announcements/:id/dismiss` | any | - | `{ ok: true }` (404 if not visible to the user) |
| GET | `/admin/support/announcements` | `support.manage` | `status` = `active|scheduled|expired|draft`, `search`, paging | paged list of admin objects: the object above + `is_published`, `status` (`draft|scheduled|expired|active`), `reseller: { id, name }\|null`. Super admin sees all; a reseller only his own. |
| GET | `/admin/support/announcements/:id` | `support.manage` | - | admin object (own only for resellers; else 404) |
| POST | `/admin/support/announcements` | `support.manage` | `{ title (3-200), body (markdown, <=20000), audience? = all, reseller_id?, level? = info, pinned? = false, is_published? = true, starts_at?, ends_at?, notify? = false }` | **201** admin object. `notify: true` also creates an in-app notification for everybody in the audience (only when active now). `ends_at` must be after `starts_at`. |
| PATCH | `/admin/support/announcements/:id` | owner / super admin | any subset (`notify` only has effect when the call publishes a draft) | admin object |
| DELETE | `/admin/support/announcements/:id` | owner / super admin | - | `{ ok: true }` |

**Audience**: `all` = everybody; `customers` = every customer; `admins` = super admin + resellers; `reseller_customers` = customers whose `parent_id` is `reseller_id`. A reseller can only publish to his own customers: his `audience` is always forced to `reseller_customers` with `reseller_id` = himself (`admins`/`customers` answer 403). The super admin must pass `reseller_id` (an admin user) for `reseller_customers`.

### Knowledge base

Readers (any logged-in user; only published articles):

| Method | Path | Body / query | Response |
|---|---|---|---|
| GET | `/kb` | - | `{ categories: [{ id, name, slug, description, icon, sort_order, article_count }], featured: Article[], popular: Article[] }` |
| GET | `/kb/articles` | `category` (id or slug), `tag`, `featured=1`, `search`, `sort` = `popular|newest|updated` (default featured first, then title), paging | paged `Article` list (no body). With `search` every word must occur in title, summary, body or tags; ranked title > summary > body, then helpfulness and views. |
| GET | `/kb/articles/:idOrSlug` | - | article incl. raw markdown `body`, `my_vote: true\|false\|null`, `related: Article[]`; counts one view. Draft = 404. |
| POST | `/kb/articles/:idOrSlug/feedback` | `{ helpful: boolean }` | `{ helpful_yes, helpful_no, my_vote }` - one vote per user, changeable |

**Article** (summary): `{ id, title, slug, summary, tags: string[], category: { id, name, slug }|null, is_featured, views, helpful_yes, helpful_no, published_at, updated_at }`.

Authoring (super admin only):

| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/admin/support/kb/categories` | - | `{ items: [{ ..., article_count (incl. drafts), draft_count }] }` |
| POST | `/admin/support/kb/categories` | `{ name (2-80), slug? (auto from name), description?, icon?, sort_order? }` | **201**; duplicate slug 409 |
| PATCH | `/admin/support/kb/categories/:id` | subset | category |
| DELETE | `/admin/support/kb/categories/:id?move_to=<id>` | - | `{ ok, moved }`; `move_to` required while it holds articles (409) |
| GET | `/admin/support/kb/articles` | `status=published\|draft`, `category`, `tag`, `search`, paging | paged articles **with** `body`, `is_published`, `created_at` (drafts included) |
| GET | `/admin/support/kb/articles/:id` | - | article with body (drafts included) |
| POST | `/admin/support/kb/articles` | `{ title (3-200), slug? (lowercase-hyphen, must contain a letter), category_id?, summary? (<=400), body (markdown, <=100000), tags? (<=10, lowercased, deduplicated), is_published? = true, is_featured? = false }` | **201** article; duplicate explicit slug 409 (auto slugs get `-2`, `-3`) |
| PATCH | `/admin/support/kb/articles/:id` | subset | article; first publication sets `published_at` |
| DELETE | `/admin/support/kb/articles/:id` | - | `{ ok: true }` |

### Global search
The module registers a provider with `GET /api/search?q=`: scoped tickets (`type: "ticket"`, url `/hosting/:accountId/support/tickets/:id` for customers (`:accountId` = the ticket's linked account when it is the customer's own, else the customer's first account; `/hosting` when the customer has no account), `/admin/support/tickets/:id` for staff) and published KB articles (`type: "kb"`, url `/hosting/:accountId/support/kb/:slug` (same `:accountId` rule, first account) or `/admin/support/kb/:slug`).

### Notifications & email (core `notify()` + `sendMail()`)
Each is an in-app notification (`link` = ticket URL above, i.e. `/hosting/:accountId/support/tickets/:id` for customers) plus an email in the recipient's language (only when `email_notifications` is on; email goes through the panel mail transport, Settings > Email).

| Event | Recipients |
|---|---|
| New ticket by a requester | handlers: assignee, else the customer's reseller (`support.manage`), else every super admin; `department.email` also gets a copy |
| Staff opens ticket for customer / handler public reply / ticket closed by handler | requester |
| Requester reply, reopen | handlers (as above) |
| Assignment | the new assignee (not when assigning himself) |
| Escalation | every super admin |
| Rating <= 2 (in-app only) | handlers |
| Auto close (in-app only) | requester |
| Announcement with `notify: true` (in-app only) | audience |

The actor never notifies himself. Suggested web routes: customers `/hosting/:accountId/support/tickets/:id`, staff `/admin/support/tickets/:id`.

### Audit actions
`support.ticket.create|reply|note|update|close|reopen|rate|escalate|delete`, `support.attachment.upload|delete`, `support.department.create|update|delete`, `support.canned.create|update|delete`, `support.settings.update`, `support.announcement.create|update|delete`, `support.kb.category.create|update|delete`, `support.kb.article.create|update|delete`, system `support.maintenance` (timer: auto-closed tickets / orphan files removed), system `support.attachment.scan_failed` (`{ code, error }`: ClamAV could not scan an upload, which was accepted - see Linux requirements).

## Linux requirements

This module only stores data in the panel database and a private directory; it creates **no system users, services, vhosts or firewall rules**.

| Item | Details |
|---|---|
| apt packages | **Optional but recommended:** `clamav-daemon clamav-freshclam clamdscan` (virus scan of uploads; `clamdscan` is only a *Recommends* of `clamav-daemon`, so name it explicitly in case the installer uses `--no-install-recommends`). Mail delivery needs the panel mail transport (Settings > Email: SMTP/sendmail with the server's Postfix) - owned by other modules. |
| Directory | `$KP_DATA_DIR/attachments/` (default install: `/var/lib/krevia/attachments/`), `root:root`, mode `0700`, created by the panel at start (`mkdir -p`, `chmod 0700`). Files are named by 48 random hex chars (no extension), mode `0600`. **Must not be exposed by nginx** (no `alias`/`root` pointing to it) and must be **included in panel backups** together with the database (tables `support_*`). |
| Commands | `clamdscan --no-summary --fdpass -- <file>` once per upload (exit 1 or a `... FOUND` line = infected -> upload refused (400) and file removed). Only a `<file>: OK` line counts as a successful scan; anything else (exit 2 = daemon down, and also exit **0** with `ERROR: Can't parse clamd configuration file`, verified with clamdscan 1.5.4 on Ubuntu 26.04 when clamd.conf is missing) is a scanner problem: the upload is accepted (fail-open so support stays reachable) and a system audit entry `support.attachment.scan_failed` is written. Skipped when `clamdscan` is missing (`which`) or `scan_attachments` is off. Runs as root; `--fdpass` lets the `clamav` user scan the root-owned file. |
| One-time installer steps | `apt-get install -y clamav-daemon clamav-freshclam clamdscan` ; `systemctl enable --now clamav-freshclam clamav-daemon` (first start takes ~1 min while signatures load; `systemctl is-active clamav-daemon` should report `active`). In `/etc/clamav/clamd.conf` keep `LocalSocket /var/run/clamav/clamd.ctl` (default) and `MaxFileSize 25M` or higher. |
| Reverse proxy | If an nginx reverse proxy fronts the panel (port 2087), allow request bodies of at least 11 MB on `/api/support/attachments` (`client_max_body_size 12m;`) and keep the default 20 MB panel body limit. |
| Timers | In-process timer `support/maintenance` every 30 min: auto-close tickets (`auto_close_days`), delete unsent uploads older than 24 h and stray files without a database row older than 24 h. No cron needed. |
| Firewall | none |
| Sandbox of seed/demo | demo data is created only by `npm run seed` / demo mode. |

## Sim-mode behaviour

- Everything is fully functional in sim mode: tickets, replies, notifications, mail (stored in `mail_outbox` as `simulated` with the default `outbox` transport), announcements, KB.
- Attachments are really written to `<KP_DATA_DIR>/attachments/` (it is the panel's own data, not a "server path"), so upload/download is real.
- The ClamAV scan is simulated: a `system_commands` row (`command = clamdscan`, `simulated = 1`, args contain the stored file name) and a clean result - no file is ever reported infected in sim mode.
- Demo seed (`seed(ctx)`): ~9 Indonesian tickets for the demo customer and the reseller's customers in all five statuses (including an internal note, a rating of 5, an escalated ticket), 8 announcements (pinned maintenance, scheduled, expired, draft, reseller promo, admin-only), 4 shared canned replies, 5 KB categories and 8 articles with views/votes. Idempotent: skipped when tickets already exist.
