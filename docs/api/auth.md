# Auth API (`/api/auth/*`) - security behaviour

Routes: `GET /auth/meta`, `POST /auth/setup`, `POST /auth/login`, `POST /auth/2fa`, `POST /auth/logout`, `GET /auth/me`, forgot/reset password, impersonation (`/auth/impersonate`, `/auth/impersonate/exit`). Only the behaviour changed by the security review is listed.

`POST /auth/login` `username` may be a panel username, an email address, or (as in cPanel) the username of a hosting account, which signs in the account's customer with that customer's panel password. A matching panel username or email always wins.

## Panel URL for emailed links (A11)
Password-reset, credential and welcome mails use the **configured** panel URL only: general settings `panel.panel_url`, else the server hostname stored by the installer (`create-admin.ts --hostname`). `Origin`, `Host` and `X-Forwarded-Host` are never used. With nothing configured: sim mode may fall back to the request origin; linux mode answers **409 `panel_url_not_configured`** and sends nothing. Core: `panelBaseUrl(req)` / `configuredPanelUrl()`. A URL derived from the hostname uses the public panel port: env `KP_PANEL_PORT`, else 2087 behind nginx (unix socket; `KP_PORT` is then only the internal webhook listener), else `KP_PORT`.

## Login (A2, A10, A15)
- Failure counters are atomic (`UPDATE ... RETURNING`); attempts for one account are serialised in one queue whether they use the username or the email (at most 8 waiting, then 429).
- Unknown names run a dummy scrypt verify and are counted and locked exactly like real names (same answer, same timing class).
- Lock: failures from one address lock that address for that name. Failures from anywhere also lock the account, but only for addresses that never completed a login in the last 30 days, so a stranger cannot lock the owner out of the owner's usual addresses. Panel allow-listed IPs are never locked. Lock time = `security.lockout_minutes`, threshold `security.login_max_attempts`.

## Two-factor (A3)
Each TOTP step is accepted once per user (replay rejected); recovery codes are single use (compare-and-swap). Wrong codes are counted per pending session (the pending session is destroyed after `max(3, login_max_attempts)`) and per user (`2 x login_max_attempts` locks 2FA for `lockout_minutes`). The user's status and the staff IP allow-list are re-checked at the 2FA step.

## Sessions (A9, A12, A16)
- Absolute lifetime regardless of activity: `security.session_max_hours` (customers, default 720) and `security.staff_session_max_hours` (staff, default 168); impersonation sessions: 2 hours.
- An impersonation session ends as soon as the impersonator is suspended, IP-blocked, loses `accounts.impersonate`, no longer manages the target, or owes 2FA under the `require_2fa_staff` policy.
- `POST /auth/impersonate/:userId` needs a browser login session: API tokens get 403 (an account-scoped or read-only token must not become a full session). A staff member who owes 2FA gets 403 `two_factor_required`.
- Password change/reset and 2FA changes end the user's other sessions and API tokens (`revokeCredentials(userId, { keepSessionId })`).

## First-run setup (A13)
`POST /auth/setup` creates the super admin inside one transaction that re-checks "no users exist", so concurrent calls produce exactly one super admin (the rest get 403). Linux mode also needs the one-time setup token.

## Reseller permission map (A4)
Role `admin` needs the privilege for the route group of `/api/accounts/:id/**`; super admin is unrestricted; customers are unchanged (package features). Unregistered privileges (module not loaded) fall back to `customers.manage`.

| Route group / feature | Privilege |
|---|---|
| password | `accounts.password` |
| domains, redirects, php, subdomains, aliases | `domains.manage` |
| dns | `dns.manage` |
| email (+forwarders, filters, autoresponders) | `email.manage` |
| deliverability, spam, track-delivery | `mailops.manage` |
| databases (mysql, postgresql, remote) | `databases.manage` |
| files, ftp, privacy, indexes, hotlink, error-pages, ip | `files.ftp` |
| ssl | `ssl.manage` |
| security | `security.malware` |
| apps | `apps.manage` |
| redis, devtools (read) | `devtools.manage` |
| cron, git, node apps (writes), terminal | `devtools.terminal` |
| backups | `backups.manage` |
| metrics | `metrics.view` |
| support, billing, anything unmapped | `customers.manage` |

## Suspended accounts (A8)
Writes on a suspended hosting account answer 423 for customers and resellers; only a super admin keeps working on it.
