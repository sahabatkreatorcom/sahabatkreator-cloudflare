-- 0004 — flow triggers + analytics
--
-- 1. Indexes that make the analytics aggregate and the 5-minute cron cheap.
-- 2. A second demo flow that shows the `no_reply_timeout` trigger, so the
--    builder has an example of every trigger family. Seeded as `draft` on
--    purpose: activating it is a product decision, not a migration side effect.

CREATE INDEX IF NOT EXISTS idx_flow_steps_node  ON flow_steps(node_id, status);
CREATE INDEX IF NOT EXISTS idx_flow_runs_flow   ON flow_runs(flow_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_flow_runs_due    ON flow_runs(status, next_run_at);
CREATE INDEX IF NOT EXISTS idx_flow_runs_conv   ON flow_runs(conversation_id, started_at DESC);

INSERT OR IGNORE INTO flows
  (id, tenant_id, name, description, status, trigger_type, trigger_config, graph, created_by)
VALUES (
  'fl_followup',
  'tnt_sahabat',
  'Follow-up if no reply',
  'Nudge the contact when nobody answers for 24 hours.',
  'draft',
  'no_reply_timeout',
  '{"hours":24}',
  '{"nodes":[
     {"id":"f1","type":"sk","position":{"x":60,"y":200},"data":{"kind":"trigger","label":"No reply for 24h","config":{"triggerType":"no_reply_timeout","hours":24}}},
     {"id":"f2","type":"sk","position":{"x":330,"y":200},"data":{"kind":"condition","label":"Already a customer?","config":{"field":"stage","operator":"equals","value":"customer"}}},
     {"id":"f3","type":"sk","position":{"x":620,"y":120},"data":{"kind":"message","label":"Check in","config":{"text":"Halo, masih ada yang bisa kami bantu? Kami siap membantu kapan pun."}}},
     {"id":"f4","type":"sk","position":{"x":620,"y":320},"data":{"kind":"assign","label":"Assign agent","config":{}}},
     {"id":"f5","type":"sk","position":{"x":910,"y":200},"data":{"kind":"end","label":"End","config":{}}}
   ],
   "edges":[
     {"id":"fe1","source":"f1","target":"f2"},
     {"id":"fe2","source":"f2","target":"f3","sourceHandle":"no"},
     {"id":"fe3","source":"f2","target":"f4","sourceHandle":"yes"},
     {"id":"fe4","source":"f3","target":"f5"},
     {"id":"fe5","source":"f4","target":"f5"}
   ]}',
  'usr_owner'
);
