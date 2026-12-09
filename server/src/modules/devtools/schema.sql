-- devtools: aplikasi (Node.js/Python/Ruby), Git, cron, Redis, terminal

CREATE TABLE IF NOT EXISTS devtools_apps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  runtime TEXT NOT NULL CHECK (runtime IN ('node', 'python', 'ruby')),
  runtime_version TEXT NOT NULL,
  domain_id INTEGER,                         -- domains.id (NULL when the domain was deleted)
  url_path TEXT NOT NULL DEFAULT '/',
  app_root TEXT NOT NULL,                    -- relative to the account home
  startup_file TEXT NOT NULL DEFAULT '',
  start_command TEXT NOT NULL DEFAULT '',    -- optional override of the generated command
  mode TEXT NOT NULL DEFAULT 'production' CHECK (mode IN ('production', 'development')),
  port INTEGER NOT NULL,
  env TEXT NOT NULL DEFAULT '[]',            -- [{ key, value, secret }]
  enabled INTEGER NOT NULL DEFAULT 1,        -- reverse proxy enabled
  autostart INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'stopped' CHECK (status IN ('running', 'stopped', 'failed')),
  resume_on_unsuspend INTEGER NOT NULL DEFAULT 0,
  last_started_at TEXT,
  last_install_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_devtools_apps_account ON devtools_apps(account_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_devtools_apps_port ON devtools_apps(port);
CREATE UNIQUE INDEX IF NOT EXISTS idx_devtools_apps_name ON devtools_apps(account_id, name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS devtools_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  public_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL DEFAULT '',
  key_path TEXT NOT NULL,                    -- server path of the private key (never returned)
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_devtools_keys_account ON devtools_keys(account_id);

CREATE TABLE IF NOT EXISTS devtools_repos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  path TEXT NOT NULL,                        -- relative to the account home
  remote_url TEXT,
  branch TEXT NOT NULL DEFAULT 'main',
  key_id INTEGER,
  auto_deploy INTEGER NOT NULL DEFAULT 0,    -- push-to-deploy (webhook / post-receive hook)
  hook_token_hash TEXT,
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('cloning', 'ready', 'error')),
  error TEXT,
  head_sha TEXT,
  head_subject TEXT,
  last_deploy_at TEXT,
  last_deploy_status TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_devtools_repos_account ON devtools_repos(account_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_devtools_repos_name ON devtools_repos(account_id, name COLLATE NOCASE);
CREATE UNIQUE INDEX IF NOT EXISTS idx_devtools_repos_hook ON devtools_repos(hook_token_hash) WHERE hook_token_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS devtools_deployments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repo_id INTEGER NOT NULL REFERENCES devtools_repos(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL,
  trigger TEXT NOT NULL DEFAULT 'manual',    -- manual | webhook | push | api
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'success', 'failed')),
  from_sha TEXT,
  to_sha TEXT,
  branch TEXT,
  commit_subject TEXT,
  tasks_run INTEGER NOT NULL DEFAULT 0,
  log TEXT NOT NULL DEFAULT '',
  user_id INTEGER,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_devtools_deploy_repo ON devtools_deployments(repo_id, id DESC);

CREATE TABLE IF NOT EXISTS devtools_cron (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT '',
  schedule TEXT NOT NULL,
  command TEXT NOT NULL,
  output TEXT NOT NULL DEFAULT 'mail' CHECK (output IN ('mail', 'discard', 'log')),
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT,
  last_exit_code INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_devtools_cron_account ON devtools_cron(account_id);

CREATE TABLE IF NOT EXISTS devtools_cron_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cron_id INTEGER NOT NULL REFERENCES devtools_cron(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL,
  trigger TEXT NOT NULL DEFAULT 'manual',
  exit_code INTEGER,
  output TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_devtools_cron_runs ON devtools_cron_runs(cron_id, id DESC);

CREATE TABLE IF NOT EXISTS devtools_cron_settings (
  account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  mailto TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS devtools_redis (
  account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  maxmemory_mb INTEGER NOT NULL DEFAULT 64,
  password_hash TEXT NOT NULL DEFAULT '',
  socket_path TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'stopped')),
  resume_on_unsuspend INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS devtools_terminal_sessions (
  id TEXT PRIMARY KEY,
  account_id INTEGER,                        -- NULL = root terminal
  user_id INTEGER NOT NULL,
  username TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'account' CHECK (scope IN ('account', 'root')),
  mode TEXT NOT NULL DEFAULT 'sim',
  ip TEXT,
  bytes_in INTEGER NOT NULL DEFAULT 0,
  bytes_out INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at TEXT,
  end_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_devtools_term_account ON devtools_terminal_sessions(account_id, started_at DESC);
