import { Hono } from "hono";
import { cors } from "hono/cors";
import type { Env, Variables, Tenant } from "./types";
import { one, run } from "./lib/db";
import { requireAuth } from "./lib/auth";

import authRoutes from "./routes/auth";
import dashboardRoutes from "./routes/dashboard";
import contactsRoutes from "./routes/contacts";
import inboxRoutes from "./routes/inbox";
import postsRoutes from "./routes/posts";
import channelsRoutes from "./routes/channels";
import bridgeConnectRoutes from "./routes/bridge";
import agentsRoutes from "./routes/agents";
import flowsRoutes from "./routes/flows";
import savedRepliesRoutes from "./routes/savedReplies";
import adminRoutes from "./routes/admin";
import settingsRoutes from "./routes/settings";
import mediaRoutes, { serveMedia } from "./routes/media";
import webhooksRoutes from "./routes/webhooks";
import v1Routes from "./routes/v1";
import { duePosts, stuckPosts, publishPost } from "./lib/publisher";
import { resumeDueRuns, runFollowUps, runBroadcastQueue } from "./lib/flows";
import { handleQueue } from "./queue";
import { all } from "./lib/db";
import { ctxOf } from "./lib/cache";
import { alert, alertError } from "./lib/alert";

export { InboxRoom } from "./durable/inbox-room";

const app = new Hono<{ Bindings: Env; Variables: Variables }>();

app.use("*", async (c, next) => {
  c.set("requestId", crypto.randomUUID());
  await next();
});

// Same-origin in production; the Vite dev server proxies, so this only needs to
// cover localhost origins during development.
app.use("/api/*", async (c, next) =>
  cors({
    origin: (origin) => {
      if (!origin) return undefined;
      const allowed = [c.env.APP_URL?.replace(/\/$/, ""), "http://localhost:5173", "http://127.0.0.1:5173"];
      return allowed.includes(origin) ? origin : undefined;
    },
    credentials: true,
    allowHeaders: ["Content-Type", "Authorization", "X-Tenant", "x-api-key"],
    allowMethods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    maxAge: 86400,
  })(c, next),
);

// Public media (platforms fetch these URLs server-side).
app.get("/m/*", async (c) => {
  const key = c.req.path.replace(/^\/m\//, "");
  if (!key) return c.text("Not found", 404);
  return serveMedia(c.env, decodeURIComponent(key), ctxOf(c));
});

app.get("/health", (c) =>
  c.json({ ok: true, service: c.env.APP_NAME ?? "SahabatKreator", time: new Date().toISOString() }),
);

// Realtime inbox socket. Auth happens here, then the request is proxied to the
// tenant's Durable Object.
app.get("/api/realtime", requireAuth, async (c) => {
  const { tenant } = c.get("auth");
  const id = c.env.INBOX_ROOM.idFromName(tenant.id);
  return c.env.INBOX_ROOM.get(id).fetch(c.req.raw);
});

app.route("/api/auth", authRoutes);
app.route("/api/dashboard", dashboardRoutes);
app.route("/api/contacts", contactsRoutes);
app.route("/api/inbox", inboxRoutes);
app.route("/api/posts", postsRoutes);
app.route("/api/channels", channelsRoutes);
// Exact callback registered on the bridge developer app — keep this path stable.
app.route("/api/connect/bridge", bridgeConnectRoutes);
app.route("/api/agents", agentsRoutes);
app.route("/api/flows", flowsRoutes);
app.route("/api/saved-replies", savedRepliesRoutes);
// Platform operator console — guarded by `is_super_admin`, not by tenant role.
app.route("/api/admin", adminRoutes);
app.route("/api/settings", settingsRoutes);
app.route("/api/media", mediaRoutes);
app.route("/api/v1", v1Routes);
app.route("/webhooks", webhooksRoutes);

app.all("/api/*", (c) => c.json({ error: "not_found", path: c.req.path }, 404));

// Everything else is the SPA (served by the ASSETS binding).
app.get("*", (c) => c.env.ASSETS.fetch(c.req.raw));

app.onError((err, c) => {
  let requestId = "";
  try {
    requestId = c.get("requestId") ?? "";
  } catch {
    /* middleware may not have run */
  }
  console.error("unhandled", requestId, err.message, err.stack);

  // Alerting is fire-and-forget: the response must not wait on Telegram, and a
  // failure to notify must never turn into a second failure.
  try {
    const task = alertError(c.env, err, {
      path: new URL(c.req.url).pathname,
      requestId,
    });
    const ctx = ctxOf(c);
    if (ctx) ctx.waitUntil(task);
    else void task.catch(() => undefined);
  } catch {
    /* ignore */
  }

  return c.json(
    { error: "internal_error", message: "Terjadi kesalahan pada server.", requestId },
    500,
  );
});

// ─── Scheduled work ─────────────────────────────────────────────────────────

/**
 * Must stay in sync with `triggers.crons` in wrangler.jsonc. The worker gets one
 * `scheduled` event per registered cron, and `event.cron` identifies which one
 * fired — so housekeeping has to match its own expression exactly.
 */
const DAILY_CRON = "0 3 * * *";

/**
 * Wraps the cron body so a crash inside housekeeping is reported instead of
 * disappearing into the Workers log, which nobody watches. The error is re-thrown
 * afterwards so the platform still records the failed invocation.
 */
async function scheduled(event: ScheduledController, env: Env): Promise<void> {
  try {
    await runScheduled(event, env);
  } catch (err) {
    console.error("cron_failed", event.cron, (err as Error).message);
    await alertError(env, err, { path: `cron:${event.cron}` });
    throw err;
  }
}

async function runScheduled(event: ScheduledController, env: Env): Promise<void> {
  const jobs: Promise<unknown>[] = [];

  // Steps below are individually guarded: one broken flow must not stop posts
  // from publishing. A guard that only logs would hide the failure, so each one
  // also queues an alert — deduped inside `alert()`.
  const warn = (title: string, err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    jobs.push(
      alert(env, { level: "warn", title, detail: message, path: `cron:${event.cron}` }).catch(
        () => false,
      ),
    );
  };

  // 1. Publish everything that is due.
  const due = await duePosts(env, 25);
  for (const post of due) {
    const tenant = await one<Tenant>(env.DB, `SELECT * FROM tenants WHERE id = ?`, post.tenant_id);
    if (!tenant) continue;
    jobs.push(
      env.JOBS.send({ type: "publish_post", postId: post.id, tenantId: tenant.id }).catch(async () => {
        // Queue unavailable: publish inline.
        await publishPost(env, tenant, post.id);
      }),
    );
  }

  // 2. Resume flow runs parked on a delay node.
  try {
    await resumeDueRuns(env, 20);
  } catch (err) {
    console.error("flow_resume_failed", (err as Error).message);
    warn("Cron: resume flow gagal", err);
  }

  // 2b. Start `no_reply_timeout` follow-ups on conversations that went quiet.
  try {
    const nudged = await runFollowUps(env, 25);
    if (nudged) console.log("flow_followups_started", nudged);
  } catch (err) {
    console.error("flow_followup_failed", (err as Error).message);
    warn("Cron: follow-up flow gagal", err);
  }

  // 2c. Drain the broadcast queue in batches so a big send stays under the
  // subrequest budget.
  try {
    const sent = await runBroadcastQueue(env, 50);
    if (sent) console.log("flow_broadcast_sent", sent);
  } catch (err) {
    console.error("flow_broadcast_failed", (err as Error).message);
    warn("Cron: antrean broadcast gagal", err);
  }

  // 3. Recover posts stuck mid-publish (worker crash / timeout).
  const stuck = await stuckPosts(env, 10);
  for (const post of stuck) {
    jobs.push(
      run(
        env.DB,
        `UPDATE posts SET status='scheduled', error='retry_after_timeout', updated_at=datetime('now')
         WHERE id = ?`,
        post.id,
      ),
    );
  }

  // 4. Daily housekeeping. Keyed to the exact cron expression, not a prefix or
  // a fallback: the previous `|| event.cron === "*/5 * * * *"` made this branch
  // always true, so deletes and per-tenant token refresh ran every 5 minutes
  // instead of once a day.
  if (event.cron === DAILY_CRON) {
    await run(env.DB, `DELETE FROM sessions WHERE expires_at < datetime('now')`);
    await run(env.DB, `DELETE FROM oauth_states WHERE expires_at < datetime('now')`);
    await run(
      env.DB,
      `DELETE FROM webhook_events WHERE status = 'processed' AND received_at < datetime('now','-30 days')`,
    );

    const tenants = await all<{ id: string }>(env.DB, `SELECT id FROM tenants WHERE status != 'suspended'`);
    for (const t of tenants) {
      jobs.push(env.JOBS.send({ type: "refresh_tokens", tenantId: t.id }).catch(() => undefined));
    }
  }

  await Promise.allSettled(jobs);
}

export default {
  fetch: app.fetch,
  scheduled,
  async queue(batch: MessageBatch<any>, env: Env): Promise<void> {
    return handleQueue(batch, env);
  },
};
