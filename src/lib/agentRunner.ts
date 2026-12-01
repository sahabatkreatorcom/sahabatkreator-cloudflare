// Executes one agent turn end-to-end: think, act, send, record.
// Shared by the inbox "AI reply" button and the background queue worker.

import type { Env, Tenant } from "../types";
import { one, run } from "./db";
import { newId } from "./crypto";
import { runAgent } from "./ai";
import { channelById, sendViaChannel } from "./social";
import { broadcast } from "./realtime";

export interface AgentReplyOutcome {
  ok: boolean;
  action: string;
  reply?: string | null;
  messageId?: string;
  status?: string;
  error?: string | null;
  reasoning?: string | null;
  toolCalls?: unknown[];
}

export async function executeAgentReply(
  env: Env,
  tenantId: string,
  conversationId: string,
  incomingText?: string,
): Promise<AgentReplyOutcome> {
  const convo = await one<any>(
    env.DB,
    `SELECT cv.id, cv.channel_id, cv.participant_external_id, cv.ai_enabled,
            ch.platform, ch.is_demo
     FROM conversations cv LEFT JOIN channels ch ON ch.id = cv.channel_id
     WHERE cv.id = ? AND cv.tenant_id = ?`,
    conversationId,
    tenantId,
  );
  if (!convo) return { ok: false, action: "error", error: "conversation_not_found" };
  if (!convo.ai_enabled) return { ok: false, action: "no_action", error: "ai_disabled" };

  const last = incomingText
    ? { text: incomingText }
    : await one<any>(
        env.DB,
        `SELECT text FROM messages WHERE conversation_id = ? AND tenant_id = ? AND direction = 'incoming'
         ORDER BY created_at DESC LIMIT 1`,
        conversationId,
        tenantId,
      );

  const result = await runAgent(env, {
    tenantId,
    conversationId,
    incomingText: last?.text ?? "",
  });

  await run(
    env.DB,
    `INSERT INTO ai_runs (id, tenant_id, conversation_id, model, input_tokens, output_tokens,
       tool_calls, latency_ms, outcome, error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    newId("ar"),
    tenantId,
    conversationId,
    env.AI_MODEL,
    result.tokensIn,
    result.tokensOut,
    JSON.stringify(result.toolCalls.map((t) => t.tool)),
    result.latencyMs,
    result.action,
    result.error ?? null,
  );

  if (result.action !== "replied" || !result.reply) {
    return {
      ok: false,
      action: result.action,
      error: result.error ?? null,
      reasoning: result.reasoning ?? null,
      toolCalls: result.toolCalls,
    };
  }

  const tenant = await one<Tenant>(env.DB, `SELECT * FROM tenants WHERE id = ?`, tenantId);
  if (!tenant) return { ok: false, action: "error", error: "tenant_not_found" };

  const channel = convo.channel_id ? await channelById(env, tenantId, convo.channel_id) : null;
  let status = "sent";
  let externalId: string | null = null;
  let error: string | null = null;

  if (channel && convo.participant_external_id) {
    const sent = await sendViaChannel(env, tenant, channel, {
      to: convo.participant_external_id,
      text: result.reply,
    });
    if (sent.ok) externalId = sent.externalMessageId ?? null;
    else {
      status = "failed";
      error = sent.error ?? null;
    }
  }

  const messageId = newId("ms");
  const now = new Date().toISOString();

  await run(
    env.DB,
    `INSERT INTO messages (id, tenant_id, conversation_id, external_id, direction, author_type,
       text, status, error, created_at)
     VALUES (?, ?, ?, ?, 'outgoing', 'ai', ?, ?, ?, ?)`,
    messageId,
    tenantId,
    conversationId,
    externalId,
    result.reply,
    status,
    error,
    now,
  );

  await run(
    env.DB,
    `UPDATE conversations SET last_message_preview = ?, last_message_at = ?, updated_at = datetime('now')
     WHERE id = ? AND tenant_id = ?`,
    result.reply.slice(0, 160),
    now,
    conversationId,
    tenantId,
  );

  await broadcast(env, tenantId, {
    type: "message.created",
    payload: {
      conversationId,
      messageId,
      text: result.reply,
      direction: "outgoing",
      authorType: "ai",
      status,
    },
  });

  return {
    ok: status !== "failed",
    action: result.action,
    reply: result.reply,
    messageId,
    status,
    error,
    reasoning: result.reasoning ?? null,
    toolCalls: result.toolCalls,
  };
}
