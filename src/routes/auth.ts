import { Hono } from "hono";
import type { Env, Variables } from "../types";
import { one, run, audit } from "../lib/db";
import { hashPassword, verifyPassword, newId, randomToken, sha256 } from "../lib/crypto";
import { quotaFor, quotaPayload } from "../lib/limits";
import { loginThrottle } from "../lib/throttle";
import { passwordResetEmail, sendEmail } from "../lib/email";
import { loadIntegration } from "../lib/integrations";
import { CACHE_TTL, cachedJson, ctxOf, edgeKey, workspacesKey } from "../lib/cache";
import {
  createSession,
  destroySession,
  loadSession,
  resolveTenant,
  requireAuth,
  type AppContext,
} from "../lib/auth";

const auth = new Hono<{ Bindings: Env; Variables: Variables }>();

/**
 * Public: branding for the login page (white-label).
 *
 * Cached at the edge because every anonymous page load hits it, and it is the
 * same answer for everyone in the workspace. The cache key follows the way the
 * caller addressed the workspace, so a custom domain and a `?tenant=` link
 * never share an entry. Saving settings purges these keys (see settings.ts).
 */
auth.get("/branding", async (c) => {
  const slugParam = (c.req.query("tenant") ?? "").trim().toLowerCase();
  const headerSlug = (c.req.header("x-tenant") ?? "").trim().toLowerCase();
  const host = (c.req.header("host") ?? "").split(":")[0].toLowerCase();

  // Key on the identifier that actually drives resolution, mirroring
  // `resolveTenant`: an explicit slug (`?tenant=` or `x-tenant`, both resolve by
  // slug) beats Host. Without the header in the key, a client sending
  // `x-tenant` would receive another workspace's cached branding.
  const slugKey = slugParam || headerSlug;
  const cacheKey = slugKey
    ? edgeKey("branding", "slug", slugKey)
    : edgeKey("branding", "host", host);

  const payload = await cachedJson(cacheKey, CACHE_TTL.branding, ctxOf(c), async () => {
    const tenant = await resolveTenant(c, null);
    const target = slugParam
      ? await one<any>(c.env.DB, `SELECT * FROM tenants WHERE slug = ?`, slugParam)
      : tenant;

    if (!target) {
      return { appName: c.env.APP_NAME, primaryColor: "#6D5EF8", accentColor: "#22D3EE" };
    }

    return {
      slug: target.slug,
      name: target.name,
      logoUrl: target.logo_url,
      faviconUrl: target.favicon_url,
      primaryColor: target.primary_color,
      accentColor: target.accent_color,
      loginHeadline: target.login_headline,
      supportEmail: target.support_email,
      hideBranding: !!target.hide_branding,
      appName: target.hide_branding ? target.name : c.env.APP_NAME,
      customCss: target.custom_css,
    };
  });

  // The browser must revalidate so a branding change shows up on the next load;
  // the edge copy above is what actually saves the round trip.
  return c.json(payload, 200, { "cache-control": "no-cache" });
});

/** Public: list tenants for the workspace picker (slug + name only). */
auth.get("/workspaces", async (c) => {
  const list = await cachedJson(workspacesKey(), CACHE_TTL.workspaces, ctxOf(c), async () => {
    const rows = await c.env.DB.prepare(
      `SELECT slug, name, logo_url FROM tenants WHERE status != 'suspended' ORDER BY name LIMIT 50`,
    ).all();
    return rows.results ?? [];
  });
  return c.json({ workspaces: list }, 200, { "cache-control": "no-cache" });
});

auth.post("/login", async (c) => {
  const body = await c.req.json<{ email?: string; password?: string; tenant?: string }>().catch(() => ({} as Record<string, any>));
  const email = (body.email ?? "").trim().toLowerCase();
  const password = body.password ?? "";

  if (!email || !password) {
    return c.json({ error: "invalid_input", message: "Email dan password wajib diisi." }, 400);
  }

  // Checked before any password work: PBKDF2 is the expensive part, and an
  // attacker should not get to spend our CPU budget after the fifth failure.
  const throttle = await loginThrottle(c.env, email, c.req.header("cf-connecting-ip") ?? null);
  if (throttle.blocked) {
    return c.json(
      {
        error: "too_many_attempts",
        message: `Terlalu banyak percobaan masuk. Coba lagi dalam ${Math.ceil(
          throttle.retryAfterSeconds / 60,
        )} menit.`,
      },
      429,
      { "retry-after": String(throttle.retryAfterSeconds) },
    );
  }

  const user = await one<any>(
    c.env.DB,
    `SELECT id, email, name, avatar_url, is_super_admin, password_hash FROM users WHERE email = ?`,
    email,
  );

  // Constant-ish time: always run a hash comparison.
  const ok = user
    ? await verifyPassword(password, user.password_hash)
    : await verifyPassword(password, "pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=");

  if (!user || !ok) {
    await audit(c.env.DB, { action: "login.failed", target: email, ip: c.req.header("cf-connecting-ip") });
    return c.json({ error: "invalid_credentials", message: "Email atau password salah." }, 401);
  }

  const membership = await one<{ tenant_id: string }>(
    c.env.DB,
    `SELECT m.tenant_id FROM memberships m
     JOIN tenants t ON t.id = m.tenant_id
     WHERE m.user_id = ? AND m.status = 'active' AND t.status != 'suspended'
     ORDER BY m.created_at ASC LIMIT 1`,
    user.id,
  );

  // The membership query skips suspended tenants, so a blocked user would
  // otherwise get a session with no workspace and bounce straight back to the
  // login form with no explanation.
  if (!membership && !user.is_super_admin) {
    const blocked = await one<{ name: string }>(
      c.env.DB,
      `SELECT t.name FROM memberships m
       JOIN tenants t ON t.id = m.tenant_id
       WHERE m.user_id = ? AND m.status = 'active' AND t.status = 'suspended'
       LIMIT 1`,
      user.id,
    );
    if (blocked) {
      await audit(c.env.DB, {
        userId: user.id,
        action: "login.blocked_suspended",
        target: email,
        ip: c.req.header("cf-connecting-ip"),
      });
      return c.json(
        {
          error: "tenant_suspended",
          message: `Workspace "${blocked.name}" sedang ditangguhkan. Hubungi admin platform.`,
        },
        403,
      );
    }
  }

  await createSession(c, user.id, membership?.tenant_id ?? null);
  await run(c.env.DB, `UPDATE users SET last_login_at = datetime('now') WHERE id = ?`, user.id);
  await audit(c.env.DB, {
    tenantId: membership?.tenant_id,
    userId: user.id,
    action: "login.success",
    ip: c.req.header("cf-connecting-ip"),
  });

  return c.json({
    user: { id: user.id, email: user.email, name: user.name, avatarUrl: user.avatar_url },
  });
});

// ─── Password reset ─────────────────────────────────────────────────────────
//
// Two rules shape this flow:
//   1. `POST /forgot` answers identically whether or not the account exists, so
//      it cannot be used to enumerate registered emails.
//   2. The token is stored as a SHA-256 hash, is single-use, and expires. A dump
//      of `password_resets` is therefore not enough to take over an account.

const RESET_TTL_MINUTES = 60;
const RESET_WINDOW_MINUTES = 15;
const MAX_RESET_REQUESTS_PER_IP = 5;

function requestIp(c: { req: { header: (k: string) => string | undefined } }): string | null {
  return c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for") ?? null;
}

auth.post("/forgot", async (c) => {
  const body = await c.req
    .json<{ email?: string }>()
    .catch(() => ({} as { email?: string }));
  const email = (body.email ?? "").trim().toLowerCase();
  const ip = requestIp(c);

  if (!email || !email.includes("@")) {
    return c.json({ error: "invalid_email", message: "Format email tidak valid." }, 400);
  }

  // Checked before any work, and before the account lookup, so the limit itself
  // reveals nothing about which addresses are registered.
  const recent = await one<{ c: number }>(
    c.env.DB,
    `SELECT COUNT(*) AS c FROM audit_log
     WHERE action = 'password.forgot' AND ip = ? AND created_at >= datetime('now', ?)`,
    ip,
    `-${RESET_WINDOW_MINUTES} minutes`,
  );
  if ((recent?.c ?? 0) >= MAX_RESET_REQUESTS_PER_IP) {
    return c.json(
      {
        error: "too_many_attempts",
        message: `Terlalu banyak permintaan. Coba lagi dalam ${RESET_WINDOW_MINUTES} menit.`,
      },
      429,
      { "retry-after": String(RESET_WINDOW_MINUTES * 60) },
    );
  }

  await audit(c.env.DB, { action: "password.forgot", target: email, ip });

  // System-level, not account-level: it is safe (and much more useful) to say
  // that delivery is off, because that answer is the same for every address.
  const emailIntegration = await loadIntegration(c.env, "email");
  if (!emailIntegration.enabled || !emailIntegration.secret.apiKey || !emailIntegration.config.fromAddress) {
    return c.json(
      {
        error: "email_not_configured",
        message: "Pengiriman email belum aktif di server ini. Hubungi admin platform untuk mengatur ulang password.",
      },
      503,
    );
  }

  const ok = {
    ok: true,
    message: "Kalau email itu terdaftar, tautan atur ulang password sudah dikirim.",
  };

  const user = await one<{ id: string; email: string; name: string }>(
    c.env.DB,
    `SELECT id, email, name FROM users WHERE email = ?`,
    email,
  );
  if (!user) return c.json(ok);

  // One live token per account: requesting again invalidates the previous link,
  // so an old email left in an inbox cannot be used later.
  await run(c.env.DB, `DELETE FROM password_resets WHERE user_id = ? AND used_at IS NULL`, user.id);

  const token = randomToken(32);
  await run(
    c.env.DB,
    `INSERT INTO password_resets (id, user_id, token_hash, expires_at, ip)
     VALUES (?, ?, ?, datetime('now', ?), ?)`,
    newId("pr"),
    user.id,
    await sha256(token),
    `+${RESET_TTL_MINUTES} minutes`,
    ip,
  );

  const base = (c.env.APP_URL || "https://sahabatkreator.my.id").replace(/\/$/, "");
  const tenant = await one<{ primary_color: string }>(
    c.env.DB,
    `SELECT t.primary_color FROM tenants t
     JOIN memberships m ON m.tenant_id = t.id
     WHERE m.user_id = ? AND m.status = 'active'
     ORDER BY m.created_at ASC LIMIT 1`,
    user.id,
  );

  const template = passwordResetEmail({
    appName: c.env.APP_NAME ?? "SahabatKreator",
    primaryColor: tenant?.primary_color ?? "#6D5EF8",
    name: user.name || user.email.split("@")[0],
    resetUrl: `${base}/reset?token=${encodeURIComponent(token)}`,
    expiresMinutes: RESET_TTL_MINUTES,
  });

  const sent = await sendEmail(c.env, { to: user.email, ...template });
  if (!sent.ok) {
    // The visitor still gets the neutral answer; the operator gets the detail.
    console.error("password_reset_email_failed", sent.error, sent.message);
    await audit(c.env.DB, {
      userId: user.id,
      action: "password.reset_email_failed",
      target: user.email,
      meta: { error: sent.error },
      ip,
    });
  }

  return c.json(ok);
});

auth.post("/reset", async (c) => {
  const body = await c.req
    .json<{ token?: string; password?: string }>()
    .catch(() => ({} as { token?: string; password?: string }));
  const token = (body.token ?? "").trim();
  const password = body.password ?? "";

  if (!token) {
    return c.json({ error: "invalid_token", message: "Tautan tidak valid." }, 400);
  }
  if (password.length < 8) {
    return c.json({ error: "weak_password", message: "Password minimal 8 karakter." }, 400);
  }

  const row = await one<{ id: string; user_id: string }>(
    c.env.DB,
    `SELECT id, user_id FROM password_resets
     WHERE token_hash = ? AND used_at IS NULL AND expires_at > datetime('now')`,
    await sha256(token),
  );

  if (!row) {
    return c.json(
      { error: "invalid_token", message: "Tautan sudah kedaluwarsa atau pernah dipakai. Minta tautan baru." },
      400,
    );
  }

  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).bind(
      await hashPassword(password),
      row.user_id,
    ),
    c.env.DB.prepare(`UPDATE password_resets SET used_at = datetime('now') WHERE id = ?`).bind(row.id),
    // A reset means "the old credential may be compromised": every existing
    // session dies, and so does every other outstanding link.
    c.env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(row.user_id),
    c.env.DB.prepare(`DELETE FROM password_resets WHERE user_id = ? AND used_at IS NULL`).bind(row.user_id),
  ]);

  await audit(c.env.DB, {
    userId: row.user_id,
    action: "password.reset",
    target: row.user_id,
    ip: requestIp(c),
  });

  return c.json({ ok: true });
});

auth.post("/signup", async (c) => {
  const body = await c.req
    .json<{ email?: string; password?: string; name?: string; workspaceName?: string }>()
    .catch(() => ({} as Record<string, any>));

  const email = (body.email ?? "").trim().toLowerCase();
  const password = body.password ?? "";
  const name = (body.name ?? "").trim();
  const workspaceName = (body.workspaceName ?? "").trim() || `${name.split(" ")[0]}'s Workspace`;

  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return c.json({ error: "invalid_email", message: "Format email tidak valid." }, 400);
  }
  if (password.length < 8) {
    return c.json({ error: "weak_password", message: "Password minimal 8 karakter." }, 400);
  }
  if (!name) return c.json({ error: "invalid_name", message: "Nama wajib diisi." }, 400);

  const existing = await one(c.env.DB, `SELECT id FROM users WHERE email = ?`, email);
  if (existing) {
    return c.json({ error: "email_taken", message: "Email sudah terdaftar." }, 409);
  }

  // Slug: derived from workspace name, collision-safe.
  let base = workspaceName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 32) || "workspace";
  let slug = base;
  for (let i = 1; i < 50; i++) {
    const clash = await one(c.env.DB, `SELECT id FROM tenants WHERE slug = ?`, slug);
    if (!clash) break;
    slug = `${base}-${i}`;
  }

  const userId = newId("usr");
  const tenantId = newId("tnt");
  const passwordHash = await hashPassword(password);

  await c.env.DB.batch([
    c.env.DB.prepare(`INSERT INTO users (id, email, password_hash, name) VALUES (?, ?, ?, ?)`)
      .bind(userId, email, passwordHash, name),
    c.env.DB.prepare(
      `INSERT INTO tenants (id, slug, name, plan, status, trial_ends_at)
       VALUES (?, ?, ?, 'trial', 'trial', datetime('now','+14 days'))`,
    ).bind(tenantId, slug, workspaceName),
    c.env.DB.prepare(
      `INSERT INTO memberships (id, tenant_id, user_id, role, status) VALUES (?, ?, ?, 'owner', 'active')`,
    ).bind(newId("mem"), tenantId, userId),
    c.env.DB.prepare(
      `INSERT INTO agents (id, tenant_id, name, persona) VALUES (?, ?, 'Sahabat AI', ?)`,
    ).bind(
      newId("ag"),
      tenantId,
      "Kamu adalah asisten customer service yang ramah dan ringkas. Jawab dalam bahasa Indonesia, gunakan data knowledge base, dan eskalasikan ke manusia jika tidak yakin.",
    ),
  ]);

  await createSession(c, userId, tenantId);
  await audit(c.env.DB, { tenantId, userId, action: "tenant.created", target: tenantId });

  return c.json({
    user: { id: userId, email, name },
    tenant: { id: tenantId, slug, name: workspaceName },
  });
});

auth.post("/logout", async (c) => {
  await destroySession(c);
  return c.json({ ok: true });
});

auth.get("/me", async (c) => {
  const loaded = await loadSession(c);
  if (!loaded) return c.json({ user: null }, 200);

  const tenant = await resolveTenant(c, loaded.user);

  // A suspended workspace must not keep a session looking healthy: the SPA would
  // render the shell and then fail every data call. Super admins keep their
  // session so they can still reach the platform console.
  if (tenant && tenant.status === "suspended" && !loaded.user.is_super_admin) {
    return c.json(
      {
        error: "tenant_suspended",
        message: "Workspace ini sedang ditangguhkan. Hubungi admin platform.",
      },
      403,
    );
  }

  const membership = tenant
    ? await one<{ role: string }>(
        c.env.DB,
        `SELECT role FROM memberships WHERE tenant_id = ? AND user_id = ? AND status = 'active'`,
        tenant.id,
        loaded.user.id,
      )
    : null;

  if (!tenant || !membership) return c.json({ user: loaded.user, tenant: null, role: null });

  return c.json({
    user: loaded.user,
    tenant: {
      id: tenant.id,
      slug: tenant.slug,
      name: tenant.name,
      plan: tenant.plan,
      status: tenant.status,
      timezone: tenant.timezone,
      primaryColor: tenant.primary_color,
      accentColor: tenant.accent_color,
      logoUrl: tenant.logo_url,
      hideBranding: !!tenant.hide_branding,
      trialEndsAt: tenant.trial_ends_at,
    },
    role: membership.role,
  });
});

/** Switch the active tenant for the current session. */
auth.post("/switch", requireAuth, async (c) => {
  const { tenant } = c.get("auth");
  const body = await c.req.json<{ slug?: string }>().catch(() => ({} as Record<string, any>));
  if (!body.slug) return c.json({ error: "invalid_input" }, 400);

  const target = await one<any>(c.env.DB, `SELECT * FROM tenants WHERE slug = ?`, body.slug);
  if (!target) return c.json({ error: "not_found" }, 404);

  const { user, sessionId } = c.get("auth");
  const membership = await one(
    c.env.DB,
    `SELECT id FROM memberships WHERE tenant_id = ? AND user_id = ? AND status = 'active'`,
    target.id,
    user.id,
  );
  if (!membership) return c.json({ error: "forbidden" }, 403);

  await run(c.env.DB, `UPDATE sessions SET tenant_id = ? WHERE id = ?`, target.id, sessionId);
  return c.json({ ok: true, tenant: { slug: target.slug, name: target.name } });
});

/** Accept a team invite. */
auth.post("/accept-invite", async (c) => {
  const body = await c.req
    .json<{ token?: string; password?: string; name?: string }>()
    .catch(() => ({} as Record<string, any>));
  if (!body.token) return c.json({ error: "invalid_input" }, 400);

  const invite = await one<any>(
    c.env.DB,
    `SELECT * FROM invites WHERE token = ? AND accepted_at IS NULL AND expires_at > datetime('now')`,
    body.token,
  );
  if (!invite) return c.json({ error: "invalid_invite", message: "Undangan tidak valid atau kedaluwarsa." }, 400);

  let user = await one<any>(c.env.DB, `SELECT * FROM users WHERE email = ?`, invite.email);

  if (!user) {
    if (!body.password || body.password.length < 8) {
      return c.json({ error: "weak_password", message: "Buat password minimal 8 karakter." }, 400);
    }
    const id = newId("usr");
    await run(
      c.env.DB,
      `INSERT INTO users (id, email, password_hash, name) VALUES (?, ?, ?, ?)`,
      id,
      invite.email,
      await hashPassword(body.password),
      body.name?.trim() || invite.email.split("@")[0],
    );
    user = { id, email: invite.email };
  }

  // Last line of defence for seats: several invites can be outstanding at once,
  // so the check at invite time alone is not enough.
  const alreadyMember = await one(
    c.env.DB,
    `SELECT id FROM memberships WHERE tenant_id = ? AND user_id = ? AND status = 'active'`,
    invite.tenant_id,
    user.id,
  );
  if (!alreadyMember) {
    const seats = await quotaFor(c.env, invite.tenant_id, "seats");
    if (!seats.ok) return c.json(quotaPayload(seats), 402);
  }

  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT OR REPLACE INTO memberships (id, tenant_id, user_id, role, status)
       VALUES (?, ?, ?, ?, 'active')`,
    ).bind(newId("mem"), invite.tenant_id, user.id, invite.role),
    c.env.DB.prepare(`UPDATE invites SET accepted_at = datetime('now') WHERE id = ?`).bind(invite.id),
  ]);

  await createSession(c, user.id, invite.tenant_id);
  return c.json({ ok: true });
});

export default auth;
