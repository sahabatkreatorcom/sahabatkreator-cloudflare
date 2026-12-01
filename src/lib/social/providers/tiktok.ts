// TikTok runtime adapter: Content Posting API (pull-from-URL), video only.
// Account connection is bridge-only.

import type { PublishResult, SocialProvider } from "../types";
import { accessToken, jsonFetch } from "../http";
import { isSimulatedGuard } from "./shared";

const API = "https://open.tiktokapis.com/v2";

export const tiktok: SocialProvider = {
  id: "tiktok",
  label: "TikTok",
  supportsPublish: true,
  supportsInbox: false,

  async publish(ctx, req): Promise<PublishResult> {
    const sim = isSimulatedGuard(req.channel, "tiktok");
    if (sim) return sim;

    const video = req.media.find((m) => m.type === "video");
    if (!video) return { ok: false, error: "TikTok membutuhkan file video." };

    const token = await accessToken(ctx.env, req.channel);
    if (!token) return { ok: false, error: "Token tidak ada." };

    const res = await jsonFetch<any>(`${API}/post/publish/video/init/`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        post_info: {
          title: req.content.slice(0, 2200),
          privacy_level: (req.options?.privacy as string) ?? "PUBLIC_TO_EVERYONE",
          disable_comment: false,
          disable_duet: false,
          disable_stitch: false,
        },
        source_info: {
          source: "PULL_FROM_URL",
          video_url: video.url,
        },
      }),
    });

    return { ok: true, externalPostId: res?.data?.publish_id };
  },
};
