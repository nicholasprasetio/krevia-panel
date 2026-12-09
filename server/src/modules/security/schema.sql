-- security: IP blocker, kunci SSH, blokir bot AI, ModSecurity, firewall, Fail2ban, anti brute-force panel, malware

-- Hosting: IP/CIDR yang diblokir per akun (nginx `deny`)
CREATE TABLE IF NOT EXISTS sec_blocked_ips (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  ip TEXT NOT NULL,                          -- IPv4/IPv6 atau CIDR (sudah dinormalisasi)
  note TEXT NOT NULL DEFAULT '',
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (account_id, ip)
);

-- Hosting: kunci SSH yang dikelola panel (kunci privat tidak disimpan di DB)
CREATE TABLE IF NOT EXISTS sec_ssh_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  key_type TEXT NOT NULL,                    -- ssh-ed25519 | ssh-rsa | ecdsa-sha2-nistp256 ...
  bits INTEGER,
  fingerprint TEXT NOT NULL,                 -- SHA256:...
  public_key TEXT NOT NULL,                  -- satu baris OpenSSH
  origin TEXT NOT NULL DEFAULT 'generated' CHECK (origin IN ('generated', 'imported')),
  private_available INTEGER NOT NULL DEFAULT 0,   -- kunci privat masih tersimpan sementara untuk diunduh sekali
  private_created_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (account_id, name),
  UNIQUE (account_id, fingerprint)
);

-- Hosting: pengaturan per domain (situs): bot AI + ModSecurity
CREATE TABLE IF NOT EXISTS sec_domain_settings (
  domain_id INTEGER PRIMARY KEY REFERENCES domains(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  ai_enabled INTEGER NOT NULL DEFAULT 0,
  ai_bots TEXT NOT NULL DEFAULT '[]',        -- kunci bot dari katalog
  ai_robots_hint INTEGER NOT NULL DEFAULT 1, -- header X-Robots-Tag: noai
  modsec_enabled INTEGER NOT NULL DEFAULT 0,
  modsec_disabled_rules TEXT NOT NULL DEFAULT '[]',   -- ID aturan CRS yang dimatikan untuk situs ini
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Admin: aturan firewall (UFW). source='system' = ditemukan di UFW tetapi dibuat di luar panel
CREATE TABLE IF NOT EXISTS sec_fw_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL CHECK (action IN ('allow', 'deny', 'reject', 'limit')),
  proto TEXT NOT NULL DEFAULT 'any' CHECK (proto IN ('any', 'tcp', 'udp')),
  port TEXT,                                 -- '22' atau '30000:30100'; NULL = semua port
  source TEXT NOT NULL DEFAULT 'any',        -- 'any' atau IP/CIDR
  comment TEXT NOT NULL DEFAULT '',
  preset TEXT,
  origin TEXT NOT NULL DEFAULT 'panel' CHECK (origin IN ('panel', 'system')),
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (action, proto, port, source)
);

-- Admin: konfigurasi jail Fail2ban yang dikelola panel
CREATE TABLE IF NOT EXISTS sec_f2b_jails (
  name TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  maxretry INTEGER NOT NULL DEFAULT 5,
  findtime INTEGER NOT NULL DEFAULT 600,     -- detik
  bantime INTEGER NOT NULL DEFAULT 3600,     -- detik, -1 = permanen
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sec_f2b_whitelist (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip TEXT NOT NULL UNIQUE,
  note TEXT NOT NULL DEFAULT '',
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Hanya mode sim: daftar IP yang sedang diban (di Linux dibaca langsung dari fail2ban-client)
CREATE TABLE IF NOT EXISTS sec_f2b_bans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  jail TEXT NOT NULL,
  ip TEXT NOT NULL,
  bantime INTEGER NOT NULL DEFAULT 3600,
  reason TEXT NOT NULL DEFAULT '',
  banned_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (jail, ip)
);

-- Admin: proteksi brute-force login panel
CREATE TABLE IF NOT EXISTS sec_panel_ips (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip TEXT NOT NULL UNIQUE,                   -- IP atau CIDR
  list TEXT NOT NULL CHECK (list IN ('allow', 'deny')),
  note TEXT NOT NULL DEFAULT '',
  expires_at TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sec_panel_blocks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT 'too_many_failures',
  failures INTEGER NOT NULL DEFAULT 0,
  usernames TEXT NOT NULL DEFAULT '[]',
  blocked_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  released_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_sec_panel_blocks_ip ON sec_panel_blocks (ip, expires_at);

-- Malware (ClamAV)
CREATE TABLE IF NOT EXISTS sec_scans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scope TEXT NOT NULL CHECK (scope IN ('account', 'all')),
  account_id INTEGER,
  trigger TEXT NOT NULL DEFAULT 'manual' CHECK (trigger IN ('manual', 'schedule')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  job_id INTEGER,
  accounts_scanned INTEGER NOT NULL DEFAULT 0,
  files_scanned INTEGER NOT NULL DEFAULT 0,
  infected INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_by INTEGER,
  started_at TEXT,
  finished_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sec_scans_account ON sec_scans (account_id, id);
CREATE TABLE IF NOT EXISTS sec_threats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scan_id INTEGER REFERENCES sec_scans(id) ON DELETE SET NULL,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  path TEXT NOT NULL,                        -- path server absolut file asli
  signature TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'found' CHECK (status IN ('found', 'quarantined', 'deleted', 'ignored', 'restored')),
  quarantine_path TEXT,
  found_at TEXT NOT NULL DEFAULT (datetime('now')),
  handled_at TEXT,
  handled_by INTEGER,
  UNIQUE (account_id, path, signature)
);
CREATE INDEX IF NOT EXISTS idx_sec_threats_status ON sec_threats (account_id, status);

-- Sim: contoh peristiwa ModSecurity (di Linux dibaca dari audit log)
CREATE TABLE IF NOT EXISTS sec_modsec_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  host TEXT NOT NULL,
  client_ip TEXT NOT NULL,
  uri TEXT NOT NULL,
  rule_id INTEGER NOT NULL,
  message TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'CRITICAL',
  action TEXT NOT NULL DEFAULT 'blocked',
  occurred_at TEXT NOT NULL DEFAULT (datetime('now'))
);
