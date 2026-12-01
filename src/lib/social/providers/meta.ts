// Meta runtime adapters: Facebook Pages, Instagram Business, Threads.
// Account connection is bridge-only; these adapters keep existing and demo
// channels publishable and keep webhook/message replies working.

import type { Env } from "../../../types";
import { hmacHex, safeEqualString } from "../../crypto";
import type {
  ProviderContext,
  PublishRequest,
  PublishResult,
  SendRequest,
  SendResult,
  SocialProvider,
} from "../types";
import { accessToken, formEncode, jsonFetch, isSimulatedGuard } from "./shared";

const GRAPH = "https://graph.facebook.com/v21.0";
const THREADS = "https://graph.threads.net/v1.0";

async function verifyMetaSignature(env: Env, raw: string, headers: Headers): Promise<boolean> {
  const secret = env.META_APP_SECRET;
  if (!secret) return false;
  const header = headers.get("x-hub-signature-256") ?? "";
  if (!header.startsWith("sha256=")) return false;
  const expected = await hmacHex(secret, raw);
  return safeEqualString(header.slice(7), expected);
}

// ─── Facebook ───────────────────────────────────────────────────────────────

export const facebook: SocialProvider = {
  id: "facebook",
  label: "Facebook Page",
  supportsPublish: true,
  supportsInbox: true,

  async publish(ctx, req): Promise<PublishResult> {
    const sim = isSimulatedGuard(req.channel, "facebook");
    if (sim) return sim;

    const token = await accessToken(ctx.env, req.channel);
    const pageId = req.channel.page_id || req.channel.provider_account_id;
    if (!token || !pageId) return { ok: false, error: "Token atau Page ID tidak ada." };

    const image = req.media.find((m) => m.type === "image");

    if (image) {
      const res = await jsonFetch<any>(
        `${GRAPH}/${pageId}/photos?${formEncode({
          url: image.url,
          caption: req.content,
          access_token: token,
        })}`,
        { method: "POST" },
      );
      return {
        ok: true,
        externalPostId: res.id ?? res.post_id,
        url: res.post_id ? `https://facebook.com/${res.post_id}` : undefined,
      };
    }

    const res = await jsonFetch<any>(
      `${GRAPH}/${pageId}/feed?${formEncode({
        message: req.content,
        access_token: token,
      })}`,
      { method: "POST" },
    );
    return { ok: true, externalPostId: res.id, url: `https://facebook.com/${res.id}` };
  },

  async sendMessage(ctx, req): Promise<SendResult> {
    const sim = isSimulatedGuard(req.channel, "facebook");
    if (sim) return sim;
    const token = await accessToken(ctx.env, req.channel);
    const pageId = req.channel.page_id || req.channel.provider_account_id;
    if (!token || !pageId) return { ok: false, error: "Token tidak ada." };

    const res = await jsonFetch<any>(
      `${GRAPH}/${pageId}/messages?access_token=${token}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipient: { id: req.to },
          messaging_type: "RESPONSE",
          message: { text: req.text },
        }),
      },
    );
    return { ok: true, externalMessageId: res.message_id };
  },

  verifyWebhook: (ctx, raw, headers) => verifyMetaSignature(ctx.env, raw, headers),
};

// ─── Instagram ──────────────────────────────────────────────────────────────

export const instagram: SocialProvider = {
  id: "instagram",
  label: "Instagram Business",
  supportsPublish: true,
  supportsInbox: true,

  publish: async (ctx, req): Promise<PublishResult> => {
    const sim = isSimulatedGuard(req.channel, "instagram");
    if (sim) return sim;

    const token = await accessToken(ctx.env, req.channel);
    const igId = req.channel.provider_account_id;
    if (!token || !igId) return { ok: false, error: "Token atau IG account ID tidak ada." };

    const image = req.media.find((m) => m.type === "image");
    const video = req.media.find((m) => m.type === "video");

    if (!image && !video) {
      return { ok: false, error: "Instagram membutuhkan minimal satu gambar atau video." };
    }

    const containerParams: Record<string, string> = {
      caption: req.content,
      access_token: token,
    };
    if (video) {
      containerParams.media_type = "REELS";
      containerParams.video_url = video.url;
      containerParams.share_to_feed = "true";
    } else {
      containerParams.image_url = image!.url;
    }

    const container = await jsonFetch<any>(
      `${GRAPH}/${igId}/media?${formEncode(containerParams)}`,
      { method: "POST" },
    );

    // Video containers need processing time before publish.
    if (video) await new Promise((r) => setTimeout(r, 4000));

    const published = await jsonFetch<any>(
      `${GRAPH}/${igId}/media_publish?${formEncode({
        creation_id: container.id,
        access_token: token,
      })}`,
      { method: "POST" },
    );

    const permalink = await jsonFetch<any>(
      `${GRAPH}/${published.id}?fields=permalink&access_token=${token}`,
    ).catch(() => null);

    return {
      ok: true,
      externalPostId: published.id,
      url: permalink?.permalink,
    };
  },

  sendMessage: async (ctx, req): Promise<SendResult> => {
    const sim = isSimulatedGuard(req.channel, "instagram");
    if (sim) return sim;
    const token = await accessToken(ctx.env, req.channel);
    const igId = req.channel.provider_account_id;
    if (!token || !igId) return { ok: false, error: "Token tidak ada." };

    const res = await jsonFetch<any>(`${GRAPH}/${igId}/messages?access_token=${token}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        recipient: { id: req.to },
        message: { text: req.text },
      }),
    });
    return { ok: true, externalMessageId: res.message_id };
  },

  verifyWebhook: (ctx, raw, headers) => verifyMetaSignature(ctx.env, raw, headers),
};

// ─── Threads ────────────────────────────────────────────────────────────────

export const threads: SocialProvider = {
  id: "threads",
  label: "Threads",
  supportsPublish: true,
  supportsInbox: false,

  async publish(ctx, req): Promise<PublishResult> {
    const sim = isSimulatedGuard(req.channel, "threads");
    if (sim) return sim;
    const token = await accessToken(ctx.env, req.channel);
    const userId = req.channel.provider_account_id;
    if (!token || !userId) return { ok: false, error: "Token tidak ada." };

    const image = req.media.find((m) => m.type === "image");
    const params: Record<string, string> = {
      media_type: image ? "IMAGE" : "TEXT",
      text: req.content,
      access_token: token,
    };
    if (image) params.image_url = image.url;

    const container = await jsonFetch<any>(`${THREADS}/${userId}/threads?${formEncode(params)}`, {
      method: "POST",
    });
    const published = await jsonFetch<any>(
      `${THREADS}/${userId}/threads_publish?${formEncode({
        creation_id: container.id,
        access_token: token,
      })}`,
      { method: "POST" },
    );
    return { ok: true, externalPostId: published.id };
  },
};
