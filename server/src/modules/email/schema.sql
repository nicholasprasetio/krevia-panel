-- email module: mailboxes, forwarders, autoresponders, filters, routing and mailing lists.
-- Idempotent (CREATE ... IF NOT EXISTS). Passwords are stored ONLY as Dovecot {SHA512-CRYPT} hashes.

-- Per-domain mail settings (routing + default address / catch-all). Created lazily.
CREATE TABLE IF NOT EXISTS email_domains (
  id               INTEGER PRIMARY KEY,
  domain_id        INTEGER NOT NULL UNIQUE REFERENCES domains(id) ON DELETE CASCADE,
  account_id       INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  routing          TEXT NOT NULL DEFAULT 'auto' CHECK (routing IN ('auto', 'local', 'remote', 'backup')),
  detected_routing TEXT NOT NULL DEFAULT 'local' CHECK (detected_routing IN ('local', 'remote', 'backup')),
  detected_at      TEXT,
  default_action   TEXT NOT NULL DEFAULT 'reject' CHECK (default_action IN ('reject', 'forward', 'discard')),
  default_target   TEXT,
  default_message  TEXT,
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS email_mailboxes (
  id               INTEGER PRIMARY KEY,
  account_id       INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  domain_id        INTEGER NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
  domain           TEXT NOT NULL COLLATE NOCASE,
  local            TEXT NOT NULL COLLATE NOCASE,
  address          TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash    TEXT NOT NULL,
  quota_mb         INTEGER NOT NULL DEFAULT 1024,          -- 0 = unlimited
  login_enabled    INTEGER NOT NULL DEFAULT 1,
  incoming_enabled INTEGER NOT NULL DEFAULT 1,
  outgoing_enabled INTEGER NOT NULL DEFAULT 1,
  usage_bytes      INTEGER NOT NULL DEFAULT 0,
  message_count    INTEGER NOT NULL DEFAULT 0,
  usage_updated_at TEXT,
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_email_mailboxes_account ON email_mailboxes(account_id);
CREATE INDEX IF NOT EXISTS idx_email_mailboxes_domain ON email_mailboxes(domain_id);

-- Address forwarders (source "local@domain") and domain forwarders (source "@domain").
CREATE TABLE IF NOT EXISTS email_forwarders (
  id            INTEGER PRIMARY KEY,
  account_id    INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  domain_id     INTEGER NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
  domain        TEXT NOT NULL COLLATE NOCASE,
  local         TEXT NOT NULL DEFAULT '' COLLATE NOCASE,   -- '' = whole domain
  address       TEXT NOT NULL UNIQUE COLLATE NOCASE,       -- local@domain or @domain
  destinations  TEXT NOT NULL DEFAULT '[]',                -- JSON array of addresses; domain forwarder: ["@other.tld"]
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_email_forwarders_account ON email_forwarders(account_id);

CREATE TABLE IF NOT EXISTS email_autoresponders (
  id            INTEGER PRIMARY KEY,
  account_id    INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  mailbox_id    INTEGER NOT NULL UNIQUE REFERENCES email_mailboxes(id) ON DELETE CASCADE,
  enabled       INTEGER NOT NULL DEFAULT 1,
  subject       TEXT NOT NULL,
  body          TEXT NOT NULL,
  interval_days INTEGER NOT NULL DEFAULT 1,
  start_at      TEXT,                                      -- 'YYYY-MM-DD HH:MM' in server timezone, NULL = immediately
  end_at        TEXT,                                      -- NULL = until disabled
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_email_autoresponders_account ON email_autoresponders(account_id);

CREATE TABLE IF NOT EXISTS email_filters (
  id          INTEGER PRIMARY KEY,
  account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  mailbox_id  INTEGER NOT NULL REFERENCES email_mailboxes(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  position    INTEGER NOT NULL DEFAULT 0,
  enabled     INTEGER NOT NULL DEFAULT 1,
  match_mode  TEXT NOT NULL DEFAULT 'all' CHECK (match_mode IN ('all', 'any')),
  conditions  TEXT NOT NULL DEFAULT '[]',
  actions     TEXT NOT NULL DEFAULT '[]',
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_email_filters_mailbox ON email_filters(mailbox_id, position);

-- Mailing lists are delivered through a hidden Dovecot user whose Sieve script fans the mail out.
CREATE TABLE IF NOT EXISTS email_lists (
  id             INTEGER PRIMARY KEY,
  account_id     INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  domain_id      INTEGER NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
  domain         TEXT NOT NULL COLLATE NOCASE,
  local          TEXT NOT NULL COLLATE NOCASE,
  address        TEXT NOT NULL UNIQUE COLLATE NOCASE,
  title          TEXT NOT NULL DEFAULT '',
  description    TEXT NOT NULL DEFAULT '',
  owner_email    TEXT NOT NULL,
  post_policy    TEXT NOT NULL DEFAULT 'members' CHECK (post_policy IN ('members', 'anyone', 'owner')),
  reply_to       TEXT NOT NULL DEFAULT 'list' CHECK (reply_to IN ('list', 'sender')),
  subject_prefix TEXT NOT NULL DEFAULT '',
  enabled        INTEGER NOT NULL DEFAULT 1,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_email_lists_account ON email_lists(account_id);

CREATE TABLE IF NOT EXISTS email_list_members (
  id          INTEGER PRIMARY KEY,
  list_id     INTEGER NOT NULL REFERENCES email_lists(id) ON DELETE CASCADE,
  email       TEXT NOT NULL COLLATE NOCASE,
  name        TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (list_id, email)
);
