import { Hono } from "hono";
import type { Env, Variables } from "../types";
import { all, one, run, audit } from "../lib/db";
import { requireSuperAdmin, purgeTenantPublicCache } from "../lib/auth";
import {
  AiProviderError,
  chatCompletionsUrl,
  getAiProviderConfig,
  saveAiProviderConfig,
  testAiProvider,
  validateAiProviderInput,
  type AiProviderConfig,
  type AiProviderInput,
} from "../lib/ai-provider";
import {
  IntegrationError,
  integrationStatus,
  loadIntegration,
  publicIntegration,
  saveIntegration,
} from "../lib/integrations";
import { sendEmail, testEmail } from "../lib/email";
import { formatAlert, sendTelegram } from "../lib/alert";

/**
 * Platform operator console — cross-tenant by design.
 *
 * Every route here is guarded by `requireSuperAdmin`, which checks the account
 * flag rather than a tenant role. Nothing in this file may be reached with a
 * tenant-scoped permission, no matter how senior.
 */
const admin = new Hono<{ Bindings: Env; Variables: Variables }>();

admin.use("*", requireSuperAdmin);

const TENANT_STATUSES = ["active", "trial", "suspended"] as const;
type TenantStatus = (typeof TENANT_STATUSES)[number];

function clientIp(c: { req: { header: (k: string) => string | undefined } }): string | null {
  return c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for") ?? null;
}

/** `YYYY-MM-DD` (from an <input type="date">) → the storage format used by signup. */
function normaliseTrialDate(value: unknown): string | null | undefined {
  if (value === null || value === "") return null;
  if (typeof value !== "string") return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return undefined;
  const [, y, m, d] = match;
  const parsed = new Date(`${y}-${m}-${d}T00:00:00Z`);
  // Reject impossible dates like 2026-02-31.
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value.trim()) {
    return undefined;
  }
  return `${value.trim()} 23:59:59`;
}

// ─── Overview ───────────────────────────────────────────────────────────────

admin.get("/overview", async (c) => {
  const db = c.env.DB;

  const [tenants, byStatus, byPlan, users, activeUsers, messages, mrr, newTenants, trials] =
    await Promise.all([
      one<{ c: number }>(db, `SELECT COUNT(*) AS c FROM tenants`),
      all<{ status: string; c: number }>(db, `SELECT status, COUNT(*) AS c FROM tenants GROUP BY status`),
      all<{ plan: string; c: number }>(db, `SELECT plan, COUNT(*) AS c FROM tenants GROUP BY plan`),
      one<{ c: number }>(db, `SELECT COUNT(*) AS c FROM users`),
      one<{ c: number }>(
        db,
        `SELECT COUNT(*) AS c FROM users WHERE last_login_at >= datetime('now','-30 days')`,
      ),
      one<{ c: number }>(
        db,
        `SELECT COUNT(*) AS c FROM messages WHERE created_at >= datetime('now','-30 days')`,
      ),
      one<{ mrr: number }>(
        db,
        `SELECT COALESCE(SUM(p.price_monthly), 0) AS mrr
         FROM tenants t JOIN plans p ON p.code = t.plan
         WHERE t.status = 'active'`,
      ),
      one<{ c: number }>(
        db,
        `SELECT COUNT(*) AS c FROM tenants WHERE created_at >= datetime('now','-30 days')`,
      ),
      all<{ id: string; name: string; slug: string; trial_ends_at: string; days_left: number }>(
        db,
        `SELECT id, name, slug, trial_ends_at,
                CAST(julianday(trial_ends_at) - julianday('now') AS INTEGER) AS days_left
         FROM tenants
         WHERE status = 'trial' AND trial_ends_at IS NOT NULL
           AND datetime(trial_ends_at) <= datetime('now','+7 days')
         ORDER BY trial_ends_at ASC LIMIT 10`,
      ),
    ]);

  return c.json({
    tenants: {
      total: tenants?.c ?? 0,
      byStatus: Object.fromEntries(byStatus.map((r) => [r.status, r.c])),
      byPlan: Object.fromEntries(byPlan.map((r) => [r.plan, r.c])),
      new30d: newTenants?.c ?? 0,
    },
    users: { total: users?.c ?? 0, active30d: activeUsers?.c ?? 0 },
    messages: { last30d: messages?.c ?? 0 },
    mrr: mrr?.mrr ?? 0,
    expiringTrials: trials.map((t) => ({
      id: t.id,
      name: t.name,
      slug: t.slug,
      trialEndsAt: t.trial_ends_at,
      daysLeft: t.days_left,
    })),
  });
});

// ─── Plans ──────────────────────────────────────────────────────────────────

admin.get("/plans", async (c) => {
  const rows = await all<any>(c.env.DB, `SELECT * FROM plans ORDER BY sort_order ASC`);
  return c.json({
    plans: rows.map((p) => ({
      code: p.code,
      name: p.name,
      priceMonthly: p.price_monthly,
      seats: p.seats,
      channels: p.channels,
      contacts: p.contacts,
      features: JSON.parse(p.features || "[]"),
      isPublic: !!p.is_public,
    })),
  });
});

// ─── Tenants ────────────────────────────────────────────────────────────────

admin.get("/tenants", async (c) => {
  const db = c.env.DB;
  const url = new URL(c.req.url);
  const q = (url.searchParams.get("q") ?? "").trim();
  const status = url.searchParams.get("status") ?? "";
  const plan = url.searchParams.get("plan") ?? "";

  const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 25) || 25, 1), 100);
  const offset = Math.max(Number(url.searchParams.get("offset") ?? 0) || 0, 0);

  const where: string[] = [];
  const args: unknown[] = [];

  if (q) {
    where.push(`(t.name LIKE ? OR t.slug LIKE ? OR t.domain LIKE ?)`);
    const like = `%${q}%`;
    args.push(like, like, like);
  }
  if (status) {
    where.push(`t.status = ?`);
    args.push(status);
  }
  if (plan) {
    where.push(`t.plan = ?`);
    args.push(plan);
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const total = await one<{ c: number }>(
    db,
    `SELECT COUNT(*) AS c FROM tenants t ${clause}`,
    ...args,
  );

  const rows = await all<any>(
    db,
    `SELECT t.id, t.slug, t.name, t.domain, t.plan, t.status, t.trial_ends_at, t.created_at,
            p.name AS plan_name, p.price_monthly,
            (SELECT COUNT(*) FROM memberships m WHERE m.tenant_id = t.id AND m.status = 'active') AS members,
            (SELECT COUNT(*) FROM contacts ct WHERE ct.tenant_id = t.id) AS contacts,
            (SELECT COUNT(*) FROM channels ch WHERE ch.tenant_id = t.id AND ch.is_active = 1) AS channels,
            (SELECT COUNT(*) FROM messages ms
              WHERE ms.tenant_id = t.id AND ms.created_at >= datetime('now','-30 days')) AS messages30
     FROM tenants t
     LEFT JOIN plans p ON p.code = t.plan
     ${clause}
     ORDER BY t.created_at DESC
     LIMIT ? OFFSET ?`,
    ...args,
    limit,
    offset,
  );

  return c.json({
    total: total?.c ?? 0,
    limit,
    offset,
    tenants: rows.map((t) => ({
      id: t.id,
      slug: t.slug,
      name: t.name,
      domain: t.domain,
      plan: t.plan,
      planName: t.plan_name ?? t.plan,
      priceMonthly: t.price_monthly ?? 0,
      status: t.status,
      trialEndsAt: t.trial_ends_at,
      createdAt: t.created_at,
      counts: {
        members: t.members,
        contacts: t.contacts,
        channels: t.channels,
        messages30: t.messages30,
      },
    })),
  });
});

admin.get("/tenants/:id", async (c) => {
  const db = c.env.DB;
  const id = c.req.param("id");

  const tenant = await one<any>(
    db,
    `SELECT t.*, p.name AS plan_name, p.price_monthly, p.seats, p.channels AS plan_channels,
            p.contacts AS plan_contacts
     FROM tenants t LEFT JOIN plans p ON p.code = t.plan
     WHERE t.id = ?`,
    id,
  );
  if (!tenant) return c.json({ error: "not_found" }, 404);

  const members = await all<any>(
    db,
    `SELECT m.id, m.role, m.status, m.created_at, u.name, u.email, u.last_login_at
     FROM memberships m JOIN users u ON u.id = m.user_id
     WHERE m.tenant_id = ? ORDER BY m.created_at ASC`,
    id,
  );

  return c.json({
    tenant: {
      id: tenant.id,
      slug: tenant.slug,
      name: tenant.name,
      domain: tenant.domain,
      plan: tenant.plan,
      planName: tenant.plan_name ?? tenant.plan,
      status: tenant.status,
      trialEndsAt: tenant.trial_ends_at,
      timezone: tenant.timezone,
      locale: tenant.locale,
      createdAt: tenant.created_at,
      limits: {
        seats: tenant.seats ?? null,
        channels: tenant.plan_channels ?? null,
        contacts: tenant.plan_contacts ?? null,
      },
    },
    members: members.map((m) => ({
      id: m.id,
      name: m.name,
      email: m.email,
      role: m.role,
      status: m.status,
      lastLoginAt: m.last_login_at,
    })),
  });
});

admin.patch("/tenants/:id", async (c) => {
  const db = c.env.DB;
  const operator = c.get("admin");
  const id = c.req.param("id");

  const tenant = await one<any>(db, `SELECT * FROM tenants WHERE id = ?`, id);
  if (!tenant) return c.json({ error: "not_found" }, 404);

  const body = await c.req
    .json<Record<string, unknown>>()
    .catch(() => ({}) as Record<string, unknown>);

  const sets: string[] = [];
  const args: unknown[] = [];
  const changed: Record<string, unknown> = {};

  if ("plan" in body) {
    const plan = String(body.plan ?? "");
    const exists = await one<{ code: string }>(db, `SELECT code FROM plans WHERE code = ?`, plan);
    if (!exists) return c.json({ error: "invalid_plan", message: `Paket "${plan}" tidak dikenal.` }, 400);
    sets.push(`plan = ?`);
    args.push(plan);
    changed.plan = plan;
  }

  if ("status" in body) {
    const status = String(body.status ?? "");
    if (!TENANT_STATUSES.includes(status as TenantStatus)) {
      return c.json({ error: "invalid_status", message: `Status "${status}" tidak dikenal.` }, 400);
    }
    // Suspending a workspace you belong to locks you out of the app shell: the
    // session is rejected with `tenant_suspended` before any page renders.
    if (status === "suspended") {
      const membership = await one<{ id: string }>(
        db,
        `SELECT id FROM memberships WHERE tenant_id = ? AND user_id = ? AND status = 'active'`,
        id,
        operator.id,
      );
      if (membership) {
        return c.json(
          {
            error: "cannot_suspend_own_workspace",
            message: "Anda anggota workspace ini — menangguhkannya akan mengunci akses Anda sendiri.",
          },
          409,
        );
      }
    }
    sets.push(`status = ?`);
    args.push(status);
    changed.status = status;
  }

  if ("trialEndsAt" in body) {
    const normalised = normaliseTrialDate(body.trialEndsAt);
    if (normalised === undefined) {
      return c.json({ error: "invalid_date", message: "Tanggal trial harus format YYYY-MM-DD." }, 400);
    }
    sets.push(`trial_ends_at = ?`);
    args.push(normalised);
    changed.trialEndsAt = normalised;
  }

  if ("name" in body) {
    const name = String(body.name ?? "").trim();
    if (!name || name.length > 120) {
      return c.json({ error: "invalid_name", message: "Nama workspace 1–120 karakter." }, 400);
    }
    sets.push(`name = ?`);
    args.push(name);
    changed.name = name;
  }

  if (!sets.length) return c.json({ error: "no_changes" }, 400);

  await run(
    db,
    `UPDATE tenants SET ${sets.join(", ")}, updated_at = datetime('now') WHERE id = ?`,
    ...args,
    id,
  );

  await audit(db, {
    tenantId: id,
    userId: operator.id,
    action: "admin.tenant.update",
    target: id,
    meta: { before: { plan: tenant.plan, status: tenant.status, trialEndsAt: tenant.trial_ends_at }, after: changed },
    ip: clientIp(c),
  });

  const updated = await one<any>(db, `SELECT * FROM tenants WHERE id = ?`, id);

  // Name/status feed the public branding + workspace picker caches.
  await purgeTenantPublicCache(c.env, {
    slug: updated.slug,
    domain: updated.domain ?? null,
  });

  return c.json({
    tenant: {
      id: updated.id,
      slug: updated.slug,
      name: updated.name,
      plan: updated.plan,
      status: updated.status,
      trialEndsAt: updated.trial_ends_at,
    },
  });
});

// ─── AI provider ────────────────────────────────────────────────────────────
//
// Transport choice is platform-wide so tenants do not need to redeploy (or
// even know) when the operator moves from Workers AI to an OpenAI-compatible
// endpoint. The key itself stays in the Worker secret and is never returned.

function publicAiConfig(config: AiProviderConfig) {
  return {
    provider: config.provider,
    workersModel: config.workersModel,
    baseUrl: config.baseUrl,
    endpoint: config.baseUrl ? chatCompletionsUrl(config.baseUrl) : "",
    openaiModel: config.openaiModel,
    extraHeaders: config.extraHeaders,
    timeoutMs: config.timeoutMs,
    fallbackWorkers: config.fallbackWorkers,
    enabled: config.enabled,
    apiKeySecret: config.apiKeySecret,
    hasApiKey: config.hasApiKey,
    updatedAt: config.updatedAt,
  };
}

admin.get("/ai-provider", async (c) => {
  const config = await getAiProviderConfig(c.env);
  return c.json({ config: publicAiConfig(config) });
});

admin.patch("/ai-provider", async (c) => {
  const operator = c.get("admin");
  const body = await c.req
    .json<AiProviderInput>()
    .catch(() => ({}) as AiProviderInput);

  try {
    const current = await getAiProviderConfig(c.env);
    const patch = validateAiProviderInput(body, current);
    const updated = await saveAiProviderConfig(c.env, patch);

    await audit(c.env.DB, {
      tenantId: operator.id,
      userId: operator.id,
      action: "admin.ai_provider.update",
      target: "ai_provider",
      // Header values may contain routing tokens — record only which fields
      // changed, never the values.
      meta: { changed: Object.keys(patch), provider: updated.provider },
      ip: clientIp(c),
    });

    return c.json({ config: publicAiConfig(updated) });
  } catch (err) {
    if (err instanceof AiProviderError) {
      return c.json({ error: "invalid_config", message: err.message }, 400);
    }
    throw err;
  }
});

admin.post("/ai-provider/test", async (c) => {
  const body = await c.req
    .json<AiProviderInput>()
    .catch(() => ({}) as AiProviderInput);
  const override = Object.keys(body).length > 0 ? body : undefined;

  try {
    const result = await testAiProvider(c.env, override);
    return c.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Provider test gagal.";
    const upstream = err instanceof AiProviderError ? err.status : null;
    const status: 400 | 401 | 429 | 502 =
      upstream === 400 ? 400 : upstream === 401 ? 401 : upstream === 429 ? 429 : 502;
    return c.json(
      {
        ok: false,
        error: "provider_test_failed",
        message,
      },
      status,
    );
  }
});

// ─── Integrations ───────────────────────────────────────────────────────────
//
// Resend and Telegram credentials are configured here instead of with
// `wrangler secret put`, so rotating a token needs no redeploy. The secret half
// is encrypted at rest and never returned — the UI only sees a mask.

function integrationId(value: string): "email" | "telegram" | null {
  return value === "email" || value === "telegram" ? value : null;
}

admin.get("/integrations", async (c) => {
  return c.json(await integrationStatus(c.env));
});

admin.put("/integrations/:id", async (c) => {
  const id = integrationId(c.req.param("id"));
  if (!id) return c.json({ error: "not_found" }, 404);

  const operator = c.get("admin");
  const body = await c.req
    .json<{ enabled?: unknown; config?: Record<string, unknown>; secret?: Record<string, unknown> }>()
    .catch(() => ({}) as { enabled?: unknown; config?: Record<string, unknown>; secret?: Record<string, unknown> });

  try {
    const saved = await saveIntegration(c.env, id, body);

    await audit(c.env.DB, {
      userId: operator.id,
      action: "admin.integration.update",
      target: id,
      // Which fields changed — never the values.
      meta: {
        enabled: saved.enabled,
        config: Object.keys(body.config ?? {}),
        secret: Object.keys(body.secret ?? {}),
      },
      ip: clientIp(c),
    });

    return c.json({ integration: publicIntegration(saved) });
  } catch (err) {
    if (err instanceof IntegrationError) {
      return c.json({ error: "invalid_integration", message: err.message }, err.status as 400 | 409);
    }
    throw err;
  }
});

admin.post("/integrations/:id/test", async (c) => {
  const id = integrationId(c.req.param("id"));
  if (!id) return c.json({ error: "not_found" }, 404);

  const operator = c.get("admin");
  const body = await c.req
    .json<{ to?: string }>()
    .catch(() => ({} as { to?: string }));

  if (id === "email") {
    // The form is saved first, so this reads exactly what the app would use.
    const loaded = await loadIntegration(c.env, "email");
    if (!loaded.enabled) {
      return c.json(
        { ok: false, error: "not_enabled", message: "Aktifkan integrasi email dulu, lalu simpan." },
        400,
      );
    }

    const to = (body.to ?? operator.email ?? "").trim();
    if (!to) return c.json({ ok: false, error: "missing_recipient", message: "Alamat tujuan kosong." }, 400);

    const tenant = await one<{ primary_color: string }>(
      c.env.DB,
      `SELECT primary_color FROM tenants ORDER BY created_at ASC LIMIT 1`,
    );
    const template = testEmail({
      appName: c.env.APP_NAME ?? "SahabatKreator",
      primaryColor: tenant?.primary_color ?? "#6D5EF8",
    });

    const result = await sendEmail(c.env, { to, ...template });
    if (!result.ok) {
      return c.json({ ok: false, error: result.error, message: result.message }, 502);
    }

    await audit(c.env.DB, {
      userId: operator.id,
      action: "admin.integration.test",
      target: "email",
      meta: { to },
      ip: clientIp(c),
    });

    return c.json({ ok: true, to, id: result.id });
  }

  const loaded = await loadIntegration(c.env, "telegram");
  if (!loaded.enabled) {
    return c.json(
      { ok: false, error: "not_enabled", message: "Aktifkan integrasi Telegram dulu, lalu simpan." },
      400,
    );
  }

  const result = await sendTelegram(
    c.env,
    formatAlert(c.env, {
      level: "info",
      title: "Tes alerting",
      detail: "Kalau Anda membaca ini, alert error akan sampai ke chat ini.",
      path: "admin console",
    }),
  );

  if (!result.ok) {
    return c.json({ ok: false, error: result.error, message: result.message }, 502);
  }

  await audit(c.env.DB, {
    userId: operator.id,
    action: "admin.integration.test",
    target: "telegram",
    meta: {},
    ip: clientIp(c),
  });

  return c.json({ ok: true });
});

export default admin;
