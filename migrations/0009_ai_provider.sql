-- ─── 0009: admin-controlled AI provider ────────────────────────────────────
-- One platform-wide row. Tenants still choose their own agent persona/model,
-- but the transport (Workers AI vs an OpenAI-compatible endpoint) is an
-- operator decision so switching providers does not require a redeploy.
--
-- The API key is never stored here. It is read from the Worker secret
-- OPENAI_COMPATIBLE_API_KEY, which survives config edits and is not returned
-- by any API.

CREATE TABLE IF NOT EXISTS ai_provider_settings (
  id               TEXT PRIMARY KEY CHECK (id = 'default'),
  provider         TEXT NOT NULL DEFAULT 'workers_ai',
  workers_model    TEXT NOT NULL DEFAULT '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  base_url         TEXT,
  openai_model     TEXT,
  extra_headers    TEXT NOT NULL DEFAULT '{}',
  timeout_ms       INTEGER NOT NULL DEFAULT 30000,
  fallback_workers INTEGER NOT NULL DEFAULT 1,
  enabled          INTEGER NOT NULL DEFAULT 1,
  updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO ai_provider_settings (id, provider, workers_model)
VALUES ('default', 'workers_ai', '@cf/meta/llama-3.3-70b-instruct-fp8-fast');
