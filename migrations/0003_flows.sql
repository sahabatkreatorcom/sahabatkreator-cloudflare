-- Flow builder: visual automations over conversations.
--
-- A flow is a graph (nodes + edges) stored as JSON, so the canvas can be saved
-- verbatim without a relational projection. Runs are relational because the
-- cron sweeper has to find "waiting" runs cheaply.

CREATE TABLE IF NOT EXISTS flows (
  id             TEXT PRIMARY KEY,
  tenant_id      TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  description    TEXT,
  -- draft | active | paused
  status         TEXT NOT NULL DEFAULT 'draft',
  -- inbound_message | keyword | new_contact | manual
  trigger_type   TEXT NOT NULL DEFAULT 'inbound_message',
  trigger_config TEXT NOT NULL DEFAULT '{}',
  -- { nodes: [...], edges: [...] } — reactflow-compatible
  graph          TEXT NOT NULL DEFAULT '{"nodes":[],"edges":[]}',
  runs_count     INTEGER NOT NULL DEFAULT 0,
  last_run_at    TEXT,
  created_by     TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_flows_tenant ON flows(tenant_id, status);

CREATE TABLE IF NOT EXISTS flow_runs (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  flow_id         TEXT NOT NULL REFERENCES flows(id) ON DELETE CASCADE,
  conversation_id TEXT,
  contact_id      TEXT,
  -- running | waiting | completed | failed
  status          TEXT NOT NULL DEFAULT 'running',
  current_node    TEXT,
  next_run_at     TEXT,
  -- JSON bag of variables produced by nodes (last message, matched keyword…)
  context         TEXT NOT NULL DEFAULT '{}',
  error           TEXT,
  started_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_flow_runs_tenant ON flow_runs(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_flow_runs_due ON flow_runs(status, next_run_at);
CREATE INDEX IF NOT EXISTS idx_flow_runs_convo ON flow_runs(conversation_id);

CREATE TABLE IF NOT EXISTS flow_steps (
  id         TEXT PRIMARY KEY,
  run_id     TEXT NOT NULL REFERENCES flow_runs(id) ON DELETE CASCADE,
  node_id    TEXT,
  node_type  TEXT,
  status     TEXT NOT NULL DEFAULT 'ok',
  detail     TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_flow_steps_run ON flow_steps(run_id, created_at);
