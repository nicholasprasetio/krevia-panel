-- domains module: redirects + domain security blocklist.
-- Maintenance mode lives in domains.settings (JSON key "maintenance"), owned by core `domains` table.

CREATE TABLE IF NOT EXISTS domain_redirects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  domain_id INTEGER NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
  source_path TEXT NOT NULL DEFAULT '/',
  destination TEXT NOT NULL,
  status_code INTEGER NOT NULL DEFAULT 301 CHECK (status_code IN (301, 302, 307, 308)),
  wildcard INTEGER NOT NULL DEFAULT 0,
  www_handling TEXT NOT NULL DEFAULT 'both' CHECK (www_handling IN ('both', 'only_www', 'no_www')),
  enabled INTEGER NOT NULL DEFAULT 1,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_domain_redirects_rule ON domain_redirects (domain_id, source_path, www_handling, wildcard);
CREATE INDEX IF NOT EXISTS idx_domain_redirects_account ON domain_redirects (account_id);

CREATE TABLE IF NOT EXISTS domain_blocklist (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pattern TEXT NOT NULL UNIQUE COLLATE NOCASE,
  kind TEXT NOT NULL DEFAULT 'domain' CHECK (kind IN ('domain', 'exact', 'keyword')),
  reason TEXT NOT NULL DEFAULT '',
  builtin INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
