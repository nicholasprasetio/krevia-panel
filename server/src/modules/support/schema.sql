-- support: departments, tickets, replies, attachments, canned replies, announcements, knowledge base.
-- Every statement is idempotent (CREATE ... IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS support_departments (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
  description TEXT NOT NULL DEFAULT '',
  email       TEXT,                                  -- optional extra address that gets a copy of new-ticket mails
  is_active   INTEGER NOT NULL DEFAULT 1,
  is_default  INTEGER NOT NULL DEFAULT 0,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS support_tickets (
  id             INTEGER PRIMARY KEY,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,       -- requester
  account_id     INTEGER REFERENCES accounts(id) ON DELETE SET NULL,            -- related hosting account
  department_id  INTEGER REFERENCES support_departments(id) ON DELETE SET NULL,
  subject        TEXT NOT NULL,
  priority       TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  status         TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'customer-reply', 'on-hold', 'closed')),
  assignee_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  escalated_at   TEXT,
  rating         INTEGER,
  rating_comment TEXT,
  rated_at       TEXT,
  reply_count    INTEGER NOT NULL DEFAULT 0,
  last_reply_at  TEXT NOT NULL DEFAULT (datetime('now')),
  last_reply_by  TEXT NOT NULL DEFAULT 'customer' CHECK (last_reply_by IN ('customer', 'staff', 'system')),
  closed_at      TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_support_tickets_user ON support_tickets(user_id, status);
CREATE INDEX IF NOT EXISTS idx_support_tickets_account ON support_tickets(account_id);
CREATE INDEX IF NOT EXISTS idx_support_tickets_status ON support_tickets(status, last_reply_at);
CREATE INDEX IF NOT EXISTS idx_support_tickets_assignee ON support_tickets(assignee_id);

CREATE TABLE IF NOT EXISTS support_messages (
  id          INTEGER PRIMARY KEY,
  ticket_id   INTEGER NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  author_role TEXT NOT NULL DEFAULT 'customer' CHECK (author_role IN ('customer', 'staff', 'system')),
  body        TEXT NOT NULL,
  is_internal INTEGER NOT NULL DEFAULT 0,            -- internal note: staff only
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_support_messages_ticket ON support_messages(ticket_id, id);

CREATE TABLE IF NOT EXISTS support_attachments (
  id          INTEGER PRIMARY KEY,
  ticket_id   INTEGER REFERENCES support_tickets(id) ON DELETE CASCADE,   -- NULL until attached to a message
  message_id  INTEGER REFERENCES support_messages(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  filename    TEXT NOT NULL,
  mime        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  stored_name TEXT NOT NULL UNIQUE,                  -- random name under <dataDir>/attachments/
  sha256      TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_support_attachments_ticket ON support_attachments(ticket_id);
CREATE INDEX IF NOT EXISTS idx_support_attachments_message ON support_attachments(message_id);

CREATE TABLE IF NOT EXISTS support_events (
  id         INTEGER PRIMARY KEY,
  ticket_id  INTEGER NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  type       TEXT NOT NULL,                          -- status | assign | department | priority | escalate | rating | merge
  detail     TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_support_events_ticket ON support_events(ticket_id, id);

CREATE TABLE IF NOT EXISTS support_canned_replies (
  id            INTEGER PRIMARY KEY,
  owner_id      INTEGER REFERENCES users(id) ON DELETE CASCADE,   -- NULL = shared by the super admin
  title         TEXT NOT NULL,
  body          TEXT NOT NULL,
  department_id INTEGER REFERENCES support_departments(id) ON DELETE SET NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS support_announcements (
  id           INTEGER PRIMARY KEY,
  author_id    INTEGER REFERENCES users(id) ON DELETE CASCADE,
  audience     TEXT NOT NULL DEFAULT 'all' CHECK (audience IN ('all', 'customers', 'admins', 'reseller_customers')),
  reseller_id  INTEGER REFERENCES users(id) ON DELETE CASCADE,    -- audience reseller_customers: whose customers see it
  title        TEXT NOT NULL,
  body         TEXT NOT NULL,                        -- markdown, stored raw
  level        TEXT NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'success', 'warning', 'danger')),
  pinned       INTEGER NOT NULL DEFAULT 0,
  is_published INTEGER NOT NULL DEFAULT 1,
  starts_at    TEXT,
  ends_at      TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_support_announcements_active ON support_announcements(is_published, starts_at, ends_at);

CREATE TABLE IF NOT EXISTS support_announcement_dismissals (
  announcement_id INTEGER NOT NULL REFERENCES support_announcements(id) ON DELETE CASCADE,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (announcement_id, user_id)
);

CREATE TABLE IF NOT EXISTS support_kb_categories (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  slug        TEXT NOT NULL UNIQUE COLLATE NOCASE,
  description TEXT NOT NULL DEFAULT '',
  icon        TEXT,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS support_kb_articles (
  id           INTEGER PRIMARY KEY,
  category_id  INTEGER REFERENCES support_kb_categories(id) ON DELETE SET NULL,
  author_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  title        TEXT NOT NULL,
  slug         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  summary      TEXT NOT NULL DEFAULT '',
  body         TEXT NOT NULL,                        -- markdown, stored raw
  tags         TEXT NOT NULL DEFAULT '[]',
  is_published INTEGER NOT NULL DEFAULT 1,
  is_featured  INTEGER NOT NULL DEFAULT 0,
  views        INTEGER NOT NULL DEFAULT 0,
  helpful_yes  INTEGER NOT NULL DEFAULT 0,
  helpful_no   INTEGER NOT NULL DEFAULT 0,
  published_at TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_support_kb_articles_cat ON support_kb_articles(category_id, is_published);

CREATE TABLE IF NOT EXISTS support_kb_votes (
  article_id INTEGER NOT NULL REFERENCES support_kb_articles(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  helpful    INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (article_id, user_id)
);
