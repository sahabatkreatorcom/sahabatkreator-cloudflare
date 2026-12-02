// Run lifecycle: create a run, then walk the graph node by node.
//
// A run is persisted at every step, so a `delay` node can park it and let the
// cron sweeper pick it up later — a Worker never stays alive long enough to wait.

import type { Env } from "../../types";
import { one, run, all, batch, parseJson, toIso } from "../db";
import { newId } from "../crypto";
import { broadcast } from "../realtime";
import { sendViaChannel } from "../social";
import {
  MAX_STEPS,
  entryNode,
  nodeById,
  parseGraph,
  resolveNext,
  type FlowGraph,
  type FlowNode,
  type FlowRow,
} from "./types";
import { sendFlowMessage } from "./send";

// ─── Run lifecycle ──────────────────────────────────────────────────────────

export interface RunContext {
  conversationId?: string | null;
  contactId?: string | null;
  message?: string;
  vars?: Record<string, unknown>;
}

export async function logStep(env: Env, runId: string, node: FlowNode, detail: string, status = "ok") {
  await run(
    env.DB,
    `INSERT INTO flow_steps (id, run_id, node_id, node_type, status, detail)
     VALUES (?, ?, ?, ?, ?, ?)`,
    newId("fs"),
    runId,
    node.id,
    node.data?.kind ?? "unknown",
    status,
    detail.slice(0, 500),
  );
}

export async function startRun(
  env: Env,
  flow: FlowRow,
  ctx: RunContext,
): Promise<string> {
  const graph = parseGraph(flow.graph);
  const entry = entryNode(graph);
  const runId = newId("fr");

  await run(
    env.DB,
    `INSERT INTO flow_runs (id, tenant_id, flow_id, conversation_id, contact_id, status, current_node, context)
     VALUES (?, ?, ?, ?, ?, 'running', ?, ?)`,
    runId,
    flow.tenant_id,
    flow.id,
    ctx.conversationId ?? null,
    ctx.contactId ?? null,
    entry?.id ?? null,
    JSON.stringify({ message: ctx.message ?? "", vars: ctx.vars ?? {} }),
  );

  await run(
    env.DB,
    `UPDATE flows SET runs_count = runs_count + 1, last_run_at = datetime('now'), updated_at = datetime('now')
     WHERE id = ? AND tenant_id = ?`,
    flow.id,
    flow.tenant_id,
  );

  return runId;
}

export type AdvanceResult = "completed" | "waiting" | "failed";

export async function advanceRun(env: Env, runId: string): Promise<AdvanceResult> {
  const runRow = await one<any>(env.DB, `SELECT * FROM flow_runs WHERE id = ?`, runId);
  if (!runRow || runRow.status === "completed" || runRow.status === "failed") {
    return (runRow?.status as AdvanceResult) ?? "failed";
  }

  const flow = await one<FlowRow>(
    env.DB,
    `SELECT * FROM flows WHERE id = ? AND tenant_id = ?`,
    runRow.flow_id,
    runRow.tenant_id,
  );
  if (!flow) {
    await run(
      env.DB,
      `UPDATE flow_runs SET status='failed', error='flow_missing', updated_at=datetime('now') WHERE id=?`,
      runId,
    );
    return "failed";
  }

  const graph = parseGraph(flow.graph);
  const ctx = parseJson<{ message?: string; vars?: Record<string, unknown> }>(runRow.context, {});

  // Conditions can test contact attributes (`stage`, `tag`) as well as the
  // message. Load them once per advance; event vars win over stored values.
  if (runRow.contact_id) {
    const contact = await one<{ stage: string; tags: string }>(
      env.DB,
      `SELECT stage, tags FROM contacts WHERE id = ? AND tenant_id = ?`,
      runRow.contact_id,
      runRow.tenant_id,
    );
    if (contact) {
      const tags = parseJson<string[]>(contact.tags, []).join(",");
      ctx.vars = { stage: contact.stage, tag: tags, ...(ctx.vars ?? {}) };
    }
  }

  let current = nodeById(graph, runRow.current_node) ?? entryNode(graph);
  let steps = 0;

  while (current && steps < MAX_STEPS) {
    steps++;
    const kind = current.data?.kind ?? "end";
    const config = current.data?.config ?? {};

    try {
      switch (kind) {
        case "trigger": {
          await logStep(env, runId, current, "triggered");
          break;
        }

        case "message": {
          const text = String(config.text ?? "").trim();
          if (!text) {
            await logStep(env, runId, current, "empty message skipped", "skipped");
          } else if (!runRow.conversation_id) {
            await logStep(env, runId, current, "no conversation", "skipped");
          } else {
            const sent = await sendFlowMessage(env, runRow.tenant_id, runRow.conversation_id, text);
            await logStep(env, runId, current, sent.ok ? `sent: ${text.slice(0, 80)}` : `failed: ${sent.error}`, sent.ok ? "ok" : "failed");
          }
          break;
        }

        case "ai_reply": {
          // The agent writes and sends its own message; the flow just waits.
          if (runRow.conversation_id) {
            const { executeAgentReply } = await import("../agentRunner");
            const out = await executeAgentReply(env, runRow.tenant_id, runRow.conversation_id, ctx.message);
            await logStep(env, runId, current, out.action, out.ok ? "ok" : "skipped");
          }
          break;
        }

        case "condition": {
          const field = String(config.field ?? "message");
          const operator = String(config.operator ?? "contains");
          const expected = String(config.value ?? "").toLowerCase();
          const actual = String(
            field === "message" ? ctx.message ?? "" : (ctx.vars?.[field] as string) ?? "",
          ).toLowerCase();
          const passed =
            operator === "contains"
              ? actual.includes(expected)
              : operator === "equals"
                ? actual === expected
                : operator === "exists"
                  ? actual.length > 0
                  : actual.includes(expected);

          await logStep(env, runId, current, `${field} ${operator} "${expected}" → ${passed ? "yes" : "no"}`);
          const nextId = resolveNext(graph, current.id, passed ? "yes" : "no");
          current = nodeById(graph, nextId);
          await run(
            env.DB,
            `UPDATE flow_runs SET current_node=?, updated_at=datetime('now') WHERE id=?`,
            current?.id ?? null,
            runId,
          );
          continue;
        }

        case "delay": {
          const amount = Math.max(1, Number(config.amount ?? 1));
          const unit = String(config.unit ?? "minutes");
          const ms =
            unit === "days"
              ? amount * 86_400_000
              : unit === "hours"
                ? amount * 3_600_000
                : amount * 60_000;
          const nextId = resolveNext(graph, current.id);
          const nextAt = new Date(Date.now() + ms).toISOString();

          await logStep(env, runId, current, `wait ${amount} ${unit}`);
          await run(
            env.DB,
            `UPDATE flow_runs SET status='waiting', current_node=?, next_run_at=?, updated_at=datetime('now')
             WHERE id=?`,
            nextId,
            nextAt,
            runId,
          );
          return "waiting";
        }

        case "tag": {
          const tags: string[] = Array.isArray(config.tags) ? config.tags : [];
          if (runRow.contact_id && tags.length) {
            const contact = await one<{ tags: string }>(
              env.DB,
              `SELECT tags FROM contacts WHERE id = ? AND tenant_id = ?`,
              runRow.contact_id,
              runRow.tenant_id,
            );
            const existing: string[] = parseJson<string[]>(contact?.tags, []);
            const merged = Array.from(new Set([...existing, ...tags]));
            await run(
              env.DB,
              `UPDATE contacts SET tags = ?, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`,
              JSON.stringify(merged),
              runRow.contact_id,
              runRow.tenant_id,
            );
          }
          await logStep(env, runId, current, `tags: ${tags.join(", ") || "none"}`);
          break;
        }

        case "assign": {
          if (runRow.conversation_id) {
            let assignee: string | null = config.userId ?? null;
            if (!assignee) {
              // Round-robin over the tenant's active members.
              const member = await one<{ user_id: string }>(
                env.DB,
                `SELECT m.user_id FROM memberships m
                 WHERE m.tenant_id = ? ORDER BY RANDOM() LIMIT 1`,
                runRow.tenant_id,
              );
              assignee = member?.user_id ?? null;
            }
            if (assignee) {
              await run(
                env.DB,
                `UPDATE conversations SET assignee_id = ?, updated_at = datetime('now')
                 WHERE id = ? AND tenant_id = ?`,
                assignee,
                runRow.conversation_id,
                runRow.tenant_id,
              );
            }
            await logStep(env, runId, current, `assigned: ${assignee ?? "nobody"}`);
          }
          break;
        }

        case "deal": {
          const stage = String(config.stage ?? "new");
          const value = Number(config.value ?? 0);
          if (runRow.contact_id) {
            const existing = await one<{ id: string }>(
              env.DB,
              `SELECT id FROM deals WHERE contact_id = ? AND tenant_id = ? AND stage NOT IN ('won','lost')
               ORDER BY created_at DESC LIMIT 1`,
              runRow.contact_id,
              runRow.tenant_id,
            );
            if (existing) {
              await run(
                env.DB,
                `UPDATE deals SET stage = ?, value = ?, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`,
                stage,
                value,
                existing.id,
                runRow.tenant_id,
              );
            } else {
              await run(
                env.DB,
                `INSERT INTO deals (id, tenant_id, contact_id, title, stage, value, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
                newId("dl"),
                runRow.tenant_id,
                runRow.contact_id,
                String(config.title ?? "New opportunity"),
                stage,
                value,
              );
            }
          }
          await logStep(env, runId, current, `deal → ${stage} (${value})`);
          break;
        }

        case "webhook": {
          const url = String(config.url ?? "");
          if (/^https?:\/\//.test(url)) {
            try {
              const res = await fetch(url, {
                method: String(config.method ?? "POST").toUpperCase(),
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  flow: flow.name,
                  runId,
                  conversationId: runRow.conversation_id,
                  contactId: runRow.contact_id,
                  message: ctx.message ?? "",
                  vars: ctx.vars ?? {},
                }),
              });
              await logStep(env, runId, current, `POST ${url} → ${res.status}`, res.ok ? "ok" : "failed");
            } catch (err) {
              await logStep(env, runId, current, `POST ${url} → ${(err as Error).message}`, "failed");
            }
          } else {
            await logStep(env, runId, current, "invalid url", "skipped");
          }
          break;
        }

        case "approval": {
          // Parks the run with no `next_run_at`: the delay sweeper ignores it,
          // so only a human can move it forward.
          const nextId = resolveNext(graph, current.id);
          await logStep(env, runId, current, `waiting for approval${config.note ? `: ${config.note}` : ""}`);
          await run(
            env.DB,
            `UPDATE flow_runs SET status='waiting', current_node=?, next_run_at=NULL, updated_at=datetime('now')
             WHERE id=?`,
            nextId,
            runId,
          );
          return "waiting";
        }

        case "end":
        default: {
          await logStep(env, runId, current, "end");
          await run(
            env.DB,
            `UPDATE flow_runs SET status='completed', current_node=?, updated_at=datetime('now') WHERE id=?`,
            current.id,
            runId,
          );
          return "completed";
        }
      }
    } catch (err) {
      if (current) await logStep(env, runId, current, (err as Error).message, "failed");
      await run(
        env.DB,
        `UPDATE flow_runs SET status='failed', error=?, updated_at=datetime('now') WHERE id=?`,
        (err as Error).message.slice(0, 300),
        runId,
      );
      return "failed";
    }

    const nextId = resolveNext(graph, current.id);
    current = nodeById(graph, nextId);

    await run(
      env.DB,
      `UPDATE flow_runs SET current_node=?, updated_at=datetime('now') WHERE id=?`,
      current?.id ?? null,
      runId,
    );
  }

  const finished = current ? "failed" : "completed";
  await run(
    env.DB,
    `UPDATE flow_runs SET status=?, error=?, updated_at=datetime('now') WHERE id=?`,
    finished,
    current ? "step_budget_exceeded" : null,
    runId,
  );
  return finished;
}
