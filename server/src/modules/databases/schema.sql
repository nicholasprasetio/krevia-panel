-- Krevia Panel · databases module
-- Databases, database users, privilege matrix, remote hosts and database backups.
-- Passwords are NEVER stored in plain text: `password_hash` holds the engine-native verifier
-- (MariaDB mysql_native_password hash / PostgreSQL SCRAM-SHA-256 verifier).

CREATE TABLE IF NOT EXISTS db_databases (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id      INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  engine          TEXT NOT NULL CHECK (engine IN ('mysql', 'postgresql')),
  name            TEXT NOT NULL,
  charset         TEXT,
  collation       TEXT,
  size_bytes      INTEGER NOT NULL DEFAULT 0,
  tables_count    INTEGER NOT NULL DEFAULT 0,
  size_updated_at TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (engine, name)
);
CREATE INDEX IF NOT EXISTS idx_db_databases_account ON db_databases(account_id, engine);

CREATE TABLE IF NOT EXISTS db_users (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id          INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  engine              TEXT NOT NULL CHECK (engine IN ('mysql', 'postgresql')),
  username            TEXT NOT NULL,
  password_hash       TEXT NOT NULL,
  locked              INTEGER NOT NULL DEFAULT 0,
  password_changed_at TEXT,
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (engine, username)
);
CREATE INDEX IF NOT EXISTS idx_db_users_account ON db_users(account_id, engine);

-- privileges: JSON array, ["ALL"] or a list of individual privileges
CREATE TABLE IF NOT EXISTS db_grants (
  database_id INTEGER NOT NULL REFERENCES db_databases(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES db_users(id) ON DELETE CASCADE,
  privileges  TEXT NOT NULL DEFAULT '["ALL"]',
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (database_id, user_id)
);

-- Remote access hosts are per account and engine; they apply to every database user of that engine.
CREATE TABLE IF NOT EXISTS db_remote_hosts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  engine     TEXT NOT NULL CHECK (engine IN ('mysql', 'postgresql')),
  host       TEXT NOT NULL,
  note       TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (account_id, engine, host)
);

CREATE TABLE IF NOT EXISTS db_backups (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  database_id INTEGER REFERENCES db_databases(id) ON DELETE SET NULL,
  engine      TEXT NOT NULL,
  db_name     TEXT NOT NULL,
  file        TEXT NOT NULL,
  size_bytes  INTEGER NOT NULL DEFAULT 0,
  status      TEXT NOT NULL DEFAULT 'creating' CHECK (status IN ('creating', 'ready', 'failed')),
  kind        TEXT NOT NULL DEFAULT 'manual',
  note        TEXT,
  error       TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_db_backups_account ON db_backups(account_id, created_at);
