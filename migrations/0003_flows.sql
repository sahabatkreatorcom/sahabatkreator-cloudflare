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

-- Demo flow so the builder is not empty on first open.
INSERT OR IGNORE INTO flows
  (id, tenant_id, name, description, status, trigger_type, trigger_config, graph, runs_count, last_run_at, created_at, updated_at)
VALUES (
  'fl_welcome',
  'tnt_sahabat',
  'Welcome & qualify',
  'Greets new DMs, tags the contact, and hands hot leads to a human.',
  'active',
  'inbound_message',
  '{"platforms":["instagram","whatsapp"]}',
  '{"nodes":[
     {"id":"n1","type":"sk","position":{"x":40,"y":120},"data":{"kind":"trigger","label":"New message","config":{"triggerType":"inbound_message"}}},
     {"id":"n2","type":"sk","position":{"x":270,"y":120},"data":{"kind":"message","label":"Send greeting","config":{"text":"Halo! Terima kasih sudah menghubungi SahabatKreator. Ada yang bisa kami bantu?"}}},
     {"id":"n3","type":"sk","position":{"x":500,"y":120},"data":{"kind":"condition","label":"Mentions price?","config":{"field":"message","operator":"contains","value":"harga"}}},
     {"id":"n4","type":"sk","position":{"x":730,"y":40},"data":{"kind":"message","label":"Send price list","config":{"text":"Paket kami: Starter Rp1.500.000, Growth Rp2.400.000, Premium Rp2.400.000 (promo Desember Rp1.920.000)."}}},
     {"id":"n5","type":"sk","position":{"x":730,"y":210},"data":{"kind":"tag","label":"Tag: inquiry","config":{"tags":["inquiry"]}}},
     {"id":"n6","type":"sk","position":{"x":960,"y":120},"data":{"kind":"end","label":"End","config":{}}}
   ],
   "edges":[
     {"id":"e1","source":"n1","target":"n2"},
     {"id":"e2","source":"n2","target":"n3"},
     {"id":"e3","source":"n3","target":"n4","sourceHandle":"yes","label":"yes"},
     {"id":"e4","source":"n3","target":"n5","sourceHandle":"no","label":"no"},
     {"id":"e5","source":"n4","target":"n6"},
     {"id":"e6","source":"n5","target":"n6"}
   ]}',
  12,
  datetime('now','-2 hours'),
  datetime('now','-20 days'),
  datetime('now','-1 day')
);
