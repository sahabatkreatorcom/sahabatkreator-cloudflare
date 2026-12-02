-- 0005 — saved replies (snippets)
--
-- Canned answers agents reuse every day. `shortcut` is what you type after "/"
-- in the composer; `use_count` feeds the "most used" ordering.

CREATE TABLE IF NOT EXISTS saved_replies (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  shortcut   TEXT,
  tags       TEXT NOT NULL DEFAULT '[]',
  use_count  INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_saved_replies_tenant ON saved_replies(tenant_id, use_count DESC);
