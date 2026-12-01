// Saved replies — canned answers an agent can drop into the composer.
//
// Scoped per tenant like everything else. `POST /:id/use` exists so the picker
// can rank by real usage without granting write access to the body.

import { Hono } from "hono";
import type { Env, Variables } from "../types";
import { all, one, run, parseJson, toIso, audit } from "../lib/db";
import { requireAuth, requireRole } from "../lib/auth";
import { newId } from "../lib/crypto";

const savedReplies = new Hono<{ Bindings: Env; Variables: Variables }>();
savedReplies.use("*", requireAuth);

interface Row {
  id: string;
  tenant_id: string;
  title: string;
  body: string;
  shortcut: string | null;
  tags: string;
  use_count: number;
  created_at: string;
  updated_at: string;
}

function serialize(row: Row) {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    shortcut: row.shortcut,
    tags: parseJson<string[]>(row.tags, []),
    useCount: row.use_count ?? 0,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function cleanShortcut(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim().replace(/^\//, "").toLowerCase().slice(0, 24);
  return value || null;
}

savedReplies.get("/", async (c) => {
  const { tenant } = c.get("auth");
  const q = (c.req.query("q") ?? "").trim().toLowerCase();

  const rows = await all<Row>(
    c.env.DB,
    q
      ? `SELECT * FROM saved_replies
         WHERE tenant_id = ? AND (lower(title) LIKE ? OR lower(body) LIKE ? OR lower(coalesce(shortcut,'')) LIKE ?)
         ORDER BY use_count DESC, title ASC LIMIT 200`
      : `SELECT * FROM saved_replies WHERE tenant_id = ? ORDER BY use_count DESC, title ASC LIMIT 200`,
    ...(q ? [tenant.id, `%${q}%`, `%${q}%`, `%${q}%`] : [tenant.id]),
  );

  return c.json({ replies: rows.map(serialize) });
});

savedReplies.post("/", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const body = await c.req.json<{ title?: string; body?: string; shortcut?: string; tags?: string[] }>()
    .catch(() => ({} as any));

  const title = (body.title ?? "").trim().slice(0, 80);
  const text = (body.body ?? "").trim().slice(0, 4000);
  if (!title || !text) {
    return c.json({ error: "invalid_input", message: "Judul dan isi wajib diisi." }, 400);
  }

  const shortcut = cleanShortcut(body.shortcut);
  if (shortcut) {
    const clash = await one<{ id: string }>(
      c.env.DB,
      `SELECT id FROM saved_replies WHERE tenant_id = ? AND lower(shortcut) = ?`,
      tenant.id,
      shortcut,
    );
    if (clash) return c.json({ error: "shortcut_taken", message: `Shortcut /${shortcut} sudah dipakai.` }, 409);
  }

  const id = newId("sr");
  await run(
    c.env.DB,
    `INSERT INTO saved_replies (id, tenant_id, title, body, shortcut, tags, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id,
    tenant.id,
    title,
    text,
    shortcut,
    JSON.stringify(Array.isArray(body.tags) ? body.tags.slice(0, 8).map(String) : []),
    user.id,
  );

  await audit(c.env.DB, { tenantId: tenant.id, userId: user.id, action: "saved_reply.create", target: id, meta: { title } });

  const row = await one<Row>(c.env.DB, `SELECT * FROM saved_replies WHERE id = ? AND tenant_id = ?`, id, tenant.id);
  return c.json({ reply: row ? serialize(row) : null }, 201);
});

savedReplies.patch("/:id", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const id = c.req.param("id");
  const body = await c.req.json<any>().catch(() => ({}));

  const row = await one<Row>(c.env.DB, `SELECT * FROM saved_replies WHERE id = ? AND tenant_id = ?`, id, tenant.id);
  if (!row) return c.json({ error: "not_found" }, 404);

  const sets: string[] = [];
  const params: unknown[] = [];

  if (typeof body.title === "string") {
    const title = body.title.trim().slice(0, 80);
    if (!title) return c.json({ error: "invalid_input" }, 400);
    sets.push("title = ?");
    params.push(title);
  }
  if (typeof body.body === "string") {
    const text = body.body.trim().slice(0, 4000);
    if (!text) return c.json({ error: "invalid_input" }, 400);
    sets.push("body = ?");
    params.push(text);
  }
  if (body.shortcut !== undefined) {
    const shortcut = cleanShortcut(body.shortcut);
    if (shortcut) {
      const clash = await one<{ id: string }>(
        c.env.DB,
        `SELECT id FROM saved_replies WHERE tenant_id = ? AND lower(shortcut) = ? AND id != ?`,
        tenant.id,
        shortcut,
        id,
      );
      if (clash) return c.json({ error: "shortcut_taken" }, 409);
    }
    sets.push("shortcut = ?");
    params.push(shortcut);
  }
  if (Array.isArray(body.tags)) {
    sets.push("tags = ?");
    params.push(JSON.stringify(body.tags.slice(0, 8).map(String)));
  }

  if (!sets.length) return c.json({ reply: serialize(row) });

  sets.push("updated_at = datetime('now')");
  params.push(id, tenant.id);

  await run(c.env.DB, `UPDATE saved_replies SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ?`, ...params);
  await audit(c.env.DB, { tenantId: tenant.id, userId: user.id, action: "saved_reply.update", target: id });

  const updated = await one<Row>(c.env.DB, `SELECT * FROM saved_replies WHERE id = ? AND tenant_id = ?`, id, tenant.id);
  return c.json({ reply: updated ? serialize(updated) : null });
});

/** Bumps the usage counter — called by the composer when a snippet is inserted. */
savedReplies.post("/:id/use", async (c) => {
  const { tenant } = c.get("auth");
  const id = c.req.param("id");
  await run(
    c.env.DB,
    `UPDATE saved_replies SET use_count = use_count + 1 WHERE id = ? AND tenant_id = ?`,
    id,
    tenant.id,
  );
  return c.json({ ok: true });
});

savedReplies.delete("/:id", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const id = c.req.param("id");
  await run(c.env.DB, `DELETE FROM saved_replies WHERE id = ? AND tenant_id = ?`, id, tenant.id);
  await audit(c.env.DB, { tenantId: tenant.id, userId: user.id, action: "saved_reply.delete", target: id });
  return c.json({ ok: true });
});

export default savedReplies;
