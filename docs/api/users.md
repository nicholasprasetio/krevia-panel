# Module `users` — Admins, resellers & customers

Admin area only (`/api/admin/...`). No feature keys, no settings, **no new permissions**: it uses the core ACL keys
`customers.manage`, `accounts.suspend`, `accounts.terminate`, `accounts.impersonate`.
Login-as is the core endpoint `POST /api/auth/impersonate/:userId` (needs `accounts.impersonate`; not part of this module).
All lists: `{ items, total, page, perPage, pages }`, query `?page&perPage&search&sort&order&status`. Errors: `{ error: { code, message, fields? } }`.

Roles: `super_admin` (WHM root) · `admin` (= reseller, scoped by `limits` + ACL `permissions`) · `customer`.
`users.parent_id`: customer -> owning reseller (NULL = super admin); reseller -> creating super admin.

## 1. Conventions
- **Create body (all roles)**: `name` (2-100), `username` (3-32, `[a-z][a-z0-9._-]`, lower-cased, reserved names refused), `email`, and **either** `password` **or** `generate_password: true`; optional `phone` (`+62 812-3456-7890`), `company`, `address`, `locale` (`id`|`en`), `notes`, `welcome_email` (`none`|`credentials`|`reset_link`; default `credentials` when the password was generated, else `none`).
- Generated passwords come back **once** as `generated_password`; emails containing a password are scrubbed in `mail_outbox` right after sending.
- Optional text fields: `null`/`""` clears, omitted = untouched. Duplicate username/email (case-insensitive) -> `409` with `fields`.
- Every response may carry `warnings: string[]` (mail/registry/event-handler failures never fail the call).
- Destructive deletes need `confirm` = the username (`400` with `fields.confirm` otherwise). `DELETE` accepts params in JSON body **or** query string.
- Password endpoints (`POST .../password`): exactly one of `password` | `generate_password: true` | `send_reset_link: true`; optional `send_email` (mail the new password). Ends all sessions of the user. Response `{ ok, generated_password?, reset_link_sent?, warnings }`.
- Suspend/unsuspend are idempotent. Suspending ends all sessions and blocks login (`403`).
  Cascade bookkeeping table `user_suspend_cascade`: unsuspend only wakes accounts **its own** suspend put to sleep, and hands accounts still blocked by another suspended user (owner/reseller) over to that user.
- Public user object (`publicUserRow`): `id, role, username, email, name, locale, theme, phone, company, address, status, parent_id, totp_enabled, limits, permissions, notes, last_login_at, last_login_ip, created_at, updated_at, password_changed_at, locked`. Never contains hashes/TOTP secrets.

## 2. Endpoints

### 2.1 Super admins — super admin only (others `403`)
| Method & path | Body / query | Response |
|---|---|---|
| `GET /admin/admins` | `search`, `status`, `sort` (name, username, email, created_at, last_login_at, status) | list of `{ id, username, name, email, phone, company, status, totp_enabled, last_login_at, last_login_ip, created_at, is_self }` |
| `POST /admin/admins` | create body (§1) | `201` user + `generated_password?` + `warnings` |
| `GET /admin/admins/:id` | | user + `active_sessions`, `recent_activity[]`, `recent_logins[]` |
| `PATCH /admin/admins/:id` | `name, email, phone, company, locale, notes` | user |
| `POST /admin/admins/:id/suspend` | `{ reason? }` | user. `400`: self, or last active super admin |
| `POST /admin/admins/:id/unsuspend` | | user |
| `POST /admin/admins/:id/password` | §1 | `400` for self (use `/me`) |
| `DELETE /admin/admins/:id` | `confirm` | `{ ok, warnings }`. `400`: self, last super admin. `409` (`error.accounts` = count) while he still **owns** hosting accounts (the DB would cascade-delete them and orphan the Linux user). Emits `user.deleting` |

### 2.2 Resellers (role `admin`) — super admin only, except usage
| Method & path | Body / query | Response |
|---|---|---|
| `GET /admin/resellers` | `search` (name/username/email/company), `status`, `sort` (name, username, email, company, created_at, status, accounts, customers) | items: `{ id, username, name, email, phone, company, status, totp_enabled, last_login_at, created_at, accounts_count, customers_count, limits, usage:{accounts,disk,bandwidth}, over_limit, permissions_count }` |
| `GET /admin/resellers/meta` | | `{ permissions[{key,group,label,default}], permission_groups[{group,items}], default_permissions[], packages[{id,name}] (global only), locales }` — drives the ACL editor ("select defaults" = `default_permissions`) |
| `POST /admin/resellers` | create body + `limits`, `permissions` (default = `default_permissions`), `address` | `201` detail (below) + `generated_password?` + `warnings` |
| `GET /admin/resellers/:id` | | detail |
| `PATCH /admin/resellers/:id` | `name,email,phone,company,address,locale,notes,limits,permissions,force` | detail |
| `PUT /admin/resellers/:id/limits` | `{ max_accounts?, disk_mb?, bandwidth_mb?, overselling?, allowed_packages?: number[], force? }` (0 = unlimited; partial merge) | detail. `409` if below current allocation (`fields['limits.max_accounts' / 'limits.disk_mb' / 'limits.bandwidth_mb']`) unless `force: true` |
| `PUT /admin/resellers/:id/permissions` | `{ permissions: string[] }` (unknown key -> `400`; de-duplicated) | detail |
| `GET /admin/resellers/:id/usage` | `:id` = id or `me`. Super admin: any reseller. Admin: only himself (other id `404`). Customer `403` | usage object (below) |
| `POST /admin/resellers/:id/suspend` | `{ reason?, suspend_accounts?: bool, notify_user?: bool (default true) }` | detail + `suspended_accounts` |
| `POST /admin/resellers/:id/unsuspend` | `{ unsuspend_accounts?: bool (default true), notify_user? }` | detail + `unsuspended_accounts` |
| `POST /admin/resellers/:id/password` | §1 | |
| `GET /admin/resellers/:id/delete-preview` | | `{ reseller, accounts, owned_accounts, customers, packages, account_list[<=20], targets[{id,username,name}] }` (`accounts` = managed, `owned_accounts` = accounts whose owner is the reseller himself) |
| `DELETE /admin/resellers/:id` `mode=move` | `{ mode: 'move', target_reseller_id?: number\|null, confirm }` | `200 { ok, mode, moved_accounts, moved_customers, terminated_accounts: 0, deleted_customers: 0, warnings }`. `409` (`error.owned_accounts`) when the reseller owns accounts himself |
| `DELETE /admin/resellers/:id` `mode=terminate` | `{ mode: 'terminate', confirm }` | `202 { ok, mode: 'terminate', accounts, job: { id, type: 'users.reseller.terminate', status: 'queued' } }` — poll `GET /api/jobs/:id`; the job `result` is `{ ok, mode, moved_accounts: 0, moved_customers, terminated_accounts, deleted_customers, warnings }` |

`limits`: `{ max_accounts, disk_mb, bandwidth_mb, overselling, allowed_packages[] }` (`allowed_packages` = global package ids; empty = all). Enforced at account creation by the `accounts` module (`assertResellerCapacity`).

Detail = user + `limits`, `parent`, `usage`, `active_sessions`, `recent_accounts[5]`, `recent_customers[5]`, `recent_activity[]`, `recent_logins[]`.

Usage object:
```json
{ "reseller": { "id": 2, "username": "reseller", "name": "Budi Santoso", "status": "active" },
  "limits": { "max_accounts": 50, "disk_mb": 102400, "bandwidth_mb": 1048576, "overselling": false, "allowed_packages": [] },
  "customers": 2,
  "accounts": { "total": 2, "active": 2, "suspended": 0, "limit": 50, "remaining": 48, "percent": 4 },
  "disk": { "allocated_mb": 20480, "used_mb": 812.4, "limit_mb": 102400, "remaining_mb": 81920, "percent": 20, "used_percent": 0.8, "has_unlimited_accounts": false },
  "bandwidth": { "...same shape as disk..." : 0 },
  "over_limit": { "accounts": false, "disk": false, "bandwidth": false } }
```
`allocated` = sum of effective account limits (account override, else package; 0/unlimited accounts are flagged by `has_unlimited_accounts`). `percent` = allocated/limit, `used_percent` = really used/limit; `null` when the limit is unlimited.

**Delete semantics.** `move` (synchronous, one DB transaction): customers and accounts get `reseller_id/parent_id = target_reseller_id` (omitted/null = super admin), reseller-owned packages follow. `target_reseller_id` must be another **active** reseller (`400` on `fields.target_reseller_id`); if the destination ends up above its limits the call still succeeds with a `warnings[]` entry. Refused with `409` while the reseller owns accounts himself (change their owner or use `terminate`). `terminate` (background job `users.reseller.terminate`, can take minutes on Linux): every account the reseller manages **or owns** is removed through core `terminateAccount` (all module `account.deleting` hooks run); one failure makes the job `failed` (its `error` lists the accounts), nothing else is deleted and `users.reseller.delete_failed` is audited. On success customers left without accounts are deleted (`user.deleting` emitted), customers that still own accounts of others become the super admin's, packages still in use become global, `user.deleting` is emitted for the reseller only after every account is gone, the row and the registry file are removed. Audited as system with `details.by` = the super admin's username.

### 2.3 Customers — super admin (all) or admin with `customers.manage` (own: `parent_id = me`; foreign id -> `404`)
| Method & path | Body / query | Response |
|---|---|---|
| `GET /admin/customers` | `search` (name/username/email/company/phone), `status`, `reseller_id` (positive id or `none`; ignored for admins; anything else `400`), `has_accounts=yes\|no` (else `400`), `sort` (name, username, email, company, created_at, last_login_at, status, accounts, reseller) | `{ items:[{ id, username, name, email, phone, company, status, locale, reseller:{id,username,name}\|null, accounts_count, accounts_active, totp_enabled, last_login_at, created_at }], totals:{all,suspended}, ...paging }` |
| `GET /admin/customers/meta` | | `{ can_assign_reseller, resellers[{id,username,name,company}] (super admin only), locales, welcome_modes }` |
| `POST /admin/customers` | create body + `reseller_id?` (super admin: any active reseller or null; admin: forced to self, other id `403`) | `201` detail + `generated_password?` + `warnings` |
| `GET /admin/customers/:id` | | detail |
| `PATCH /admin/customers/:id` | `name,email,phone,company,address,locale,notes`; `reseller_id` + `move_accounts` (default true) — **super admin only** (`403` otherwise) | detail + `moved_accounts`, `warnings`. User + accounts change in one transaction; registry files of the old and new reseller are refreshed |
| `POST /admin/customers/:id/suspend` | `{ reason?, suspend_accounts?, notify_user? }` (cascade needs `accounts.suspend`, else `403`; an admin only cascades to accounts he manages) | detail + `suspended_accounts`, `warnings` |
| `POST /admin/customers/:id/unsuspend` | `{ unsuspend_accounts? (default true; needs `accounts.suspend`), notify_user? }` (an admin only wakes accounts he manages; accounts the super admin's cascade suspended stay suspended until the super admin unsuspends) | detail + `unsuspended_accounts` |
| `POST /admin/customers/:id/password` | §1 | |
| `DELETE /admin/customers/:id` | `{ terminate_accounts?: bool, confirm }` | `{ ok, terminated_accounts, warnings }`. Owns accounts and no `terminate_accounts` -> `409` (`accounts` count in body). Terminating needs `accounts.terminate` (`403`), `confirm` = username, and an admin may only do it when he manages all those accounts |

Customer detail = user + `reseller`, `accounts[{id,username,primary_domain,status,suspend_reason,package:{id,name}|null,disk_used_mb,bandwidth_used_mb,next_due_date,created_at}]` (admins only see accounts they manage), `contacts_count`, `notes_count`, `active_sessions`, `recent_activity[]` (for admins only entries on accounts they manage, plus entries by/about the user), `recent_logins[]`, `can:{impersonate,change_reseller,suspend_accounts,terminate_accounts}`.
Emits `user.created` / `user.deleting`.

### 2.4 Contacts & staff notes — same scope as customers (super admin: any user; admin + `customers.manage`: own customers). Never visible to the user.
| Method & path | Body | Response |
|---|---|---|
| `GET /admin/users/:id/contacts` | | `{ items:[{ id, name, email, phone, role, notes, created_at, updated_at }] }` (`role`: owner, billing, technical, other) |
| `POST /admin/users/:id/contacts` | `{ name, email?, phone?, role?, notes? }` | `201` contact |
| `PATCH /admin/users/:id/contacts/:contactId` | partial | contact |
| `DELETE /admin/users/:id/contacts/:contactId` | | `{ ok: true }` |
| `GET /admin/users/:id/notes` | | `{ items:[{ id, body, pinned, author:{id,name}, created_at, updated_at }] }` pinned first, newest first |
| `POST /admin/users/:id/notes` | `{ body (<=4000), pinned? }` | `201` note |
| `PATCH /admin/users/:id/notes/:noteId` | `{ body?, pinned? }` (text only by author or super admin; anyone in scope may pin) | note |
| `DELETE /admin/users/:id/notes/:noteId` | | `{ ok }` (author or super admin, else `403`) |

### 2.5 Search provider
`GET /api/search?q=` returns items `{ type: 'user', title, subtitle, url }` for super admin (all users: `/admin/admins/:id`, `/admin/resellers/:id`, `/admin/customers/:id`) and admins with `customers.manage` (own customers only). Customers get none. Query shorter than 2 characters returns nothing.

### 2.6 Audit actions
`users.admin.{create,update,suspend,unsuspend,password,delete}`, `users.reseller.{create,update,limits,permissions,suspend,unsuspend,password,delete,delete_queued,delete_failed}`, `users.customer.{create,update,suspend,unsuspend,password,delete,delete_failed}`, `users.contact.{create,update,delete}`, `users.note.{create,update,delete}`. Target = username; details never contain passwords.

### 2.7 Events and hooks
Emits `user.created` (after insert, any role) and `user.deleting` (before the row is removed; handlers failing become `warnings`). Listens to `account.created` / `account.updated` / `account.deleted` to refresh the reseller registry file (counters).

### 2.8 Jobs
| Type | Payload | Result |
|---|---|---|
| `users.reseller.terminate` | `{ resellerId, by }` | `{ ok, mode: 'terminate', moved_accounts, moved_customers, terminated_accounts, deleted_customers, warnings }` (`{ ok, already_deleted: true }` if the reseller is already gone). Progress messages in Indonesian per account. |

## 3. Database (`schema.sql`)
`user_contacts`, `user_notes` (cascade-deleted with the user), `user_suspend_cascade(user_id, account_id)`. Everything else lives in core tables `users`, `accounts`, `packages`.

## 4. Linux requirements
- **apt packages / services:** none of its own. Uses what core provisioning already needs: `passwd` (`usermod`, `userdel`), `procps` (`pkill`), `quota` (via core), and the local Postfix for notification mail (`core/notify.ts`).
- **Directory (installer, one time):** `install -d -m 0700 -o root -g root /etc/krevia /etc/krevia/resellers` (the panel also creates `/etc/krevia/resellers` with mode 0700 if it is missing).
- **File written by the panel (root, mode 0600):** `/etc/krevia/resellers/<username>.json` — snapshot of a reseller `{ id, username, name, email, company, status, limits, permissions, customers, accounts, updated_at }`, rewritten atomically (tmp + rename) on create/update/limits/permissions/suspend/unsuspend and when his accounts are created/deleted; removed on delete. Purpose: CLI/quota scripts and disaster recovery; the DB stays the source of truth. No daemon reads it, nothing to reload.
- **Commands (all through core provisioning, run as root via `execFile`, no shell):** account suspend cascade -> `usermod --lock <user>` + `pkill -KILL -u <user>` (+ web/FPM/DNS/mail rebuilds by other modules' `account.suspended` hooks); unsuspend -> `usermod --unlock <user>`; account termination (customer/reseller delete) -> `pkill -KILL -u <user>`, `userdel --remove <user>` plus every module's `account.deleting` cleanup. The `users` module itself never touches sshd/nginx/BIND/Postfix configs.
- **Mail:** welcome / credentials / reset / suspension notices use `sendMail` (Postfix on localhost, `mail` setting). A failed mail only yields a `warnings[]` entry.
- **Firewall:** no ports of its own (panel HTTPS port as configured by core).
- **Backup:** include `/etc/krevia/resellers/` (tiny) with the panel DB backup.

## 5. Sim mode
Identical API and DB behaviour. Registry files land in the sandbox (`data/sandbox/etc/krevia/resellers/…`, readable through `sys.readFile`); `usermod`/`pkill`/`userdel` are only recorded in `system_commands` with `simulated = 1`. Outgoing mail goes to the `mail_outbox` table.
The terminate-delete job runs in the normal job worker. `seed()` adds contacts (owner/billing/technical in Indonesian) and staff notes (one pinned) for the demo customer `demo` and a few others, plus registry files for the demo resellers; idempotent.

## Security hardening (reseller vs super admin)

- **Suspension lock.** The table `user_suspensions` records who suspended a panel user. A user suspended by a super admin cannot be unsuspended by a reseller: `POST /admin/customers/:id/unsuspend` answers `403` (a later reseller suspend does not downgrade the lock; a reseller's own suspension stays reversible by the reseller).
- **Customer takeover.** For a reseller, `POST /admin/customers/:id/password` with `password` or `generate_password`, and `PATCH /admin/customers/:id` with a changed `email`, now require `accounts.impersonate` (same power as logging in as the customer); otherwise `403`. `send_reset_link` (the link goes to the customer) stays allowed with `customers.manage`.

- **Password change ends access.** Any password set or reset by staff (`POST .../password`, including `send_reset_link` redemption) deletes all sessions and API tokens of that user. Reset links are single use and are built only from the configured panel URL (see `docs/api/auth.md`).
- **Reseller permissions on hosting areas.** See `docs/api/auth.md` (section "Reseller permission map") for which privilege a reseller needs on each `/api/accounts/:id/**` area.
