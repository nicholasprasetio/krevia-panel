-- backups module: destinations, policies, runs, backups (archive catalogue), restore jobs.
-- Idempotent. backups.account_id has NO foreign key on purpose: backups outlive terminated accounts (restore a terminated account).

CREATE TABLE IF NOT EXISTS backup_destinations (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  name             TEXT NOT NULL UNIQUE COLLATE NOCASE,
  type             TEXT NOT NULL CHECK (type IN ('local', 'sftp', 's3')),
  config           TEXT NOT NULL DEFAULT '{}',      -- public part (host, bucket, path, fingerprint, ...)
  secrets          TEXT NOT NULL DEFAULT '',        -- AES-256-GCM sealed JSON (S3 secret key, SSH private key)
  enabled          INTEGER NOT NULL DEFAULT 1,
  reseller_visible INTEGER NOT NULL DEFAULT 0,      -- resellers may pick it in their policies
  last_test_at     TEXT,
  last_test_ok     INTEGER,
  last_test_message TEXT,
  created_by       INTEGER,
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS backup_policies (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  name                   TEXT NOT NULL,
  owner_id               INTEGER,                    -- panel user that owns the policy (super admin or reseller)
  scope                  TEXT NOT NULL DEFAULT 'all' CHECK (scope IN ('all', 'accounts')),
  account_ids            TEXT NOT NULL DEFAULT '[]',
  exclude_account_ids    TEXT NOT NULL DEFAULT '[]',
  type                   TEXT NOT NULL DEFAULT 'full',
  schedule               TEXT NOT NULL DEFAULT 'daily' CHECK (schedule IN ('daily', 'weekly', 'monthly')),
  weekday                INTEGER NOT NULL DEFAULT 0, -- 0 = Sunday
  monthday               INTEGER NOT NULL DEFAULT 1, -- 1-31 (clamped to the last day of short months)
  time                   TEXT NOT NULL DEFAULT '02:00',
  retention              INTEGER NOT NULL DEFAULT 7,
  destination_id         INTEGER REFERENCES backup_destinations(id) ON DELETE SET NULL,
  keep_local             INTEGER NOT NULL DEFAULT 1,
  allow_customer_restore INTEGER NOT NULL DEFAULT 1,
  notify_on_failure      INTEGER NOT NULL DEFAULT 1,
  enabled                INTEGER NOT NULL DEFAULT 1,
  last_run_at            TEXT,
  last_status            TEXT,
  next_run_at            TEXT,
  created_at             TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at             TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_backup_policies_next ON backup_policies(enabled, next_run_at);

CREATE TABLE IF NOT EXISTS backup_runs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  policy_id    INTEGER,
  policy_name  TEXT,
  owner_id     INTEGER,
  trigger      TEXT NOT NULL DEFAULT 'scheduled' CHECK (trigger IN ('scheduled', 'manual')),
  status       TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'partial', 'failed')),
  total        INTEGER NOT NULL DEFAULT 0,
  ok_count     INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  bytes        INTEGER NOT NULL DEFAULT 0,
  log          TEXT NOT NULL DEFAULT '',
  job_id       INTEGER,
  created_by   INTEGER,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  started_at   TEXT,
  finished_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_backup_runs_policy ON backup_runs(policy_id, id);

CREATE TABLE IF NOT EXISTS backups (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id       INTEGER,                          -- NULL once the account was terminated
  username         TEXT NOT NULL,
  primary_domain   TEXT,
  owner_id         INTEGER,
  reseller_id      INTEGER,
  type             TEXT NOT NULL DEFAULT 'full',
  kind             TEXT NOT NULL DEFAULT 'manual' CHECK (kind IN ('manual', 'scheduled', 'uploaded', 'import')),
  status           TEXT NOT NULL DEFAULT 'creating' CHECK (status IN ('creating', 'ready', 'failed')),
  file             TEXT,                             -- relative to the backup root; NULL when only the remote copy exists
  size_bytes       INTEGER NOT NULL DEFAULT 0,
  sha256           TEXT,
  includes         TEXT NOT NULL DEFAULT '{}',       -- { files, mail, databases:[{engine,name}], dns, domains }
  note             TEXT,
  error            TEXT,
  customer_visible INTEGER NOT NULL DEFAULT 1,
  policy_id        INTEGER,
  run_id           INTEGER,
  destination_id   INTEGER,
  remote_key       TEXT,
  remote_state     TEXT NOT NULL DEFAULT 'none' CHECK (remote_state IN ('none', 'uploaded', 'failed')),
  remote_error     TEXT,
  created_by       INTEGER,
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at      TEXT,
  orphaned_at      TEXT                              -- when the account was terminated (orphan retention counts from here)
);
CREATE INDEX IF NOT EXISTS idx_backups_account ON backups(account_id, id);
CREATE INDEX IF NOT EXISTS idx_backups_username ON backups(username);
CREATE INDEX IF NOT EXISTS idx_backups_policy ON backups(policy_id, account_id);

CREATE TABLE IF NOT EXISTS backup_restores (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  backup_id    INTEGER,
  account_id   INTEGER,
  username     TEXT,
  kind         TEXT NOT NULL CHECK (kind IN ('full', 'files', 'databases', 'email', 'dns', 'file', 'database', 'account', 'import')),
  items        TEXT NOT NULL DEFAULT '{}',
  status       TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'partial', 'failed')),
  job_id       INTEGER,
  log          TEXT NOT NULL DEFAULT '',
  result       TEXT NOT NULL DEFAULT '{}',
  secrets      TEXT NOT NULL DEFAULT '',            -- sealed one-time credentials (new account / database users)
  requested_by INTEGER,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  started_at   TEXT,
  finished_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_backup_restores_account ON backup_restores(account_id, id);
