# Module `me` — Profile, security & developer settings

Server module `server/src/modules/me/` (`index.ts`, `service.ts`, `seed.ts`, `schema.sql`). Personal area `/account/...` of **every role** (super admin, admin/reseller, customer). All paths are prefixed with `/api`.
Auth: session cookie `kp_sid`, or `Authorization: Bearer kp_...` (API token) where noted. Mutations need the usual core conventions (`content-type: application/json`, `x-kp-client`). Messages are bilingual: `error.message` / `message` follow the user locale.

## Conventions

- **Errors**: `{ "error": { "code": "validation|bad_request|unauthorized|forbidden|not_found|conflict|limit_reached|account_suspended|too_many_requests", "message": "<localized>", "fields"?: { "<field>": "<localized message>" } } }`. Field errors (`400 validation`) are keyed by the request property name (nested: `email.billing`).
- **Auth classes** (column "Auth" below):
  - `any` — session or API token (a read-only token may only call GET).
  - `session` — **browser session only**: refused with **403** for API tokens and while impersonating ("masuk sebagai"). Used for everything security-sensitive.
- **Re-authentication & throttle**: sensitive actions re-check the current password and/or a TOTP/recovery code. After **5 wrong attempts in 15 minutes** (table `me_reauth_failures`) every re-auth action returns **429** `too_many_requests` until the window passes; a success clears the counter.
- **Lists**: `?page=1&perPage=25&search=` -> `{ items, total, page, perPage, pages }`.
- **Audit actions** (all mutations): `me.profile.update`, `me.preferences`, `me.password.change`, `me.2fa.setup|enable|disable|recovery_regenerate`, `me.sessions.revoke|revoke_others`, `me.token.create|update|revoke`, `me.notifications.read_all|delete|clear` (only when something changed), `me.notification_prefs`.
- **Security alerts**: password change, e-mail change (also sent to the OLD address), 2FA on/off/regenerate and token creation create an in-app notification (`/account/security`) and an e-mail via core `sendMail` (category `security`, cannot be muted; e-mail failure never blocks the action).
- **Rate limits** (per IP): password 15/min, 2FA actions 20/min, token create 30/min.

## Endpoints

### Profile & preferences

| Method + path | Auth | Request | Response |
|---|---|---|---|
| `GET /me` | any | – | `{ user: PublicUser, unread_notifications }` (`PublicUser` = core `publicUser()`: id, username, email, name, role, locale, theme, phone, company, address, totp_enabled, permissions…; never hashes/secrets) |
| `PATCH /me/profile` | any (`session` when `email` changes) | `{ name?(2–100), email?, phone?(digits, +, space, ()-. , ≤30), company?(≤120), address?(≤500), current_password? }` – empty string/`null` clears phone/company/address | `{ user }`. Changing `email` **requires** a browser session and `current_password` (400 `fields.current_password` if missing/wrong, counts toward the re-auth throttle), then **409 `conflict`** with `fields.email` if another user already has that address (case-insensitive; checked only after re-authentication so it is no enumeration oracle). Alerts the old and new address. 400 if nothing changes (same values are ignored) |
| `PATCH /me/preferences` | any | `{ locale?: "id"\|"en", theme?: "light"\|"dark"\|"system" }` (at least one) | `{ locale, theme }` (current values). Used by the web shell on every toggle |

### Password

| Method + path | Auth | Request | Response |
|---|---|---|---|
| `POST /me/password` | session | `{ current_password, new_password, sign_out_others?: true }` | `{ ok: true, signed_out_sessions, message }`. Rules: ≥ `security.min_password_length` (min 8) + core password policy; must differ from current; must not contain the username (if ≥ 4 chars). Resets `failed_logins`/lock, sets `password_changed_at`. `sign_out_others` (default true) deletes all other sessions of the user. Errors: `400 fields.current_password` (wrong), `400 fields.new_password`, 429 throttle |

### Two-factor (TOTP, RFC 6238: SHA-1, 6 digits, 30 s, ±1 step)

| Method + path | Auth | Request | Response |
|---|---|---|---|
| `GET /me/2fa` | any | – | `{ enabled, pending_setup, enabled_at, recovery_codes_remaining, recovery_generated_at, required_by_policy }` (`required_by_policy` = staff role and setting `security.require_2fa_staff`) |
| `POST /me/2fa/setup` | session | `{}` | `{ secret (base32), otpauth_uri, qr_data_url ("data:image/png;base64,…", 240 px), issuer, account_label }`. Stores the secret but 2FA stays **off** until `enable`; calling again replaces a pending secret. 409 if 2FA already on |
| `POST /me/2fa/enable` | session | `{ password, code: "123456" }` (current password + 6-digit TOTP, one space allowed) | `{ enabled: true, recovery_codes: string[10] ("xxxxx-xxxxx"), message }` – **shown once**. 400 `fields.password` wrong password; 400 `fields.code` wrong code (recovery codes not accepted here); 400 if no setup; 409 if already on; 429 throttle |
| `POST /me/2fa/recovery-codes` | session | `{ password, code }` (`code` = TOTP or a recovery code) | `{ recovery_codes: string[10] }` – replaces all old codes. 400 `fields.password` / `fields.code` |
| `POST /me/2fa/disable` | session | `{ password, code }` (TOTP or recovery code) | `{ enabled: false }`. Clears secret + codes. 403 when staff 2FA is mandated by policy; 400 if not enabled |

Login flow (module `auth`, unchanged): after `POST /auth/login` returns `{ mfaRequired: true }` the pending session may only call `POST /auth/2fa { code }` (TOTP, or a recovery code which is consumed). Recovery codes are stored as `sha256(lowercase(code without spaces/dashes))` JSON array in `users.recovery_codes`; secret in `users.totp_secret`.

### Sessions

| Method + path | Auth | Request | Response |
|---|---|---|---|
| `GET /me/sessions` | any | – | `{ items: Session[], total }`, current session first. `Session` = `{ id (first 20 hex of the stored hash; not usable as a credential), current, impersonated, ip, user_agent, browser, os, device ("desktop"\|"mobile"\|"tablet"\|"api"\|"unknown"; `api` for curl/wget/python/node/Postman… user agents), label ("Chrome · Windows", the client name for `api`, "" when unknown), created_at, last_seen_at, expires_at }`. Pending-2FA and expired sessions are hidden |
| `DELETE /me/sessions/:id` | session | – | `{ ok: true }`. 404 unknown / foreign id; 400 for the current session (use `POST /auth/logout`) |
| `POST /me/sessions/revoke-others` | session | `{}` | `{ ok: true, revoked }` |

### API tokens (WHM API tokens / AdminBolt API keys)

Use: `Authorization: Bearer kp_<43 chars>` on any `/api/...` route. Token = user's own permissions, optionally narrowed: **read-only** (non-GET/HEAD → 403), **IP allowlist** (IPv4/IPv6/CIDR; mismatch → 401), **one hosting account** (other accounts → 403), **expiry**. A token never works while the owner is not `active`. Token management itself is `session`-only (tokens cannot mint or list tokens).

`Token` = `{ id, name, prefix (first 11 chars, e.g. "kp_AbCdEfGh"), read_only, ip_allowlist: string[], account: { id, username, primary_domain } | null, last_used_at, expires_at, expired, status: "active"|"expired", created_at }`

| Method + path | Auth | Request | Response |
|---|---|---|---|
| `GET /me/tokens` | session | – | `{ items: Token[], total, max: 25 }` |
| `POST /me/tokens` | session | `{ name (2–60, unique per user, case-insensitive), read_only?=false, ip_allowlist?: string[≤20], account_id?: number\|null, expires_at?: string\|null, expires_in_days?: 1–1826\|null }` (expiry formats below) | **201** `{ token: Token, secret: "kp_…" }` – the `secret` is **shown once** (only `sha256(secret)` is stored). Errors: 400 validation (bad CIDR, past/invalid/>5y expiry), 409 duplicate name, **403 `limit_reached`** (25 tokens/user), `account_id` goes through core `loadAccount(write)`: foreign account **404**, suspended account (customer owner) **423** |
| `PATCH /me/tokens/:id` | session | any of `name, read_only, ip_allowlist, account_id (null = all accounts), expires_at, expires_in_days` (`null` = never expires) | `{ token }`. 404 for other users' tokens; 400 when empty |
| `DELETE /me/tokens/:id` | session | – | `{ ok: true }` (immediate revoke) |

Expiry formats: `YYYY-MM-DD` (= end of that day, 23:59:59 UTC) or `YYYY-MM-DD[T| ]HH:MM[:SS[.mmm]]` with optional `Z`, `±HH:MM` or `±HHMM` (no offset = UTC). Impossible dates (`2027-02-31`) → 400 `fields.expires_at`; must be in the future and ≤ 5 years. `expires_at` wins over `expires_in_days`; both `null` (or `expires_at: null` alone) = never expires. Stored/returned as `"YYYY-MM-DD HH:MM:SS"` UTC. The 25-token ceiling counts expired tokens too (revoke them or wait for the cleanup timer).

### Notifications

`Notification` = `{ id, level: "info"|"success"|"warning"|"danger", title, body, link, read, read_at, created_at }` (texts are stored in the language of the event; the module never translates stored rows).

| Method + path | Auth | Request | Response |
|---|---|---|---|
| `GET /me/notifications` | any | query `unread=1`, `level=info\|success\|warning\|danger`, `search`, `page`, `perPage` (newest first) | `{ items, total, page, perPage, pages, unread }` |
| `GET /me/notifications/unread-count` | any | – | `{ unread }` (cheap, for the bell badge polling) |
| `POST /me/notifications/:id/read` | any | `{}` | `{ ok, unread }` (idempotent) |
| `POST /me/notifications/read-all` | any | `{}` | `{ ok, marked, unread: 0 }` |
| `DELETE /me/notifications/:id` | any | – | `{ ok, unread }` |
| `DELETE /me/notifications` | any | – | `{ ok, deleted }` – removes all **read** notifications |
| `GET /me/notification-preferences` | any | – | `{ categories: [{ key, label, description, email: bool, locked: bool }] }`, keys `security, billing, tickets, account, system` (localized label/description) |
| `PUT /me/notification-preferences` | any | `{ email: { billing?: bool, tickets?: bool, account?: bool, system?: bool } }` (`security` is locked: `false` -> 400 `fields["email.security"]`; unknown key -> 400) | `{ categories }` |

Other modules decide whether to send an e-mail with `import { shouldEmail } from '../me/service.ts'; shouldEmail(userId, 'billing')` (missing row = on; `security` always true). In-app notifications are always created via core `notify()`.

### Login history, activity, security overview

| Method + path | Auth | Request | Response |
|---|---|---|---|
| `GET /me/login-history` | any | `success=1\|0`, `search` (ip / user agent), `page`, `perPage` | `{ items: [{ id, ip, success, reason, reason_label, browser, os, device, label, user_agent, created_at }], total, … }`. `reason`: `ok, password_ok_mfa_pending, bad_password, bad_2fa, locked, suspended, unknown_user` (other values are returned verbatim as `reason_label`); `device` as in Sessions. Includes failed attempts recorded by username only (case-insensitive) |
| `GET /me/activity` | any | `search` (action / target), `page`, `perPage` | `{ items: [{ id, action, target, account_id, details (object), ip, impersonated (bool: done by staff via "masuk sebagai"), created_at }], total, page, perPage, pages }` – the user's own `audit_log` rows, newest first |
| `GET /me/security` | any | – | `{ two_factor: <GET /me/2fa>, password: { changed_at, age_days }, active_sessions, api_tokens (non-expired), failed_logins_30d, last_login: { at, ip }, last_successful_login: { at, ip, label }\|null, warnings: [{ code: "no_2fa"\|"few_recovery_codes"\|"old_password"\|"failed_logins"\|"many_sessions", level: "info"\|"warning"\|"danger", message }] }`. `no_2fa` is `danger` for staff, `warning` for customers |

## Permissions

No `permission` keys: every endpoint only acts on the **calling user's own** data (another user's session/token/notification id -> 404). No package feature is involved. Hosting-account restriction of a token reuses core `loadAccount(req, id, { write: true })`: customer on a foreign account **404**; reseller only for managed accounts (else 404); customer on a **suspended** account **423**.

Module hook `user.deleting`: deletes the user's API tokens and sessions (other `me_*` tables cascade by FK).
Timer `me.cleanup` (every 6 h): purge `me_reauth_failures` older than 1 day, tokens expired > 90 days, read notifications older than 180 days.

## Linux requirements

The module only uses the panel database and core helpers; it does **not** write system files, run commands or open ports.

| Item | Requirement |
|---|---|
| apt packages | none beyond the panel runtime (Node 24+; npm dependency `qrcode` is bundled in `server/package.json`) |
| Services | `chrony` (or `systemd-timesyncd`) **running**: TOTP only tolerates ±30 s clock drift (`timedatectl status` must say `System clock synchronized: yes`) |
| Mail | security alerts use core `sendMail`; set Settings > Email transport to `sendmail` (Postfix, see module `email`/`mailops`) or SMTP, otherwise mails stay in `mail_outbox` ("simulated") |
| Reverse proxy | nginx in front of the panel must pass the real client address (`proxy_set_header X-Forwarded-For $remote_addr;` and `KP_TRUST_PROXY=1`), otherwise session IPs, login history and **token IP allowlists** see `127.0.0.1` |
| Config files / commands | none written/run by this module |
| Firewall | none (panel port is owned by the platform installer) |
| One-time installer steps | none; the schema (`me_notification_prefs`, `me_user_meta`, `me_reauth_failures`) is created automatically at boot |
| Backups | tables above + core `users`, `api_tokens`, `sessions`, `notifications` are inside the panel SQLite backup |

## Sim mode (KP_MODE=sim, also demo)

Behaviour is identical to Linux mode (nothing is provisioned). Mail goes to the `mail_outbox` table (status `simulated`) unless a transport is configured; `system_commands` receives no rows from this module. Demo seed (`seed(ctx)`, idempotent — every block is skipped when rows already exist), for the first demo customer (`demo`, owner of `kreviademo`): 9 Indonesian notifications (SSL aktif, disk 82 %, login baru, pemeliharaan, pembayaran INV-2026-0142, invoice jatuh tempo, backup harian, login gagal berulang, selamat datang; 3 unread), the `system` e-mail category muted, 3 extra sessions (Chrome · Windows, Chrome · Android, Safari · iOS), 3 API tokens ("Deploy GitHub Actions" restricted to `kreviademo` + GitHub CIDR allowlist + 90-day expiry, "Monitoring Uptime" read-only with allowlist `203.0.113.0/24`, "Skrip backup lama" already expired; secrets are random and unknown), 9 login attempts (incl. 3 `bad_password` from 198.51.100.9) and 5 `me.*` audit entries. The super admin and the first admin each get 3 notifications; the super admin gets 2 extra sessions (Firefox · Linux, Edge · Windows).

## Database (`schema.sql`)

| Table | Purpose |
|---|---|
| `me_notification_prefs(user_id, category, email, updated_at)` | per-category e-mail opt-out (missing row = on) |
| `me_user_meta(user_id, totp_enabled_at, recovery_generated_at)` | 2FA bookkeeping not in core `users` |
| `me_reauth_failures(id, user_id, ip, created_at)` | throttle for password / 2FA re-authentication |

Core tables used: `users`, `sessions`, `api_tokens`, `notifications`, `login_attempts`, `audit_log`.

## Security hardening (auth review)

- **2FA policy applies to API tokens.** While `require_2fa_staff` / `require_2fa_customers` is on and the owner has no 2FA, every `Authorization: Bearer` request is refused (403 `two_factor_required`, except `/api/meta` and `/api/branding`), and `POST/PATCH /me/tokens` is refused for a session that still owes 2FA, so a token cannot be used to skip the policy. Enable 2FA first.
- **Credential changes revoke access.** `POST /me/password` (with "sign out others"), enabling, regenerating recovery codes for and disabling 2FA delete every other session of the user AND all of the user's API tokens (the current session stays). Mint new tokens afterwards.
- **TOTP replay.** A TOTP time step is accepted once per user (`users.totp_last_step`); a recovery code is consumed with a compare-and-swap.
- **Suspended accounts.** Customers and resellers are read-only on a suspended hosting account (423 on writes). Only a super admin keeps working on it (support, abuse handling).
