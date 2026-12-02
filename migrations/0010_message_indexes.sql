-- Hot path index for the dashboard and inbox.
--
-- `messages` already had (conversation_id, created_at) and (tenant_id,
-- external_id), but every dashboard aggregate filters by tenant_id and ranges
-- over created_at:
--
--   WHERE tenant_id = ? AND direction = 'incoming'
--     AND created_at >= datetime('now','-7 days')
--
-- Without this index those are table scans per tenant. The DESC direction
-- matches the "recent messages" query (ORDER BY created_at DESC LIMIT 8) so it
-- is served straight from the index.

CREATE INDEX IF NOT EXISTS idx_msg_tenant_created
  ON messages(tenant_id, created_at DESC);
