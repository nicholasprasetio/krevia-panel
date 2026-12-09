-- Krevia Panel core schema. Executed at every boot; must stay idempotent.
-- Modules keep their own tables in src/modules/<name>/schema.sql.

CREATE TABLE IF NOT EXISTS users (
  id              INTEGER PRIMARY KEY,
  role            TEXT NOT NULL CHECK (role IN ('super_admin', 'admin', 'customer')),
  username        TEXT NOT NULL UNIQUE COLLATE NOCASE,
  email           TEXT NOT NULL,
  name            TEXT NOT NULL DEFAULT '',
  password_hash   TEXT NOT NULL,
  -- customers: the admin (reseller) that owns them (NULL = owned by super admin)
  -- admins: the super admin that created them
  parent_id       INTEGER REFERENCES users(id) ON DELETE SET NULL,
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  locale          TEXT NOT NULL DEFAULT 'id',
  theme           TEXT NOT NULL DEFAULT 'system',
  phone           TEXT,
  company         TEXT,
  address         TEXT,
  totp_secret     TEXT,
  totp_enabled    INTEGER NOT NULL DEFAULT 0,
  recovery_codes  TEXT,
  -- reseller (admin role) resource limits, JSON: {max_accounts, disk_mb, bandwidth_mb, overselling, ...}
  limits          TEXT NOT NULL DEFAULT '{}',
  -- reseller ACL privileges, JSON array of permission keys
  permissions     TEXT NOT NULL DEFAULT '[]',
  notes           TEXT,
  failed_logins   INTEGER NOT NULL DEFAULT 0,
  locked_until    TEXT,
  last_login_at   TEXT,
  last_login_ip   TEXT,
  password_changed_at TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_users_parent ON users(parent_id);
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);

CREATE TABLE IF NOT EXISTS packages (
  id                   INTEGER PRIMARY KEY,
  name                 TEXT NOT NULL,
  owner_id             INTEGER REFERENCES users(id) ON DELETE CASCADE, -- NULL = global (super admin)
  description          TEXT NOT NULL DEFAULT '',
  disk_mb              INTEGER NOT NULL DEFAULT 1024,   -- 0 = unlimited (applies to every numeric limit)
  bandwidth_mb         INTEGER NOT NULL DEFAULT 10240,
  inodes               INTEGER NOT NULL DEFAULT 0,
  max_domains          INTEGER NOT NULL DEFAULT 1,      -- addon domains
  max_subdomains       INTEGER NOT NULL DEFAULT 10,
  max_aliases          INTEGER NOT NULL DEFAULT 5,
  max_email_accounts   INTEGER NOT NULL DEFAULT 10,
  email_quota_mb       INTEGER NOT NULL DEFAULT 1024,   -- default per-mailbox quota
  max_email_forwarders INTEGER NOT NULL DEFAULT 50,
  max_mailing_lists    INTEGER NOT NULL DEFAULT 2,
  max_databases        INTEGER NOT NULL DEFAULT 5,
  max_ftp_accounts     INTEGER NOT NULL DEFAULT 5,
  max_cron_jobs        INTEGER NOT NULL DEFAULT 10,
  max_apps             INTEGER NOT NULL DEFAULT 2,      -- Node.js / Python apps
  max_backups          INTEGER NOT NULL DEFAULT 5,
  max_emails_per_hour  INTEGER NOT NULL DEFAULT 300,
  cpu_percent          INTEGER NOT NULL DEFAULT 100,    -- 100 = one full core
  memory_mb            INTEGER NOT NULL DEFAULT 1024,
  max_processes        INTEGER NOT NULL DEFAULT 100,
  io_weight            INTEGER NOT NULL DEFAULT 100,
  shell_access         INTEGER NOT NULL DEFAULT 0,
  disabled_features    TEXT NOT NULL DEFAULT '[]',      -- feature keys disabled for this package
  php_versions         TEXT NOT NULL DEFAULT '[]',      -- allowed PHP versions, [] = all installed
  price_monthly        INTEGER NOT NULL DEFAULT 0,      -- IDR
  price_yearly         INTEGER NOT NULL DEFAULT 0,      -- IDR
  is_public            INTEGER NOT NULL DEFAULT 1,
  sort_order           INTEGER NOT NULL DEFAULT 0,
  created_at           TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at           TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS accounts (
  id                INTEGER PRIMARY KEY,
  username          TEXT NOT NULL UNIQUE,              -- Linux system user
  owner_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, -- customer
  reseller_id       INTEGER REFERENCES users(id) ON DELETE SET NULL,         -- admin managing it
  package_id        INTEGER REFERENCES packages(id) ON DELETE SET NULL,
  primary_domain    TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'provisioning', 'error')),
  suspend_reason    TEXT,
  suspended_at      TEXT,
  uid               INTEGER,
  gid               INTEGER,
  home_dir          TEXT NOT NULL,
  ip_address        TEXT,
  php_version       TEXT NOT NULL DEFAULT '8.4',
  shell_access      INTEGER NOT NULL DEFAULT 0,
  overrides         TEXT NOT NULL DEFAULT '{}',          -- per-account limit overrides
  disk_used_mb      REAL NOT NULL DEFAULT 0,
  inodes_used       INTEGER NOT NULL DEFAULT 0,
  bandwidth_used_mb REAL NOT NULL DEFAULT 0,
  usage_updated_at  TEXT,
  billing_cycle     TEXT NOT NULL DEFAULT 'monthly',
  next_due_date     TEXT,
  notes             TEXT,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_accounts_owner ON accounts(owner_id);
CREATE INDEX IF NOT EXISTS idx_accounts_reseller ON accounts(reseller_id);

CREATE TABLE IF NOT EXISTS domains (
  id             INTEGER PRIMARY KEY,
  account_id     INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name           TEXT NOT NULL UNIQUE COLLATE NOCASE,
  type           TEXT NOT NULL CHECK (type IN ('primary', 'addon', 'subdomain', 'alias')),
  parent_id      INTEGER REFERENCES domains(id) ON DELETE CASCADE, -- subdomain/alias -> owning domain
  document_root  TEXT,             -- relative to the account home, e.g. "public_html"
  php_version    TEXT,             -- NULL = inherit account
  force_https    INTEGER NOT NULL DEFAULT 0,
  www_mode       TEXT NOT NULL DEFAULT 'both' CHECK (www_mode IN ('both', 'www', 'non-www')),
  ssl_enabled    INTEGER NOT NULL DEFAULT 0,
  status         TEXT NOT NULL DEFAULT 'active',
  settings       TEXT NOT NULL DEFAULT '{}',
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_domains_account ON domains(account_id);
CREATE INDEX IF NOT EXISTS idx_domains_parent ON domains(parent_id);

CREATE TABLE IF NOT EXISTS dns_zones (
  id          INTEGER PRIMARY KEY,
  account_id  INTEGER REFERENCES accounts(id) ON DELETE CASCADE, -- NULL = server-level zone
  name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
  serial      INTEGER NOT NULL,
  ttl         INTEGER NOT NULL DEFAULT 14400,
  soa_email   TEXT,
  refresh     INTEGER NOT NULL DEFAULT 3600,
  retry       INTEGER NOT NULL DEFAULT 1800,
  expire      INTEGER NOT NULL DEFAULT 1209600,
  minimum     INTEGER NOT NULL DEFAULT 86400,
  dnssec      INTEGER NOT NULL DEFAULT 0,
  settings    TEXT NOT NULL DEFAULT '{}',
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_dns_zones_account ON dns_zones(account_id);

CREATE TABLE IF NOT EXISTS dns_records (
  id          INTEGER PRIMARY KEY,
  zone_id     INTEGER NOT NULL REFERENCES dns_zones(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,            -- relative label, '@' for apex
  type        TEXT NOT NULL,
  content     TEXT NOT NULL,
  ttl         INTEGER NOT NULL DEFAULT 14400,
  priority    INTEGER,                  -- MX / SRV
  managed_by  TEXT,                     -- e.g. 'system', 'mail', 'domains' ; NULL = user record
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_dns_records_zone ON dns_records(zone_id);

CREATE TABLE IF NOT EXISTS sessions (
  id               TEXT PRIMARY KEY,   -- sha256(token)
  user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  impersonator_id  INTEGER REFERENCES users(id) ON DELETE CASCADE,
  mfa_pending      INTEGER NOT NULL DEFAULT 0,
  ip               TEXT,
  user_agent       TEXT,
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at     TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS api_tokens (
  id            INTEGER PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  token_hash    TEXT NOT NULL UNIQUE,
  token_prefix  TEXT NOT NULL,
  account_id    INTEGER REFERENCES accounts(id) ON DELETE CASCADE, -- restrict to one hosting account
  read_only     INTEGER NOT NULL DEFAULT 0,
  ip_allowlist  TEXT NOT NULL DEFAULT '[]',
  last_used_at  TEXT,
  expires_at    TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS audit_log (
  id               INTEGER PRIMARY KEY,
  user_id          INTEGER,
  username         TEXT,
  impersonator_id  INTEGER,
  account_id       INTEGER,
  action           TEXT NOT NULL,
  target           TEXT,
  details          TEXT NOT NULL DEFAULT '{}',
  ip               TEXT,
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at);
CREATE INDEX IF NOT EXISTS idx_audit_account ON audit_log(account_id);
CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_log(user_id);

CREATE TABLE IF NOT EXISTS login_attempts (
  id          INTEGER PRIMARY KEY,
  username    TEXT,
  user_id     INTEGER,
  ip          TEXT,
  success     INTEGER NOT NULL,
  reason      TEXT,
  user_agent  TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_login_attempts_ip ON login_attempts(ip, created_at);

CREATE TABLE IF NOT EXISTS jobs (
  id           INTEGER PRIMARY KEY,
  type         TEXT NOT NULL,
  title        TEXT,
  payload      TEXT NOT NULL DEFAULT '{}',
  status       TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled')),
  progress     INTEGER NOT NULL DEFAULT 0,
  message      TEXT,
  log          TEXT NOT NULL DEFAULT '',
  result       TEXT,
  error        TEXT,
  account_id   INTEGER,
  user_id      INTEGER,
  run_after    TEXT NOT NULL DEFAULT (datetime('now')),
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  started_at   TEXT,
  finished_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status, run_after);
CREATE INDEX IF NOT EXISTS idx_jobs_account ON jobs(account_id);

CREATE TABLE IF NOT EXISTS notifications (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  level       TEXT NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'success', 'warning', 'danger')),
  title       TEXT NOT NULL,
  body        TEXT NOT NULL DEFAULT '',
  link        TEXT,
  read_at     TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at);

CREATE TABLE IF NOT EXISTS settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS mail_outbox (
  id          INTEGER PRIMARY KEY,
  to_address  TEXT NOT NULL,
  subject     TEXT NOT NULL,
  body_text   TEXT NOT NULL DEFAULT '',
  body_html   TEXT,
  status      TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'simulated')),
  error       TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at     TEXT
);

-- Every command the panel runs (linux mode) or would run (sim mode).
CREATE TABLE IF NOT EXISTS system_commands (
  id          INTEGER PRIMARY KEY,
  account_id  INTEGER,
  command     TEXT NOT NULL,
  args        TEXT NOT NULL DEFAULT '[]',
  exit_code   INTEGER,
  output      TEXT,
  simulated   INTEGER NOT NULL DEFAULT 1,
  duration_ms INTEGER,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_system_commands_created ON system_commands(created_at);

-- Dedicated / shared IP addresses managed by the server owner.
CREATE TABLE IF NOT EXISTS ip_addresses (
  id          INTEGER PRIMARY KEY,
  address     TEXT NOT NULL UNIQUE,
  version     INTEGER NOT NULL DEFAULT 4,
  is_shared   INTEGER NOT NULL DEFAULT 1,
  account_id  INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
  note        TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
