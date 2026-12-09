-- mailops module: spam filter, deliverability (DKIM/SPF/DMARC), delivery tracking, queue helpers, outbound limits.
-- Idempotent (CREATE ... IF NOT EXISTS). DKIM private keys are NEVER stored here (files only).

-- Spam filter settings. target: '' = whole account, '@domain' = one domain, 'local@domain' = one mailbox.
CREATE TABLE IF NOT EXISTS mailops_spam_settings (
  id                INTEGER PRIMARY KEY,
  account_id        INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  target            TEXT NOT NULL DEFAULT '' COLLATE NOCASE,
  enabled           INTEGER NOT NULL DEFAULT 1,
  threshold         REAL NOT NULL DEFAULT 6,
  move_to_junk      INTEGER NOT NULL DEFAULT 1,
  auto_delete       INTEGER NOT NULL DEFAULT 0,
  auto_delete_score REAL NOT NULL DEFAULT 15,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at        TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (account_id, target)
);

-- Allow / deny lists (account wide). pattern: 'user@example.com' or '@example.com' (whole domain).
CREATE TABLE IF NOT EXISTS mailops_spam_lists (
  id          INTEGER PRIMARY KEY,
  account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('allow', 'deny')),
  pattern     TEXT NOT NULL COLLATE NOCASE,
  note        TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (account_id, pattern)
);

-- DKIM keys per domain. status: active (signing), retired (old key kept in DNS for the grace period), pending (unused).
CREATE TABLE IF NOT EXISTS mailops_dkim_keys (
  id            INTEGER PRIMARY KEY,
  account_id    INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  domain_id     INTEGER REFERENCES domains(id) ON DELETE CASCADE,
  domain        TEXT NOT NULL COLLATE NOCASE,
  selector      TEXT NOT NULL,
  bits          INTEGER NOT NULL DEFAULT 2048,
  public_key    TEXT NOT NULL,
  dns_value     TEXT NOT NULL,
  key_path      TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired', 'pending')),
  published     INTEGER NOT NULL DEFAULT 0,
  retire_after  TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (domain, selector)
);
CREATE INDEX IF NOT EXISTS idx_mailops_dkim_account ON mailops_dkim_keys(account_id);

-- SPF / DMARC builder configuration per domain (JSON), what was last published.
CREATE TABLE IF NOT EXISTS mailops_domain_settings (
  domain_id       INTEGER PRIMARY KEY REFERENCES domains(id) ON DELETE CASCADE,
  account_id      INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  domain          TEXT NOT NULL COLLATE NOCASE,
  spf             TEXT NOT NULL DEFAULT '{}',
  dmarc           TEXT NOT NULL DEFAULT '{}',
  spf_value       TEXT,
  dmarc_value     TEXT,
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Delivery log, one row per (queue id, recipient), parsed from the Postfix mail log.
CREATE TABLE IF NOT EXISTS mailops_deliveries (
  id                   INTEGER PRIMARY KEY,
  queue_id             TEXT NOT NULL,
  message_id           TEXT,
  logged_at            TEXT NOT NULL,
  direction            TEXT NOT NULL DEFAULT 'outbound' CHECK (direction IN ('inbound', 'outbound', 'local')),
  sender               TEXT,
  recipient            TEXT NOT NULL,
  orig_to              TEXT,
  sender_domain        TEXT,
  recipient_domain     TEXT,
  sender_account_id    INTEGER,
  recipient_account_id INTEGER,
  status               TEXT NOT NULL CHECK (status IN ('sent', 'deferred', 'bounced', 'rejected', 'expired')),
  relay                TEXT,
  delay_s              REAL,
  dsn                  TEXT,
  reason               TEXT,
  size                 INTEGER,
  attempts             INTEGER NOT NULL DEFAULT 1,
  UNIQUE (queue_id, recipient)
);
CREATE INDEX IF NOT EXISTS idx_mailops_deliveries_time ON mailops_deliveries(logged_at);
CREATE INDEX IF NOT EXISTS idx_mailops_deliveries_sacc ON mailops_deliveries(sender_account_id, logged_at);
CREATE INDEX IF NOT EXISTS idx_mailops_deliveries_racc ON mailops_deliveries(recipient_account_id, logged_at);

-- Per queue-id facts from "from=<...>, size=" and "message-id=" lines (kept for a few days).
CREATE TABLE IF NOT EXISTS mailops_messages (
  queue_id    TEXT PRIMARY KEY,
  sender      TEXT,
  size        INTEGER,
  message_id  TEXT,
  seen_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Small key/value state (log read offset, simulator clock, last apply result).
CREATE TABLE IF NOT EXISTS mailops_state (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);

-- Outbound sending limit overrides (mails per hour). scope 'mailbox' -> target user@domain, 'domain' -> target domain.
CREATE TABLE IF NOT EXISTS mailops_limit_overrides (
  id          INTEGER PRIMARY KEY,
  scope       TEXT NOT NULL CHECK (scope IN ('mailbox', 'domain')),
  target      TEXT NOT NULL COLLATE NOCASE,
  per_hour    INTEGER NOT NULL DEFAULT 0,   -- 0 = unlimited
  note        TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (scope, target)
);

-- Mail queue used only in sim mode (the Linux queue is read with postqueue -j).
CREATE TABLE IF NOT EXISTS mailops_sim_queue (
  queue_id      TEXT PRIMARY KEY,
  queue_name    TEXT NOT NULL DEFAULT 'deferred',
  arrival_time  INTEGER NOT NULL,
  size          INTEGER NOT NULL DEFAULT 2048,
  sender        TEXT NOT NULL,
  recipients    TEXT NOT NULL DEFAULT '[]',
  body          TEXT NOT NULL DEFAULT ''
);
