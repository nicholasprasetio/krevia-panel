-- Module `me` — personal area. Core tables used (not created here): users, sessions, api_tokens,
-- notifications, login_attempts, audit_log.

-- per-user e-mail preference for each notification category (missing row = default = e-mail on)
CREATE TABLE IF NOT EXISTS me_notification_prefs (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category   TEXT NOT NULL,                       -- security | billing | tickets | account | system
  email      INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, category)
);

-- security bookkeeping that the core users table has no columns for
CREATE TABLE IF NOT EXISTS me_user_meta (
  user_id                INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  totp_enabled_at        TEXT,
  recovery_generated_at  TEXT
);

-- failed re-authentication attempts (wrong current password / wrong 2FA code on sensitive actions)
CREATE TABLE IF NOT EXISTS me_reauth_failures (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ip         TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_me_reauth_user ON me_reauth_failures(user_id, created_at);

-- login history (GET /me/login-history, /me/security) filters core login_attempts by user_id OR username
CREATE INDEX IF NOT EXISTS idx_me_login_attempts_user ON login_attempts(user_id, id);
CREATE INDEX IF NOT EXISTS idx_me_login_attempts_username ON login_attempts(username COLLATE NOCASE);
