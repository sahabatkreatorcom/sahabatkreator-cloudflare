// Human-in-the-loop gate. A run parked on an `approval` node resumes or fails
// depending on what an operator decides here.

import type { Env } from "../../types";
import { one, run, all, parseJson, toIso } from "../db";
import { advanceRun, type AdvanceResult } from "./run";
import { parseGraph, type FlowNode } from "./types";

// ─── Approvals ──────────────────────────────────────────────────────────────

export interface PendingApproval {
  runId: string;
  flowId: string;
  flowName: string;
  conversationId: string | null;
  contactName: string | null;
  nodeId: string | null;
  note: string | null;
  startedAt: string | null;
}

/**
 * Runs parked on an approval node. They are `waiting` with no `next_run_at`,
 * which is exactly what separates them from delay waits.
 */
export async function pendingApprovals(env: Env, tenantId: string, limit = 50): Promise<PendingApproval[]> {
  const rows = await all<any>(
    env.DB,
    `SELECT fr.id, fr.flow_id, fr.conversation_id, fr.current_node, fr.context, fr.started_at,
            f.name AS flow_name, f.graph, ct.name AS contact_name
     FROM flow_runs fr
     JOIN flows f ON f.id = fr.flow_id
     LEFT JOIN contacts ct ON ct.id = fr.contact_id
     WHERE fr.tenant_id = ? AND fr.status = 'waiting' AND fr.next_run_at IS NULL
     ORDER BY fr.started_at ASC LIMIT ?`,
    tenantId,
    limit,
  );

  return rows.map((row) => {
    // The note lives on the node that parked the run, not on the run itself.
    const graph = parseGraph(row.graph);
    // current_node already points past the gate, so find the approval node that
    // feeds it — that is where the note was written.
    const gate = graph.nodes.find(
      (n) => n.data?.kind === "approval" && graph.edges.some((e) => e.source === n.id && e.target === row.current_node),
    );
    const note = gate?.data?.config?.note ?? null;
    return {
      runId: row.id,
      flowId: row.flow_id,
      flowName: row.flow_name,
      conversationId: row.conversation_id,
      contactName: row.contact_name,
      nodeId: row.current_node,
      note: note ? String(note) : null,
      startedAt: toIso(row.started_at),
    };
  });
}

/** Approve → continue from `current_node`; reject → close the run. */
export async function decideApproval(
  env: Env,
  tenantId: string,
  runId: string,
  approve: boolean,
): Promise<{ ok: boolean; error?: string; outcome?: AdvanceResult }> {
  const row = await one<{ id: string; status: string; next_run_at: string | null; tenant_id: string }>(
    env.DB,
    `SELECT id, status, next_run_at, tenant_id FROM flow_runs WHERE id = ? AND tenant_id = ?`,
    runId,
    tenantId,
  );
  if (!row) return { ok: false, error: "not_found" };
  if (row.status !== "waiting" || row.next_run_at) return { ok: false, error: "not_waiting_for_approval" };

  if (!approve) {
    await run(
      env.DB,
      `UPDATE flow_runs SET status='completed', error='rejected', updated_at=datetime('now') WHERE id = ?`,
      runId,
    );
    return { ok: true, outcome: "completed" };
  }

  await run(
    env.DB,
    `UPDATE flow_runs SET status='running', updated_at=datetime('now') WHERE id = ?`,
    runId,
  );
  const outcome = await advanceRun(env, runId);
  return { ok: true, outcome };
}
