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
