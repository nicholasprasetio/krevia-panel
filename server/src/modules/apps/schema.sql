-- Krevia Panel · apps module
-- One-click app installer (Softaculous replacement) + WordPress manager.
-- Passwords are NEVER stored: the admin password only lives in memory while the install job runs.

CREATE TABLE IF NOT EXISTS app_installs (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id      INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  app             TEXT NOT NULL,                 -- catalog key (wordpress, joomla, ...)
  version         TEXT NOT NULL DEFAULT '',
  domain_id       INTEGER REFERENCES domains(id) ON DELETE SET NULL,
  domain          TEXT NOT NULL,
  path            TEXT NOT NULL DEFAULT '',      -- '' = domain root, else 'blog' / 'a/b'
  directory       TEXT NOT NULL,                 -- absolute server path of the install folder
  title           TEXT NOT NULL DEFAULT '',
  admin_user      TEXT,
  admin_email     TEXT,
  language        TEXT NOT NULL DEFAULT 'id_ID',
  db_engine       TEXT,
  db_name         TEXT,
  db_user         TEXT,
  db_prefix       TEXT,
  status          TEXT NOT NULL DEFAULT 'installing'
                  CHECK (status IN ('installing', 'ready', 'failed', 'upgrading', 'deleting', 'cloning')),
  error           TEXT,                          -- JSON Msg of the last failure
  job_id          INTEGER,
  auto_update     INTEGER NOT NULL DEFAULT 0,
  staging_of      INTEGER REFERENCES app_installs(id) ON DELETE SET NULL,
  meta            TEXT NOT NULL DEFAULT '{}',    -- JSON: wp state (sim), notes, docroot change, backups ...
  created_by      INTEGER,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
  last_upgraded_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_app_installs_account ON app_installs(account_id, app);
CREATE UNIQUE INDEX IF NOT EXISTS idx_app_installs_target ON app_installs(domain, path) WHERE status <> 'failed';

-- admin overrides of the built-in catalog
CREATE TABLE IF NOT EXISTS app_catalog (
  app           TEXT PRIMARY KEY,
  enabled       INTEGER NOT NULL DEFAULT 1,
  mirror_url    TEXT,                            -- https URL (may contain {version}) replacing the official download
  mirror_sha256 TEXT,
  version       TEXT,                            -- pin/override of the version to install
  notes         TEXT,
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- one-click WordPress admin login tokens (only the hash is kept)
CREATE TABLE IF NOT EXISTS app_login_tokens (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  install_id INTEGER NOT NULL REFERENCES app_installs(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  file       TEXT NOT NULL,                      -- server path of the temporary mu-plugin
  wp_user    TEXT NOT NULL,
  created_by INTEGER,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_app_login_tokens_exp ON app_login_tokens(expires_at);
