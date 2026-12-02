import type { Context, MiddlewareHandler, Next } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { Env, Role, Tenant, AuthUser, Variables } from "../types";
import { ROLE_RANK } from "../types";
import { one, run } from "./db";
import { randomToken, sha256 } from "./crypto";
import { brandingKeys, purgeKeys, workspacesKey } from "./cache";

const SESSION_COOKIE = "sk_session";
const SESSION_DAYS = 14;

export type AppContext = Context<{ Bindings: Env; Variables: Variables }>;
type Ctx = Context<{ Bindings: Env; Variables: Variables }>;

// ─── Sessions ───────────────────────────────────────────────────────────────

export async function createSession(
  c: Ctx,
  userId: string,
  tenantId: string | null,
): Promise<string> {
  const token = randomToken(32);
  const id = await sha256(token);
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();

  await run(
    c.env.DB,
    `INSERT INTO sessions (id, user_id, tenant_id, user_agent, ip, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    id,
    userId,
    tenantId,
    c.req.header("user-agent")?.slice(0, 255) ?? null,
    c.req.header("cf-connecting-ip") ?? null,
    expires,
  );

  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === "https:",
    sameSite: "Lax",
    path: "/",
    maxAge: SESSION_DAYS * 86400,
  });

  return token;
}

export async function destroySession(c: Ctx): Promise<void> {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) {
    await run(c.env.DB, `DELETE FROM sessions WHERE id = ?`, await sha256(token));
  }
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
}

interface SessionRow {
  session_id: string;
  expires_at: string;
  tenant_id: string | null;
  user_id: string;
  email: string;
  name: string;
  avatar_url: string | null;
  is_super_admin: number;
}

export async function loadSession(
  c: Ctx,
): Promise<{ session: SessionRow; user: AuthUser } | null> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;

  const row = await one<SessionRow>(
    c.env.DB,
    `SELECT s.id AS session_id, s.expires_at, s.tenant_id,
            u.id AS user_id, u.email, u.name, u.avatar_url, u.is_super_admin
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.id = ?`,
    await sha256(token),
  );
  if (!row) return null;

  if (new Date(row.expires_at).getTime() < Date.now()) {
    await run(c.env.DB, `DELETE FROM sessions WHERE id = ?`, row.session_id);
    return null;
  }

  return {
    session: row,
    user: {
      id: row.user_id,
      email: row.email,
      name: row.name,
      avatar_url: row.avatar_url,
      is_super_admin: row.is_super_admin,
    },
  };
}

// ─── Tenant resolution ──────────────────────────────────────────────────────

export async function resolveTenant(
  c: Ctx,
  user: AuthUser | null,
): Promise<Tenant | null> {
  const db = c.env.DB;
  const url = new URL(c.req.url);

  // 1. Custom white-label domain
  const host = c.req.header("host")?.split(":")[0] ?? "";
  if (host && !host.endsWith("workers.dev") && !host.startsWith("localhost") && !host.startsWith("127.")) {
    const byDomain = await one<Tenant>(db, `SELECT * FROM tenants WHERE domain = ?`, host);
    if (byDomain) return byDomain;
  }

  // 2. Explicit path prefix /t/:slug
  const pathMatch = url.pathname.match(/^\/t\/([a-z0-9-]+)/i);
  if (pathMatch) {
    const bySlug = await one<Tenant>(db, `SELECT * FROM tenants WHERE slug = ?`, pathMatch[1]);
    if (bySlug) return bySlug;
  }

  // 3. Header (used by the SPA after tenant switch)
  const headerSlug = c.req.header("x-tenant");
  if (headerSlug) {
    const byHeader = await one<Tenant>(db, `SELECT * FROM tenants WHERE slug = ?`, headerSlug);
    if (byHeader) return byHeader;
  }

  // 4. The user's own membership (first active one)
  if (user) {
    const byMembership = await one<Tenant>(
      db,
      `SELECT t.* FROM tenants t
       JOIN memberships m ON m.tenant_id = t.id
       WHERE m.user_id = ? AND m.status = 'active'
       ORDER BY m.created_at ASC LIMIT 1`,
      user.id,
    );
    if (byMembership) return byMembership;
  }

  // 5. Platform default
  return one<Tenant>(db, `SELECT * FROM tenants WHERE slug = ?`, c.env.DEFAULT_TENANT);
}

/**
 * Resolve the request's tenant **and** the caller's role in one query.
 *
 * The previous flow cost up to four sequential D1 round-trips per request
 * (session, custom domain, membership, role). Resolution is a priority list, so
 * it is expressed as a single ORDER BY instead of a chain of awaits:
 *
 *   1. custom white-label domain   (skipped for workers.dev / localhost)
 *   2. /t/:slug path prefix
 *   3. `x-tenant` header
 *   4. the user's own membership (oldest first)
 *   5. the platform default tenant
 *
 * The LEFT JOIN carries `role`, which preserves the 403-vs-404 distinction: a
 * host that maps to a tenant the caller does not belong to still returns that
 * tenant with `role = null` (→ 403 forbidden), rather than falling through to
 * "no tenant" (→ 404).
 */
export async function resolveTenantWithRole(
  c: Ctx,
  user: AuthUser | null,
): Promise<{ tenant: Tenant; role: Role | null } | null> {
  const rawHost = c.req.header("host")?.split(":")[0] ?? "";
  const host =
    rawHost && !rawHost.endsWith("workers.dev") && !rawHost.startsWith("localhost") && !rawHost.startsWith("127.")
      ? rawHost
      : "";
  const pathSlug = new URL(c.req.url).pathname.match(/^\/t\/([a-z0-9-]+)/i)?.[1] ?? null;
  const headerSlug = c.req.header("x-tenant") ?? null;
  const defaultSlug = c.env.DEFAULT_TENANT ?? null;

  const row = await one<Tenant & { role: Role | null }>(
    c.env.DB,
    `SELECT t.*, m.role AS role
     FROM tenants t
     LEFT JOIN memberships m
       ON m.tenant_id = t.id AND m.user_id = ? AND m.status = 'active'
     WHERE (? <> '' AND t.domain = ?)
        OR t.slug = ?
        OR t.slug = ?
        OR t.slug = ?
        OR m.role IS NOT NULL
     ORDER BY
       CASE
         WHEN ? <> '' AND t.domain = ? THEN 0
         WHEN t.slug = ? THEN 1
         WHEN t.slug = ? THEN 2
         WHEN m.role IS NOT NULL THEN 3
         ELSE 4
       END ASC,
       m.created_at ASC
     LIMIT 1`,
    user?.id ?? null,
    host,
    host,
    pathSlug,
    headerSlug,
    defaultSlug,
    host,
    host,
    pathSlug,
    headerSlug,
  );

  if (!row) return null;
  const { role, ...tenant } = row;
  return { tenant: tenant as Tenant, role: role ?? null };
}

/**
 * Invalidate every public edge-cache entry that could be showing this tenant.
 *
 * Called after a tenant write (settings, operator console). Without it the
 * login page keeps serving the old logo/colours for up to the cache TTL, which
 * reads as "the save button did nothing".
 */
export async function purgeTenantPublicCache(
  env: Env,
  tenant: { slug: string; domain: string | null },
  hosts: Array<string | null | undefined> = [],
): Promise<void> {
  const extraHosts = [...hosts];
  try {
    if (env.APP_URL) extraHosts.push(new URL(env.APP_URL).host);
  } catch {
    // APP_URL is a plain var; ignore a malformed value rather than fail a save.
  }
  await purgeKeys([...brandingKeys(tenant, extraHosts), workspacesKey()]);
}

// ─── Middleware ─────────────────────────────────────────────────────────────

/**
 * Spot-check a role for a specific tenant. Not used by the middleware path
 * (which gets the role from `resolveTenantWithRole`), only by `hasRole()` for
 * one-off checks outside the request's resolved tenant.
 */
async function roleFor(db: D1Database, tenantId: string, userId: string): Promise<Role | null> {
  const row = await one<{ role: Role }>(
    db,
    `SELECT role FROM memberships WHERE tenant_id = ? AND user_id = ? AND status = 'active'`,
    tenantId,
    userId,
  );
  return row?.role ?? null;
}

/** Rejects anonymous requests. */
export const requireAuth: MiddlewareHandler<{ Bindings: Env; Variables: Variables }> = async (
  c,
  next,
) => {
  const loaded = await loadSession(c);
  if (!loaded) return c.json({ error: "unauthorized", message: "Sesi tidak valid." }, 401);

  const resolved = await resolveTenantWithRole(c, loaded.user);
  if (!resolved) return c.json({ error: "no_tenant", message: "Workspace tidak ditemukan." }, 404);

  const { tenant, role } = resolved;
  if (!role) {
    return c.json({ error: "forbidden", message: "Anda bukan anggota workspace ini." }, 403);
  }
  if (tenant.status === "suspended") {
    return c.json({ error: "tenant_suspended", message: "Workspace ini sedang ditangguhkan." }, 403);
  }

  c.set("auth", {
    user: loaded.user,
    tenant,
    role,
    sessionId: loaded.session.session_id,
  });
  await next();
};

/** Same as requireAuth but tolerates anonymous visitors (branding, public pages). */
export const optionalAuth: MiddlewareHandler<{ Bindings: Env; Variables: Variables }> = async (
  c,
  next,
) => {
  const loaded = await loadSession(c);
  if (loaded) {
    const resolved = await resolveTenantWithRole(c, loaded.user);
    if (resolved?.role) {
      c.set("auth", {
        user: loaded.user,
        tenant: resolved.tenant,
        role: resolved.role,
        sessionId: loaded.session.session_id,
      });
    }
  }
  await next();
};

/** Guards a route by minimum role. Use after requireAuth. */
export function requireRole(...roles: Role[]): MiddlewareHandler<{ Bindings: Env; Variables: Variables }> {
  return async (c, next) => {
    const auth = c.get("auth");
    if (!auth) return c.json({ error: "unauthorized" }, 401);
    const min = Math.min(...roles.map((r) => ROLE_RANK[r]));
    if (ROLE_RANK[auth.role] < min) {
      return c.json({ error: "forbidden", message: "Peran Anda tidak punya akses ke aksi ini." }, 403);
    }
    await next();
  };
}

/**
 * Guards the platform operator console.
 *
 * Deliberately separate from `requireRole`: roles are scoped to one tenant, so
 * no combination of them grants cross-tenant access. This checks the account
 * flag instead, and does NOT require the operator to belong to any tenant.
 */
export const requireSuperAdmin: MiddlewareHandler<{ Bindings: Env; Variables: Variables }> = async (
  c,
  next,
) => {
  const loaded = await loadSession(c);
  if (!loaded) return c.json({ error: "unauthorized", message: "Sesi tidak valid." }, 401);

  if (!loaded.user.is_super_admin) {
    return c.json(
      { error: "forbidden", message: "Hanya admin platform yang boleh mengakses ini." },
      403,
    );
  }

  c.set("admin", loaded.user);
  await next();
};

export async function hasRole(
  c: Ctx,
  tenantId: string,
  userId: string,
  role: Role,
): Promise<boolean> {
  const actual = await roleFor(c.env.DB, tenantId, userId);
  if (!actual) return false;
  return ROLE_RANK[actual] >= ROLE_RANK[role];
}

export { SESSION_COOKIE };
export type { Next };
