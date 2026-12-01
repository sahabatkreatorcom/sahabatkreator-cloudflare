import { Hono } from "hono";
import type { Env, Variables } from "../types";
import { all, one, run, audit, parseJson } from "../lib/db";
import { requireAuth, requireRole } from "../lib/auth";
import { channelsFor } from "../lib/social";
import { maskSecret } from "../lib/crypto";
import { QuotaExceededError, quotaFor, quotaPayload } from "../lib/limits";
import {
  BRIDGE_PLATFORMS,
  bridgeAuthorize,
  bridgeConfigured,
  bridgeErrorText,
  bridgePending,
  bridgeSelect,
  type BridgeAsset,
} from "../lib/bridge";
import {
  bridgePlatformLabel,
  bridgePlatformToLocal,
  bridgeStatePlatform,
  connectBridgeAccount,
  isBridgePlatform,
} from "../lib/bridge-channels";

const channels = new Hono<{ Bindings: Env; Variables: Variables }>();

channels.use("*", requireAuth);

/** Bridge availability and the platform ids accepted by its OAuth routes. */
channels.get("/bridge/platforms", (c) => {
  return c.json({
    configured: bridgeConfigured(c.env),
    platforms: bridgeConfigured(c.env)
      ? BRIDGE_PLATFORMS.map((id) => ({
          id,
          label: bridgePlatformLabel(id),
          localPlatform: bridgePlatformToLocal(id),
        }))
      : [],
  });
});

channels.get("/", async (c) => {
  const { tenant } = c.get("auth");
  const rows = await channelsFor(c.env.DB, tenant.id);
  const accounts = await all<any>(
    c.env.DB,
    `SELECT channel_id, COUNT(*) AS conversations, MAX(last_message_at) AS last_message_at
     FROM conversations WHERE tenant_id = ? AND channel_id IS NOT NULL
     GROUP BY channel_id`,
    tenant.id,
  );
  const byChannel = new Map(accounts.map((a) => [a.channel_id, a]));

  return c.json({
    channels: rows.map((ch) => ({
      id: ch.id,
      platform: ch.platform,
      username: ch.username,
      displayName: ch.display_name,
      avatarUrl: ch.avatar_url,
      isActive: !!ch.is_active,
      health: ch.health,
      healthReason: ch.health_reason,
      canPublish: !!ch.can_publish,
      canMessage: !!ch.can_message,
      isDemo: !!ch.is_demo,
      isBridge: !!ch.is_bridge,
      bridgeAccountId: ch.bridge_account_id ?? null,
      tokenMasked: maskSecret(ch.access_token),
      tokenExpiresAt: ch.token_expires_at,
      lastSyncAt: ch.last_sync_at,
      conversations: byChannel.get(ch.id)?.conversations ?? 0,
      lastMessageAt: byChannel.get(ch.id)?.last_message_at ?? null,
    })),
    bridge: {
      configured: bridgeConfigured(c.env),
      platforms: bridgeConfigured(c.env)
        ? BRIDGE_PLATFORMS.map((id) => ({
            id,
            label: bridgePlatformLabel(id),
            localPlatform: bridgePlatformToLocal(id),
          }))
        : [],
    },
  });
});

/** Start OAuth through the bridge. The redirect URI is registered on the bridge app. */
channels.post("/bridge/connect/:platform", requireRole("admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const platform = c.req.param("platform");
  if (!isBridgePlatform(platform)) {
    return c.json({ error: "invalid_platform", message: "Platform tidak didukung bridge." }, 400);
  }

  const redirect = `${(c.env.APP_URL || new URL(c.req.url).origin).replace(/\/$/, "")}/api/connect/bridge/callback`;
  try {
    const { authorizeUrl, state } = await bridgeAuthorize(c.env, platform, redirect);
    await run(
      c.env.DB,
      `INSERT INTO oauth_states (id, tenant_id, user_id, platform, code_verifier, redirect_uri, return_to, expires_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?, datetime('now','+15 minutes'))`,
      state,
      tenant.id,
      user.id,
      bridgeStatePlatform(platform),
      redirect,
      "/channels",
    );
    return c.json({ url: authorizeUrl });
  } catch (err) {
    return c.json({ error: "connect_failed", message: bridgeErrorText(err) }, 400);
  }
});

/** Pending assets survive in D1 so the picker can be reopened after a reload. */
channels.get("/bridge/pending/:pendingId", requireRole("admin", "owner"), async (c) => {
  const { tenant } = c.get("auth");
  const pendingId = c.req.param("pendingId");
  const row = await one<any>(
    c.env.DB,
    `SELECT * FROM bridge_pending
     WHERE id = ? AND tenant_id = ? AND expires_at > datetime('now')`,
    pendingId,
    tenant.id,
  );
  if (!row) return c.json({ error: "pending_expired", message: "Pilihan aset kedaluwarsa." }, 404);

  let assets = parseJson<BridgeAsset[]>(row.assets, []);
  try {
    const fresh = await bridgePending(c.env, pendingId);
    if (fresh.length) {
      assets = fresh;
      await run(
        c.env.DB,
        `UPDATE bridge_pending SET assets = ? WHERE id = ? AND tenant_id = ?`,
        JSON.stringify(fresh),
        pendingId,
        tenant.id,
      );
    }
  } catch {
    // Cached assets from the callback are enough if the bridge is briefly down.
  }

  return c.json({
    pendingId,
    platform: row.platform,
    localPlatform: bridgePlatformToLocal(row.platform),
    assets,
    expiresAt: row.expires_at,
  });
});

channels.post("/bridge/select/:pendingId", requireRole("admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");
  const pendingId = c.req.param("pendingId");
  const body = await c.req.json<{ assetId?: string }>().catch(() => ({} as Record<string, any>));
  if (!body.assetId) return c.json({ error: "invalid_input", message: "Aset wajib dipilih." }, 400);

  const row = await one<any>(
    c.env.DB,
    `SELECT * FROM bridge_pending
     WHERE id = ? AND tenant_id = ? AND expires_at > datetime('now')`,
    pendingId,
    tenant.id,
  );
  if (!row) return c.json({ error: "pending_expired", message: "Pilihan aset kedaluwarsa." }, 404);

  const assets = parseJson<BridgeAsset[]>(row.assets, []);
  const asset = assets.find((item) => item.id === body.assetId);
  if (!asset) return c.json({ error: "asset_not_found", message: "Aset tidak ditemukan." }, 400);
  if (row.platform === "instagram" && !asset.hasInstagram) {
    return c.json(
      { error: "asset_invalid", message: "Page ini tidak memiliki Instagram Business yang tertaut." },
      400,
    );
  }

  const quota = await quotaFor(c.env, tenant.id, "channels", 1);
  if (!quota.ok) return c.json(quotaPayload(quota), 402);

  try {
    const selected = await bridgeSelect(c.env, pendingId, asset.id);

    let channelId: string | null = null;
    let warning: string | null = null;
    try {
      channelId = await connectBridgeAccount(c.env, tenant.id, row.platform, selected.username);
    } catch {
      warning = "Akun tersambung di bridge, tetapi belum muncul di daftar. Coba muat ulang halaman.";
    }

    await run(
      c.env.DB,
      `DELETE FROM bridge_pending WHERE id = ? AND tenant_id = ?`,
      pendingId,
      tenant.id,
    );
    await audit(c.env.DB, {
      tenantId: tenant.id,
      userId: user.id,
      action: "channel.bridge_selected",
      target: row.platform,
      meta: { pendingId, assetId: asset.id, channelId },
    });

    return c.json({ ok: true, channelId, username: selected.username, warning });
  } catch (err) {
    if (err instanceof QuotaExceededError) return c.json(quotaPayload(err.state), 402);
    return c.json({ error: "select_failed", message: bridgeErrorText(err) }, 400);
  }
});

channels.patch("/:id", requireRole("admin", "owner"), async (c) => {
  const { tenant } = c.get("auth");
  const id = c.req.param("id");
  const body = await c.req
    .json<{ isActive?: boolean; canPublish?: boolean; canMessage?: boolean }>()
    .catch(() => ({} as Record<string, any>));

  const sets: string[] = [];
  const values: unknown[] = [];
  if (typeof body.isActive === "boolean") {
    sets.push("is_active = ?");
    values.push(body.isActive ? 1 : 0);
  }
  if (typeof body.canPublish === "boolean") {
    sets.push("can_publish = ?");
    values.push(body.canPublish ? 1 : 0);
  }
  if (typeof body.canMessage === "boolean") {
    sets.push("can_message = ?");
    values.push(body.canMessage ? 1 : 0);
  }
  if (!sets.length) return c.json({ error: "nothing_to_update" }, 400);

  await run(
    c.env.DB,
    `UPDATE channels SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ?`,
    ...values,
    id,
    tenant.id,
  );
  return c.json({ ok: true });
});

channels.delete("/:id", requireRole("admin", "owner"), async (c) => {
  const { tenant } = c.get("auth");
  const id = c.req.param("id");
  await run(c.env.DB, `DELETE FROM channels WHERE id = ? AND tenant_id = ?`, id, tenant.id);
  await audit(c.env.DB, {
    tenantId: tenant.id,
    userId: c.get("auth").user.id,
    action: "channel.disconnected",
    target: id,
  });
  return c.json({ ok: true });
});

/** Health sweep: flags channels whose token is expired or about to expire. */
channels.post("/health-check", requireRole("admin", "owner"), async (c) => {
  const { tenant } = c.get("auth");
  const rows = await channelsFor(c.env.DB, tenant.id);
  const problems: Array<{ id: string; platform: string; reason: string }> = [];

  for (const ch of rows) {
    if (ch.is_demo) continue;
    // Bridge channels have no local token by design. Their health is refreshed
    // from the bridge when they are imported or reconnected.
    if (ch.is_bridge) continue;
    if (!ch.access_token) {
      problems.push({ id: ch.id, platform: ch.platform, reason: "Belum terhubung" });
      continue;
    }
    if (ch.token_expires_at && new Date(ch.token_expires_at).getTime() < Date.now()) {
      problems.push({ id: ch.id, platform: ch.platform, reason: "Token kedaluwarsa" });
    }
  }

  for (const p of problems) {
    await run(
      c.env.DB,
      `UPDATE channels SET health = 'error', health_reason = ? WHERE id = ? AND tenant_id = ?`,
      p.reason,
      p.id,
      tenant.id,
    );
  }

  return c.json({ checked: rows.length, problems });
});

export default channels;
