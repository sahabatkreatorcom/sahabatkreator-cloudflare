// Inbound webhook ingestion: normalize platform payloads into contacts,
// conversations and messages, then hand off to the agent queue.

import type { Env } from "../types";
import { one, run, all } from "./db";
import { newId } from "./crypto";
import { broadcast } from "./realtime";
import { runFlowsForEvent } from "./flows";

export interface IncomingMessage {
  platform: string;
  /** Platform id of the account that received the message (page / IG / phone id). */
  channelProviderId: string;
  senderExternalId: string;
  senderName?: string;
  senderUsername?: string;
  text: string;
  externalMessageId?: string;
  externalConversationId?: string;
  attachments?: Array<{ url: string; type?: string }>;
  createdAt?: string;
}

export interface IngestResult {
  ok: boolean;
  tenantId?: string;
  conversationId?: string;
  messageId?: string;
  duplicate?: boolean;
  reason?: string;
}

/** Finds or creates the contact for a platform identity. */
async function resolveContact(
  env: Env,
  tenantId: string,
  msg: IncomingMessage,
): Promise<{ id: string; created: boolean }> {
  const identity = await one<{ contact_id: string }>(
    env.DB,
    `SELECT contact_id FROM contact_identities
     WHERE tenant_id = ? AND platform = ? AND external_id = ?`,
    tenantId,
    msg.platform,
    msg.senderExternalId,
  );
  if (identity) return { id: identity.contact_id, created: false };

  const contactId = newId("ct");
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO contacts (id, tenant_id, name, stage, source, last_seen_at)
       VALUES (?, ?, ?, 'lead', ?, datetime('now'))`,
    ).bind(
      contactId,
      tenantId,
      msg.senderName ?? msg.senderUsername ?? "Tanpa nama",
      `${msg.platform}_dm`,
    ),
    env.DB.prepare(
      `INSERT OR IGNORE INTO contact_identities (id, tenant_id, contact_id, platform, external_id, username)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(
      newId("ci"),
      tenantId,
      contactId,
      msg.platform,
      msg.senderExternalId,
      msg.senderUsername ?? null,
    ),
  ]);

  return { id: contactId, created: true };
}

export async function ingestIncomingMessage(
  env: Env,
  msg: IncomingMessage,
): Promise<IngestResult> {
  const channel = await one<any>(
    env.DB,
    `SELECT id, tenant_id, platform FROM channels
     WHERE provider_account_id = ? AND platform = ? LIMIT 1`,
    msg.channelProviderId,
    msg.platform,
  );
  if (!channel) {
    return { ok: false, reason: `channel_not_found:${msg.platform}:${msg.channelProviderId}` };
  }

  const tenantId = channel.tenant_id;

  // Idempotency: the same platform message id is only stored once.
  if (msg.externalMessageId) {
    const existing = await one<{ id: string; conversation_id: string }>(
      env.DB,
      `SELECT id, conversation_id FROM messages WHERE tenant_id = ? AND external_id = ?`,
      tenantId,
      msg.externalMessageId,
    );
    if (existing) {
      return {
        ok: true,
        duplicate: true,
        tenantId,
        conversationId: existing.conversation_id,
        messageId: existing.id,
      };
    }
  }

  const resolved = await resolveContact(env, tenantId, msg);
  const contactId = resolved.id;

  // Conversation key: platform thread id, else the sender identity.
  const convoExternalId = msg.externalConversationId ?? `dm:${msg.senderExternalId}`;
  let conversation = await one<any>(
    env.DB,
    `SELECT id, unread_count, ai_enabled FROM conversations WHERE tenant_id = ? AND external_id = ?`,
    tenantId,
    convoExternalId,
  );

  if (!conversation) {
    const convoId = newId("cv");
    await run(
      env.DB,
      `INSERT INTO conversations (id, tenant_id, channel_id, contact_id, external_id,
         participant_external_id, platform, status, unread_count, last_message_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'open', 0, ?)`,
      convoId,
      tenantId,
      channel.id,
      contactId,
      convoExternalId,
      msg.senderExternalId,
      msg.platform,
      msg.createdAt ?? new Date().toISOString(),
    );
    conversation = { id: convoId, unread_count: 0, ai_enabled: 1 };
  }

  const messageId = newId("ms");
  const createdAt = msg.createdAt ?? new Date().toISOString();

  await run(
    env.DB,
    `INSERT INTO messages (id, tenant_id, conversation_id, external_id, direction, author_type,
       text, attachments, status, created_at)
     VALUES (?, ?, ?, ?, 'incoming', 'contact', ?, ?, 'delivered', ?)`,
    messageId,
    tenantId,
    conversation.id,
    msg.externalMessageId ?? null,
    msg.text,
    JSON.stringify(msg.attachments ?? []),
    createdAt,
  );

  await run(
    env.DB,
    `UPDATE conversations
     SET last_message_preview = ?, last_message_at = ?, unread_count = unread_count + 1,
         status = CASE WHEN status = 'closed' THEN 'open' ELSE status END,
         updated_at = datetime('now')
     WHERE id = ? AND tenant_id = ?`,
    msg.text.slice(0, 160),
    createdAt,
    conversation.id,
    tenantId,
  );

  await run(
    env.DB,
    `UPDATE contacts SET last_seen_at = datetime('now') WHERE id = ? AND tenant_id = ?`,
    contactId,
    tenantId,
  );

  await broadcast(env, tenantId, {
    type: "message.created",
    payload: {
      conversationId: conversation.id,
      messageId,
      text: msg.text,
      direction: "incoming",
      platform: msg.platform,
    },
  });

  // A brand-new sender is also a CRM event: onboarding / tagging flows can
  // hook `contact_created` without waiting for the first keyword.
  if (resolved.created) {
    await runFlowsForEvent(env, {
      tenantId,
      type: "contact_created",
      contactId,
      conversationId: conversation.id,
      vars: { source: `${msg.platform}_dm`, platform: msg.platform },
    }).catch((err) => console.error("flow_contact_event_failed", (err as Error).message));
  }

  return { ok: true, tenantId, conversationId: conversation.id, messageId };
}

// ─── Meta payload parsing ───────────────────────────────────────────────────

export function parseMetaPayload(payload: any): IncomingMessage[] {
  const out: IncomingMessage[] = [];

  for (const entry of payload?.entry ?? []) {
    const pageId = String(entry.id ?? "");

    // Messenger / Instagram DM
    for (const event of entry.messaging ?? []) {
      const message = event.message;
      if (!message || message.is_echo) continue;

      const isInstagram = !!event.instagram_business_id || payload?.object === "instagram";
      out.push({
        platform: isInstagram ? "instagram" : "facebook",
        channelProviderId: isInstagram
          ? String(event.instagram_business_id ?? entry.id)
          : pageId,
        senderExternalId: String(event.sender?.id ?? ""),
        senderName: undefined,
        text: String(message.text ?? ""),
        externalMessageId: message.mid,
        externalConversationId: undefined,
        attachments: (message.attachments ?? []).map((a: any) => ({
          url: a.payload?.url,
          type: a.type === "video" ? "video" : "image",
        })),
        createdAt: event.timestamp ? new Date(Number(event.timestamp)).toISOString() : undefined,
      });
    }

    // Instagram comments / mentions
    for (const change of entry.changes ?? []) {
      if (change.field !== "comments") continue;
      const v = change.value ?? {};
      out.push({
        platform: "instagram",
        channelProviderId: String(v.media?.id ?? entry.id),
        senderExternalId: String(v.from?.id ?? ""),
        senderUsername: v.from?.username,
        text: String(v.text ?? ""),
        externalMessageId: v.id,
        externalConversationId: v.media?.id ? `comment:${v.media.id}` : undefined,
        createdAt: undefined,
      });
    }
  }

  return out.filter((m) => m.text || (m.attachments?.length ?? 0) > 0);
}

/** WhatsApp Cloud API payloads: entry[].changes[].value.messages[]. */
export function parseWhatsAppPayload(payload: any): IncomingMessage[] {
  const out: IncomingMessage[] = [];

  for (const entry of payload?.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value ?? {};
      const phoneNumberId = String(value.metadata?.phone_number_id ?? "");
      if (!phoneNumberId) continue;

      for (const message of value.messages ?? []) {
        const text =
          message.text?.body ??
          message.button?.text ??
          message.interactive?.button_reply?.title ??
          message.interactive?.list_reply?.title ??
          "";

        out.push({
          platform: "whatsapp",
          channelProviderId: phoneNumberId,
          senderExternalId: String(message.from ?? ""),
          senderName: value.contacts?.[0]?.profile?.name,
          text,
          externalMessageId: message.id,
          externalConversationId: `wa:${message.from}`,
          createdAt: message.timestamp
            ? new Date(Number(message.timestamp) * 1000).toISOString()
            : undefined,
        });
      }
    }
  }

  return out.filter((m) => m.text);
}

/** X Account Activity / DM webhook payloads (best-effort shape). */
export function parseXPayload(payload: any): IncomingMessage[] {
  const out: IncomingMessage[] = [];
  const events = payload?.direct_message_events ?? payload?.dm_events ?? [];
  const users = payload?.users ?? {};

  for (const event of events) {
    if (event.type && event.type !== "message_create") continue;
    const text = event.message_create?.message_data?.text;
    if (!text) continue;

    const senderId = String(event.message_create?.sender_id ?? "");
    out.push({
      platform: "x",
      channelProviderId: String(event.message_create?.target?.recipient_id ?? ""),
      senderExternalId: senderId,
      senderUsername: users?.[senderId]?.screen_name,
      senderName: users?.[senderId]?.name,
      text,
      externalMessageId: event.id,
      externalConversationId: `x:${senderId}`,
      createdAt: event.created_timestamp
        ? new Date(Number(event.created_timestamp)).toISOString()
        : undefined,
    });
  }
  return out;
}

export async function markEvent(
  env: Env,
  id: string,
  status: "processed" | "failed",
  error?: string,
): Promise<void> {
  await run(
    env.DB,
    `UPDATE webhook_events SET status = ?, processed_at = datetime('now'), error = ?, attempts = attempts + 1
     WHERE id = ?`,
    status,
    error ?? null,
    id,
  );
}
