-- ─── 0012: integrations + password reset ───────────────────────────────────
--
-- Integrations (email via Resend, alerting via Telegram) are configured from the
-- operator console rather than with `wrangler secret put`, so the operator can
-- rotate a token without a redeploy. That means the credential has to live in
-- D1 — which is why `secret_enc` holds an AES-GCM blob produced by
-- `encryptSecret(..., ENCRYPTION_KEY)`, never plaintext. Saving is refused when
-- ENCRYPTION_KEY is absent (see src/lib/integrations.ts).
--
-- `config` holds the non-secret half (from-address, chat id, …) as JSON so
-- adding a field does not need a migration.

CREATE TABLE IF NOT EXISTS platform_integrations (
  id          TEXT PRIMARY KEY CHECK (id IN ('email', 'telegram')),
  enabled     INTEGER NOT NULL DEFAULT 0,
  config      TEXT NOT NULL DEFAULT '{}',
  secret_enc  TEXT,
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO platform_integrations (id, enabled) VALUES ('email', 0);
INSERT OR IGNORE INTO platform_integrations (id, enabled) VALUES ('telegram', 0);

-- Password reset tokens.
--
-- Only the SHA-256 of the token is stored, for the same reason session tokens
-- are hashed: a dump of this table must not be enough to take over an account.
-- A row is single-use (`used_at`) and short-lived (`expires_at`).
CREATE TABLE IF NOT EXISTS password_resets (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL UNIQUE,
  expires_at  TEXT NOT NULL,
  used_at     TEXT,
  ip          TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_resets(user_id);
CREATE INDEX IF NOT EXISTS idx_password_resets_expiry ON password_resets(expires_at);

-- ─── Internal plan ─────────────────────────────────────────────────────────
--
-- The operator's own workspace needs a plan code, and every existing plan has a
-- price. Left on `enterprise`, the platform's own workspace would show up as
-- Rp 1.499.000 of MRR in the console — revenue that does not exist.
--
-- price 0, is_public 0: never offered to customers, never counted as income.
INSERT OR IGNORE INTO plans
  (code, name, price_monthly, seats, channels, contacts, features, sort_order, is_public)
VALUES
  ('internal', 'Internal', 0, 1000, 1000, 1000000, '["Platform operator workspace"]', 0, 0);
