import { Hono } from "hono";
import type { Env, Variables } from "../types";
import { all, one, run, parseJson, clampLimit, audit, toIso } from "../lib/db";
import { requireAuth, requireRole } from "../lib/auth";
import { newId } from "../lib/crypto";
import { sendViaChannel, channelById } from "../lib/social";
import { runAgent, summarizeConversation } from "../lib/ai";
import { executeAgentReply } from "../lib/agentRunner";
import { broadcast } from "../lib/realtime";

const inbox = new Hono<{ Bindings: Env; Variables: Variables }>();
inbox.use("*", requireAuth);

inbox.get("/", async (c) => {
  const { tenant, user } = c.get("auth");
  const status = c.req.query("status");
  const platform = c.req.query("platform");
  const assignee = c.req.query("assignee");
  const q = (c.req.query("q") ?? "").trim();
  const limit = clampLimit(c.req.query("limit"), 40, 100);
  const offset = Math.max(0, Number(c.req.query("offset") ?? 0));

  const where = ["cv.tenant_id = ?"];
  const params: unknown[] = [tenant.id];

  if (status && status !== "all") {
    where.push("cv.status = ?");
    params.push(status);
  }
  if (platform && platform !== "all") {
    where.push("cv.platform = ?");
    params.push(platform);
  }
  if (assignee === "me") {
    where.push("cv.assignee_id = ?");
    params.push(user.id);
  } else if (assignee === "unassigned") {
    where.push("cv.assignee_id IS NULL");
  }
  if (q) {
    where.push("(ct.name LIKE ? OR cv.last_message_preview LIKE ?)");
    params.push(`%${q}%`, `%${q}%`);
  }

  const rows = await all<any>(
    c.env.DB,
    `SELECT cv.id, cv.platform, cv.status, cv.unread_count, cv.ai_enabled, cv.ai_paused_reason,
            cv.last_message_preview, cv.last_message_at, cv.assignee_id,
            ct.id AS contact_id, ct.name AS contact_name, ct.avatar_url, ct.stage, ct.score, ct.tags,
            ch.username AS channel_username, ch.display_name AS channel_name,
            u.name AS assignee_name
     FROM conversations cv
     LEFT JOIN contacts ct ON ct.id = cv.contact_id
     LEFT JOIN channels ch ON ch.id = cv.channel_id
     LEFT JOIN users u ON u.id = cv.assignee_id
     WHERE ${where.join(" AND ")}
     ORDER BY COALESCE(cv.last_message_at, cv.created_at) DESC
     LIMIT ? OFFSET ?`,
    ...params,
    limit,
    offset,
  );

  const counts = await one<any>(
    c.env.DB,
    `SELECT
       SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS open,
       SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
       SUM(CASE WHEN status = 'closed' THEN 1 ELSE 0 END) AS closed,
       SUM(unread_count) AS unread
     FROM conversations WHERE tenant_id = ?`,
    tenant.id,
  );

  return c.json({
    conversations: rows.map((r) => ({
      id: r.id,
      platform: r.platform,
      status: r.status,
      unreadCount: r.unread_count,
      aiEnabled: !!r.ai_enabled,
      aiPausedReason: r.ai_paused_reason,
      preview: r.last_message_preview,
      lastMessageAt: toIso(r.last_message_at),
      assigneeId: r.assignee_id,
      assigneeName: r.assignee_name,
      contact: {
        id: r.contact_id,
        name: r.contact_name,
        avatarUrl: r.avatar_url,
        stage: r.stage,
        score: r.score,
        tags: parseJson(r.tags, []),
      },
      channel: { username: r.channel_username, name: r.channel_name },
    })),
    counts: {
      open: counts?.open ?? 0,
      pending: counts?.pending ?? 0,
      closed: counts?.closed ?? 0,
      unread: counts?.unread ?? 0,
    },
  });
});

inbox.get("/:id", async (c) => {
  const { tenant } = c.get("auth");
  const id = c.req.param("id");

  const convo = await one<any>(
    c.env.DB,
    `SELECT cv.*, ct.name AS contact_name, ct.email AS contact_email, ct.phone AS contact_phone,
            ct.company, ct.stage, ct.score, ct.tags, ct.sentiment, ct.id AS contact_id,
            ch.id AS channel_id, ch.platform AS channel_platform, ch.username AS channel_username,
            ch.display_name AS channel_name, ch.can_message, ch.is_demo
     FROM conversations cv
     LEFT JOIN contacts ct ON ct.id = cv.contact_id
     LEFT JOIN channels ch ON ch.id = cv.channel_id
     WHERE cv.id = ? AND cv.tenant_id = ?`,
    id,
    tenant.id,
  );
  if (!convo) return c.json({ error: "not_found" }, 404);

  const messages = await all<any>(
    c.env.DB,
    `SELECT id, direction, author_type, author_id, text, attachments, status, error, is_internal, created_at
     FROM messages WHERE conversation_id = ? AND tenant_id = ?
     ORDER BY created_at ASC LIMIT 300`,
    id,
    tenant.id,
  );

  const aiRuns = await all<any>(
    c.env.DB,
    `SELECT outcome, tool_calls, latency_ms, confidence_x, created_at FROM (
       SELECT outcome, tool_calls, latency_ms, 0 AS confidence_x, created_at
       FROM ai_runs WHERE conversation_id = ? AND tenant_id = ?
       ORDER BY created_at DESC LIMIT 5
     )`,
    id,
    tenant.id,
  );

  // Mark as read.
  if (convo.unread_count > 0) {
    await run(c.env.DB, `UPDATE conversations SET unread_count = 0 WHERE id = ? AND tenant_id = ?`, id, tenant.id);
  }

  return c.json({
    conversation: {
      id: convo.id,
      platform: convo.platform,
      status: convo.status,
      aiEnabled: !!convo.ai_enabled,
      aiPausedReason: convo.ai_paused_reason,
      assigneeId: convo.assignee_id,
      channel: {
        id: convo.channel_id,
        platform: convo.channel_platform,
        username: convo.channel_username,
        name: convo.channel_name,
        canMessage: !!convo.can_message,
        isDemo: !!convo.is_demo,
      },
      contact: {
        id: convo.contact_id,
        name: convo.contact_name,
        email: convo.contact_email,
        phone: convo.contact_phone,
        company: convo.company,
        stage: convo.stage,
        score: convo.score,
        sentiment: convo.sentiment,
        tags: parseJson(convo.tags, []),
      },
    },
    messages: messages.map((m) => ({
      id: m.id,
      direction: m.direction,
      authorType: m.author_type,
      authorId: m.author_id,
      text: m.text,
      attachments: parseJson(m.attachments, []),
      status: m.status,
      error: m.error,
      isInternal: !!m.is_internal,
      createdAt: toIso(m.created_at),
    })),
    aiRuns,
  });
});

inbox.post("/:id/messages", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const id = c.req.param("id");
  const body = await c.req
    .json<{ text?: string; isInternal?: boolean; attachments?: Array<{ url: string; type?: string }> }>()
    .catch(() => ({} as Record<string, any>));

  const text = (body.text ?? "").trim();
  if (!text) return c.json({ error: "invalid_input", message: "Pesan kosong." }, 400);

  const convo = await one<any>(
    c.env.DB,
    `SELECT id, channel_id, contact_id, external_id, participant_external_id FROM conversations
     WHERE id = ? AND tenant_id = ?`,
    id,
    tenant.id,
  );
  if (!convo) return c.json({ error: "not_found" }, 404);

  const msgId = newId("ms");
  const now = new Date().toISOString();

  // Internal notes never leave the app.
  if (body.isInternal) {
    await run(
      c.env.DB,
      `INSERT INTO messages (id, tenant_id, conversation_id, direction, author_type, author_id, text, status, is_internal, created_at)
       VALUES (?, ?, ?, 'outgoing', 'agent', ?, ?, 'sent', 1, ?)`,
      msgId,
      tenant.id,
      id,
      user.id,
      text,
      now,
    );
    return c.json({ ok: true, id: msgId, internal: true });
  }

  const channel = convo.channel_id
    ? await channelById(c.env, tenant.id, convo.channel_id)
    : null;

  let status = "queued";
  let error: string | null = null;
  let externalId: string | null = null;

  if (channel && convo.participant_external_id) {
    const result = await sendViaChannel(c.env, tenant, channel, {
      to: convo.participant_external_id,
      text,
      attachments: body.attachments,
    });
    if (result.ok) {
      status = "sent";
      externalId = result.externalMessageId ?? null;
    } else {
      status = "failed";
      error = result.error ?? "Gagal mengirim";
    }
  } else {
    // No channel bound (e.g. imported thread): keep the message locally.
    status = "sent";
  }

  await run(
    c.env.DB,
    `INSERT INTO messages (id, tenant_id, conversation_id, external_id, direction, author_type,
       author_id, text, attachments, status, error, created_at)
     VALUES (?, ?, ?, ?, 'outgoing', 'agent', ?, ?, ?, ?, ?, ?)`,
    msgId,
    tenant.id,
    id,
    externalId,
    user.id,
    text,
    JSON.stringify(body.attachments ?? []),
    status,
    error,
    now,
  );

  await run(
    c.env.DB,
    `UPDATE conversations SET last_message_preview = ?, last_message_at = ?, status = 'open',
       unread_count = 0, updated_at = datetime('now')
     WHERE id = ? AND tenant_id = ?`,
    text.slice(0, 160),
    now,
    id,
    tenant.id,
  );

  await broadcast(c.env, tenant.id, {
    type: "message.created",
    payload: { conversationId: id, messageId: msgId, text, direction: "outgoing", status },
  });

  return c.json({ ok: status !== "failed", id: msgId, status, error });
});

inbox.patch("/:id", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const id = c.req.param("id");
  const body = await c.req
    .json<{ status?: string; assigneeId?: string | null; aiEnabled?: boolean }>()
    .catch(() => ({} as Record<string, any>));

  const sets: string[] = [];
  const values: unknown[] = [];

  if (body.status && ["open", "pending", "closed"].includes(body.status)) {
    sets.push("status = ?");
    values.push(body.status);
  }
  if (body.assigneeId !== undefined) {
    sets.push("assignee_id = ?");
    values.push(body.assigneeId);
  }
  if (typeof body.aiEnabled === "boolean") {
    sets.push("ai_enabled = ?");
    values.push(body.aiEnabled ? 1 : 0);
    if (!body.aiEnabled) {
      sets.push("ai_paused_reason = ?");
      values.push("human_takeover");
    } else {
      sets.push("ai_paused_reason = NULL");
    }
  }

  if (!sets.length) return c.json({ error: "nothing_to_update" }, 400);
  sets.push("updated_at = datetime('now')");

  await run(
    c.env.DB,
    `UPDATE conversations SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ?`,
    ...values,
    id,
    tenant.id,
  );

  await broadcast(c.env, tenant.id, { type: "conversation.updated", payload: { conversationId: id, ...body } });
  await audit(c.env.DB, {
    tenantId: tenant.id,
    userId: user.id,
    action: "conversation.updated",
    target: id,
    meta: body,
  });

  return c.json({ ok: true });
});

/** AI conversation summary for the right-hand panel. */
inbox.post("/:id/summarize", async (c) => {
  const { tenant } = c.get("auth");
  const id = c.req.param("id");
  const summary = await summarizeConversation(c.env, { tenantId: tenant.id, conversationId: id });
  return c.json({ summary });
});

/** Draft a reply with the agent, without sending it. */
inbox.post("/:id/suggest", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant } = c.get("auth");
  const id = c.req.param("id");

  const last = await one<any>(
    c.env.DB,
    `SELECT text FROM messages WHERE conversation_id = ? AND tenant_id = ? AND direction = 'incoming'
     ORDER BY created_at DESC LIMIT 1`,
    id,
    tenant.id,
  );

  const result = await runAgent(c.env, {
    tenantId: tenant.id,
    conversationId: id,
    incomingText: last?.text ?? "Berikan saran balasan untuk percakapan ini.",
  });

  return c.json({
    reply: result.reply ?? null,
    action: result.action,
    confidence: result.confidence ?? null,
    reasoning: result.reasoning ?? null,
  });
});

/** Run the agent and send the reply immediately. */
inbox.post("/:id/ai-reply", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant } = c.get("auth");
  const id = c.req.param("id");

  const convo = await one<any>(
    c.env.DB,
    `SELECT id FROM conversations WHERE id = ? AND tenant_id = ?`,
    id,
    tenant.id,
  );
  if (!convo) return c.json({ error: "not_found" }, 404);

  const outcome = await executeAgentReply(c.env, tenant.id, id);
  return c.json(outcome);
});

/** Create a conversation manually (e.g. from a contact with no channel yet). */
inbox.post("/", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant } = c.get("auth");
  const body = await c.req
    .json<{ contactId?: string; channelId?: string; platform?: string; text?: string }>()
    .catch(() => ({} as Record<string, any>));

  if (!body.contactId) return c.json({ error: "invalid_input", message: "Kontak wajib." }, 400);

  const channel = body.channelId ? await channelById(c.env, tenant.id, body.channelId) : null;
  const id = newId("cv");

  await run(
    c.env.DB,
    `INSERT INTO conversations (id, tenant_id, channel_id, contact_id, platform, status, last_message_at)
     VALUES (?, ?, ?, ?, ?, 'open', datetime('now'))`,
    id,
    tenant.id,
    channel?.id ?? null,
    body.contactId,
    channel?.platform ?? body.platform ?? "manual",
  );

  if (body.text) {
    await run(
      c.env.DB,
      `INSERT INTO messages (id, tenant_id, conversation_id, direction, author_type, text, status, created_at)
       VALUES (?, ?, ?, 'incoming', 'contact', ?, 'read', datetime('now'))`,
      newId("ms"),
      tenant.id,
      id,
      body.text,
    );
  }

  return c.json({ ok: true, id }, 201);
});

export default inbox;
