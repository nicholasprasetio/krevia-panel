-- Billing module: invoices, payments, reminders, billing-driven suspensions, payment profiles.
-- All money is integer IDR (no decimals). Dates are YYYY-MM-DD (local panel timezone), timestamps UTC.

CREATE TABLE IF NOT EXISTS billing_invoices (
  id              INTEGER PRIMARY KEY,
  number          TEXT NOT NULL UNIQUE,
  kind            TEXT NOT NULL DEFAULT 'manual' CHECK (kind IN ('manual', 'renewal')),
  status          TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('draft', 'unpaid', 'paid', 'cancelled', 'refunded')),
  customer_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reseller_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  account_id      INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
  account_username TEXT,
  account_domain  TEXT,
  currency        TEXT NOT NULL DEFAULT 'IDR',
  subtotal        INTEGER NOT NULL DEFAULT 0,
  discount        INTEGER NOT NULL DEFAULT 0,
  tax_rate_bp     INTEGER NOT NULL DEFAULT 0,      -- basis points: 1100 = 11.00%
  tax_inclusive   INTEGER NOT NULL DEFAULT 0,
  tax_label       TEXT NOT NULL DEFAULT 'PPN',
  tax             INTEGER NOT NULL DEFAULT 0,
  total           INTEGER NOT NULL DEFAULT 0,
  amount_paid     INTEGER NOT NULL DEFAULT 0,      -- sum of confirmed payments
  refunded        INTEGER NOT NULL DEFAULT 0,      -- sum of confirmed refunds
  issue_date      TEXT NOT NULL,
  due_date        TEXT NOT NULL,
  paid_at         TEXT,
  cancelled_at    TEXT,
  period_start    TEXT,
  period_end      TEXT,
  billing_cycle   TEXT,
  applied_at      TEXT,                            -- set once the payment extended next_due_date / unsuspended
  suspend_exempt  INTEGER NOT NULL DEFAULT 0,      -- never auto-suspend because of this invoice
  notes           TEXT,                            -- visible to the customer
  internal_notes  TEXT,                            -- staff only
  cancel_reason   TEXT,
  bill_from       TEXT NOT NULL DEFAULT '{}',
  bill_to         TEXT NOT NULL DEFAULT '{}',
  created_by      INTEGER,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_billing_inv_customer ON billing_invoices(customer_id);
CREATE INDEX IF NOT EXISTS idx_billing_inv_reseller ON billing_invoices(reseller_id);
CREATE INDEX IF NOT EXISTS idx_billing_inv_account ON billing_invoices(account_id);
CREATE INDEX IF NOT EXISTS idx_billing_inv_status_due ON billing_invoices(status, due_date);
CREATE UNIQUE INDEX IF NOT EXISTS uq_billing_renewal_period ON billing_invoices(account_id, period_start)
  WHERE kind = 'renewal' AND account_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS billing_invoice_items (
  id          INTEGER PRIMARY KEY,
  invoice_id  INTEGER NOT NULL REFERENCES billing_invoices(id) ON DELETE CASCADE,
  position    INTEGER NOT NULL DEFAULT 0,
  description TEXT NOT NULL,
  quantity    INTEGER NOT NULL DEFAULT 1,
  unit_price  INTEGER NOT NULL DEFAULT 0,
  amount      INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_billing_items_invoice ON billing_invoice_items(invoice_id);

-- Payments and refunds. A customer upload creates a 'pending' payment with a proof file; staff confirm or reject it.
CREATE TABLE IF NOT EXISTS billing_payments (
  id            INTEGER PRIMARY KEY,
  invoice_id    INTEGER NOT NULL REFERENCES billing_invoices(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL DEFAULT 'payment' CHECK (kind IN ('payment', 'refund')),
  status        TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('pending', 'confirmed', 'rejected', 'cancelled')),
  amount        INTEGER NOT NULL,
  method        TEXT NOT NULL DEFAULT 'bank_transfer',
  reference     TEXT,
  sender_name   TEXT,
  bank          TEXT,
  paid_date     TEXT NOT NULL,
  note          TEXT,
  proof_stored  TEXT,
  proof_name    TEXT,
  proof_mime    TEXT,
  proof_size    INTEGER,
  submitted_by  INTEGER,
  reviewed_by   INTEGER,
  reviewed_at   TEXT,
  reject_reason TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_billing_pay_invoice ON billing_payments(invoice_id);
CREATE INDEX IF NOT EXISTS idx_billing_pay_status ON billing_payments(status, paid_date);

CREATE TABLE IF NOT EXISTS billing_reminders (
  invoice_id INTEGER NOT NULL REFERENCES billing_invoices(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('before', 'after')),
  threshold  INTEGER NOT NULL,
  sent_at    TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (invoice_id, kind, threshold)
);

-- Accounts suspended by the overdue automation (so a payment only lifts suspensions the billing module caused).
CREATE TABLE IF NOT EXISTS billing_suspensions (
  id           INTEGER PRIMARY KEY,
  account_id   INTEGER NOT NULL,
  invoice_id   INTEGER,
  suspended_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at  TEXT,
  resolution   TEXT
);
CREATE INDEX IF NOT EXISTS idx_billing_susp_account ON billing_suspensions(account_id, resolved_at);

-- Payment profile per seller: owner_id 0 = the server owner (super admin), otherwise the reseller's user id.
CREATE TABLE IF NOT EXISTS billing_profiles (
  owner_id   INTEGER PRIMARY KEY,
  data       TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS billing_counters (
  year INTEGER PRIMARY KEY,
  seq  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS billing_log (
  id         INTEGER PRIMARY KEY,
  action     TEXT NOT NULL,
  invoice_id INTEGER,
  account_id INTEGER,
  message    TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_billing_log_created ON billing_log(created_at);
