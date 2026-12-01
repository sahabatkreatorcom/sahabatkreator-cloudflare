-- ─── 0008: bridge-backed channels ──────────────────────────────────────────
-- While platform app approvals are pending, accounts are connected through the
-- interim bridge service. The platform tokens stay there; our channels table
-- keeps only the account reference so the rest of the app can treat a bridge
-- account like any other channel.

ALTER TABLE channels ADD COLUMN is_bridge INTEGER NOT NULL DEFAULT 0;
ALTER TABLE channels ADD COLUMN bridge_account_id TEXT;

CREATE INDEX IF NOT EXISTS idx_channels_bridge ON channels (tenant_id, is_bridge);

-- Some platforms (Facebook Page, YouTube, Pinterest, LinkedIn org) need an
-- asset choice after the OAuth code is exchanged. The bridge issues a pending
-- id valid for 10 minutes; we keep the asset list here until the user picks.
CREATE TABLE IF NOT EXISTS bridge_pending (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id     TEXT,
  platform    TEXT NOT NULL,
  assets      TEXT NOT NULL DEFAULT '[]',
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_bridge_pending_tenant
  ON bridge_pending (tenant_id, expires_at);
