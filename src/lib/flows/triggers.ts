// Deciding which flows should start, and the two cron jobs that keep parked
// runs moving (delay nodes and no-reply follow-ups).

import type { Env } from "../../types";
import { one, run, all, batch, parseJson, toIso } from "../db";
import { newId } from "../crypto";
import { parseGraph, type FlowRow } from "./types";
import { startRun, advanceRun } from "./run";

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

export function platformsAllow(config: Record<string, any>, platform?: string | null): boolean {
  const platforms: string[] = Array.isArray(config.platforms) ? config.platforms : [];
  if (!platforms.length || !platform) return true;
  return platforms.includes(platform);
}

export function matchesTrigger(flow: FlowRow, trigger: InboundTrigger): boolean {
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

export function matchesEvent(flow: FlowRow, event: FlowEvent): boolean {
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

      // `handled` means "the customer already got an answer", not "a flow ran".
      // A flow that only tags the contact or opens a deal must not suppress the
      // generic AI reply — otherwise the customer asks something, a flow matches,
      // and nobody ever answers them.
      //
      // A run parked on a delay has not answered yet; the AI may reply now and
      // the flow follows up later, which is the intended behaviour.
      if (outcome !== "failed") {
        const sent = await one<{ c: number }>(
          env.DB,
          `SELECT COUNT(*) AS c FROM flow_steps
           WHERE run_id = ? AND status = 'ok' AND node_type IN ('message', 'ai_reply')`,
          runId,
        );
        if ((sent?.c ?? 0) > 0) handled = true;
      }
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
