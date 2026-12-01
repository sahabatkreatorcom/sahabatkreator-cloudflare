-- ============================================================================
-- SahabatKreator — multi-tenant schema (Cloudflare D1 / SQLite)
-- Tenant isolation is enforced at the application layer: every query carries
-- tenant_id, and every mutating route re-checks membership. D1 has no RLS.
-- ============================================================================

PRAGMA foreign_keys = ON;

-- ─── Tenancy ────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS tenants (
  id                  TEXT PRIMARY KEY,
  slug                TEXT NOT NULL UNIQUE,
  name                TEXT NOT NULL,
  domain              TEXT UNIQUE,              -- custom white-label domain
  logo_url            TEXT,
  favicon_url         TEXT,
  primary_color       TEXT NOT NULL DEFAULT '#6D5EF8',
  accent_color        TEXT NOT NULL DEFAULT '#22D3EE',
  login_headline      TEXT DEFAULT 'Masuk ke workspace Anda',
  support_email       TEXT,
  email_from_name     TEXT,                     -- white-label sender name
  email_from_address  TEXT,
  hide_branding       INTEGER NOT NULL DEFAULT 1, -- 1 = fully white label
  custom_css          TEXT,
  plan                TEXT NOT NULL DEFAULT 'growth',
  status              TEXT NOT NULL DEFAULT 'active', -- active | suspended | trial
  timezone            TEXT NOT NULL DEFAULT 'Asia/Jakarta',
  locale              TEXT NOT NULL DEFAULT 'id',
  trial_ends_at       TEXT,
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_tenants_domain ON tenants(domain);

CREATE TABLE IF NOT EXISTS users (
  id             TEXT PRIMARY KEY,
  email          TEXT NOT NULL UNIQUE,
  password_hash  TEXT NOT NULL,                 -- pbkdf2$iterations$salt$hash
  name           TEXT NOT NULL,
  avatar_url     TEXT,
  is_super_admin INTEGER NOT NULL DEFAULT 0,
  last_login_at  TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS memberships (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       TEXT NOT NULL DEFAULT 'agent',     -- owner | admin | agent | viewer
  status     TEXT NOT NULL DEFAULT 'active',    -- active | invited | disabled
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (tenant_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_memberships_user ON memberships(user_id);
CREATE INDEX IF NOT EXISTS idx_memberships_tenant ON memberships(tenant_id);

CREATE TABLE IF NOT EXISTS sessions (
  id         TEXT PRIMARY KEY,                  -- sha256 of the cookie token
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id  TEXT,
  user_agent TEXT,
  ip         TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS invites (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email      TEXT NOT NULL,
  role       TEXT NOT NULL DEFAULT 'agent',
  token      TEXT NOT NULL UNIQUE,
  invited_by TEXT,
  expires_at TEXT NOT NULL,
  accepted_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ─── Channels (connected social accounts) ───────────────────────────────────
-- OAuth tokens live here, encrypted with ENCRYPTION_KEY. Nothing leaves the
-- workspace: SahabatKreator calls the platform APIs directly.

CREATE TABLE IF NOT EXISTS channels (
  id                TEXT PRIMARY KEY,
  tenant_id         TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  platform          TEXT NOT NULL,               -- instagram | facebook | whatsapp | x | tiktok | linkedin
  provider_account_id TEXT,                      -- platform-side account/page id
  username          TEXT,
  display_name      TEXT,
  avatar_url        TEXT,
  access_token      TEXT,                        -- encrypted (AES-GCM)
  refresh_token     TEXT,                        -- encrypted (AES-GCM)
  token_expires_at  TEXT,
  scopes            TEXT,
  page_id           TEXT,                        -- Meta page / IG business id
  is_active         INTEGER NOT NULL DEFAULT 1,
  health            TEXT NOT NULL DEFAULT 'healthy', -- healthy | warning | error
  health_reason     TEXT,
  can_publish       INTEGER NOT NULL DEFAULT 1,
  can_message       INTEGER NOT NULL DEFAULT 1,
  webhook_subscribed INTEGER NOT NULL DEFAULT 0,
  is_demo           INTEGER NOT NULL DEFAULT 0,  -- 1 = sample data, no live token
  last_sync_at      TEXT,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (tenant_id, platform, provider_account_id)
);
CREATE INDEX IF NOT EXISTS idx_channels_tenant ON channels(tenant_id);

-- Short-lived OAuth handshake state (PKCE + CSRF).
CREATE TABLE IF NOT EXISTS oauth_states (
  id            TEXT PRIMARY KEY,                -- random state value
  tenant_id     TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL,
  platform      TEXT NOT NULL,
  code_verifier TEXT,
  redirect_uri  TEXT NOT NULL,
  return_to     TEXT,
  expires_at    TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_oauth_tenant ON oauth_states(tenant_id);

-- ─── CRM ────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS contacts (
  id             TEXT PRIMARY KEY,
  tenant_id      TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name           TEXT,
  email          TEXT,
  phone          TEXT,
  avatar_url     TEXT,
  company        TEXT,
  stage          TEXT NOT NULL DEFAULT 'lead',  -- lead | qualified | customer | churned
  score          INTEGER NOT NULL DEFAULT 0,
  sentiment      TEXT,                          -- positive | neutral | negative
  source         TEXT,                          -- instagram_dm | comment | form ...
  tags           TEXT NOT NULL DEFAULT '[]',    -- JSON array
  custom_fields  TEXT NOT NULL DEFAULT '{}',    -- JSON object
  owner_id       TEXT,
  notes          TEXT,
  last_seen_at   TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_contacts_tenant ON contacts(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_contacts_stage ON contacts(tenant_id, stage);
CREATE INDEX IF NOT EXISTS idx_contacts_email ON contacts(tenant_id, email);

CREATE TABLE IF NOT EXISTS contact_identities (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contact_id  TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  platform    TEXT NOT NULL,
  external_id TEXT NOT NULL,                    -- platform-scoped user id
  username    TEXT,
  UNIQUE (tenant_id, platform, external_id)
);
CREATE INDEX IF NOT EXISTS idx_identity_contact ON contact_identities(contact_id);

CREATE TABLE IF NOT EXISTS deals (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contact_id  TEXT REFERENCES contacts(id) ON DELETE SET NULL,
  title       TEXT NOT NULL,
  value       REAL NOT NULL DEFAULT 0,
  currency    TEXT NOT NULL DEFAULT 'IDR',
  stage       TEXT NOT NULL DEFAULT 'new',      -- new | contacted | proposal | won | lost
  owner_id    TEXT,
  expected_at TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_deals_tenant ON deals(tenant_id, stage);

-- ─── Inbox ──────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS conversations (
  id                    TEXT PRIMARY KEY,
  tenant_id             TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  channel_id            TEXT REFERENCES channels(id) ON DELETE SET NULL,
  contact_id            TEXT REFERENCES contacts(id) ON DELETE SET NULL,
  external_id           TEXT,                    -- platform conversation / thread id
  participant_external_id TEXT,                  -- platform user id of the other side
  platform              TEXT NOT NULL,
  subject               TEXT,
  status                TEXT NOT NULL DEFAULT 'open',  -- open | pending | closed
  assignee_id           TEXT,
  unread_count          INTEGER NOT NULL DEFAULT 0,
  ai_enabled            INTEGER NOT NULL DEFAULT 1,
  ai_paused_reason      TEXT,                    -- human_takeover | escalated | disabled
  last_message_preview  TEXT,
  last_message_at       TEXT,
  created_at            TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at            TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (tenant_id, external_id)
);
CREATE INDEX IF NOT EXISTS idx_conv_tenant ON conversations(tenant_id, last_message_at DESC);
CREATE INDEX IF NOT EXISTS idx_conv_status ON conversations(tenant_id, status);

CREATE TABLE IF NOT EXISTS messages (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  external_id       TEXT,                    -- platform message id
  direction       TEXT NOT NULL,                 -- incoming | outgoing
  author_type     TEXT NOT NULL DEFAULT 'contact', -- contact | agent | ai | system
  author_id       TEXT,
  text            TEXT,
  attachments     TEXT NOT NULL DEFAULT '[]',    -- JSON array
  status          TEXT NOT NULL DEFAULT 'sent',  -- queued | sent | delivered | read | failed
  error           TEXT,
  is_internal     INTEGER NOT NULL DEFAULT 0,    -- internal notes never leave the app
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_msg_external ON messages(tenant_id, external_id);

-- ─── Content: posts, media, queue ───────────────────────────────────────────

CREATE TABLE IF NOT EXISTS posts (
  id             TEXT PRIMARY KEY,
  tenant_id      TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  external_post_id TEXT,                   -- platform post id
  title          TEXT,
  content        TEXT NOT NULL DEFAULT '',
  status         TEXT NOT NULL DEFAULT 'draft',
                 -- draft | pending_approval | scheduled | publishing | published | failed | partial
  scheduled_for  TEXT,
  timezone       TEXT,
  platforms      TEXT NOT NULL DEFAULT '[]',     -- JSON: [{channelId, platform, accountId}]
  media          TEXT NOT NULL DEFAULT '[]',     -- JSON: [{key,url,type}]
  tags           TEXT NOT NULL DEFAULT '[]',
  campaign       TEXT,
  requires_approval INTEGER NOT NULL DEFAULT 0,
  approved_by    TEXT,
  created_by     TEXT,
  error          TEXT,
  metrics        TEXT NOT NULL DEFAULT '{}',     -- JSON: impressions, likes...
  results        TEXT NOT NULL DEFAULT '[]',     -- JSON: per-platform publish outcome
  published_at   TEXT,
  external_id    TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_posts_tenant ON posts(tenant_id, scheduled_for);
CREATE INDEX IF NOT EXISTS idx_posts_status ON posts(tenant_id, status);

CREATE TABLE IF NOT EXISTS media_assets (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  r2_key     TEXT NOT NULL,
  url        TEXT NOT NULL,
  filename   TEXT,
  mime_type  TEXT,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  width      INTEGER,
  height     INTEGER,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_media_tenant ON media_assets(tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS queue_slots (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  weekday    INTEGER NOT NULL,                   -- 0 = Sunday
  hour       INTEGER NOT NULL,
  minute     INTEGER NOT NULL DEFAULT 0,
  label      TEXT,
  is_active  INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_slots_tenant ON queue_slots(tenant_id, weekday, hour);

-- ─── Agentic layer ──────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS agents (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name            TEXT NOT NULL DEFAULT 'Sahabat AI',
  persona         TEXT NOT NULL DEFAULT '',
  tone            TEXT NOT NULL DEFAULT 'friendly',
  language        TEXT NOT NULL DEFAULT 'id',
  model           TEXT,
  temperature     REAL NOT NULL DEFAULT 0.4,
  is_active       INTEGER NOT NULL DEFAULT 1,
  auto_reply      INTEGER NOT NULL DEFAULT 1,    -- reply without human approval
  max_turns       INTEGER NOT NULL DEFAULT 6,
  escalate_after  INTEGER NOT NULL DEFAULT 3,    -- unanswered turns before handoff
  handoff_keywords TEXT NOT NULL DEFAULT '[]',
  business_hours  TEXT NOT NULL DEFAULT '{}',    -- JSON
  enabled_tools   TEXT NOT NULL DEFAULT '[]',    -- JSON array of tool names
  confidence_floor REAL NOT NULL DEFAULT 0.55,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_agents_tenant ON agents(tenant_id);

CREATE TABLE IF NOT EXISTS knowledge (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  content    TEXT NOT NULL,
  source_url TEXT,
  is_active  INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_knowledge_tenant ON knowledge(tenant_id);

CREATE TABLE IF NOT EXISTS ai_runs (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversation_id TEXT,
  agent_id        TEXT,
  model           TEXT,
  input_tokens    INTEGER NOT NULL DEFAULT 0,
  output_tokens   INTEGER NOT NULL DEFAULT 0,
  tool_calls      TEXT NOT NULL DEFAULT '[]',
  latency_ms      INTEGER NOT NULL DEFAULT 0,
  outcome         TEXT,                          -- replied | escalated | no_action | error
  error           TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ai_runs_tenant ON ai_runs(tenant_id, created_at DESC);

-- ─── Platform plumbing ──────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS webhook_events (
  id           TEXT PRIMARY KEY,                 -- provider event id (dedupe key)
  tenant_id    TEXT,
  event_type   TEXT NOT NULL,
  payload      TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending',  -- pending | processed | failed
  attempts     INTEGER NOT NULL DEFAULT 0,
  error        TEXT,
  received_at  TEXT NOT NULL DEFAULT (datetime('now')),
  processed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_webhook_status ON webhook_events(status, received_at);

CREATE TABLE IF NOT EXISTS api_keys (
  id           TEXT PRIMARY KEY,
  tenant_id    TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  key_prefix   TEXT NOT NULL,
  key_hash     TEXT NOT NULL,
  scopes       TEXT NOT NULL DEFAULT '["read"]',
  last_used_at TEXT,
  revoked_at   TEXT,
  created_by   TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS audit_log (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT,
  user_id    TEXT,
  action     TEXT NOT NULL,
  target     TEXT,
  meta       TEXT NOT NULL DEFAULT '{}',
  ip         TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_tenant ON audit_log(tenant_id, created_at DESC);

-- ─── Knowledge search (FTS5) ────────────────────────────────────────────────

CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts USING fts5(
  title,
  content,
  knowledge_id UNINDEXED,
  tenant_id UNINDEXED,
  tokenize = 'unicode61'
);
