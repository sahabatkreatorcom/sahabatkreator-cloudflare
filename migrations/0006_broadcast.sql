-- 0006 — broadcast enrollments
--
-- A broadcast is just a flow that runs once per contact. The enrollment table
-- is the queue: the 5-minute cron drains it in batches so a 5.000-contact send
-- does not blow the Worker's subrequest budget in a single invocation.

CREATE TABLE IF NOT EXISTS flow_enrollments (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  flow_id         TEXT NOT NULL REFERENCES flows(id) ON DELETE CASCADE,
  contact_id      TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  conversation_id TEXT,
  status          TEXT NOT NULL DEFAULT 'queued',  -- queued|running|completed|failed|skipped|cancelled
  scheduled_at    TEXT NOT NULL DEFAULT (datetime('now')),
  run_id          TEXT,
  error           TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (flow_id, contact_id)
);

CREATE INDEX IF NOT EXISTS idx_enroll_due    ON flow_enrollments(status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_enroll_flow   ON flow_enrollments(flow_id, status);
CREATE INDEX IF NOT EXISTS idx_enroll_tenant ON flow_enrollments(tenant_id, status);
