import { Hono } from "hono";
import type { Env, Variables } from "../types";
import { all, one, run, parseJson, audit } from "../lib/db";
import { requireAuth, requireRole } from "../lib/auth";
import { newId } from "../lib/crypto";
import { runAgent, generatePost, TOOL_NAMES } from "../lib/ai";

const agents = new Hono<{ Bindings: Env; Variables: Variables }>();
agents.use("*", requireAuth);

agents.get("/", async (c) => {
  const { tenant } = c.get("auth");
  const agent = await one<any>(
    c.env.DB,
    `SELECT * FROM agents WHERE tenant_id = ? ORDER BY created_at ASC LIMIT 1`,
    tenant.id,
  );

  const stats = await one<any>(
    c.env.DB,
    `SELECT COUNT(*) AS runs,
            SUM(CASE WHEN outcome='replied' THEN 1 ELSE 0 END) AS replied,
            SUM(CASE WHEN outcome='escalated' THEN 1 ELSE 0 END) AS escalated,
            COALESCE(AVG(latency_ms),0) AS avg_latency,
            COALESCE(SUM(input_tokens+output_tokens),0) AS tokens
     FROM ai_runs WHERE tenant_id = ? AND created_at >= datetime('now','-30 days')`,
    tenant.id,
  );

  if (!agent) {
    return c.json({
      agent: null,
      tools: TOOL_NAMES,
      stats: stats ?? { runs: 0, replied: 0, escalated: 0, avg_latency: 0, tokens: 0 },
    });
  }

  return c.json({
    agent: {
      id: agent.id,
      name: agent.name,
      persona: agent.persona,
      tone: agent.tone,
      language: agent.language,
      model: agent.model,
      temperature: agent.temperature,
      isActive: !!agent.is_active,
      autoReply: !!agent.auto_reply,
      maxTurns: agent.max_turns,
      escalateAfter: agent.escalate_after,
      handoffKeywords: parseJson(agent.handoff_keywords, []),
      businessHours: parseJson(agent.business_hours, {}),
      enabledTools: parseJson(agent.enabled_tools, []),
      confidenceFloor: agent.confidence_floor,
    },
    tools: TOOL_NAMES,
    stats,
  });
});

agents.patch("/", requireRole("admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const body = await c.req.json<Record<string, any>>().catch(() => ({} as Record<string, any>));

  const existing = await one<any>(
    c.env.DB,
    `SELECT id FROM agents WHERE tenant_id = ? ORDER BY created_at ASC LIMIT 1`,
    tenant.id,
  );

  const map: Record<string, string> = {
    name: "name",
    persona: "persona",
    tone: "tone",
    language: "language",
    model: "model",
    temperature: "temperature",
    maxTurns: "max_turns",
    escalateAfter: "escalate_after",
    confidenceFloor: "confidence_floor",
  };

  const sets: string[] = [];
  const values: unknown[] = [];

  for (const [key, column] of Object.entries(map)) {
    if (body[key] !== undefined) {
      sets.push(`${column} = ?`);
      values.push(body[key]);
    }
  }
  if (typeof body.isActive === "boolean") {
    sets.push("is_active = ?");
    values.push(body.isActive ? 1 : 0);
  }
  if (typeof body.autoReply === "boolean") {
    sets.push("auto_reply = ?");
    values.push(body.autoReply ? 1 : 0);
  }
  if (Array.isArray(body.handoffKeywords)) {
    sets.push("handoff_keywords = ?");
    values.push(JSON.stringify(body.handoffKeywords.map(String).slice(0, 30)));
  }
  if (Array.isArray(body.enabledTools)) {
    const valid = body.enabledTools.filter((t: string) => TOOL_NAMES.includes(t));
    sets.push("enabled_tools = ?");
    values.push(JSON.stringify(valid));
  }
  if (body.businessHours && typeof body.businessHours === "object") {
    sets.push("business_hours = ?");
    values.push(JSON.stringify(body.businessHours));
  }

  if (!sets.length) return c.json({ error: "nothing_to_update" }, 400);
  sets.push("updated_at = datetime('now')");

  if (existing) {
    await run(
      c.env.DB,
      `UPDATE agents SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ?`,
      ...values,
      existing.id,
      tenant.id,
    );
  } else {
    const id = newId("ag");
    await run(
      c.env.DB,
      `INSERT INTO agents (id, tenant_id, name, persona) VALUES (?, ?, ?, ?)`,
      id,
      tenant.id,
      body.name ?? "Sahabat AI",
      body.persona ?? "",
    );
    await run(
      c.env.DB,
      `UPDATE agents SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ?`,
      ...values,
      id,
      tenant.id,
    );
  }

  await audit(c.env.DB, {
    tenantId: tenant.id,
    userId: user.id,
    action: "agent.updated",
    meta: { fields: Object.keys(body) },
  });

  return c.json({ ok: true });
});

// ─── Knowledge base ─────────────────────────────────────────────────────────

agents.get("/knowledge", async (c) => {
  const { tenant } = c.get("auth");
  const rows = await all<any>(
    c.env.DB,
    `SELECT id, title, content, source_url, is_active, updated_at FROM knowledge
     WHERE tenant_id = ? ORDER BY updated_at DESC LIMIT 200`,
    tenant.id,
  );
  return c.json({ knowledge: rows });
});

agents.post("/knowledge", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant } = c.get("auth");
  const body = await c.req
    .json<{ title?: string; content?: string; sourceUrl?: string }>()
    .catch(() => ({} as Record<string, any>));

  if (!body.title?.trim() || !body.content?.trim()) {
    return c.json({ error: "invalid_input", message: "Judul dan isi wajib." }, 400);
  }

  const id = newId("kn");
  await run(
    c.env.DB,
    `INSERT INTO knowledge (id, tenant_id, title, content, source_url) VALUES (?, ?, ?, ?, ?)`,
    id,
    tenant.id,
    body.title.trim(),
    body.content.trim(),
    body.sourceUrl ?? null,
  );
  await run(
    c.env.DB,
    `INSERT INTO knowledge_fts (title, content, knowledge_id, tenant_id) VALUES (?, ?, ?, ?)`,
    body.title.trim(),
    body.content.trim(),
    id,
    tenant.id,
  );

  return c.json({ ok: true, id }, 201);
});

agents.patch("/knowledge/:id", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant } = c.get("auth");
  const id = c.req.param("id");
  const body = await c.req.json<{ title?: string; content?: string; isActive?: boolean }>().catch(() => ({} as Record<string, any>));

  const existing = await one<any>(
    c.env.DB,
    `SELECT * FROM knowledge WHERE id = ? AND tenant_id = ?`,
    id,
    tenant.id,
  );
  if (!existing) return c.json({ error: "not_found" }, 404);

  const title = body.title?.trim() || existing.title;
  const content = body.content?.trim() || existing.content;

  await run(
    c.env.DB,
    `UPDATE knowledge SET title = ?, content = ?, is_active = ?, updated_at = datetime('now')
     WHERE id = ? AND tenant_id = ?`,
    title,
    content,
    body.isActive === undefined ? existing.is_active : body.isActive ? 1 : 0,
    id,
    tenant.id,
  );
  await run(c.env.DB, `DELETE FROM knowledge_fts WHERE knowledge_id = ?`, id);
  await run(
    c.env.DB,
    `INSERT INTO knowledge_fts (title, content, knowledge_id, tenant_id) VALUES (?, ?, ?, ?)`,
    title,
    content,
    id,
    tenant.id,
  );

  return c.json({ ok: true });
});

agents.delete("/knowledge/:id", requireRole("admin", "owner"), async (c) => {
  const { tenant } = c.get("auth");
  const id = c.req.param("id");
  await run(c.env.DB, `DELETE FROM knowledge WHERE id = ? AND tenant_id = ?`, id, tenant.id);
  await run(c.env.DB, `DELETE FROM knowledge_fts WHERE knowledge_id = ?`, id);
  return c.json({ ok: true });
});

// ─── Playground ─────────────────────────────────────────────────────────────

/** Dry-run the agent against a hypothetical message (no message is sent). */
agents.post("/test", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant } = c.get("auth");
  const body = await c.req.json<{ message?: string; conversationId?: string }>().catch(() => ({} as Record<string, any>));

  let conversationId = body.conversationId;
  if (!conversationId) {
    const convo = await one<any>(
      c.env.DB,
      `SELECT id FROM conversations WHERE tenant_id = ? ORDER BY last_message_at DESC LIMIT 1`,
      tenant.id,
    );
    conversationId = convo?.id;
  }
  if (!conversationId) {
    return c.json({ error: "no_conversation", message: "Belum ada percakapan untuk diuji." }, 400);
  }

  const result = await runAgent(c.env, {
    tenantId: tenant.id,
    conversationId,
    incomingText: body.message ?? "",
  });

  return c.json({
    action: result.action,
    reply: result.reply ?? null,
    confidence: result.confidence ?? null,
    reasoning: result.reasoning ?? null,
    toolCalls: result.toolCalls,
    latencyMs: result.latencyMs,
    tokens: { in: result.tokensIn, out: result.tokensOut },
    error: result.error ?? null,
  });
});

/** Content studio: generate a draft from a short brief. */
agents.post("/generate-post", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant } = c.get("auth");
  const body = await c.req
    .json<{ brief?: string; platform?: string; tone?: string; language?: string }>()
    .catch(() => ({} as Record<string, any>));

  if (!body.brief?.trim()) {
    return c.json({ error: "invalid_input", message: "Brief konten wajib." }, 400);
  }

  const generated = await generatePost(c.env, {
    brief: body.brief.trim().slice(0, 1000),
    platform: body.platform ?? "instagram",
    tone: body.tone,
    language: body.language ?? tenant.locale,
    tenantName: tenant.name,
  });

  return c.json({ ok: true, ...generated });
});

export default agents;
