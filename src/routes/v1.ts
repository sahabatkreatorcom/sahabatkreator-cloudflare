// Public REST API — this is "the SahabatKreator API" that customers and
// partners integrate against. Authenticated with a workspace API key
// (`Authorization: Bearer sk_live_...` or `x-api-key`).

import { Hono } from "hono";
import type { Env, Tenant } from "../types";
import { all, one, run, parseJson, clampLimit } from "../lib/db";
import { newId } from "../lib/crypto";
import { quotaFor, quotaPayload } from "../lib/limits";
import { publishPost } from "../lib/publisher";
import { channelsFor } from "../lib/social";
import { authenticateApiKey } from "./settings";

type V1Env = {
  Bindings: Env;
  Variables: { tenant: Tenant; scopes: string[] };
};

const v1 = new Hono<V1Env>();

v1.use("*", async (c, next) => {
  const header = c.req.header("authorization") ?? "";
  const raw = header.startsWith("Bearer ") ? header.slice(7) : c.req.header("x-api-key") ?? "";

  if (!raw) {
    return c.json({ error: "unauthorized", message: "Sertakan API key di header Authorization." }, 401);
  }

  const auth = await authenticateApiKey(c.env.DB, raw);
  if (!auth) return c.json({ error: "invalid_key", message: "API key tidak valid atau sudah dicabut." }, 401);

  const tenant = await one<Tenant>(c.env.DB, `SELECT * FROM tenants WHERE id = ?`, auth.tenantId);
  if (!tenant || tenant.status === "suspended") {
    return c.json({ error: "tenant_unavailable" }, 403);
  }

  c.set("tenant", tenant);
  c.set("scopes", auth.scopes);
  await next();
});

function requireScope(...needed: string[]) {
  return async (c: any, next: any) => {
    const scopes: string[] = c.get("scopes") ?? [];
    if (scopes.includes("*") || needed.some((s) => scopes.includes(s))) return next();
    return c.json({ error: "insufficient_scope", message: `Butuh scope: ${needed.join(" atau ")}` }, 403);
  };
}

v1.get("/", (c) =>
  c.json({
    api: "SahabatKreator",
    version: "v1",
    docs: `${c.env.APP_URL}/docs/api`,
    endpoints: [
      "GET /api/v1/me",
      "GET /api/v1/channels",
      "GET|POST /api/v1/contacts",
      "GET /api/v1/conversations",
      "POST /api/v1/conversations/:id/messages",
      "GET|POST /api/v1/posts",
      "POST /api/v1/posts/:id/publish",
    ],
  }),
);

v1.get("/me", (c) => {
  const tenant = c.get("tenant");
  return c.json({
    workspace: { slug: tenant.slug, name: tenant.name, plan: tenant.plan, timezone: tenant.timezone },
    scopes: c.get("scopes"),
  });
});

v1.get("/channels", requireScope("read"), async (c) => {
  const tenant = c.get("tenant");
  const rows = await channelsFor(c.env.DB, tenant.id);
  return c.json({
    channels: rows.map((ch) => ({
      id: ch.id,
      platform: ch.platform,
      username: ch.username,
      name: ch.display_name,
      canPublish: !!ch.can_publish,
      canMessage: !!ch.can_message,
      health: ch.health,
    })),
  });
});

v1.get("/contacts", requireScope("read"), async (c) => {
  const tenant = c.get("tenant");
  const limit = clampLimit(c.req.query("limit"), 50, 200);
  const offset = Math.max(0, Number(c.req.query("offset") ?? 0));
  const q = c.req.query("q");

  const where = ["tenant_id = ?"];
  const params: unknown[] = [tenant.id];
  if (q) {
    where.push("(name LIKE ? OR email LIKE ?)");
    params.push(`%${q}%`, `%${q}%`);
  }

  const rows = await all<any>(
    c.env.DB,
    `SELECT id, name, email, phone, company, stage, score, tags, created_at
     FROM contacts WHERE ${where.join(" AND ")}
     ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    ...params,
    limit,
    offset,
  );

  return c.json({
    data: rows.map((r) => ({ ...r, tags: parseJson(r.tags, []) })),
    pagination: { limit, offset, hasMore: rows.length === limit },
  });
});

v1.post("/contacts", requireScope("write"), async (c) => {
  const tenant = c.get("tenant");
  const body = await c.req
    .json<{ name?: string; email?: string; phone?: string; company?: string; tags?: string[] }>()
    .catch(() => ({} as Record<string, any>));

  if (!body.name && !body.email) {
    return c.json({ error: "invalid_input", message: "name atau email wajib." }, 400);
  }

  const quota = await quotaFor(c.env, tenant.id, "contacts");
  if (!quota.ok) return c.json(quotaPayload(quota), 402);

  const id = newId("ct");
  await run(
    c.env.DB,
    `INSERT INTO contacts (id, tenant_id, name, email, phone, company, tags, source, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'api', datetime('now'))`,
    id,
    tenant.id,
    body.name ?? null,
    body.email?.toLowerCase() ?? null,
    body.phone ?? null,
    body.company ?? null,
    JSON.stringify(body.tags ?? []),
  );

  return c.json({ ok: true, id }, 201);
});

v1.get("/conversations", requireScope("read"), async (c) => {
  const tenant = c.get("tenant");
  const limit = clampLimit(c.req.query("limit"), 50, 100);
  const status = c.req.query("status");

  const rows = await all<any>(
    c.env.DB,
    `SELECT cv.id, cv.platform, cv.status, cv.unread_count, cv.last_message_preview,
            cv.last_message_at, ct.id AS contact_id, ct.name AS contact_name
     FROM conversations cv LEFT JOIN contacts ct ON ct.id = cv.contact_id
     WHERE cv.tenant_id = ? ${status ? "AND cv.status = ?" : ""}
     ORDER BY cv.last_message_at DESC LIMIT ?`,
    ...(status ? [tenant.id, status, limit] : [tenant.id, limit]),
  );

  return c.json({ data: rows });
});

v1.get("/conversations/:id/messages", requireScope("read"), async (c) => {
  const tenant = c.get("tenant");
  const rows = await all<any>(
    c.env.DB,
    `SELECT id, direction, author_type, text, status, created_at FROM messages
     WHERE conversation_id = ? AND tenant_id = ? ORDER BY created_at ASC LIMIT 200`,
    c.req.param("id"),
    tenant.id,
  );
  return c.json({ data: rows });
});

v1.post("/conversations/:id/messages", requireScope("write"), async (c) => {
  const tenant = c.get("tenant");
  const id = c.req.param("id");
  const body = await c.req.json<{ text?: string }>().catch(() => ({} as Record<string, any>));
  if (!body.text?.trim()) return c.json({ error: "invalid_input" }, 400);

  const convo = await one<any>(
    c.env.DB,
    `SELECT cv.id, cv.channel_id, cv.participant_external_id, cv.external_id,
            ch.platform, ch.can_message, ch.is_demo, ch.access_token
     FROM conversations cv LEFT JOIN channels ch ON ch.id = cv.channel_id
     WHERE cv.id = ? AND cv.tenant_id = ?`,
    id,
    tenant.id,
  );
  if (!convo) return c.json({ error: "not_found" }, 404);

  const messageId = newId("ms");
  await run(
    c.env.DB,
    `INSERT INTO messages (id, tenant_id, conversation_id, direction, author_type, text, status)
     VALUES (?, ?, ?, 'outgoing', 'agent', ?, 'queued')`,
    messageId,
    tenant.id,
    id,
    body.text.trim(),
  );

  return c.json({ ok: true, id: messageId, status: "queued" }, 202);
});

v1.get("/posts", requireScope("read"), async (c) => {
  const tenant = c.get("tenant");
  const limit = clampLimit(c.req.query("limit"), 50, 200);
  const status = c.req.query("status");

  const rows = await all<any>(
    c.env.DB,
    `SELECT id, title, content, status, scheduled_for, platforms, published_at, error
     FROM posts WHERE tenant_id = ? ${status ? "AND status = ?" : ""}
     ORDER BY COALESCE(scheduled_for, created_at) DESC LIMIT ?`,
    ...(status ? [tenant.id, status, limit] : [tenant.id, limit]),
  );

  return c.json({
    data: rows.map((r) => ({ ...r, platforms: parseJson(r.platforms, []) })),
  });
});

v1.post("/posts", requireScope("write"), async (c) => {
  const tenant = c.get("tenant");
  const body = await c.req
    .json<{
      content?: string;
      platforms?: Array<{ platform: string; channelId?: string }>;
      scheduledFor?: string;
      publishNow?: boolean;
      media?: Array<{ url: string; type: string }>;
      externalId?: string;
    }>()
    .catch(() => ({} as Record<string, any>));

  if (!body.content?.trim()) return c.json({ error: "invalid_input", message: "content wajib." }, 400);
  if (!body.platforms?.length) return c.json({ error: "invalid_input", message: "platforms wajib." }, 400);

  const status = body.publishNow ? "publishing" : body.scheduledFor ? "scheduled" : "draft";
  const id = newId("ps");

  await run(
    c.env.DB,
    `INSERT INTO posts (id, tenant_id, content, title, status, scheduled_for, timezone, platforms, media, external_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    tenant.id,
    body.content,
    body.content.slice(0, 60),
    status,
    body.scheduledFor ?? null,
    tenant.timezone,
    JSON.stringify(body.platforms),
    JSON.stringify(body.media ?? []),
    body.externalId ?? null,
  );

  if (body.publishNow) {
    const outcome = await publishPost(c.env, tenant, id);
    return c.json({ ok: outcome.status !== "failed", id, status: outcome.status, results: outcome.results }, 201);
  }

  return c.json({ ok: true, id, status }, 201);
});

v1.post("/posts/:id/publish", requireScope("write"), async (c) => {
  const tenant = c.get("tenant");
  const outcome = await publishPost(c.env, tenant, c.req.param("id"));
  return c.json({ ok: outcome.status !== "failed", ...outcome });
});

export default v1;
