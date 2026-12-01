// Public OAuth callback for the interim bridge service.
//
// This lives outside /api/channels because the bridge redirects the browser
// here without a session cookie. The OAuth `state` row is the only trust link
// between the click in the SPA and this callback.

import { Hono } from "hono";
import type { Env, Variables } from "../types";
import { one, run, audit } from "../lib/db";
import { bridgeConnect, bridgeErrorText } from "../lib/bridge";
import {
  connectBridgeAccount,
  isBridgePlatform,
  platformFromBridgeState,
} from "../lib/bridge-channels";

const bridge = new Hono<{ Bindings: Env; Variables: Variables }>();

bridge.get("/callback", async (c) => {
  const appUrl = (c.env.APP_URL || new URL(c.req.url).origin).replace(/\/$/, "");
  const fail = (reason: string) =>
    c.redirect(
      `${appUrl}/channels?connect=error&reason=${encodeURIComponent(reason.slice(0, 300))}`,
    );

  const code = c.req.query("code");
  const state = c.req.query("state");
  const oauthError = c.req.query("error_description") ?? c.req.query("error");

  if (oauthError || !code || !state) {
    return fail(oauthError ?? "Koneksi bridge dibatalkan.");
  }

  const row = await one<any>(
    c.env.DB,
    `SELECT * FROM oauth_states
     WHERE id = ? AND platform LIKE 'bridge:%' AND expires_at > datetime('now')`,
    state,
  );
  if (!row) return fail("Sesi koneksi bridge tidak valid atau sudah kedaluwarsa.");

  const platform = platformFromBridgeState(row.platform);
  if (!platform || !isBridgePlatform(platform)) return fail("Platform bridge tidak dikenal.");

  try {
    const result = await bridgeConnect(c.env, platform, code);

    if (result.kind === "pending") {
      await run(
        c.env.DB,
        `INSERT OR REPLACE INTO bridge_pending
           (id, tenant_id, user_id, platform, assets, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, datetime('now'), datetime('now','+10 minutes'))`,
        result.pendingId,
        row.tenant_id,
        row.user_id,
        platform,
        JSON.stringify(result.assets),
      );
      await audit(c.env.DB, {
        tenantId: row.tenant_id,
        userId: row.user_id,
        action: "channel.bridge_pending",
        target: platform,
        meta: { pendingId: result.pendingId, assets: result.assets.length },
      });
      await run(c.env.DB, `DELETE FROM oauth_states WHERE id = ?`, state);
      return c.redirect(
        `${appUrl}/channels?bridgePending=${encodeURIComponent(result.pendingId)}`,
      );
    }

    const channelId = await connectBridgeAccount(
      c.env,
      row.tenant_id,
      platform,
      result.accountId,
    );
    await audit(c.env.DB, {
      tenantId: row.tenant_id,
      userId: row.user_id,
      action: "channel.bridge_connected",
      target: platform,
      meta: { channelId, bridgeAccountId: result.accountId },
    });
    await run(c.env.DB, `DELETE FROM oauth_states WHERE id = ?`, state);
    return c.redirect(`${appUrl}/channels?connect=ok&count=1&bridge=1`);
  } catch (err) {
    await run(c.env.DB, `DELETE FROM oauth_states WHERE id = ?`, state).catch(() => undefined);
    return fail(bridgeErrorText(err));
  }
});

export default bridge;
