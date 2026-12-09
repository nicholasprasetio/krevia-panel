-- settings module: operation hooks and their run history.
-- Everything else of this module lives in the generic `settings` key/value table
-- (keys: panel, notification_rules, settings_state) or in core tables (audit_log, jobs, system_commands, mail_outbox).

CREATE TABLE IF NOT EXISTS settings_hooks (
  id               INTEGER PRIMARY KEY,
  name             TEXT NOT NULL,
  event            TEXT NOT NULL,                       -- account.created, account.deleting, domain.created, ...
  script_path      TEXT NOT NULL,                       -- absolute path, root-owned, not writable by group/other
  timeout_seconds  INTEGER NOT NULL DEFAULT 30,
  enabled          INTEGER NOT NULL DEFAULT 1,
  last_run_at      TEXT,
  last_status      TEXT,                                -- ok | failed | timeout | blocked | simulated
  last_exit_code   INTEGER,
  created_by       INTEGER,
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at       TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (event, script_path)
);
CREATE INDEX IF NOT EXISTS idx_settings_hooks_event ON settings_hooks(event, enabled);

CREATE TABLE IF NOT EXISTS settings_hook_runs (
  id           INTEGER PRIMARY KEY,
  hook_id      INTEGER NOT NULL REFERENCES settings_hooks(id) ON DELETE CASCADE,
  event        TEXT NOT NULL,
  status       TEXT NOT NULL,                           -- ok | failed | timeout | blocked | simulated
  exit_code    INTEGER,
  duration_ms  INTEGER NOT NULL DEFAULT 0,
  output       TEXT NOT NULL DEFAULT '',
  simulated    INTEGER NOT NULL DEFAULT 0,
  is_test      INTEGER NOT NULL DEFAULT 0,
  context      TEXT NOT NULL DEFAULT '{}',              -- sanitised event context (ids/names only)
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_settings_hook_runs_hook ON settings_hook_runs(hook_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_settings_hook_runs_created ON settings_hook_runs(created_at);

-- Speeds up the audit / command log filters on large installations.
CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at);
CREATE INDEX IF NOT EXISTS idx_audit_log_action ON audit_log(action);
CREATE INDEX IF NOT EXISTS idx_audit_log_account ON audit_log(account_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_user ON audit_log(user_id);
CREATE INDEX IF NOT EXISTS idx_system_commands_created ON system_commands(created_at);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status, id);
