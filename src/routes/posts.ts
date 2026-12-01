import { Hono } from "hono";
import type { Env, Variables, Tenant } from "../types";
import { all, one, run, parseJson, clampLimit, audit, toIso } from "../lib/db";
import { requireAuth, requireRole } from "../lib/auth";
import { newId } from "../lib/crypto";
import { publishPost } from "../lib/publisher";
import { broadcast } from "../lib/realtime";

const posts = new Hono<{ Bindings: Env; Variables: Variables }>();
posts.use("*", requireAuth);

function serialize(row: any) {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    status: row.status,
    scheduledFor: toIso(row.scheduled_for),
    timezone: row.timezone,
    platforms: parseJson(row.platforms, []),
    media: parseJson(row.media, []),
    tags: parseJson(row.tags, []),
    campaign: row.campaign,
    requiresApproval: !!row.requires_approval,
    approvedBy: row.approved_by,
    createdBy: row.created_by,
    error: row.error,
    metrics: parseJson(row.metrics, {}),
    results: parseJson(row.results, []),
    publishedAt: toIso(row.published_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

posts.get("/", async (c) => {
  const { tenant } = c.get("auth");
  const status = c.req.query("status");
  const platform = c.req.query("platform");
  const q = (c.req.query("q") ?? "").trim();
  const limit = clampLimit(c.req.query("limit"), 50, 200);
  const offset = Math.max(0, Number(c.req.query("offset") ?? 0));

  const where = ["tenant_id = ?"];
  const params: unknown[] = [tenant.id];

  if (status && status !== "all") {
    if (status === "upcoming") {
      where.push("status IN ('scheduled','pending_approval')");
    } else {
      where.push("status = ?");
      params.push(status);
    }
  }
  if (platform && platform !== "all") {
    where.push("platforms LIKE ?");
    params.push(`%"platform":"${platform}"%`);
  }
  if (q) {
    where.push("(title LIKE ? OR content LIKE ? OR campaign LIKE ?)");
    params.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }

  const rows = await all<any>(
    c.env.DB,
    `SELECT * FROM posts WHERE ${where.join(" AND ")}
     ORDER BY COALESCE(scheduled_for, created_at) DESC LIMIT ? OFFSET ?`,
    ...params,
    limit,
    offset,
  );

  const counts = await all<{ status: string; n: number }>(
    c.env.DB,
    `SELECT status, COUNT(*) AS n FROM posts WHERE tenant_id = ? GROUP BY status`,
    tenant.id,
  );

  return c.json({
    posts: rows.map(serialize),
    counts: Object.fromEntries(counts.map((r) => [r.status, r.n])),
  });
});

/** Calendar range query — returns everything with a date in [from, to]. */
posts.get("/calendar", async (c) => {
  const { tenant } = c.get("auth");
  const from = c.req.query("from") ?? new Date().toISOString().slice(0, 10);
  const to = c.req.query("to") ?? new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);

  const rows = await all<any>(
    c.env.DB,
    `SELECT * FROM posts
     WHERE tenant_id = ?
       AND scheduled_for IS NOT NULL
       AND date(scheduled_for) BETWEEN date(?) AND date(?)
     ORDER BY scheduled_for ASC LIMIT 500`,
    tenant.id,
    from,
    to,
  );

  const unscheduled = await all<any>(
    c.env.DB,
    `SELECT * FROM posts WHERE tenant_id = ? AND status = 'draft' ORDER BY created_at DESC LIMIT 100`,
    tenant.id,
  );

  return c.json({ posts: rows.map(serialize), drafts: unscheduled.map(serialize), from, to });
});

posts.get("/queue-slots", async (c) => {
  const { tenant } = c.get("auth");
  const rows = await all<any>(
    c.env.DB,
    `SELECT id, weekday, hour, minute, label, is_active FROM queue_slots
     WHERE tenant_id = ? ORDER BY weekday, hour, minute`,
    tenant.id,
  );
  return c.json({ slots: rows });
});

posts.post("/queue-slots", requireRole("admin", "owner"), async (c) => {
  const { tenant } = c.get("auth");
  const body = await c.req
    .json<{ slots?: Array<{ weekday: number; hour: number; minute?: number; label?: string }> }>()
    .catch(() => ({} as Record<string, any>));

  if (!Array.isArray(body.slots)) return c.json({ error: "invalid_input" }, 400);

  await run(c.env.DB, `DELETE FROM queue_slots WHERE tenant_id = ?`, tenant.id);
  for (const slot of body.slots.slice(0, 50)) {
    if (slot.weekday < 0 || slot.weekday > 6) continue;
    await run(
      c.env.DB,
      `INSERT INTO queue_slots (id, tenant_id, weekday, hour, minute, label) VALUES (?, ?, ?, ?, ?, ?)`,
      newId("qs"),
      tenant.id,
      slot.weekday,
      Math.min(23, Math.max(0, slot.hour)),
      Math.min(59, Math.max(0, slot.minute ?? 0)),
      slot.label ?? null,
    );
  }
  return c.json({ ok: true });
});

posts.get("/:id", async (c) => {
  const { tenant } = c.get("auth");
  const row = await one<any>(
    c.env.DB,
    `SELECT * FROM posts WHERE id = ? AND tenant_id = ?`,
    c.req.param("id"),
    tenant.id,
  );
  if (!row) return c.json({ error: "not_found" }, 404);
  return c.json({ post: serialize(row) });
});

posts.post("/", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const body = await c.req
    .json<{
      title?: string;
      content?: string;
      platforms?: Array<{ channelId?: string; platform: string }>;
      media?: Array<{ url: string; type: string }>;
      scheduledFor?: string;
      timezone?: string;
      status?: string;
      tags?: string[];
      campaign?: string;
      publishNow?: boolean;
      requiresApproval?: boolean;
    }>()
    .catch(() => ({} as Record<string, any>));

  const content = (body.content ?? "").trim();
  const platforms = (body.platforms ?? []).filter((p: any) => p?.platform);
  const media = body.media ?? [];

  if (!content && !media.length) {
    return c.json({ error: "invalid_input", message: "Isi konten atau media wajib ada." }, 400);
  }
  if (!platforms.length && body.status !== "draft") {
    return c.json({ error: "invalid_input", message: "Pilih minimal satu platform." }, 400);
  }

  let status = body.status ?? "draft";
  if (body.publishNow) status = "publishing";
  else if (body.requiresApproval) status = "pending_approval";
  else if (body.scheduledFor) status = "scheduled";
  else if (!body.status) status = "draft";

  if (["scheduled", "pending_approval"].includes(status) && !body.scheduledFor) {
    return c.json({ error: "invalid_input", message: "Tanggal jadwal wajib untuk status ini." }, 400);
  }

  const id = newId("ps");
  await run(
    c.env.DB,
    `INSERT INTO posts (id, tenant_id, title, content, status, scheduled_for, timezone, platforms,
       media, tags, campaign, requires_approval, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    tenant.id,
    body.title ?? content.slice(0, 60),
    content,
    status,
    body.scheduledFor ?? null,
    body.timezone ?? tenant.timezone,
    JSON.stringify(platforms),
    JSON.stringify(media),
    JSON.stringify(body.tags ?? []),
    body.campaign ?? null,
    body.requiresApproval ? 1 : 0,
    user.id,
  );

  await audit(c.env.DB, {
    tenantId: tenant.id,
    userId: user.id,
    action: "post.created",
    target: id,
    meta: { status, platforms: platforms.map((p: any) => p.platform) },
  });

  if (body.publishNow) {
    const outcome = await publishPost(c.env, tenant, id);
    await broadcast(c.env, tenant.id, { type: "post.published", payload: { postId: id, status: outcome.status } });
    return c.json({ ok: true, id, status: outcome.status, results: outcome.results }, 201);
  }

  return c.json({ ok: true, id, status }, 201);
});

posts.patch("/:id", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const id = c.req.param("id");
  const body = await c.req.json<Record<string, any>>().catch(() => ({} as Record<string, any>));

  const existing = await one<any>(
    c.env.DB,
    `SELECT * FROM posts WHERE id = ? AND tenant_id = ?`,
    id,
    tenant.id,
  );
  if (!existing) return c.json({ error: "not_found" }, 404);
  if (existing.status === "publishing") {
    return c.json({ error: "locked", message: "Post sedang diproses." }, 409);
  }

  const sets: string[] = [];
  const values: unknown[] = [];

  for (const key of ["title", "content", "campaign", "timezone"]) {
    if (body[key] !== undefined) {
      sets.push(`${key} = ?`);
      values.push(body[key]);
    }
  }
  if (body.scheduledFor !== undefined) {
    sets.push("scheduled_for = ?");
    values.push(body.scheduledFor);
  }
  if (body.platforms) {
    sets.push("platforms = ?");
    values.push(JSON.stringify(body.platforms));
  }
  if (body.media) {
    sets.push("media = ?");
    values.push(JSON.stringify(body.media));
  }
  if (body.tags) {
    sets.push("tags = ?");
    values.push(JSON.stringify(body.tags));
  }
  if (body.status && ["draft", "scheduled", "pending_approval"].includes(body.status)) {
    sets.push("status = ?");
    values.push(body.status);
  }

  if (!sets.length) return c.json({ error: "nothing_to_update" }, 400);
  sets.push("updated_at = datetime('now')");

  await run(
    c.env.DB,
    `UPDATE posts SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ?`,
    ...values,
    id,
    tenant.id,
  );

  await audit(c.env.DB, {
    tenantId: tenant.id,
    userId: user.id,
    action: "post.updated",
    target: id,
    meta: { fields: Object.keys(body) },
  });

  return c.json({ ok: true });
});

posts.delete("/:id", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const id = c.req.param("id");
  await run(c.env.DB, `DELETE FROM posts WHERE id = ? AND tenant_id = ?`, id, tenant.id);
  await audit(c.env.DB, { tenantId: tenant.id, userId: user.id, action: "post.deleted", target: id });
  return c.json({ ok: true });
});

posts.post("/:id/approve", requireRole("admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const id = c.req.param("id");

  const post = await one<any>(
    c.env.DB,
    `SELECT * FROM posts WHERE id = ? AND tenant_id = ?`,
    id,
    tenant.id,
  );
  if (!post) return c.json({ error: "not_found" }, 404);
  if (post.status !== "pending_approval") {
    return c.json({ error: "invalid_state", message: "Post ini tidak menunggu persetujuan." }, 400);
  }

  await run(
    c.env.DB,
    `UPDATE posts SET status = 'scheduled', approved_by = ?, updated_at = datetime('now')
     WHERE id = ? AND tenant_id = ?`,
    user.id,
    id,
    tenant.id,
  );

  // Already past its slot? Publish immediately instead of waiting for the cron.
  if (post.scheduled_for && new Date(post.scheduled_for).getTime() <= Date.now()) {
    const outcome = await publishPost(c.env, tenant, id);
    return c.json({ ok: true, status: outcome.status, results: outcome.results });
  }

  return c.json({ ok: true, status: "scheduled" });
});

posts.post("/:id/publish", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant } = c.get("auth");
  const id = c.req.param("id");
  const outcome = await publishPost(c.env, tenant, id);
  await broadcast(c.env, tenant.id, { type: "post.published", payload: { postId: id, status: outcome.status } });
  return c.json({ ok: outcome.status !== "failed", ...outcome });
});

posts.post("/:id/retry", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant } = c.get("auth");
  const id = c.req.param("id");
  await run(
    c.env.DB,
    `UPDATE posts SET status = 'scheduled', error = NULL, updated_at = datetime('now')
     WHERE id = ? AND tenant_id = ?`,
    id,
    tenant.id,
  );
  const outcome = await publishPost(c.env, tenant, id);
  return c.json({ ok: outcome.status !== "failed", ...outcome });
});

posts.post("/:id/duplicate", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const id = c.req.param("id");
  const src = await one<any>(
    c.env.DB,
    `SELECT * FROM posts WHERE id = ? AND tenant_id = ?`,
    id,
    tenant.id,
  );
  if (!src) return c.json({ error: "not_found" }, 404);

  const newPostId = newId("ps");
  await run(
    c.env.DB,
    `INSERT INTO posts (id, tenant_id, title, content, status, timezone, platforms, media, tags, campaign, created_by)
     VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?)`,
    newPostId,
    tenant.id,
    src.title ? `${src.title} (copy)` : null,
    src.content,
    src.timezone,
    src.platforms,
    src.media,
    src.tags,
    src.campaign,
    user.id,
  );
  return c.json({ ok: true, id: newPostId }, 201);
});

export default posts;
