import { Hono } from "hono";
import type { Env, Variables } from "../types";
import { all, one, run, audit } from "../lib/db";
import { requireAuth, requireRole, purgeTenantPublicCache } from "../lib/auth";
import { newId, randomToken, generateApiKey, sha256, verifyPassword, hashPassword } from "../lib/crypto";
import { quotaFor, quotaPayload } from "../lib/limits";

const settings = new Hono<{ Bindings: Env; Variables: Variables }>();
settings.use("*", requireAuth);

settings.get("/", async (c) => {
  const { tenant, role, user } = c.get("auth");

  const members = await all<any>(
    c.env.DB,
    `SELECT m.id, m.role, m.status, m.created_at, u.id AS user_id, u.name, u.email, u.avatar_url, u.last_login_at
     FROM memberships m JOIN users u ON u.id = m.user_id
     WHERE m.tenant_id = ? ORDER BY m.created_at ASC`,
    tenant.id,
  );

  const keys = await all<any>(
    c.env.DB,
    `SELECT id, name, key_prefix, scopes, last_used_at, revoked_at, created_at
     FROM api_keys WHERE tenant_id = ? ORDER BY created_at DESC`,
    tenant.id,
  );

  const usage = await one<any>(
    c.env.DB,
    `SELECT
       (SELECT COUNT(*) FROM contacts WHERE tenant_id = ?) AS contacts,
       (SELECT COUNT(*) FROM conversations WHERE tenant_id = ?) AS conversations,
       (SELECT COUNT(*) FROM posts WHERE tenant_id = ?) AS posts,
       (SELECT COUNT(*) FROM channels WHERE tenant_id = ? AND is_active = 1) AS channels,
       (SELECT COUNT(*) FROM memberships WHERE tenant_id = ? AND status = 'active') AS seats`,
    tenant.id,
    tenant.id,
    tenant.id,
    tenant.id,
    tenant.id,
  );

  // Limits live in the `plans` table so the operator console can change a plan
  // without a deploy. Fall back to the growth row if a tenant sits on an unknown
  // plan code (should not happen, but must not 500 the settings page).
  const plan = await one<{ seats: number; channels: number; contacts: number }>(
    c.env.DB,
    `SELECT seats, channels, contacts FROM plans WHERE code = ?`,
    tenant.plan,
  );
  const limits =
    plan ??
    (await one<{ seats: number; channels: number; contacts: number }>(
      c.env.DB,
      `SELECT seats, channels, contacts FROM plans WHERE code = 'growth'`,
    )) ?? { seats: 10, channels: 10, contacts: 25000 };

  return c.json({
    tenant: {
      id: tenant.id,
      slug: tenant.slug,
      name: tenant.name,
      domain: tenant.domain,
      logoUrl: tenant.logo_url,
      faviconUrl: tenant.favicon_url,
      primaryColor: tenant.primary_color,
      accentColor: tenant.accent_color,
      loginHeadline: tenant.login_headline,
      supportEmail: tenant.support_email,
      emailFromName: tenant.email_from_name,
      emailFromAddress: tenant.email_from_address,
      hideBranding: !!tenant.hide_branding,
      customCss: tenant.custom_css,
      plan: tenant.plan,
      status: tenant.status,
      timezone: tenant.timezone,
      locale: tenant.locale,
      trialEndsAt: tenant.trial_ends_at,
      createdAt: tenant.created_at,
    },
    members: members.map((m) => ({
      id: m.id,
      userId: m.user_id,
      name: m.name,
      email: m.email,
      avatarUrl: m.avatar_url,
      role: m.role,
      status: m.status,
      lastLoginAt: m.last_login_at,
      isMe: m.user_id === user.id,
    })),
    apiKeys: keys,
    usage,
    limits,
    role,
  });
});

settings.patch("/", requireRole("admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const body = await c.req.json<Record<string, any>>().catch(() => ({} as Record<string, any>));

  const map: Record<string, string> = {
    name: "name",
    domain: "domain",
    logoUrl: "logo_url",
    faviconUrl: "favicon_url",
    primaryColor: "primary_color",
    accentColor: "accent_color",
    loginHeadline: "login_headline",
    supportEmail: "support_email",
    emailFromName: "email_from_name",
    emailFromAddress: "email_from_address",
    customCss: "custom_css",
    timezone: "timezone",
    locale: "locale",
  };

  const sets: string[] = [];
  const values: unknown[] = [];
  // Tracked so the old domain's cached branding is purged too when it changes.
  let nextDomain: string | null = tenant.domain;

  for (const [key, column] of Object.entries(map)) {
    if (body[key] !== undefined) {
      if (key === "domain") {
        const domain = String(body[key] ?? "").trim().toLowerCase() || null;
        if (domain && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) {
          return c.json({ error: "invalid_domain", message: "Format domain tidak valid." }, 400);
        }
        sets.push("domain = ?");
        values.push(domain);
        nextDomain = domain;
        continue;
      }
      sets.push(`${column} = ?`);
      values.push(body[key]);
    }
  }
  if (typeof body.hideBranding === "boolean") {
    sets.push("hide_branding = ?");
    values.push(body.hideBranding ? 1 : 0);
  }

  if (!sets.length) return c.json({ error: "nothing_to_update" }, 400);
  sets.push("updated_at = datetime('now')");

  await run(
    c.env.DB,
    `UPDATE tenants SET ${sets.join(", ")} WHERE id = ?`,
    ...values,
    tenant.id,
  );

  await audit(c.env.DB, {
    tenantId: tenant.id,
    userId: user.id,
    action: "settings.updated",
    meta: { fields: Object.keys(body) },
  });

  // Branding is edge-cached for the login page; drop it now so the change is
  // visible on the next load instead of up to a TTL later.
  await purgeTenantPublicCache(
    c.env,
    { slug: tenant.slug, domain: nextDomain },
    [tenant.domain, c.req.header("host")],
  );

  return c.json({ ok: true });
});

// ─── Password ───────────────────────────────────────────────────────────────
//
// Self-service password change. Deliberately available to every role — a viewer
// still owns their own credential — and deliberately separate from the tenant
// settings above, which are admin-only.

const PASSWORD_MIN = 8;

settings.post("/password", async (c) => {
  const { user, sessionId } = c.get("auth");
  const body = await c.req
    .json<{ currentPassword?: string; newPassword?: string }>()
    .catch(() => ({}) as { currentPassword?: string; newPassword?: string });

  const current = body.currentPassword ?? "";
  const next = body.newPassword ?? "";

  if (!current || !next) {
    return c.json({ error: "invalid_input", message: "Password lama dan baru wajib diisi." }, 400);
  }
  if (next.length < PASSWORD_MIN) {
    return c.json(
      { error: "weak_password", message: `Password baru minimal ${PASSWORD_MIN} karakter.` },
      400,
    );
  }
  if (next === current) {
    return c.json(
      { error: "same_password", message: "Password baru tidak boleh sama dengan yang lama." },
      400,
    );
  }

  const row = await one<{ password_hash: string }>(
    c.env.DB,
    `SELECT password_hash FROM users WHERE id = ?`,
    user.id,
  );
  if (!row) return c.json({ error: "not_found" }, 404);

  if (!(await verifyPassword(current, row.password_hash))) {
    await audit(c.env.DB, {
      tenantId: c.get("auth").tenant.id,
      userId: user.id,
      action: "password.change_failed",
      ip: c.req.header("cf-connecting-ip"),
    });
    return c.json({ error: "invalid_current_password", message: "Password lama tidak sesuai." }, 400);
  }

  await run(c.env.DB, `UPDATE users SET password_hash = ? WHERE id = ?`, await hashPassword(next), user.id);

  // A password change means "assume the old credential leaked": drop every other
  // session but keep the one that performed the change, so the user is not
  // logged out of the tab they are standing in.
  await run(c.env.DB, `DELETE FROM sessions WHERE user_id = ? AND id <> ?`, user.id, sessionId);

  await audit(c.env.DB, {
    tenantId: c.get("auth").tenant.id,
    userId: user.id,
    action: "password.changed",
    ip: c.req.header("cf-connecting-ip"),
  });

  return c.json({ ok: true });
});

// ─── Team ───────────────────────────────────────────────────────────────────

settings.post("/invites", requireRole("admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const body = await c.req.json<{ email?: string; role?: string }>().catch(() => ({} as Record<string, any>));

  const email = (body.email ?? "").trim().toLowerCase();
  const role = ["admin", "agent", "viewer"].includes(body.role ?? "") ? body.role! : "agent";

  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return c.json({ error: "invalid_email", message: "Format email tidak valid." }, 400);
  }

  const existingUser = await one<any>(c.env.DB, `SELECT id FROM users WHERE email = ?`, email);
  if (existingUser) {
    const member = await one(
      c.env.DB,
      `SELECT id FROM memberships WHERE tenant_id = ? AND user_id = ?`,
      tenant.id,
      existingUser.id,
    );
    if (member) return c.json({ error: "already_member", message: "Pengguna sudah jadi anggota." }, 409);
  }

  // Seats are consumed by active members *and* by invites already outstanding,
  // otherwise an owner could queue ten invites against a three-seat plan.
  const seats = await quotaFor(c.env, tenant.id, "seats", 1);
  const pending = await one<{ c: number }>(
    c.env.DB,
    `SELECT COUNT(*) AS c FROM invites
     WHERE tenant_id = ? AND accepted_at IS NULL AND expires_at > datetime('now')`,
    tenant.id,
  );
  const projected = seats.used + (pending?.c ?? 0) + 1;
  if (projected > seats.limit) {
    return c.json(
      {
        ...quotaPayload({
          ...seats,
          used: seats.used + (pending?.c ?? 0),
          projected,
          remaining: Math.max(seats.limit - seats.used - (pending?.c ?? 0), 0),
          ok: false,
        }),
        // `used` here counts seats already spoken for; say so explicitly.
        activeMembers: seats.used,
        pendingInvites: pending?.c ?? 0,
      },
      402,
    );
  }

  const token = randomToken(24);
  const id = newId("inv");
  await run(
    c.env.DB,
    `INSERT INTO invites (id, tenant_id, email, role, token, invited_by, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now','+7 days'))`,
    id,
    tenant.id,
    email,
    role,
    token,
    user.id,
  );

  await audit(c.env.DB, {
    tenantId: tenant.id,
    userId: user.id,
    action: "member.invited",
    meta: { email, role },
  });

  const base = (c.env.APP_URL || new URL(c.req.url).origin).replace(/\/$/, "");
  return c.json({
    ok: true,
    id,
    inviteUrl: `${base}/invite/${token}`,
    expiresIn: "7 hari",
  }, 201);
});

settings.patch("/members/:id", requireRole("admin", "owner"), async (c) => {
  const { tenant, role, user } = c.get("auth");
  const memberId = c.req.param("id");
  const body = await c.req.json<{ role?: string; status?: string }>().catch(() => ({} as Record<string, any>));

  const member = await one<any>(
    c.env.DB,
    `SELECT * FROM memberships WHERE id = ? AND tenant_id = ?`,
    memberId,
    tenant.id,
  );
  if (!member) return c.json({ error: "not_found" }, 404);
  if (member.user_id === user.id) {
    return c.json({ error: "invalid_target", message: "Tidak bisa mengubah peran sendiri." }, 400);
  }
  if (member.role === "owner" && role !== "owner") {
    return c.json({ error: "forbidden", message: "Hanya owner yang bisa mengubah owner." }, 403);
  }

  const sets: string[] = [];
  const values: unknown[] = [];
  if (body.role && ["admin", "agent", "viewer"].includes(body.role)) {
    sets.push("role = ?");
    values.push(body.role);
  }
  if (body.status && ["active", "disabled"].includes(body.status)) {
    sets.push("status = ?");
    values.push(body.status);
  }
  if (!sets.length) return c.json({ error: "nothing_to_update" }, 400);

  await run(
    c.env.DB,
    `UPDATE memberships SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ?`,
    ...values,
    memberId,
    tenant.id,
  );
  return c.json({ ok: true });
});

settings.delete("/members/:id", requireRole("admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const memberId = c.req.param("id");

  const member = await one<any>(
    c.env.DB,
    `SELECT * FROM memberships WHERE id = ? AND tenant_id = ?`,
    memberId,
    tenant.id,
  );
  if (!member) return c.json({ error: "not_found" }, 404);
  if (member.role === "owner") {
    return c.json({ error: "forbidden", message: "Owner tidak bisa dihapus." }, 403);
  }

  await run(c.env.DB, `DELETE FROM memberships WHERE id = ? AND tenant_id = ?`, memberId, tenant.id);
  await audit(c.env.DB, {
    tenantId: tenant.id,
    userId: user.id,
    action: "member.removed",
    target: member.user_id,
  });
  return c.json({ ok: true });
});

// ─── API keys (the public SahabatKreator API) ───────────────────────────────

settings.get("/api-keys", async (c) => {
  const { tenant } = c.get("auth");
  const rows = await all<any>(
    c.env.DB,
    `SELECT id, name, key_prefix, scopes, last_used_at, revoked_at, created_at
     FROM api_keys WHERE tenant_id = ? ORDER BY created_at DESC`,
    tenant.id,
  );
  return c.json({ keys: rows });
});

settings.post("/api-keys", requireRole("owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const body = await c.req.json<{ name?: string; scopes?: string[] }>().catch(() => ({} as Record<string, any>));

  const name = (body.name ?? "API Key").trim().slice(0, 60);
  const scopes = Array.isArray(body.scopes) && body.scopes.length ? body.scopes : ["read"];

  const { raw, prefix, hash } = generateApiKey();
  const id = newId("key");
  await run(
    c.env.DB,
    `INSERT INTO api_keys (id, tenant_id, name, key_prefix, key_hash, scopes, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id,
    tenant.id,
    name,
    prefix,
    await hash,
    JSON.stringify(scopes),
    user.id,
  );

  // The raw key is shown exactly once.
  return c.json({ ok: true, id, key: raw, prefix, scopes }, 201);
});

settings.delete("/api-keys/:id", requireRole("owner"), async (c) => {
  const { tenant } = c.get("auth");
  await run(
    c.env.DB,
    `UPDATE api_keys SET revoked_at = datetime('now') WHERE id = ? AND tenant_id = ?`,
    c.req.param("id"),
    tenant.id,
  );
  return c.json({ ok: true });
});

/** Validates an API key and returns its tenant — used by /api/v1. */
export async function authenticateApiKey(
  db: D1Database,
  raw: string,
): Promise<{ tenantId: string; scopes: string[]; keyId: string } | null> {
  const hash = await sha256(raw);
  const row = await one<any>(
    db,
    `SELECT id, tenant_id, scopes FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL`,
    hash,
  );
  if (!row) return null;
  await run(db, `UPDATE api_keys SET last_used_at = datetime('now') WHERE id = ?`, row.id);
  let scopes: string[] = ["read"];
  try {
    scopes = JSON.parse(row.scopes);
  } catch {
    /* keep default */
  }
  return { tenantId: row.tenant_id, scopes, keyId: row.id };
}

export default settings;
