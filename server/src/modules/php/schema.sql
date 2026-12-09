-- PHP module: version registry (server level) + per-account INI / FPM overrides.

CREATE TABLE IF NOT EXISTS php_versions (
  version      TEXT PRIMARY KEY,                       -- "8.4"
  status       TEXT NOT NULL DEFAULT 'available'
               CHECK (status IN ('available', 'installing', 'installed', 'removing', 'failed')),
  full_version TEXT,                                   -- "8.4.14" (php -r 'echo PHP_VERSION;')
  packages     TEXT NOT NULL DEFAULT '[]',             -- installed extension package keys (php8.4-<key>)
  modules      TEXT NOT NULL DEFAULT '[]',             -- loaded module names (php -m) — cache
  ini          TEXT NOT NULL DEFAULT '{}',             -- global php.ini defaults for this version
  fpm          TEXT NOT NULL DEFAULT '{}',             -- PHP-FPM pool defaults for this version
  job_id       INTEGER,                                -- running/last background job
  last_error   TEXT,
  installed_at TEXT,
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS php_account_settings (
  account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  ini        TEXT NOT NULL DEFAULT '{}',               -- customer INI overrides (allow-listed)
  fpm        TEXT NOT NULL DEFAULT '{}',               -- staff-only PHP-FPM pool overrides
  updated_by INTEGER,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
