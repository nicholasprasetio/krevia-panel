-- Module "server": simulated service state (sim mode) and interface settings of pool IPs.
CREATE TABLE IF NOT EXISTS server_services (
  name       TEXT PRIMARY KEY,
  active     INTEGER NOT NULL DEFAULT 1,
  failed     INTEGER NOT NULL DEFAULT 0,
  enabled    INTEGER NOT NULL DEFAULT 1,
  since      TEXT,
  restarts   INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Optional network interface binding of an address in ip_addresses (persisted through netplan in linux mode).
CREATE TABLE IF NOT EXISTS server_ip_config (
  ip_id      INTEGER PRIMARY KEY,
  interface  TEXT,
  prefix     INTEGER,
  bound      INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
