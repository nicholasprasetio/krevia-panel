-- metrics: aggregate tables (all buckets are in the panel timezone, see settings.server.timezone)
CREATE TABLE IF NOT EXISTS metrics_hourly (
  domain_id  INTEGER NOT NULL,
  account_id INTEGER NOT NULL,
  hour       TEXT    NOT NULL,                -- 'YYYY-MM-DD HH'
  hits       INTEGER NOT NULL DEFAULT 0,
  pages      INTEGER NOT NULL DEFAULT 0,      -- human page views (GET, 2xx/3xx, not an asset, not a bot)
  bytes      INTEGER NOT NULL DEFAULT 0,
  bots       INTEGER NOT NULL DEFAULT 0,
  s2xx       INTEGER NOT NULL DEFAULT 0,
  s3xx       INTEGER NOT NULL DEFAULT 0,
  s4xx       INTEGER NOT NULL DEFAULT 0,
  s5xx       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (domain_id, hour)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_metrics_hourly_account ON metrics_hourly(account_id, hour);

CREATE TABLE IF NOT EXISTS metrics_daily (
  domain_id  INTEGER NOT NULL,
  account_id INTEGER NOT NULL,
  day        TEXT    NOT NULL,                -- 'YYYY-MM-DD'
  hits       INTEGER NOT NULL DEFAULT 0,
  pages      INTEGER NOT NULL DEFAULT 0,
  bytes      INTEGER NOT NULL DEFAULT 0,
  bots       INTEGER NOT NULL DEFAULT 0,
  uniques    INTEGER NOT NULL DEFAULT 0,      -- distinct non-bot IPs of the day
  s2xx       INTEGER NOT NULL DEFAULT 0,
  s3xx       INTEGER NOT NULL DEFAULT 0,
  s4xx       INTEGER NOT NULL DEFAULT 0,
  s5xx       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (domain_id, day)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_metrics_daily_account ON metrics_daily(account_id, day);

-- top-N dimensions: kind = page | referrer | browser | os | device | status | 404 | bot
CREATE TABLE IF NOT EXISTS metrics_dims (
  domain_id  INTEGER NOT NULL,
  account_id INTEGER NOT NULL,
  day        TEXT    NOT NULL,
  kind       TEXT    NOT NULL,
  key        TEXT    NOT NULL,
  hits       INTEGER NOT NULL DEFAULT 0,
  bytes      INTEGER NOT NULL DEFAULT 0,
  last_seen  TEXT,
  PRIMARY KEY (domain_id, day, kind, key)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_metrics_dims_account ON metrics_dims(account_id, kind, day);

CREATE TABLE IF NOT EXISTS metrics_ips (
  domain_id INTEGER NOT NULL,
  day       TEXT    NOT NULL,
  ip        TEXT    NOT NULL,
  hits      INTEGER NOT NULL DEFAULT 0,
  bytes     INTEGER NOT NULL DEFAULT 0,
  bot       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (domain_id, day, ip)
) WITHOUT ROWID;

-- incremental log reader state (offset + inode per access log)
CREATE TABLE IF NOT EXISTS metrics_log_state (
  domain_id  INTEGER PRIMARY KEY,
  path       TEXT,
  inode      TEXT,
  offset     INTEGER NOT NULL DEFAULT 0,
  sim_until  INTEGER,                         -- sim mode: epoch ms up to which synthetic traffic was generated
  updated_at TEXT
);

-- server samples, one per minute, 30 days
CREATE TABLE IF NOT EXISTS metrics_samples (
  ts            INTEGER PRIMARY KEY,          -- epoch seconds, minute aligned
  cpu           REAL    NOT NULL DEFAULT 0,   -- % of all cores
  load1         REAL    NOT NULL DEFAULT 0,
  load5         REAL    NOT NULL DEFAULT 0,
  mem_used_mb   INTEGER NOT NULL DEFAULT 0,
  mem_total_mb  INTEGER NOT NULL DEFAULT 0,
  swap_used_mb  INTEGER NOT NULL DEFAULT 0,
  disk_used_pct REAL    NOT NULL DEFAULT 0,
  net_rx_bps    REAL    NOT NULL DEFAULT 0,
  net_tx_bps    REAL    NOT NULL DEFAULT 0,
  io_read_bps   REAL    NOT NULL DEFAULT 0,
  io_write_bps  REAL    NOT NULL DEFAULT 0,
  procs         INTEGER NOT NULL DEFAULT 0
);

-- per account resource samples, every 5 minutes, 14 days
CREATE TABLE IF NOT EXISTS metrics_account_samples (
  account_id   INTEGER NOT NULL,
  ts           INTEGER NOT NULL,
  cpu_percent  REAL    NOT NULL DEFAULT 0,    -- 100 = one full core
  mem_mb       REAL    NOT NULL DEFAULT 0,
  procs        INTEGER NOT NULL DEFAULT 0,
  io_read_bps  REAL    NOT NULL DEFAULT 0,
  io_write_bps REAL    NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, ts)
) WITHOUT ROWID;

-- daily process log (top processes of hosting users), every 5 minutes, 14 days
CREATE TABLE IF NOT EXISTS metrics_proc_log (
  id         INTEGER PRIMARY KEY,
  ts         INTEGER NOT NULL,
  day        TEXT    NOT NULL,
  account_id INTEGER,
  username   TEXT    NOT NULL,
  command    TEXT    NOT NULL,
  cpu        REAL    NOT NULL DEFAULT 0,
  mem_mb     REAL    NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_metrics_proc_log_day ON metrics_proc_log(day, account_id);

CREATE TABLE IF NOT EXISTS metrics_disk (
  account_id INTEGER PRIMARY KEY,
  breakdown  TEXT NOT NULL DEFAULT '[]',
  scanned_at TEXT
);

-- one notification per account/kind/period
CREATE TABLE IF NOT EXISTS metrics_alerts (
  account_id INTEGER NOT NULL,
  kind       TEXT    NOT NULL,                -- disk90 | disk100 | bw90 | bw100
  period     TEXT    NOT NULL,                -- 'YYYY-MM' for bandwidth, 'YYYY-MM' for disk too
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (account_id, kind, period)
) WITHOUT ROWID;
