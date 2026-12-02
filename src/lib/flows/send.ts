// Delivers one flow message to the conversation's channel.
//
// Separated from the runner because it is the only part that talks to a platform
// API — and the part most likely to change when a provider changes.

import type { Env, Tenant } from "../../types";
import { one, run } from "../db";
import { newId } from "../crypto";
import { channelById, sendViaChannel } from "../social";
import { broadcast } from "../realtime";

// ─── Sending ────────────────────────────────────────────────────────────────

export async function sendFlowMessage(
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
