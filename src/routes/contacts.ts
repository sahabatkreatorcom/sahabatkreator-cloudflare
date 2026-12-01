import { Hono } from "hono";
import type { Env, Variables } from "../types";
import { all, one, run, parseJson, clampLimit, audit, toIso } from "../lib/db";
import { requireAuth, requireRole } from "../lib/auth";
import { newId } from "../lib/crypto";
import { runFlowsForEvent, type FlowEvent } from "../lib/flows";
import { enforceQuota } from "../lib/limits";

const contacts = new Hono<{ Bindings: Env; Variables: Variables }>();
contacts.use("*", requireAuth);

const STAGES = ["lead", "qualified", "customer", "churned"];

/**
 * Fires CRM-event flows without making the caller wait. `waitUntil` keeps the
 * isolate alive after the response is sent; if there is no execution context
 * (tests, direct handler calls) we still run it, just not in the background.
 */
function fireFlows(c: any, event: FlowEvent): void {
  const promise = runFlowsForEvent(c.env, event).catch((err: Error) => {
    console.error("flow_event_failed", event.type, err.message);
  });
  try {
    c.executionCtx.waitUntil(promise);
  } catch {
    void promise;
  }
}

contacts.get("/", async (c) => {
  const { tenant } = c.get("auth");
  const q = (c.req.query("q") ?? "").trim();
  const stage = c.req.query("stage");
  const tag = c.req.query("tag");
  const limit = clampLimit(c.req.query("limit"), 50, 200);
  const offset = Math.max(0, Number(c.req.query("offset") ?? 0));

  const where = ["tenant_id = ?"];
  const params: unknown[] = [tenant.id];

  if (q) {
    where.push("(name LIKE ? OR email LIKE ? OR phone LIKE ? OR company LIKE ?)");
    params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (stage && STAGES.includes(stage)) {
    where.push("stage = ?");
    params.push(stage);
  }
  if (tag) {
    where.push("tags LIKE ?");
    params.push(`%"${tag}"%`);
  }

  const rows = await all<any>(
    c.env.DB,
    `SELECT id, name, email, phone, avatar_url, company, stage, score, sentiment, source,
            tags, last_seen_at, created_at
     FROM contacts WHERE ${where.join(" AND ")}
     ORDER BY COALESCE(last_seen_at, created_at) DESC
     LIMIT ? OFFSET ?`,
    ...params,
    limit,
    offset,
  );

  const total = await one<{ n: number }>(
    c.env.DB,
    `SELECT COUNT(*) AS n FROM contacts WHERE ${where.join(" AND ")}`,
    ...params,
  );

  const counts = await all<{ stage: string; n: number }>(
    c.env.DB,
    `SELECT stage, COUNT(*) AS n FROM contacts WHERE tenant_id = ? GROUP BY stage`,
    tenant.id,
  );

  return c.json({
    contacts: rows.map((r) => ({ ...r, tags: parseJson(r.tags, []), last_seen_at: toIso(r.last_seen_at), created_at: toIso(r.created_at) })),
    total: total?.n ?? 0,
    counts: Object.fromEntries(counts.map((c2) => [c2.stage, c2.n])),
  });
});

/** Kanban pipeline grouped by stage. */
contacts.get("/pipeline", async (c) => {
  const { tenant } = c.get("auth");
  const rows = await all<any>(
    c.env.DB,
    `SELECT ct.id, ct.name, ct.company, ct.stage, ct.score, ct.tags, ct.avatar_url,
            (SELECT COUNT(*) FROM deals d WHERE d.contact_id = ct.id AND d.stage NOT IN ('won','lost')) AS open_deals,
            (SELECT COALESCE(SUM(value),0) FROM deals d WHERE d.contact_id = ct.id AND d.stage NOT IN ('won','lost')) AS open_value
     FROM contacts ct WHERE ct.tenant_id = ?
     ORDER BY ct.score DESC LIMIT 400`,
    tenant.id,
  );

  const stages = STAGES.map((stage) => ({
    stage,
    contacts: rows
      .filter((r) => r.stage === stage)
      .map((r) => ({ ...r, tags: parseJson(r.tags, []) })),
  }));

  return c.json({ stages });
});

contacts.get("/:id", async (c) => {
  const { tenant } = c.get("auth");
  const id = c.req.param("id");

  const contact = await one<any>(
    c.env.DB,
    `SELECT * FROM contacts WHERE id = ? AND tenant_id = ?`,
    id,
    tenant.id,
  );
  if (!contact) return c.json({ error: "not_found" }, 404);

  const [identities, deals, conversations, messages] = await Promise.all([
    all(c.env.DB, `SELECT platform, username, external_id FROM contact_identities WHERE contact_id = ?`, id),
    all(
      c.env.DB,
      `SELECT id, title, value, currency, stage, expected_at, created_at FROM deals
       WHERE contact_id = ? AND tenant_id = ? ORDER BY created_at DESC`,
      id,
      tenant.id,
    ),
    all(
      c.env.DB,
      `SELECT id, platform, status, last_message_preview, last_message_at, unread_count
       FROM conversations WHERE contact_id = ? AND tenant_id = ?
       ORDER BY last_message_at DESC LIMIT 20`,
      id,
      tenant.id,
    ),
    all(
      c.env.DB,
      `SELECT m.id, m.text, m.direction, m.author_type, m.created_at, m.conversation_id
       FROM messages m
       JOIN conversations cv ON cv.id = m.conversation_id
       WHERE cv.contact_id = ? AND m.tenant_id = ?
       ORDER BY m.created_at DESC LIMIT 20`,
      id,
      tenant.id,
    ),
  ]);

  return c.json({
    contact: {
      ...contact,
      tags: parseJson(contact.tags, []),
      custom_fields: parseJson(contact.custom_fields, {}),
    },
    identities,
    deals,
    conversations,
    messages: messages.reverse(),
  });
});

contacts.post("/", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const body = await c.req
    .json<{
      name?: string;
      email?: string;
      phone?: string;
      company?: string;
      stage?: string;
      tags?: string[];
      notes?: string;
      source?: string;
    }>()
    .catch(() => ({} as Record<string, any>));

  if (!body.name && !body.email && !body.phone) {
    return c.json({ error: "invalid_input", message: "Nama, email, atau telepon wajib diisi." }, 400);
  }

  const blocked = await enforceQuota(c, "contacts");
  if (blocked) return blocked;

  const id = newId("ct");
  const stage = body.stage && STAGES.includes(body.stage) ? body.stage : "lead";

  await run(
    c.env.DB,
    `INSERT INTO contacts (id, tenant_id, name, email, phone, company, stage, tags, notes, source, owner_id, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
    id,
    tenant.id,
    body.name ?? null,
    body.email?.toLowerCase() ?? null,
    body.phone ?? null,
    body.company ?? null,
    stage,
    JSON.stringify(body.tags ?? []),
    body.notes ?? null,
    body.source ?? "manual",
    user.id,
  );

  await audit(c.env.DB, {
    tenantId: tenant.id,
    userId: user.id,
    action: "contact.created",
    target: id,
  });

  fireFlows(c, {
    tenantId: tenant.id,
    type: "contact_created",
    contactId: id,
    vars: { source: body.source ?? "manual", stage },
  });

  return c.json({ ok: true, id }, 201);
});

contacts.patch("/:id", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const id = c.req.param("id");
  const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, any>));

  const allowed = ["name", "email", "phone", "company", "stage", "score", "sentiment", "notes", "owner_id"];
  const sets: string[] = [];
  const values: unknown[] = [];

  for (const key of allowed) {
    if (body[key] !== undefined) {
      if (key === "stage" && !STAGES.includes(String(body[key]))) continue;
      sets.push(`${key} = ?`);
      values.push(body[key]);
    }
  }
  if (Array.isArray(body.tags)) {
    sets.push("tags = ?");
    values.push(JSON.stringify(body.tags.map(String).slice(0, 20)));
  }
  if (body.custom_fields && typeof body.custom_fields === "object") {
    sets.push("custom_fields = ?");
    values.push(JSON.stringify(body.custom_fields));
  }

  if (!sets.length) return c.json({ error: "nothing_to_update" }, 400);
  sets.push("updated_at = datetime('now')");

  const res = await run(
    c.env.DB,
    `UPDATE contacts SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ?`,
    ...values,
    id,
    tenant.id,
  );
  if (!res.meta.changes) return c.json({ error: "not_found" }, 404);

  await audit(c.env.DB, {
    tenantId: tenant.id,
    userId: user.id,
    action: "contact.updated",
    target: id,
    meta: { fields: Object.keys(body) },
  });
  return c.json({ ok: true });
});

contacts.delete("/:id", requireRole("admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const id = c.req.param("id");
  await run(c.env.DB, `DELETE FROM contacts WHERE id = ? AND tenant_id = ?`, id, tenant.id);
  await audit(c.env.DB, { tenantId: tenant.id, userId: user.id, action: "contact.deleted", target: id });
  return c.json({ ok: true });
});

/** Bulk tag add/remove — used by the table's multi-select. */
contacts.post("/bulk/tag", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant } = c.get("auth");
  const body = await c.req
    .json<{ ids?: string[]; tag?: string; action?: "add" | "remove" }>()
    .catch(() => ({} as Record<string, any>));

  const ids = (body.ids ?? []).slice(0, 200);
  const tag = (body.tag ?? "").trim().toLowerCase();
  if (!ids.length || !tag) return c.json({ error: "invalid_input" }, 400);

  const rows = await all<{ id: string; tags: string }>(
    c.env.DB,
    `SELECT id, tags FROM contacts WHERE tenant_id = ? AND id IN (${ids.map(() => "?").join(",")})`,
    tenant.id,
    ...ids,
  );

  for (const row of rows) {
    const tags = new Set(parseJson<string[]>(row.tags, []));
    if (body.action === "remove") tags.delete(tag);
    else tags.add(tag);
    await run(
      c.env.DB,
      `UPDATE contacts SET tags = ?, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`,
      JSON.stringify([...tags]),
      row.id,
      tenant.id,
    );
  }

  return c.json({ ok: true, updated: rows.length });
});

// ─── Deals ──────────────────────────────────────────────────────────────────

contacts.get("/deals/list", async (c) => {
  const { tenant } = c.get("auth");
  const rows = await all<any>(
    c.env.DB,
    `SELECT d.*, ct.name AS contact_name FROM deals d
     LEFT JOIN contacts ct ON ct.id = d.contact_id
     WHERE d.tenant_id = ? ORDER BY d.created_at DESC LIMIT 200`,
    tenant.id,
  );
  return c.json({ deals: rows });
});

contacts.post("/deals", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant } = c.get("auth");
  const body = await c.req
    .json<{ contactId?: string; title?: string; value?: number; stage?: string; expectedAt?: string }>()
    .catch(() => ({} as Record<string, any>));

  if (!body.title) return c.json({ error: "invalid_input", message: "Judul deal wajib." }, 400);

  const id = newId("dl");
  await run(
    c.env.DB,
    `INSERT INTO deals (id, tenant_id, contact_id, title, value, stage, expected_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id,
    tenant.id,
    body.contactId ?? null,
    body.title,
    Number(body.value) || 0,
    ["new", "contacted", "proposal", "won", "lost"].includes(body.stage ?? "")
      ? body.stage
      : "new",
    body.expectedAt ?? null,
  );
  return c.json({ ok: true, id }, 201);
});

contacts.patch("/deals/:id", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant } = c.get("auth");
  const id = c.req.param("id");
  const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, any>));

  const before = await one<{ stage: string; contact_id: string | null }>(
    c.env.DB,
    `SELECT stage, contact_id FROM deals WHERE id = ? AND tenant_id = ?`,
    id,
    tenant.id,
  );
  if (!before) return c.json({ error: "not_found" }, 404);

  const sets: string[] = [];
  const values: unknown[] = [];
  for (const key of ["title", "value", "stage", "expected_at"]) {
    if (body[key] !== undefined) {
      sets.push(`${key} = ?`);
      values.push(body[key]);
    }
  }
  if (!sets.length) return c.json({ error: "nothing_to_update" }, 400);
  sets.push("updated_at = datetime('now')");

  await run(
    c.env.DB,
    `UPDATE deals SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ?`,
    ...values,
    id,
    tenant.id,
  );

  const nextStage = body.stage === undefined ? before.stage : String(body.stage);
  if (nextStage !== before.stage) {
    fireFlows(c, {
      tenantId: tenant.id,
      type: "deal_stage_changed",
      contactId: before.contact_id,
      vars: { stage: nextStage, previousStage: before.stage, dealId: id },
    });
  }

  return c.json({ ok: true });
});

export default contacts;
