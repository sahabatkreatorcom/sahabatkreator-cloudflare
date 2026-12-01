-- ─── 0007: platform plans + admin console ───────────────────────────────────
-- Plans move out of the hardcoded map in routes/settings.ts and into a table, so
-- the operator console can show what a plan allows and change a tenant's plan
-- without touching D1 by hand.
--
-- Enforcement is intentionally NOT part of this migration: the limits below are
-- descriptive for now. `settings.ts` reads them to display usage against quota.

CREATE TABLE IF NOT EXISTS plans (
  code          TEXT PRIMARY KEY,             -- matches tenants.plan
  name          TEXT NOT NULL,
  price_monthly INTEGER NOT NULL DEFAULT 0,   -- IDR, 0 = free
  seats         INTEGER NOT NULL DEFAULT 3,
  channels      INTEGER NOT NULL DEFAULT 3,
  contacts      INTEGER NOT NULL DEFAULT 500,
  features      TEXT NOT NULL DEFAULT '[]',   -- JSON array of strings
  sort_order    INTEGER NOT NULL DEFAULT 0,
  is_public     INTEGER NOT NULL DEFAULT 1,   -- shown on pricing pages
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO plans (code, name, price_monthly, seats, channels, contacts, features, sort_order, is_public) VALUES
  ('trial', 'Trial', 0, 3, 3, 500,
   '["All core features","14-day limit","Demo channels"]', 1, 1),
  ('starter', 'Starter', 199000, 3, 4, 2000,
   '["Inbox & contacts","4 channels","Content calendar","AI agent (basic)"]', 2, 1),
  ('growth', 'Growth', 499000, 10, 10, 25000,
   '["Everything in Starter","Flow builder","Broadcast & approvals","Full AI agent"]', 3, 1),
  ('enterprise', 'Enterprise', 1499000, 100, 100, 500000,
   '["Everything in Growth","White-label domain","Custom CSS","Priority support"]', 4, 0);

-- The console filters and sorts on these.
CREATE INDEX IF NOT EXISTS idx_tenants_status ON tenants (status);
CREATE INDEX IF NOT EXISTS idx_tenants_plan ON tenants (plan);
CREATE INDEX IF NOT EXISTS idx_tenants_created ON tenants (created_at);
