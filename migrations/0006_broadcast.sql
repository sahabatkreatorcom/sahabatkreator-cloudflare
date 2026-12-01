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

-- Example broadcast, kept as draft so a migration never messages anyone.
INSERT OR IGNORE INTO flows
  (id, tenant_id, name, description, status, trigger_type, trigger_config, graph, created_by)
VALUES (
  'fl_broadcast',
  'tnt_sahabat',
  'December promo blast',
  'Kirim pengumuman promo ke kontak terpilih.',
  'draft',
  'broadcast',
  '{"throttlePerMinute":10}',
  '{"nodes":[
     {"id":"b1","type":"sk","position":{"x":60,"y":180},"data":{"kind":"trigger","label":"Broadcast","config":{"triggerType":"broadcast"}}},
     {"id":"b2","type":"sk","position":{"x":330,"y":180},"data":{"kind":"message","label":"Promo message","config":{"text":"Halo! Promo Desember: Premium Rp1.920.000 (hemat 20%) sampai 31 Desember. Balas PROMO kalau mau dibantu aktivasi."}}},
     {"id":"b3","type":"sk","position":{"x":620,"y":180},"data":{"kind":"tag","label":"Tag: promo-dec","config":{"tags":["promo-dec"]}}},
     {"id":"b4","type":"sk","position":{"x":900,"y":180},"data":{"kind":"end","label":"End","config":{}}}
   ],
   "edges":[
     {"id":"be1","source":"b1","target":"b2"},
     {"id":"be2","source":"b2","target":"b3"},
     {"id":"be3","source":"b3","target":"b4"}
   ]}',
  'usr_owner'
);
