-- SSL/TLS module. Idempotent (CREATE ... IF NOT EXISTS).

-- Installed certificates: one per web site (scope='domain') plus panel/mail service certificates (scope='service').
CREATE TABLE IF NOT EXISTS ssl_certs (
  id INTEGER PRIMARY KEY,
  scope TEXT NOT NULL DEFAULT 'domain' CHECK (scope IN ('domain', 'service')),
  account_id INTEGER REFERENCES accounts(id) ON DELETE CASCADE,
  domain_id INTEGER REFERENCES domains(id) ON DELETE CASCADE,
  service TEXT,                                   -- 'panel' | 'mail' (scope = service)
  name TEXT NOT NULL,                             -- primary name; directory /etc/krevia/ssl/<name> (services: _service/<service>)
  kind TEXT NOT NULL CHECK (kind IN ('autossl', 'custom', 'selfsigned')),
  provider TEXT NOT NULL DEFAULT '',              -- letsencrypt | letsencrypt_staging | zerossl | custom | self
  names TEXT NOT NULL DEFAULT '[]',               -- JSON array of covered host names
  subject_cn TEXT NOT NULL DEFAULT '',
  issuer_cn TEXT NOT NULL DEFAULT '',
  issuer_org TEXT NOT NULL DEFAULT '',
  serial TEXT NOT NULL DEFAULT '',
  fingerprint TEXT NOT NULL DEFAULT '',           -- sha256 of the leaf certificate (hex, upper)
  key_type TEXT NOT NULL DEFAULT 'rsa',
  key_bits INTEGER NOT NULL DEFAULT 2048,
  not_before TEXT NOT NULL,
  not_after TEXT NOT NULL,
  auto_renew INTEGER NOT NULL DEFAULT 1,
  simulated INTEGER NOT NULL DEFAULT 0,           -- issued by the sim-mode fake CA
  chain_complete INTEGER NOT NULL DEFAULT 1,
  notified_days INTEGER,                          -- smallest expiry threshold already notified
  last_renewed_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ssl_certs_domain ON ssl_certs(domain_id) WHERE domain_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_ssl_certs_service ON ssl_certs(service) WHERE service IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ssl_certs_account ON ssl_certs(account_id);
CREATE INDEX IF NOT EXISTS idx_ssl_certs_expiry ON ssl_certs(not_after);

-- Issuance / installation history (SSL Issuance History).
CREATE TABLE IF NOT EXISTS ssl_history (
  id INTEGER PRIMARY KEY,
  account_id INTEGER,
  domain_id INTEGER,
  domain_name TEXT NOT NULL,
  action TEXT NOT NULL,                           -- issue | renew | install | selfsigned | delete | check
  kind TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('success', 'failed', 'skipped')),
  message TEXT NOT NULL DEFAULT '',               -- Bahasa Indonesia
  message_en TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',                -- tail of the acme.sh output
  names TEXT NOT NULL DEFAULT '[]',
  not_after TEXT,
  simulated INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'user',            -- user | admin | timer | event
  user_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ssl_history_account ON ssl_history(account_id, id);
CREATE INDEX IF NOT EXISTS idx_ssl_history_domain ON ssl_history(domain_id, id);

-- Private keys generated in the panel (for CSRs). The PEM lives on disk (0600), never in the database.
CREATE TABLE IF NOT EXISTS ssl_keys (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  key_type TEXT NOT NULL DEFAULT 'rsa',
  key_bits INTEGER NOT NULL DEFAULT 2048,
  fingerprint TEXT NOT NULL,                      -- sha256 of the public key (SPKI DER, hex)
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ssl_keys_account ON ssl_keys(account_id);

CREATE TABLE IF NOT EXISTS ssl_csrs (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  key_id INTEGER NOT NULL REFERENCES ssl_keys(id) ON DELETE CASCADE,
  common_name TEXT NOT NULL,
  names TEXT NOT NULL DEFAULT '[]',
  organization TEXT NOT NULL DEFAULT '',
  organization_unit TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  csr_pem TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ssl_csrs_account ON ssl_csrs(account_id);

-- AutoSSL opt-outs: per account (admin) and per domain (customer).
CREATE TABLE IF NOT EXISTS ssl_account_prefs (
  account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  autossl INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS ssl_domain_prefs (
  domain_id INTEGER PRIMARY KEY REFERENCES domains(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  autossl INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
