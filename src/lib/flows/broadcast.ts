// Broadcasts: resolve an audience once, enrol it as runs, then drain the send
// queue in cron-sized batches so a large send stays inside the subrequest budget.

import type { Env } from "../../types";
import { one, run, all, batch } from "../db";
import { newId } from "../crypto";
import { startRun, advanceRun } from "./run";
import { parseGraph, type FlowRow } from "./types";

// ─── Broadcast ──────────────────────────────────────────────────────────────

/**
 * Broadcasts are flows that run once per contact instead of being triggered by
 * a message. `flow_enrollments` is the queue; the cron drains it in batches so
 * a large audience does not exhaust the Worker's subrequest budget at once.
 */

export interface AudienceFilter {
  stage?: string | null;
  tag?: string | null;
}

interface AudienceRow {
  contact_id: string;
  conversation_id: string | null;
}

/**
 * Contacts matching the segment, each with the conversation a message would go
 * to. Contacts tagged `opt-out` are always excluded — a broadcast must never
 * resurrect someone who asked to be left alone.
 */
export async function resolveAudience(
  env: Env,
  tenantId: string,
  filter: AudienceFilter,
  limit = 5000,
): Promise<AudienceRow[]> {
  const clauses = ["ct.tenant_id = ?", "coalesce(ct.tags,'') NOT LIKE '%\"opt-out\"%'"];
  const params: unknown[] = [tenantId];

  if (filter.stage) {
    clauses.push("ct.stage = ?");
    params.push(filter.stage);
  } else {
    clauses.push("ct.stage != 'churned'");
  }
  if (filter.tag) {
    clauses.push("ct.tags LIKE ?");
    params.push(`%"${filter.tag}"%`);
  }

  return all<AudienceRow>(
    env.DB,
    `SELECT ct.id AS contact_id,
            (SELECT cv.id FROM conversations cv
              WHERE cv.contact_id = ct.id AND cv.tenant_id = ct.tenant_id
              ORDER BY datetime(coalesce(cv.last_message_at, cv.created_at)) DESC LIMIT 1) AS conversation_id
     FROM contacts ct
     WHERE ${clauses.join(" AND ")}
     ORDER BY ct.created_at DESC
     LIMIT ?`,
    ...params,
    limit,
  );
}

export async function previewAudience(
  env: Env,
  tenantId: string,
  filter: AudienceFilter,
): Promise<{ total: number; reachable: number }> {
  const rows = await resolveAudience(env, tenantId, filter);
  return { total: rows.length, reachable: rows.filter((r) => r.conversation_id).length };
}

/**
 * Queues the audience. `INSERT OR IGNORE` on the (flow_id, contact_id) unique
 * index makes re-running a broadcast idempotent — already-enrolled contacts are
 * simply skipped, so a half-finished send can be resumed safely.
 */
export async function enrollAudience(
  env: Env,
  flow: FlowRow,
  filter: AudienceFilter,
): Promise<{ enrolled: number; total: number; reachable: number }> {
  const rows = await resolveAudience(env, flow.tenant_id, filter);
  const reachable = rows.filter((r) => r.conversation_id);

  const countEnrolled = async () => {
    const row = await one<{ n: number }>(
      env.DB,
      `SELECT COUNT(*) AS n FROM flow_enrollments WHERE flow_id = ? AND tenant_id = ?`,
      flow.id,
      flow.tenant_id,
    );
    return row?.n ?? 0;
  };

  const before = await countEnrolled();

  if (reachable.length) {
    const statements = reachable.map((row) =>
      env.DB.prepare(
        `INSERT OR IGNORE INTO flow_enrollments (id, tenant_id, flow_id, contact_id, conversation_id, status)
         VALUES (?, ?, ?, ?, ?, 'queued')`,
      ).bind(newId("fe"), flow.tenant_id, flow.id, row.contact_id, row.conversation_id),
    );
    // D1 caps a batch; 50 keeps it comfortably inside the limit.
    for (let i = 0; i < statements.length; i += 50) {
      await batch(env.DB, statements.slice(i, i + 50));
    }
  }

  // Report what was actually added: INSERT OR IGNORE silently skips contacts
  // that were already enrolled, and the toast must not claim otherwise.
  const enrolled = (await countEnrolled()) - before;
  return { enrolled, total: rows.length, reachable: reachable.length };
}

export async function cancelBroadcast(env: Env, tenantId: string, flowId: string): Promise<number> {
  const res = await run(
    env.DB,
    `UPDATE flow_enrollments SET status='cancelled', updated_at=datetime('now')
     WHERE flow_id = ? AND tenant_id = ? AND status = 'queued'`,
    flowId,
    tenantId,
  );
  return res.meta?.changes ?? 0;
}

export interface BroadcastStats {
  queued: number;
  running: number;
  completed: number;
  failed: number;
  skipped: number;
  cancelled: number;
  total: number;
}

export async function broadcastStats(env: Env, tenantId: string, flowId: string): Promise<BroadcastStats> {
  const rows = await all<{ status: string; n: number }>(
    env.DB,
    `SELECT status, COUNT(*) AS n FROM flow_enrollments
     WHERE flow_id = ? AND tenant_id = ? GROUP BY status`,
    flowId,
    tenantId,
  );
  const stats: BroadcastStats = {
    queued: 0,
    running: 0,
    completed: 0,
    failed: 0,
    skipped: 0,
    cancelled: 0,
    total: 0,
  };
  for (const row of rows) {
    if (row.status in stats) (stats as any)[row.status] = row.n;
    stats.total += row.n;
  }
  return stats;
}

/** Drains the broadcast queue. Called by the 5-minute cron. */
export async function runBroadcastQueue(env: Env, limit = 50): Promise<number> {
  const due = await all<{
    id: string;
    tenant_id: string;
    flow_id: string;
    contact_id: string;
    conversation_id: string | null;
  }>(
    env.DB,
    `SELECT id, tenant_id, flow_id, contact_id, conversation_id FROM flow_enrollments
     WHERE status = 'queued' AND datetime(scheduled_at) <= datetime('now')
     ORDER BY scheduled_at ASC LIMIT ?`,
    limit,
  );
  if (!due.length) return 0;

  let sent = 0;

  for (const row of due) {
    const flow = await one<FlowRow>(
      env.DB,
      `SELECT * FROM flows WHERE id = ? AND tenant_id = ? AND status = 'active'`,
      row.flow_id,
      row.tenant_id,
    );
    if (!flow) {
      // Flow paused or deleted mid-send: stop quietly instead of failing loudly.
      await run(
        env.DB,
        `UPDATE flow_enrollments SET status='skipped', error='flow_inactive', updated_at=datetime('now') WHERE id=?`,
        row.id,
      );
      continue;
    }

    if (!row.conversation_id) {
      await run(
        env.DB,
        `UPDATE flow_enrollments SET status='skipped', error='no_conversation', updated_at=datetime('now') WHERE id=?`,
        row.id,
      );
      continue;
    }

    await run(
      env.DB,
      `UPDATE flow_enrollments SET status='running', updated_at=datetime('now') WHERE id=?`,
      row.id,
    );

    try {
      const runId = await startRun(env, flow, {
        conversationId: row.conversation_id,
        contactId: row.contact_id,
        message: "",
        vars: { broadcast: true },
      });
      const outcome = await advanceRun(env, runId);
      await run(
        env.DB,
        `UPDATE flow_enrollments SET status=?, run_id=?, error=?, updated_at=datetime('now') WHERE id=?`,
        outcome === "failed" ? "failed" : "completed",
        runId,
        outcome === "failed" ? "run_failed" : null,
        row.id,
      );
      sent++;
    } catch (err) {
      await run(
        env.DB,
        `UPDATE flow_enrollments SET status='failed', error=?, updated_at=datetime('now') WHERE id=?`,
        (err as Error).message.slice(0, 300),
        row.id,
      );
    }
  }

  return sent;
}
