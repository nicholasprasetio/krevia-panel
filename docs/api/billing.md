# Module `billing` — Invoices, payments, renewal automation & overdue suspension

Server module `server/src/modules/billing/`. All paths are prefixed with `/api`. Auth: session cookie `kp_sid` or `Authorization: Bearer kp_...`.
JSON in/out, except the two upload endpoints (`multipart/form-data`) and the HTML/CSV/image downloads. Messages are bilingual and resolved server-side.

## Conventions

- **Money** is an integer in IDR (no decimals, never floats). Format in the UI as `Rp 1.500.000`. `tax_rate` is a percent number (`11`, `1.1`); stored as basis points.
- **Dates**: invoice dates (`issue_date`, `due_date`, `period_*`, `paid_date`) are `YYYY-MM-DD` in the server timezone (`server.timezone`, default `Asia/Jakarta`). Timestamps (`paid_at`, `created_at`) are `YYYY-MM-DD HH:MM:SS` UTC.
- **Lists**: `?page=1&perPage=25&search=&sort=&order=asc|desc&status=` -> `{ items, total, page, perPage, pages }`.
- **Errors**: `{ "error": { "code", "message", "fields"? } }`. 400 validation (`code: "validation"`, with `fields` keyed by the request's input name, messages localized to the request locale; this covers schema errors **and** the rules below, so the UI can mark the input: `due_date` in the past on create / before `issue_date` on edit, `discount` > subtotal, `amount` > balance (mark-paid, proof upload, approve) or > refundable (refund), `period.end` not after `period.start`, `account_id` of another customer or missing for a `period`, `paid_date` in the future, `terminate_after_days` <= `suspend_after_days` (settings)), 401, 403 (wrong role / missing `billing.manage`), 404 (invoice not visible to the caller — also used for a customer asking for somebody else's invoice), 409 (wrong state), 429 (too many pending proofs).
- **Read-only API tokens** may call every `GET`; other methods answer 403 (core rule). **Account-scoped API tokens** (`api_tokens.account_id`) only see invoices of that hosting account: lists, summary and payments are narrowed to it, any other invoice answers 404, and `/accounts/<other>/billing*` answers 403 (core `loadAccount`). Every mutation is audited as `billing.*` (see the end).
- **Invoice number**: `<prefix>-<year>-<6 digits>` e.g. `INV-2026-000123`. The counter restarts every year; prefix and padding are settings.
- **Suspended hosting accounts can still pay**: no billing route is blocked by `423`; the customer must always be able to see invoices and upload proofs.

### Permission / settings

| Item | Key | Notes |
|---|---|---|
| Reseller privilege | `billing.manage` | Default on for new resellers (admins). Needed for every `/admin/billing/*` call except the super-admin-only ones. Super admin always passes. |
| Panel setting | `billing` | `GET/PUT /admin/billing/settings` (super admin writes). Applies to the whole panel, resellers included. |
| Payment profile | per seller | Server owner (`owner_id 0`) and each reseller keep their own company details, bank accounts, QRIS image. Customers see the profile of their seller (`invoice.reseller_id`, `null` = server owner). |

**Scope**: super admin sees all invoices; a reseller sees `billing_invoices.reseller_id = own id` (his customers' invoices); a customer sees own invoices (`customer_id`), never drafts. A reseller creating an invoice for a customer of somebody else answers 404.

**Settings** (`billing`):

| Field | Default | Meaning |
|---|---|---|
| `invoice_prefix` | `INV` | 1-10 letters/digits |
| `number_padding` | 6 | 3-10 |
| `currency` | `IDR` | fixed |
| `tax_enabled` / `tax_rate` / `tax_label` | true / 11 / `PPN` | rate 0-100, max 2 decimals |
| `tax_inclusive` | false | true = item prices already contain tax; tax is extracted from the total instead of added |
| `due_days` | 7 | days from issue to due for manual invoices without `due_date` (0-90) |
| `auto_renewal_invoices` | true | timer creates renewal invoices |
| `renewal_days_before` | 14 | create the renewal invoice N days before `accounts.next_due_date` (0-90) |
| `send_emails` | true | email next to the in-app notification |
| `reminders_before` | `[7,3,1]` | days before due (0-60, max 10 values, sorted desc) |
| `reminders_after` | `[1,3,7]` | days after due (1-365) |
| `auto_suspend` / `suspend_after_days` | true / 3 | suspend when an invoice is N days overdue (1-365) |
| `auto_unsuspend` | true | lift a billing suspension when payment is confirmed |
| `terminate_enabled` / `terminate_after_days` | **false** / 30 | really deletes the account (core `terminateAccount`). `terminate_after_days` must be `> suspend_after_days` when enabled (400 otherwise) |

## Invoice object

```jsonc
{
  "id": 41, "number": "INV-2026-000041", "kind": "manual",            // manual | renewal
  "status": "unpaid",                                                  // draft | unpaid | paid | cancelled | refunded
  "display_status": "overdue",                                         // draft | unpaid | partial | overdue | paid | cancelled | refunded (use this for badges)
  "currency": "IDR",
  "customer": { "id": 4, "name": "Andi Pratama", "username": "demo", "email": "…" },   // snapshot taken at creation
  "account": { "id": 1, "username": "kreviademo", "primary_domain": "krevia-demo.id" } | null,
  "reseller_id": null,
  "subtotal": 250000, "discount": 10000, "tax_rate": 11, "tax_inclusive": false, "tax_label": "PPN", "tax": 26400, "total": 266400,
  "amount_paid": 0, "refunded": 0, "balance": 266400,                  // balance > 0 only while status = unpaid
  "issue_date": "2026-12-08", "due_date": "2026-12-15", "days_overdue": 0,
  "paid_at": null, "cancelled_at": null, "cancel_reason": null,
  "period_start": "2026-12-20", "period_end": "2027-01-20", "billing_cycle": "monthly",   // set on renewals / invoices that extend an account
  "notes": "Visible to the customer",
  "bill_from": { "company_name": "…", "legal_address": "…", "npwp": "…", "email": "…", "phone": "…" },
  "bill_to": { "name": "…", "username": "…", "email": "…", "company": "", "address": "", "phone": "" },
  "pending_proofs": 1, "created_at": "…", "updated_at": "…",
  // only with detail calls:
  "items": [ { "id": 1, "description": "Setup", "quantity": 2, "unit_price": 100000, "amount": 200000 } ],
  "payments": [ /* Payment objects */ ],
  // staff only:
  "internal_notes": "…", "suspend_exempt": false, "created_by": 1, "applied": false
}
```
List items have the same shape without `items`/`payments`. Customers never receive `internal_notes`, `suspend_exempt`, `created_by`, `applied`.

**Totals** (exclusive mode): `subtotal = Σ qty*unit_price`, `base = subtotal - discount`, `tax = round(base * rate/100)`, `total = base + tax`. Inclusive mode: `total = base`, `tax = round(base * rate/(100+rate))`. Invoice total must be > 0; discount ≤ subtotal.
`amount_paid` = confirmed payments, `refunded` = confirmed refunds. An invoice becomes `paid` the moment `amount_paid >= total`.

## Payment object

```jsonc
{ "id": 9, "invoice_id": 41, "kind": "payment",            // payment | refund
  "status": "pending",                                      // pending | confirmed | rejected | cancelled
  "amount": 266400, "method": "bank_transfer",              // bank_transfer | qris | ewallet | cash | other
  "reference": "TRX123", "sender_name": "Andi", "bank": "BCA", "paid_date": "2026-12-08", "note": null,
  "has_proof": true, "proof_name": "bukti.png", "proof_mime": "image/png", "proof_size": 48210,
  "reject_reason": null, "reviewed_at": null, "created_at": "…",
  "submitted_by": 4, "reviewed_by": null }                  // submitted_by / reviewed_by: staff calls only
```

## Customer endpoints (any logged-in customer; staff use the admin endpoints)

| Method + path | Body / query | Response |
|---|---|---|
| `GET /me/billing/summary` | – | `{ unpaid_count, unpaid_total, overdue_count, overdue_total, outstanding_total, paid_count, paid_total, pending_proofs, next_invoice: Invoice \| null }` |
| `GET /me/billing/invoices` | list query + `status=open\|unpaid\|partial\|overdue\|paid\|cancelled\|refunded\|pending_proof`, `kind=manual\|renewal`, `accountId`, `from`, `to` (issue date), `sort=number\|issue_date\|due_date\|total\|status\|created_at` | paginated Invoice list (drafts never shown). `search` matches number, account username/domain, notes |
| `GET /me/billing/invoices/:id` | – | Invoice with `items`, `payments`, `payment_info` (below), `print_url`. Foreign/draft -> 404 |
| `GET /me/billing/payment-info?invoiceId=` | – | `{ company_name, email, phone, instructions, bank_accounts: [{ id, bank, account_number, account_name, branch, note }], has_qris, qris_url, methods }` — the seller's active bank accounts |
| `GET /me/billing/qris?invoiceId=` | – | the seller's QRIS image (`image/png\|jpeg\|webp`), 404 when none |
| `POST /me/billing/invoices/:id/proofs` | `multipart/form-data`: `file` (**required**, png/jpg/webp/pdf, ≤ 5 MB, content is sniffed), optional text fields `amount` (int, default = balance, ≤ balance), `method`, `bank`, `sender_name`, `reference`, `paid_date` (≤ today), `note` | `201` Payment (`status: "pending"`). The seller is notified. Max 5 pending proofs per invoice (429). Invoice must be `unpaid` (409) |
| `GET /me/billing/payments` | list query, `status=` | paginated payments of own invoices, each with `invoice_number` |
| `DELETE /me/billing/payments/:id` | – | `{ ok: true }` — withdraw an own **pending** proof (file deleted); 409 when already processed |
| `GET /billing/invoices/:id/print` | `?lang=id\|en` (default user locale), `?print=1` opens the print dialog, `?download=1` | printable self-contained **HTML** (company details from the seller profile, items, PPN, status stamp, bank accounts and QRIS as inline data URI when unpaid). Customer: own invoices; staff: invoices in scope. Open it in a new tab/iframe (cookie auth); strict CSP |
| `GET /billing/payments/:id/proof` | `?inline=1` (images only) | the proof file (`nosniff`, CSP sandbox). Owner customer or staff in scope, else 404 |
| `GET /accounts/:accountId/billing` | – | hosting tile: `{ account: { id, username, primary_domain, status, suspend_reason, next_due_date, billing_cycle }, package: { id, name } \| null, renewal_price, renewal_tax, summary: <as /me/billing/summary for this account>, recent: Invoice[5] }`. `loadAccount` rules (foreign -> 404); works for suspended accounts |
| `GET /accounts/:accountId/billing/invoices` | list query | paginated invoices of that account |

## Staff endpoints (`billing.manage`; `*` = super admin only)

| Method + path | Body / query | Response |
|---|---|---|
| `GET /admin/billing/stats` | – | summary (as above, scoped) + `draft_count`, `suspended_for_billing`, `this_month`, `last_month` (MonthRow), `growth_pct` |
| `GET /admin/billing/invoices` | as customer list + `customerId`, `resellerId` (super admin), `status=pending_proof\|draft…` | paginated Invoice list (staff fields) |
| `POST /admin/billing/invoices` | `{ customer_id, account_id?, items: [{ description (≤200), quantity (1-9999, default 1), unit_price (int ≥ 0) }] (1-50), discount?=0, due_date?, draft?=false, send?=true, notes?, internal_notes?, suspend_exempt?=false, period?: { start, end } }` | `201` full Invoice. `customer_id` must be a customer you manage; `account_id` must belong to that customer. `period` (needs `account_id`) makes a successful payment move `accounts.next_due_date` to `period.end`. `due_date` default = today + `due_days`, not in the past unless draft. `draft` = hidden from the customer, no email. `send` = notify the customer |
| `GET /admin/billing/invoices/:id` | – | full Invoice + `reminders: [{ kind, threshold, sent_at }]`, `log: [{ action, message, created_at }]` |
| `PATCH /admin/billing/invoices/:id` | any of `items`, `discount`, `due_date`, `notes`, `internal_notes`, `suspend_exempt` | full Invoice. `items/discount/due_date` only for `draft`/`unpaid` (409 otherwise; the new total may not drop below `amount_paid`). Changing `due_date` restarts the reminders. `due_date` before `issue_date` -> 400. All changes are applied in one transaction. When the invoice is unpaid and `due_date` changes or `suspend_exempt` becomes `true`, a billing suspension of its account is lifted if nothing overdue remains (audit details then contain `unsuspended: true`). Cancelled/refunded invoices are frozen (409) |
| `DELETE /admin/billing/invoices/:id` | – | `{ ok: true }` — drafts only (409 otherwise) |
| `POST /admin/billing/invoices/:id/issue` | `{ send?=true }` | draft -> unpaid; `issue_date` = today (due date shifted when it would be in the past); full Invoice |
| `POST /admin/billing/invoices/:id/send` | – | re-sends the invoice/reminder notification + email (unpaid only) -> `{ ok: true }` |
| `POST /admin/billing/invoices/:id/mark-paid` | `{ amount?=balance, method?="bank_transfer", reference?, sender_name?, bank?, paid_date?, note? }` | `{ invoice, payment, extended_to: "YYYY-MM-DD" \| null, unsuspended: bool }`. Partial amounts are allowed (invoice stays `unpaid`, `display_status: "partial"`); amount > balance -> 400; not unpaid -> 409 |
| `POST /admin/billing/invoices/:id/cancel` | `{ reason? }` | full Invoice (`status: "cancelled"`). Only draft/unpaid **without** payments (409); pending proofs are rejected; customer is notified |
| `POST /admin/billing/invoices/:id/refund` | `{ amount?=refundable, reason (3-300, required), method?, reference? }` | `{ invoice, payment }` (`payment.kind: "refund"`). Paid invoices only; becomes `status: "refunded"` once everything is refunded. A refund is a note: it does **not** revert `next_due_date` or suspend the account |
| `GET /admin/billing/payments` | list query, `status=pending\|confirmed\|rejected\|cancelled`, `kind=payment\|refund`, `invoiceId`; `search` = number/customer/reference/sender | paginated payments (pending first) with `invoice_number`, `invoice_total`, `customer_name`, `account_id` |
| `POST /admin/billing/payments/:id/approve` | `{ amount?=proof amount, note? }` | `{ payment, invoice, extended_to, unsuspended }`. Pending only (409), amount ≤ balance |
| `POST /admin/billing/payments/:id/reject` | `{ reason }` (3-300) | `{ payment }`; the customer is notified with the reason and may upload again |
| `GET /admin/billing/customers?search=` | – | `{ items: [{ id, name, username, email, company, accounts: [{ id, username, primary_domain, status, billing_cycle, next_due_date, package }] }] }` (≤ 30; picker for the create form) |
| `GET /admin/billing/renewals?days=30` | – | `{ items: [{ account_id, username, primary_domain, owner_name, package, billing_cycle, next_due_date, days_until_due, price, period_end, invoice: { id, number, status } \| null, will_invoice_on }] }` — active accounts due within N days |
| `GET /admin/billing/suspensions` | – | `{ items: [{ id, account_id, username, primary_domain, account_status, invoice_id, invoice_number, suspended_at }] }` — open suspensions caused by billing (scoped) |
| `POST /admin/billing/automation/run` `*` | `{ dry_run?=false }` | `dry_run: true` -> `200` AutomationReport (preview, changes nothing). Otherwise `202 { job: { id, type: "billing.automation", title, status, progress, message, log, result, error, … } }` — poll `GET /api/jobs/:id`; when `status: "done"`, `result` is the AutomationReport. 409 while a run is active or a `billing.automation` job is queued/running |
| `GET /admin/billing/automation/log` `*` | list query | paginated `{ id, action, invoice_id, account_id, message, created_at }` |
| `GET /admin/billing/settings` | – | settings + `defaults` (read-only for resellers) |
| `PUT /admin/billing/settings` `*` | any subset of the settings above | settings + `defaults` (400 with `fields` on invalid input) |
| `GET /admin/billing/profile` | – | own payment profile: `{ owner_id, company_name, legal_address, npwp, email, phone, instructions, footer_note, bank_accounts: [{ id, bank, account_number, account_name, branch, note, active }], qris: { name, mime, size, uploaded_at, url } \| null }`. Super admin = server owner profile, reseller = own |
| `PUT /admin/billing/profile` | any of the text fields; `bank_accounts` (≤ 10, **replaces the list**; send existing `id`s to keep them) | profile. `account_number`: 3-34 of `0-9A-Za-z .-`; `npwp`: digits, dots, dashes. Empty company/email fall back to branding (server owner) or the reseller's user record |
| `POST /admin/billing/profile/qris` | `multipart/form-data` `file` (png/jpg/webp ≤ 2 MB, content sniffed) | `201` profile (replaces the previous image) |
| `GET /admin/billing/profile/qris` · `DELETE …` | – | the image · `{ ok: true }` (404 when none) |
| `GET /admin/billing/reports/revenue` | `?months=12` (1-36), `?format=csv` | see below |

AutomationReport: `{ today, dry_run, renewals: [{ account_id, username, period_start, period_end, total, invoice_number }], reminders: [{ invoice_id, number, kind, days }], suspended: [{ account_id, username, invoice_number, days_overdue }], terminated: [{ account_id, username, invoice_number, days_overdue }], warnings: [string] }`.

### Revenue report

```jsonc
{ "from": "2026-01-01",
  "months": [ { "month": "2026-12", "invoiced_count": 4, "invoiced_total": 1200000, "paid_total": 980000, "refunded_total": 0, "net_total": 980000, "tax_total": 97000 } ],   // zero-filled, oldest first
  "totals": { "invoiced_total", "invoiced_count", "paid_total", "refunded_total", "net_total", "tax_total" },
  "this_month": MonthRow, "last_month": MonthRow | null, "growth_pct": 12.5 | null,
  "by_method": [ { "method": "bank_transfer", "total": 5000000, "count": 20 } ],
  "top_customers": [ { "customer_id": 4, "name": "Andi Pratama", "total": 2400000 } ],
  "outstanding_total": 3200000, "overdue_total": 800000, "overdue_count": 2 }
```
`paid_total`/`refunded_total` are cash basis by payment `paid_date`; `invoiced_*` by `issue_date` (excluding drafts/cancelled); `tax_total` by the month an invoice was paid. Scoped like invoices. CSV columns: `month,invoiced_count,invoiced_total,paid_total,refunded_total,net_total,tax_total`.

## Automation (timer `billing-automation`, hourly, also at boot; same code as the `billing.automation` job started by `POST /admin/billing/automation/run`)

Every step is idempotent — a second run changes nothing. Notifications are in-app (`notifications`) + email (`sendMail`) in the customer's locale.

1. **Renewal invoices** — for every `active` account with `next_due_date` and a package: when `next_due_date - today <= renewal_days_before` and no `renewal` invoice exists for `(account, period_start = next_due_date)` (unique index), create one: price = package `price_monthly × months` (`yearly` uses `price_yearly` when set, `biennially` = 2 × yearly), plus tax; period `next_due_date .. +cycle`; `due_date = next_due_date` (or today + `due_days` when it already passed); `reseller_id` = account's reseller. Cycles: `monthly` 1, `quarterly` 3, `semiannually` 6, `yearly`/`annually` 12, `biennially` 24; unknown cycle -> warning, price 0 -> skipped. Cancelled renewals are **not** regenerated.
2. **Reminders** — unpaid invoices: one "before" reminder per threshold in `reminders_before` (the smallest satisfied threshold is mailed, larger ones are marked sent), one "after" per `reminders_after`. Stored in `billing_reminders`. Invoices issued today get no reminder (the "new invoice" mail covers it).
3. **Auto-suspend** — `auto_suspend` and an unpaid invoice (not `suspend_exempt`) overdue ≥ `suspend_after_days`, account `active`: core `suspendAccount(account, "Tagihan INV-… belum dibayar (jatuh tempo YYYY-MM-DD)")`, a row in `billing_suspensions` (written before the suspend call so a payment can always lift it; closed as `failed` if the account did not end up suspended), notification to the customer and the seller.
4. **Unsuspend on payment** — when an invoice becomes `paid` (or is cancelled) and `auto_unsuspend`: if the account has an **open billing suspension** and no other overdue (≥ threshold, non-exempt) unpaid invoice remains, core `unsuspendAccount`. Accounts suspended manually by staff are never unsuspended by billing. A manual unsuspend closes the billing record.
5. **Terminate (optional, `terminate_enabled`, default off)** — a billing-suspended account whose invoice is overdue ≥ `terminate_after_days` is deleted with core `terminateAccount`. 7 days before, a warning mail goes out once. Invoices stay (with `account_username`/`account_domain` snapshot); unpaid ones are cancelled by the `account.deleting` hook.
6. **Settlement of a paid invoice** (also used by mark-paid and approve): `accounts.next_due_date = max(current, period_end)` — applied exactly once (`applied_at`).

Hooks: `account.deleting` (cancel open invoices / pending proofs of that account, close suspension records), `account.unsuspended` (close billing suspension records).

## Linux requirements

No extra daemons: invoices and payments live in the panel database; suspension uses the core (`usermod --lock`, `pkill`, nginx rebuild).

| Item | Detail |
|---|---|
| apt packages | `logrotate` (installed by default on Ubuntu). Optional `clamav-daemon` (`clamdscan` is used on uploads when present; infected file -> 400; scanner down -> upload accepted) |
| Directories (created by the panel at start, root) | `/var/lib/krevia/billing/invoices/<year>/` (0750), `/var/log/krevia/` (left alone when it exists - the installer owns it: root:adm 0751; a missing one is created root:adm 0751) |
| Files written | `/var/lib/krevia/billing/invoices/<year>/<number>.html` (0640) — immutable-style HTML copy written when an invoice is issued, paid, cancelled or refunded; `/var/log/krevia/billing.log` (append: `YYYY-MM-DD HH:MM:SS <action> invoice=<id> account=<id> <message>`); `/etc/logrotate.d/krevia-billing` (weekly, rotate 12, compress, `create 0640 root adm`) |
| Uploads (outside web roots, never served by nginx) | `<KP_DATA_DIR>/billing/proofs/<invoiceId>-<random>.<ext>` and `<KP_DATA_DIR>/billing/qris/<owner>-<random>.<ext>`, dirs 0700, files 0600. Only streamed through the authorised routes. Include `<KP_DATA_DIR>/billing/` in panel backups |
| Commands run | `logrotate --debug /etc/logrotate.d/krevia-billing` (only when the file content changed; the previous file is restored if it fails), `clamdscan --no-summary --fdpass -- <file>` (when installed). Suspension/unsuspension/termination run through core: `usermod --lock/--unlock`, `pkill -KILL -u`, `userdel --remove` |
| Services | none. The in-process timer needs the panel running (hourly). Panel timezone: set `server.timezone` (default `Asia/Jakarta`) so due dates roll over at local midnight |
| Mail | invoices/reminders use the core mail transport (`mail` setting). Set a working SMTP/sendmail transport so customers receive them |
| nginx / reverse proxy | allow request bodies ≥ 6 MB on `/api/me/billing/invoices/*/proofs` (5 MB file + fields) and ≥ 3 MB on `/api/admin/billing/profile/qris` |
| Firewall | none beyond the panel port |
| One-time installer steps | create the two directories above (the panel also does it), make sure `logrotate` exists; nothing else |

## Sim mode

- Everything works from the panel DB. Files go to the sandbox: `data/sandbox/var/lib/krevia/billing/invoices/…`, `data/sandbox/var/log/krevia/billing.log`, `data/sandbox/etc/logrotate.d/krevia-billing`. Uploads use the real `<dataDir>/billing/…` folders.
- `logrotate`, `clamdscan` and the core suspend/unsuspend commands are only recorded in `system_commands` (`usermod --lock` etc.).
- Emails go to the core outbox when the mail transport is `outbox`.
- Demo seed (`seed()`): payment profiles (server owner with BCA/Mandiri/BRI, first reseller with BNI), ~a year of paid renewal and manual invoices for every demo account (revenue chart filled), and for `kreviademo`: a pending proof, an unpaid invoice due in 5 days and a 1-day-overdue invoice marked `suspend_exempt` so the demo never gets suspended.

## Audit actions

`billing.invoice.create|update|delete|issue|send|mark_paid|cancel|refund|renewal`, `billing.payment.approve|reject`, `billing.proof.upload|withdraw`, `billing.account.extend|suspend|unsuspend|terminate`, `billing.automation.run|preview`, `billing.settings.update`, `billing.profile.update|qris_upload|qris_delete`, `billing.logrotate.failed`.
