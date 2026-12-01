// Flow builder API — CRUD, activation, dry run and run history.

import { Hono } from "hono";
import type { Env, Variables } from "../types";
import { all, one, run, parseJson, toIso, audit } from "../lib/db";
import { requireAuth, requireRole } from "../lib/auth";
import { newId } from "../lib/crypto";
import {
  parseGraph,
  simulateFlow,
  startRun,
  advanceRun,
  previewAudience,
  enrollAudience,
  cancelBroadcast,
  broadcastStats,
  pendingApprovals,
  decideApproval,
  type FlowRow,
} from "../lib/flows";

const flows = new Hono<{ Bindings: Env; Variables: Variables }>();
flows.use("*", requireAuth);

function serialize(row: FlowRow & Record<string, any>) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    status: row.status,
    triggerType: row.trigger_type,
    triggerConfig: parseJson(row.trigger_config, {}),
    graph: parseGraph(row.graph),
    runs: row.runs_count ?? 0,
    lastRunAt: toIso(row.last_run_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

flows.get("/", async (c) => {
  const { tenant } = c.get("auth");
  const rows = await all<FlowRow & Record<string, any>>(
    c.env.DB,
    `SELECT * FROM flows WHERE tenant_id = ? ORDER BY updated_at DESC`,
    tenant.id,
  );

  const stats = await all<{ flow_id: string; status: string; n: number }>(
    c.env.DB,
    `SELECT flow_id, status, COUNT(*) AS n FROM flow_runs
     WHERE tenant_id = ? GROUP BY flow_id, status`,
    tenant.id,
  );

  const byFlow: Record<string, Record<string, number>> = {};
  for (const s of stats) {
    byFlow[s.flow_id] = byFlow[s.flow_id] ?? {};
    byFlow[s.flow_id][s.status] = s.n;
  }

  return c.json({
    flows: rows.map((row) => ({
      ...serialize(row),
      runStats: {
        completed: byFlow[row.id]?.completed ?? 0,
        waiting: byFlow[row.id]?.waiting ?? 0,
        failed: byFlow[row.id]?.failed ?? 0,
        running: byFlow[row.id]?.running ?? 0,
      },
    })),
  });
});

flows.post("/", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const body = await c.req
    .json<{ name?: string; description?: string; triggerType?: string }>()
    .catch(() => ({}) as any);

  const name = (body.name ?? "").trim() || "Untitled flow";
  const id = newId("fl");

  const graph = {
    nodes: [
      {
        id: "n1",
        type: "sk",
        position: { x: 80, y: 140 },
        data: { kind: "trigger", label: "New message", config: { triggerType: body.triggerType ?? "inbound_message" } },
      },
      {
        id: "n2",
        type: "sk",
        position: { x: 400, y: 140 },
        data: { kind: "end", label: "End", config: {} },
      },
    ],
    edges: [{ id: "e1", source: "n1", target: "n2" }],
  };

  await run(
    c.env.DB,
    `INSERT INTO flows (id, tenant_id, name, description, status, trigger_type, trigger_config, graph, created_by)
     VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?)`,
    id,
    tenant.id,
    name,
    body.description ?? null,
    body.triggerType ?? "inbound_message",
    JSON.stringify({}),
    JSON.stringify(graph),
    user.id,
  );

  await audit(c.env.DB, { tenantId: tenant.id, userId: user.id, action: "flow.create", target: id, meta: { name } });

  const row = await one<FlowRow>(c.env.DB, `SELECT * FROM flows WHERE id = ? AND tenant_id = ?`, id, tenant.id);
  return c.json({ flow: row ? serialize(row) : null }, 201);
});

/**
 * Approval queue. Declared before `/:id` on purpose — otherwise Hono would
 * route "/approvals" into the single-flow handler.
 */
flows.get("/approvals", async (c) => {
  const { tenant } = c.get("auth");
  const rows = await pendingApprovals(c.env, tenant.id, 50);
  return c.json({ approvals: rows });
});

flows.post("/approvals/:runId", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const body = await c.req.json<{ approve?: boolean }>().catch(() => ({}) as any);
  const runId = c.req.param("runId");

  const result = await decideApproval(c.env, tenant.id, runId, body.approve !== false);
  if (!result.ok) return c.json({ error: result.error }, result.error === "not_found" ? 404 : 409);

  await audit(c.env.DB, {
    tenantId: tenant.id,
    userId: user.id,
    action: body.approve === false ? "flow.approval_reject" : "flow.approval_approve",
    target: runId,
    meta: { outcome: result.outcome },
  });

  return c.json({ ok: true, outcome: result.outcome });
});

flows.get("/:id", async (c) => {
  const { tenant } = c.get("auth");
  const row = await one<FlowRow>(
    c.env.DB,
    `SELECT * FROM flows WHERE id = ? AND tenant_id = ?`,
    c.req.param("id"),
    tenant.id,
  );
  if (!row) return c.json({ error: "not_found" }, 404);

  const runs = await all<any>(
    c.env.DB,
    `SELECT fr.*, ct.name AS contact_name
     FROM flow_runs fr LEFT JOIN contacts ct ON ct.id = fr.contact_id
     WHERE fr.flow_id = ? AND fr.tenant_id = ?
     ORDER BY fr.started_at DESC LIMIT 20`,
    row.id,
    tenant.id,
  );

  return c.json({
    flow: serialize(row),
    runs: runs.map((r) => ({
      id: r.id,
      status: r.status,
      currentNode: r.current_node,
      nextRunAt: toIso(r.next_run_at),
      startedAt: toIso(r.started_at),
      contactName: r.contact_name,
      error: r.error,
    })),
  });
});

flows.patch("/:id", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const id = c.req.param("id");
  const body = await c.req.json<any>().catch(() => ({}));

  const row = await one<FlowRow>(c.env.DB, `SELECT * FROM flows WHERE id = ? AND tenant_id = ?`, id, tenant.id);
  if (!row) return c.json({ error: "not_found" }, 404);

  const sets: string[] = [];
  const params: unknown[] = [];

  if (typeof body.name === "string") {
    sets.push("name = ?");
    params.push(body.name.trim().slice(0, 120) || row.name);
  }
  if (typeof body.description === "string") {
    sets.push("description = ?");
    params.push(body.description.slice(0, 500));
  }
  if (typeof body.triggerType === "string") {
    sets.push("trigger_type = ?");
    params.push(body.triggerType);
  }
  if (body.triggerConfig && typeof body.triggerConfig === "object") {
    sets.push("trigger_config = ?");
    params.push(JSON.stringify(body.triggerConfig));
  }
  if (body.graph && Array.isArray(body.graph.nodes)) {
    sets.push("graph = ?");
    params.push(JSON.stringify({ nodes: body.graph.nodes, edges: body.graph.edges ?? [] }));
  }

  if (!sets.length) return c.json({ flow: serialize(row) });

  sets.push("updated_at = datetime('now')");
  params.push(id, tenant.id);

  await run(c.env.DB, `UPDATE flows SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ?`, ...params);
  await audit(c.env.DB, { tenantId: tenant.id, userId: user.id, action: "flow.update", target: id, meta: { fields: sets.length - 1 } });

  const updated = await one<FlowRow>(c.env.DB, `SELECT * FROM flows WHERE id = ? AND tenant_id = ?`, id, tenant.id);
  return c.json({ flow: updated ? serialize(updated) : null });
});

flows.post("/:id/status", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const id = c.req.param("id");
  const body = await c.req.json<{ status?: string }>().catch(() => ({}) as any);
  const status = ["draft", "active", "paused"].includes(body.status ?? "") ? body.status : null;
  if (!status) return c.json({ error: "invalid_status" }, 400);

  const row = await one<FlowRow>(c.env.DB, `SELECT * FROM flows WHERE id = ? AND tenant_id = ?`, id, tenant.id);
  if (!row) return c.json({ error: "not_found" }, 404);

  const graph = parseGraph(row.graph);
  if (status === "active" && !graph.nodes.some((n) => n.data?.kind === "trigger")) {
    return c.json({ error: "no_trigger", message: "Add a trigger node before activating." }, 400);
  }

  await run(
    c.env.DB,
    `UPDATE flows SET status = ?, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`,
    status,
    id,
    tenant.id,
  );
  await audit(c.env.DB, { tenantId: tenant.id, userId: user.id, action: `flow.${status}`, target: id });

  return c.json({ ok: true, status });
});

flows.post("/:id/test", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant } = c.get("auth");
  const body = await c.req.json<{ message?: string }>().catch(() => ({}) as any);
  const row = await one<FlowRow>(
    c.env.DB,
    `SELECT * FROM flows WHERE id = ? AND tenant_id = ?`,
    c.req.param("id"),
    tenant.id,
  );
  if (!row) return c.json({ error: "not_found" }, 404);

  const graph = parseGraph(row.graph);
  const result = simulateFlow(graph, body.message ?? "halo, berapa harganya?");
  return c.json({ ok: true, ...result });
});

/**
 * Manual run against a real conversation — the "Run now" button in the builder.
 * Without a conversationId it picks the tenant's most recent conversation, which
 * makes the button useful during setup.
 */
flows.post("/:id/run", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const body = await c.req.json<{ conversationId?: string; message?: string }>().catch(() => ({}) as any);

  const flow = await one<FlowRow>(
    c.env.DB,
    `SELECT * FROM flows WHERE id = ? AND tenant_id = ?`,
    c.req.param("id"),
    tenant.id,
  );
  if (!flow) return c.json({ error: "not_found" }, 404);

  const conversation = await one<{ id: string; contact_id: string | null }>(
    c.env.DB,
    body.conversationId
      ? `SELECT id, contact_id FROM conversations WHERE id = ? AND tenant_id = ?`
      : `SELECT id, contact_id FROM conversations WHERE tenant_id = ? ORDER BY datetime(last_message_at) DESC LIMIT 1`,
    ...(body.conversationId ? [body.conversationId, tenant.id] : [tenant.id]),
  );
  if (!conversation) {
    return c.json({ error: "no_conversation", message: "No conversation to run this flow on." }, 400);
  }

  const runId = await startRun(c.env, flow, {
    conversationId: conversation.id,
    contactId: conversation.contact_id,
    message: body.message ?? "",
  });
  const outcome = await advanceRun(c.env, runId);

  await audit(c.env.DB, {
    tenantId: tenant.id,
    userId: user.id,
    action: "flow.run",
    target: flow.id,
    meta: { runId, outcome },
  });

  return c.json({ ok: outcome !== "failed", runId, outcome, conversationId: conversation.id });
});

/**
 * Per-node analytics for the builder overlay.
 *
 * `entered` is the number of distinct runs that reached a node, which is the
 * number that matters for drop-off: a node that fewer runs reached than its
 * predecessor is where people stop.
 */
flows.get("/:id/analytics", async (c) => {
  const { tenant } = c.get("auth");
  const id = c.req.param("id");

  const row = await one<FlowRow>(c.env.DB, `SELECT * FROM flows WHERE id = ? AND tenant_id = ?`, id, tenant.id);
  if (!row) return c.json({ error: "not_found" }, 404);

  const entered = await all<{ node_id: string; node_type: string; n: number }>(
    c.env.DB,
    `SELECT fs.node_id, fs.node_type, COUNT(DISTINCT fs.run_id) AS n
     FROM flow_steps fs
     JOIN flow_runs fr ON fr.id = fs.run_id
     WHERE fr.flow_id = ? AND fr.tenant_id = ?
     GROUP BY fs.node_id, fs.node_type`,
    id,
    tenant.id,
  );

  const byStatus = await all<{ node_id: string; status: string; n: number }>(
    c.env.DB,
    `SELECT fs.node_id, fs.status, COUNT(DISTINCT fs.run_id) AS n
     FROM flow_steps fs
     JOIN flow_runs fr ON fr.id = fs.run_id
     WHERE fr.flow_id = ? AND fr.tenant_id = ?
     GROUP BY fs.node_id, fs.status`,
    id,
    tenant.id,
  );

  const nodes: Record<string, { kind: string; entered: number; ok: number; skipped: number; failed: number }> = {};
  for (const e of entered) {
    nodes[e.node_id] = { kind: e.node_type, entered: e.n, ok: 0, skipped: 0, failed: 0 };
  }
  for (const s of byStatus) {
    const target = nodes[s.node_id];
    if (!target) continue;
    if (s.status === "ok" || s.status === "skipped" || s.status === "failed") target[s.status] = s.n;
  }

  const totals = await all<{ status: string; n: number }>(
    c.env.DB,
    `SELECT status, COUNT(*) AS n FROM flow_runs WHERE flow_id = ? AND tenant_id = ? GROUP BY status`,
    id,
    tenant.id,
  );
  const runs: Record<string, number> = { completed: 0, waiting: 0, failed: 0, running: 0 };
  for (const t of totals) runs[t.status] = t.n;

  // 14-day series for the sparkline in the insights panel.
  const daily = await all<{ day: string; n: number; done: number }>(
    c.env.DB,
    `SELECT date(started_at) AS day, COUNT(*) AS n,
            SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS done
     FROM flow_runs
     WHERE flow_id = ? AND tenant_id = ? AND datetime(started_at) >= datetime('now', '-14 days')
     GROUP BY day ORDER BY day ASC`,
    id,
    tenant.id,
  );

  const avgSeconds = await one<{ avg_secs: number | null }>(
    c.env.DB,
    `SELECT AVG((julianday(updated_at) - julianday(started_at)) * 86400.0) AS avg_secs
     FROM flow_runs WHERE flow_id = ? AND tenant_id = ? AND status = 'completed'`,
    id,
    tenant.id,
  );

  return c.json({
    nodes,
    runs,
    totalRuns: row.runs_count ?? 0,
    avgSeconds: avgSeconds?.avg_secs ? Math.round(avgSeconds.avg_secs) : null,
    daily: daily.map((d) => ({ day: d.day, runs: d.n, completed: d.done })),
  });
});

/**
 * Broadcast — enroll an audience and let the cron drain the queue.
 * `preview` exists so the UI can say "412 contacts, 380 reachable" before the
 * user commits to sending.
 */
flows.post("/:id/broadcast/preview", async (c) => {
  const { tenant } = c.get("auth");
  const body = await c.req.json<{ stage?: string; tag?: string }>().catch(() => ({}) as any);
  const row = await one<FlowRow>(c.env.DB, `SELECT * FROM flows WHERE id = ? AND tenant_id = ?`, c.req.param("id"), tenant.id);
  if (!row) return c.json({ error: "not_found" }, 404);

  const preview = await previewAudience(c.env, tenant.id, { stage: body.stage, tag: body.tag });
  return c.json({ ...preview });
});

flows.post("/:id/broadcast", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const body = await c.req.json<{ stage?: string; tag?: string }>().catch(() => ({}) as any);
  const id = c.req.param("id");

  const flow = await one<FlowRow>(c.env.DB, `SELECT * FROM flows WHERE id = ? AND tenant_id = ?`, id, tenant.id);
  if (!flow) return c.json({ error: "not_found" }, 404);
  if (flow.status !== "active") {
    return c.json({ error: "flow_not_active", message: "Aktifkan flow sebelum mengirim broadcast." }, 400);
  }
  if (flow.trigger_type !== "broadcast") {
    return c.json({ error: "not_a_broadcast", message: "Flow ini bukan broadcast." }, 400);
  }

  const result = await enrollAudience(c.env, flow, { stage: body.stage, tag: body.tag });
  await audit(c.env.DB, {
    tenantId: tenant.id,
    userId: user.id,
    action: "flow.broadcast",
    target: id,
    meta: { ...result, stage: body.stage ?? null, tag: body.tag ?? null },
  });

  return c.json({ ok: true, ...result });
});

flows.get("/:id/broadcast", async (c) => {
  const { tenant } = c.get("auth");
  const id = c.req.param("id");
  const row = await one<FlowRow>(c.env.DB, `SELECT * FROM flows WHERE id = ? AND tenant_id = ?`, id, tenant.id);
  if (!row) return c.json({ error: "not_found" }, 404);

  const stats = await broadcastStats(c.env, tenant.id, id);
  const recent = await all<any>(
    c.env.DB,
    `SELECT e.id, e.status, e.error, e.updated_at, ct.name AS contact_name
     FROM flow_enrollments e LEFT JOIN contacts ct ON ct.id = e.contact_id
     WHERE e.flow_id = ? AND e.tenant_id = ?
     ORDER BY e.updated_at DESC LIMIT 20`,
    id,
    tenant.id,
  );

  return c.json({
    stats,
    recent: recent.map((r) => ({
      id: r.id,
      status: r.status,
      error: r.error,
      contactName: r.contact_name,
      updatedAt: toIso(r.updated_at),
    })),
  });
});

flows.post("/:id/broadcast/cancel", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const id = c.req.param("id");
  const cancelled = await cancelBroadcast(c.env, tenant.id, id);
  await audit(c.env.DB, { tenantId: tenant.id, userId: user.id, action: "flow.broadcast_cancel", target: id, meta: { cancelled } });
  return c.json({ ok: true, cancelled });
});

flows.get("/:id/runs", async (c) => {
  const { tenant } = c.get("auth");
  const rows = await all<any>(
    c.env.DB,
    `SELECT * FROM flow_runs WHERE flow_id = ? AND tenant_id = ? ORDER BY started_at DESC LIMIT 50`,
    c.req.param("id"),
    tenant.id,
  );
  return c.json({
    runs: rows.map((r) => ({
      id: r.id,
      status: r.status,
      currentNode: r.current_node,
      nextRunAt: toIso(r.next_run_at),
      startedAt: toIso(r.started_at),
      error: r.error,
    })),
  });
});

flows.delete("/:id", requireRole("admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const id = c.req.param("id");
  await run(c.env.DB, `DELETE FROM flows WHERE id = ? AND tenant_id = ?`, id, tenant.id);
  await audit(c.env.DB, { tenantId: tenant.id, userId: user.id, action: "flow.delete", target: id });
  return c.json({ ok: true });
});

export default flows;
