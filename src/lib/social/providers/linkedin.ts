// LinkedIn runtime adapter: UGC posts for existing/demo channels.
// Account connection is bridge-only.

import type { PublishResult, SocialProvider } from "../types";
import { accessToken } from "../http";
import { isSimulatedGuard } from "./shared";

export const linkedin: SocialProvider = {
  id: "linkedin",
  label: "LinkedIn",
  supportsPublish: true,
  supportsInbox: false,

  async publish(ctx, req): Promise<PublishResult> {
    const sim = isSimulatedGuard(req.channel, "linkedin");
    if (sim) return sim;

    const token = await accessToken(ctx.env, req.channel);
    if (!token) return { ok: false, error: "Token tidak ada." };

    const res = await fetch("https://api.linkedin.com/rest/posts", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "LinkedIn-Version": "202411",
        "X-Restli-Protocol-Version": "2.0.0",
      },
      body: JSON.stringify({
        author: `urn:li:person:${req.channel.provider_account_id}`,
        commentary: req.content,
        visibility: "PUBLIC",
        distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
        lifecycleState: "PUBLISHED",
        isReshareDisabledByAuthor: false,
      }),
    });

    if (!res.ok) {
      const text = await res.text();
      return { ok: false, error: `LinkedIn: ${res.status} ${text.slice(0, 200)}` };
    }
    const id = res.headers.get("x-restli-id") ?? undefined;
    return { ok: true, externalPostId: id, url: id ? `https://www.linkedin.com/feed/update/${id}` : undefined };
  },
};
