// Shared provider helpers, re-exported so provider files import from one place.

import type { Channel } from "../../../types";
import { demoId } from "../http";

export { jsonFetch, formEncode, accessToken, refreshToken, saveTokens, needsRefresh, markChannelError } from "../http";
export { demoId } from "../http";

export interface SimulatedResult {
  ok: true;
  simulated: true;
  externalPostId?: string;
  externalMessageId?: string;
  url?: string;
}

/**
 * Demo channels have no live OAuth token. Rather than failing, the publish/send
 * path returns a simulated success so the whole product stays explorable — the
 * result is labelled `simulated: true` and stored on the post/message.
 */
export function isSimulatedGuard(channel: Channel, platform: string): SimulatedResult | null {
  if (channel.access_token && channel.is_demo !== 1) return null;
  const id = demoId(platform);
  return {
    ok: true,
    simulated: true,
    externalPostId: id,
    externalMessageId: id,
    url: `https://example.com/${platform}/${id}`,
  };
}
