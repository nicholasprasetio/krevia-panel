-- files module: trash, FTP virtual users, directory privacy, indexes, hotlink protection, error pages.
-- Everything is idempotent (CREATE ... IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS files_trash (
  id            INTEGER PRIMARY KEY,
  account_id    INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name          TEXT    NOT NULL,                 -- original base name
  original_path TEXT    NOT NULL,                 -- relative to the account home
  trash_path    TEXT    NOT NULL,                 -- relative to the account home (.trash/<id>/<name>)
  is_dir        INTEGER NOT NULL DEFAULT 0,
  size          INTEGER NOT NULL DEFAULT 0,       -- bytes (recursive for folders)
  deleted_by    INTEGER,
  deleted_at    TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_files_trash_account ON files_trash(account_id, deleted_at);

CREATE TABLE IF NOT EXISTS files_ftp_accounts (
  id          INTEGER PRIMARY KEY,
  account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name        TEXT    NOT NULL,                   -- local part, e.g. "toko"
  domain      TEXT    NOT NULL,                   -- e.g. krevia-demo.id
  login       TEXT    NOT NULL UNIQUE COLLATE NOCASE, -- name@domain (Pure-FTPd virtual user)
  directory   TEXT    NOT NULL DEFAULT 'public_html', -- relative to the account home
  quota_mb    INTEGER NOT NULL DEFAULT 0,         -- 0 = unlimited
  status      TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_files_ftp_account ON files_ftp_accounts(account_id);

CREATE TABLE IF NOT EXISTS files_privacy_dirs (
  id          INTEGER PRIMARY KEY,
  account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  path        TEXT    NOT NULL,                   -- relative to the account home
  label       TEXT    NOT NULL DEFAULT '',        -- realm shown in the browser prompt
  enabled     INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT    NOT NULL DEFAULT (datetime('now')),
  UNIQUE (account_id, path)
);

CREATE TABLE IF NOT EXISTS files_privacy_users (
  id            INTEGER PRIMARY KEY,
  dir_id        INTEGER NOT NULL REFERENCES files_privacy_dirs(id) ON DELETE CASCADE,
  username      TEXT    NOT NULL,
  password_hash TEXT    NOT NULL,                 -- htpasswd format ($apr1$...)
  created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
  UNIQUE (dir_id, username)
);

CREATE TABLE IF NOT EXISTS files_indexes (
  id          INTEGER PRIMARY KEY,
  account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  path        TEXT    NOT NULL,                   -- relative to the account home ("" is not allowed)
  mode        TEXT    NOT NULL CHECK (mode IN ('on', 'off')),
  updated_at  TEXT    NOT NULL DEFAULT (datetime('now')),
  UNIQUE (account_id, path)
);

CREATE TABLE IF NOT EXISTS files_hotlink (
  account_id    INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  enabled       INTEGER NOT NULL DEFAULT 0,
  allowed_urls  TEXT    NOT NULL DEFAULT '[]',    -- JSON array of hostnames (own domains are always allowed)
  extensions    TEXT    NOT NULL DEFAULT '[]',    -- JSON array of file extensions without dot
  allow_direct  INTEGER NOT NULL DEFAULT 1,       -- allow requests without a Referer header
  redirect_url  TEXT,                             -- NULL = answer 403
  updated_at    TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS files_error_pages (
  id          INTEGER PRIMARY KEY,
  account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  domain_id   INTEGER NOT NULL,
  code        INTEGER NOT NULL,
  content     TEXT    NOT NULL,
  updated_at  TEXT    NOT NULL DEFAULT (datetime('now')),
  UNIQUE (domain_id, code)
);
CREATE INDEX IF NOT EXISTS idx_files_error_pages_account ON files_error_pages(account_id);
