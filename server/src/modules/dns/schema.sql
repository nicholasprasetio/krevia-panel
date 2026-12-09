-- DNS module tables. Zones and records themselves live in core (dns_zones / dns_records).

-- Dynamic DNS: a secret token URL updates one A/AAAA record of a zone the account owns.
CREATE TABLE IF NOT EXISTS dns_ddns (
  id              INTEGER PRIMARY KEY,
  account_id      INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  zone_id         INTEGER NOT NULL REFERENCES dns_zones(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,                -- relative label inside the zone ('@' = apex)
  type            TEXT NOT NULL DEFAULT 'A' CHECK (type IN ('A', 'AAAA')),
  ttl             INTEGER NOT NULL DEFAULT 60,
  description     TEXT,
  token_hash      TEXT NOT NULL UNIQUE,         -- sha256 of the token; the token is shown only once
  token_hint      TEXT NOT NULL,                -- last 4 characters, to recognise the token in the UI
  enabled         INTEGER NOT NULL DEFAULT 1,
  last_ip         TEXT,
  last_update_at  TEXT,
  last_client_ip  TEXT,
  update_count    INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (zone_id, name, type)
);
CREATE INDEX IF NOT EXISTS idx_dns_ddns_account ON dns_ddns(account_id);

-- Health check history (last results per zone, so the UI can show "checked 5 minutes ago").
CREATE TABLE IF NOT EXISTS dns_health (
  zone_id     INTEGER PRIMARY KEY REFERENCES dns_zones(id) ON DELETE CASCADE,
  status      TEXT NOT NULL,
  checks      TEXT NOT NULL DEFAULT '[]',
  simulated   INTEGER NOT NULL DEFAULT 0,
  checked_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
