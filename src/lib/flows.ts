// Flow engine — walks a visual graph and performs side effects.
//
// Design notes:
//   * The graph is stored as reactflow JSON; the engine only needs nodes,
//     edges and `data.kind` / `data.config`.
//   * Runs are persisted so a `delay` node can park the run and let the cron
//     sweeper resume it minutes or days later (a Worker never stays alive).
//   * Every node is idempotent-ish and the step budget (MAX_STEPS) prevents a
//     malformed graph from looping forever.

import type { Env, Tenant } from "../types";
import { one, run, all, batch, parseJson, toIso } from "./db";
import { newId } from "./crypto";
import { channelById, sendViaChannel } from "./social";
import { broadcast } from "./realtime";

// ─── Graph types (mirrors the frontend) ─────────────────────────────────────

export type NodeKind =
  | "trigger"
  | "message"
  | "ai_reply"
  | "condition"
  | "delay"
  | "tag"
  | "assign"
  | "deal"
  | "webhook"
  | "approval"
  | "end";

export interface FlowNode {
  id: string;
  type?: string;
  position: { x: number; y: number };
  data: { kind: NodeKind; label?: string; config?: Record<string, any> };
}

export interface FlowEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  label?: string;
}

export interface FlowGraph {
  nodes: FlowNode[];
  edges: FlowEdge[];
}

export interface FlowRow {
  id: string;
  tenant_id: string;
  name: string;
  description: string | null;
  status: string;
  trigger_type: string;
  trigger_config: string;
  graph: string;
  runs_count: number;
  last_run_at: string | null;
}

const MAX_STEPS = 24;

export function parseGraph(raw: string | null | undefined): FlowGraph {
  const graph = parseJson<FlowGraph>(raw, { nodes: [], edges: [] });
  return {
    nodes: Array.isArray(graph?.nodes) ? graph.nodes : [],
    edges: Array.isArray(graph?.edges) ? graph.edges : [],
  };
}

function nodeById(graph: FlowGraph, id: string | null | undefined): FlowNode | null {
  if (!id) return null;
  return graph.nodes.find((n) => n.id === id) ?? null;
}

/** First node in the graph — the trigger. Falls back to the topmost node. */
function entryNode(graph: FlowGraph): FlowNode | null {
  const trigger = graph.nodes.find((n) => n.data?.kind === "trigger");
  if (trigger) return trigger;
  return [...graph.nodes].sort((a, b) => a.position.y - b.position.y)[0] ?? null;
}

function resolveNext(graph: FlowGraph, nodeId: string, handle?: string): string | null {
  const outgoing = graph.edges.filter((e) => e.source === nodeId);
  if (!outgoing.length) return null;
  if (handle) {
    const match = outgoing.find((e) => (e.sourceHandle ?? "yes") === handle);
    if (match) return match.target;
  }
  return outgoing[0].target;
}

// ─── Sending ────────────────────────────────────────────────────────────────

async function sendFlowMessage(
  env: Env,
  tenantId: string,
  conversationId: string,
  text: string,
): Promise<{ ok: boolean; error?: string }> {
  const convo = await one<any>(
    env.DB,
    `SELECT cv.id, cv.channel_id, cv.participant_external_id FROM conversations cv
     WHERE cv.id = ? AND cv.tenant_id = ?`,
    conversationId,
    tenantId,
  );
  if (!convo) return { ok: false, error: "conversation_not_found" };

  const tenant = await one<Tenant>(env.DB, `SELECT * FROM tenants WHERE id = ?`, tenantId);
  if (!tenant) return { ok: false, error: "tenant_not_found" };

  const channel = convo.channel_id ? await channelById(env, tenantId, convo.channel_id) : null;

  let status = "sent";
  let externalId: string | null = null;
  let error: string | null = null;

  if (channel && convo.participant_external_id) {
    const sent = await sendViaChannel(env, tenant, channel, {
      to: convo.participant_external_id,
      text,
    });
    if (sent.ok) externalId = sent.externalMessageId ?? null;
    else {
      status = "failed";
      error = sent.error ?? "send_failed";
    }
  }

  const messageId = newId("ms");
  const now = new Date().toISOString();

  await run(
    env.DB,
    `INSERT INTO messages (id, tenant_id, conversation_id, external_id, direction, author_type,
       text, status, error, created_at)
     VALUES (?, ?, ?, ?, 'outgoing', 'flow', ?, ?, ?, ?)`,
    messageId,
    tenantId,
    conversationId,
    externalId,
    text,
    status,
    error,
    now,
  );

  await run(
    env.DB,
    `UPDATE conversations SET last_message_preview = ?, last_message_at = ?, updated_at = datetime('now')
     WHERE id = ? AND tenant_id = ?`,
    text.slice(0, 160),
    now,
    conversationId,
    tenantId,
  );

  await broadcast(env, tenantId, {
    type: "message.created",
    payload: {
      conversationId,
      messageId,
      text,
      direction: "outgoing",
      authorType: "flow",
      status,
    },
  });

  return status === "failed" ? { ok: false, error: error ?? "send_failed" } : { ok: true };
}

// ─── Run lifecycle ──────────────────────────────────────────────────────────

export interface RunContext {
  conversationId?: string | null;
  contactId?: string | null;
  message?: string;
  vars?: Record<string, unknown>;
}

async function logStep(env: Env, runId: string, node: FlowNode, detail: string, status = "ok") {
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
            const { executeAgentReply } = await import("./agentRunner");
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

// ─── Triggers ───────────────────────────────────────────────────────────────

/**
 * Trigger families:
 *   inbound_message    — a DM/comment arrives (optionally filtered by keyword)
 *   contact_created    — a new contact is created (manual, form, webhook)
 *   deal_stage_changed — a deal moves to a new stage
 *   no_reply_timeout   — cron: conversation idle for N hours with no answer
 *
 * `keyword` is the legacy name for "inbound_message + keywords"; both are
 * accepted so old flows keep working.
 */
export type TriggerType =
  | "inbound_message"
  | "keyword"
  | "contact_created"
  | "new_contact"
  | "deal_stage_changed"
  | "no_reply_timeout";

export interface InboundTrigger {
  tenantId: string;
  conversationId?: string | null;
  contactId?: string | null;
  platform?: string | null;
  text: string;
}

/** Event-driven triggers (contact_created / deal_stage_changed). */
export interface FlowEvent {
  tenantId: string;
  type: "contact_created" | "deal_stage_changed";
  contactId?: string | null;
  conversationId?: string | null;
  vars?: Record<string, unknown>;
}

function platformsAllow(config: Record<string, any>, platform?: string | null): boolean {
  const platforms: string[] = Array.isArray(config.platforms) ? config.platforms : [];
  if (!platforms.length || !platform) return true;
  return platforms.includes(platform);
}

function matchesTrigger(flow: FlowRow, trigger: InboundTrigger): boolean {
  const config = parseJson<Record<string, any>>(flow.trigger_config, {});
  if (!platformsAllow(config, trigger.platform)) return false;

  if (flow.trigger_type === "keyword") {
    const keywords: string[] = Array.isArray(config.keywords) ? config.keywords : [];
    if (!keywords.length) return false;
    const text = (trigger.text ?? "").toLowerCase();
    return keywords.some((k) => k && text.includes(String(k).toLowerCase()));
  }

  if (flow.trigger_type === "inbound_message") {
    const keywords: string[] = Array.isArray(config.keywords) ? config.keywords : [];
    if (!keywords.length) return true;
    const text = (trigger.text ?? "").toLowerCase();
    return keywords.some((k) => k && text.includes(String(k).toLowerCase()));
  }

  // Event / cron triggers never fire from an inbound message.
  return false;
}

function matchesEvent(flow: FlowRow, event: FlowEvent): boolean {
  const config = parseJson<Record<string, any>>(flow.trigger_config, {});
  const type = flow.trigger_type;

  if (event.type === "contact_created") {
    return type === "contact_created" || type === "new_contact";
  }

  if (event.type === "deal_stage_changed") {
    if (type !== "deal_stage_changed") return false;
    const wanted = config.stage;
    if (!wanted || wanted === "any") return true;
    return String(event.vars?.stage ?? "") === String(wanted);
  }

  return false;
}

/**
 * Fires every active flow that matches an inbound message.
 * Returns `handled: true` when at least one flow sent a message, so the caller
 * can skip the generic AI auto-reply (flows take precedence).
 */
export async function runFlowsForMessage(
  env: Env,
  trigger: InboundTrigger,
): Promise<{ handled: boolean; runs: Array<{ flowId: string; runId: string }> }> {
  const flows = await all<FlowRow>(
    env.DB,
    `SELECT * FROM flows WHERE tenant_id = ? AND status = 'active'`,
    trigger.tenantId,
  );

  const started: Array<{ flowId: string; runId: string }> = [];
  let handled = false;

  for (const flow of flows) {
    if (!matchesTrigger(flow, trigger)) continue;
    try {
      const runId = await startRun(env, flow, {
        conversationId: trigger.conversationId,
        contactId: trigger.contactId,
        message: trigger.text,
      });
      const outcome = await advanceRun(env, runId);
      started.push({ flowId: flow.id, runId });
      if (outcome !== "failed") handled = true;
    } catch (err) {
      console.error("flow_start_failed", flow.id, (err as Error).message);
    }
  }

  return { handled, runs: started };
}

/**
 * Fires flows bound to a CRM event rather than an inbound message.
 * Used by the contacts route (contact created, deal stage changed).
 */
export async function runFlowsForEvent(
  env: Env,
  event: FlowEvent,
): Promise<{ runs: Array<{ flowId: string; runId: string }> }> {
  const flows = await all<FlowRow>(
    env.DB,
    `SELECT * FROM flows WHERE tenant_id = ? AND status = 'active'`,
    event.tenantId,
  );

  const started: Array<{ flowId: string; runId: string }> = [];

  for (const flow of flows) {
    if (!matchesEvent(flow, event)) continue;
    try {
      const runId = await startRun(env, flow, {
        conversationId: event.conversationId ?? null,
        contactId: event.contactId ?? null,
        message: "",
        vars: event.vars ?? {},
      });
      await advanceRun(env, runId);
      started.push({ flowId: flow.id, runId });
    } catch (err) {
      console.error("flow_event_failed", flow.id, (err as Error).message);
    }
  }

  return { runs: started };
}

interface IdleConversation {
  id: string;
  tenant_id: string;
  contact_id: string | null;
  last_in: string;
}

/**
 * Cron: start `no_reply_timeout` flows on conversations that went quiet.
 *
 * A conversation qualifies when its newest incoming message is older than the
 * flow's `hours` and nothing was sent after it. Re-firing is prevented by
 * checking for an existing run of the same flow on the same conversation
 * started after that incoming message — so a flow that only tags (and never
 * replies) still fires once per inbound message.
 */
export async function runFollowUps(env: Env, limit = 25): Promise<number> {
  const flows = await all<FlowRow>(
    env.DB,
    `SELECT * FROM flows WHERE status = 'active' AND trigger_type = 'no_reply_timeout'`,
  );
  if (!flows.length) return 0;

  let fired = 0;

  for (const flow of flows) {
    if (fired >= limit) break;
    const config = parseJson<Record<string, any>>(flow.trigger_config, {});
    const hours = Math.max(1, Number(config.hours ?? 24));
    const cutoff = new Date(Date.now() - hours * 3_600_000).toISOString();

    const candidates = await all<IdleConversation>(
      env.DB,
      `WITH t AS (
         SELECT cv.id AS id, cv.tenant_id AS tenant_id, cv.contact_id AS contact_id,
                (SELECT MAX(m.created_at) FROM messages m
                  WHERE m.conversation_id = cv.id AND m.direction = 'incoming') AS last_in,
                (SELECT MAX(m.created_at) FROM messages m
                  WHERE m.conversation_id = cv.id AND m.direction = 'outgoing') AS last_out
         FROM conversations cv
         WHERE cv.tenant_id = ? AND cv.status != 'closed'
       )
       SELECT id, tenant_id, contact_id, last_in FROM t
       WHERE last_in IS NOT NULL
         AND datetime(last_in) <= datetime(?)
         AND (last_out IS NULL OR datetime(last_out) < datetime(last_in))
         AND NOT EXISTS (
           SELECT 1 FROM flow_runs fr
           WHERE fr.flow_id = ? AND fr.tenant_id = t.tenant_id AND fr.conversation_id = t.id
             AND datetime(fr.started_at) >= datetime(t.last_in)
         )
       ORDER BY last_in ASC LIMIT 50`,
      flow.tenant_id,
      cutoff,
      flow.id,
    );
    if (!candidates.length) continue;

    for (const convo of candidates) {
      if (fired >= limit) break;

      try {
        const runId = await startRun(env, flow, {
          conversationId: convo.id,
          contactId: convo.contact_id,
          message: "",
          vars: { idleHours: hours },
        });
        await advanceRun(env, runId);
        fired++;
      } catch (err) {
        console.error("flow_followup_failed", flow.id, convo.id, (err as Error).message);
      }
    }
  }

  return fired;
}

/** Resumes runs parked on a delay node. Called by the 5-minute cron. */
export async function resumeDueRuns(env: Env, limit = 20): Promise<number> {
  const due = await all<{ id: string }>(
    env.DB,
    `SELECT id FROM flow_runs
     WHERE status = 'waiting' AND next_run_at IS NOT NULL AND datetime(next_run_at) <= datetime('now')
     ORDER BY next_run_at ASC LIMIT ?`,
    limit,
  );

  for (const row of due) {
    await run(
      env.DB,
      `UPDATE flow_runs SET status='running', next_run_at=NULL, updated_at=datetime('now') WHERE id=?`,
      row.id,
    );
    await advanceRun(env, row.id);
  }

  return due.length;
}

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
async function resolveAudience(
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

// ─── Dry run (the "Test" button) ────────────────────────────────────────────

export interface TraceStep {
  nodeId: string;
  kind: string;
  detail: string;
  status: "ok" | "skipped" | "failed";
}

/** Walks the graph without side effects, so the builder can show a trace. */
export function simulateFlow(graph: FlowGraph, message: string): { steps: TraceStep[]; completed: boolean } {
  const steps: TraceStep[] = [];
  let current = entryNode(graph);
  let guard = 0;
  const vars: Record<string, string> = { message };

  while (current && guard < MAX_STEPS) {
    guard++;
    const kind = current.data?.kind ?? "end";
    const config = current.data?.config ?? {};

    switch (kind) {
      case "trigger":
        steps.push({ nodeId: current.id, kind, detail: "triggered", status: "ok" });
        break;
      case "message":
        steps.push({
          nodeId: current.id,
          kind,
          detail: `would send: ${String(config.text ?? "").slice(0, 120)}`,
          status: config.text ? "ok" : "skipped",
        });
        break;
      case "ai_reply":
        steps.push({ nodeId: current.id, kind, detail: "would ask the AI agent to reply", status: "ok" });
        break;
      case "condition": {
        const field = String(config.field ?? "message");
        const operator = String(config.operator ?? "contains");
        const expected = String(config.value ?? "").toLowerCase();
        const actual = String(vars[field] ?? "").toLowerCase();
        const passed = operator === "equals" ? actual === expected : actual.includes(expected);
        steps.push({
          nodeId: current.id,
          kind,
          detail: `${field} ${operator} "${expected}" → ${passed ? "yes" : "no"}`,
          status: "ok",
        });
        const nextId = resolveNext(graph, current.id, passed ? "yes" : "no");
        current = nodeById(graph, nextId);
        continue;
      }
      case "delay":
        steps.push({
          nodeId: current.id,
          kind,
          detail: `would wait ${config.amount ?? 1} ${config.unit ?? "minutes"}`,
          status: "ok",
        });
        break;
      case "tag":
        steps.push({ nodeId: current.id, kind, detail: `would tag: ${(config.tags ?? []).join(", ")}`, status: "ok" });
        break;
      case "assign":
        steps.push({ nodeId: current.id, kind, detail: "would assign an agent", status: "ok" });
        break;
      case "deal":
        steps.push({
          nodeId: current.id,
          kind,
          detail: `would move deal to ${config.stage ?? "new"}`,
          status: "ok",
        });
        break;
      case "webhook":
        steps.push({ nodeId: current.id, kind, detail: `would POST ${config.url ?? "?"}`, status: "ok" });
        break;
      case "approval":
        steps.push({ nodeId: current.id, kind, detail: "would wait for a human to approve", status: "ok" });
        return { steps, completed: false };
      default:
        steps.push({ nodeId: current.id, kind: "end", detail: "end", status: "ok" });
        return { steps, completed: true };
    }

    const nextId = resolveNext(graph, current.id);
    current = nodeById(graph, nextId);
  }

  return { steps, completed: !current };
}
