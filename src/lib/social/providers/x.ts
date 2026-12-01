// X (Twitter) runtime adapter: token refresh, text posts and 1:1 DMs.
// Account connection is bridge-only; OAuth authorize/exchange lives there.

import type { Env } from "../../../types";
import type { PublishResult, RefreshedTokens, SendResult, SocialProvider } from "../types";
import { accessToken, jsonFetch, saveTokens } from "../http";
import { isSimulatedGuard } from "./shared";

const TOKEN = "https://api.twitter.com/2/oauth2/token";
const API = "https://api.twitter.com/2";

function creds(env: Env) {
  if (!env.X_CLIENT_ID || !env.X_CLIENT_SECRET) return null;
  return { id: env.X_CLIENT_ID, secret: env.X_CLIENT_SECRET };
}

export const x: SocialProvider = {
  id: "x",
  label: "X (Twitter)",
  supportsPublish: true,
  supportsInbox: true,

  async refresh(ctx, channel): Promise<RefreshedTokens> {
    const c = creds(ctx.env);
    if (!c || !channel.refresh_token) return {};
    const { decryptSecret } = await import("../../crypto");
    const refresh = await decryptSecret(channel.refresh_token, ctx.env.ENCRYPTION_KEY ?? "");
    if (!refresh) return {};

    const res = await jsonFetch<any>(TOKEN, {
      method: "POST",
      headers: {
        Authorization: `Basic ${btoa(`${c.id}:${c.secret}`)}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refresh,
        client_id: c.id,
      }).toString(),
    });

    await saveTokens(ctx, channel.id, {
      accessToken: res.access_token,
      refreshToken: res.refresh_token,
      expiresIn: res.expires_in,
    });
    return { accessToken: res.access_token, expiresIn: res.expires_in };
  },

  async publish(ctx, req): Promise<PublishResult> {
    const sim = isSimulatedGuard(req.channel, "x");
    if (sim) return sim;

    if (req.media.length) {
      return {
        ok: false,
        error: "Upload media ke X belum didukung. Posting teks saja atau hapus lampiran.",
      };
    }
    if (req.content.length > 280) {
      return { ok: false, error: `X membatasi 280 karakter (saat ini ${req.content.length}).` };
    }

    const token = await accessToken(ctx.env, req.channel);
    if (!token) return { ok: false, error: "Token tidak ada." };

    const res = await jsonFetch<any>(`${API}/tweets`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text: req.content }),
    });

    return {
      ok: true,
      externalPostId: res.data?.id,
      url: res.data?.id ? `https://x.com/i/web/status/${res.data.id}` : undefined,
    };
  },

  async sendMessage(ctx, req): Promise<SendResult> {
    const sim = isSimulatedGuard(req.channel, "x");
    if (sim) return sim;
    const token = await accessToken(ctx.env, req.channel);
    if (!token) return { ok: false, error: "Token tidak ada." };

    const res = await jsonFetch<any>(
      `${API}/dm_conversations/with/${encodeURIComponent(req.to)}/messages`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ text: req.text }),
      },
    );
    return { ok: true, externalMessageId: res.data?.dm_event_id };
  },
};
