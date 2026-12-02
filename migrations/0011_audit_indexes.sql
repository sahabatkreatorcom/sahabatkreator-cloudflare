-- Login throttling reads `audit_log` (see src/lib/throttle.ts), so those two
-- counters need covering indexes. The existing idx_audit_tenant starts with
-- tenant_id, which is NULL for login attempts — it cannot serve these queries.
--
-- Both are partial in effect: `action` is highly selective ('login.failed' is a
-- tiny slice of the table), so the index stays small.

CREATE INDEX IF NOT EXISTS idx_audit_action_target
  ON audit_log(action, target, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_action_ip
  ON audit_log(action, ip, created_at DESC);
