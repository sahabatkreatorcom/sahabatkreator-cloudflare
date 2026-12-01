// Runtime channel adapters.
//
// Account connection is bridge-only. These adapters remain because existing
// direct/demo channels, inbox replies and webhook ingestion still need them.

import type { Channel, Env, Tenant } from "../../types";
import { all, one } from "../db";
import { markChannelError, needsRefresh } from "./http";
import { publishViaBridge } from "../bridge-channels";
import { facebook, instagram, threads } from "./providers/meta";
import { whatsapp } from "./providers/whatsapp";
import { x } from "./providers/x";
import { tiktok } from "./providers/tiktok";
import { linkedin } from "./providers/linkedin";
import type { ProviderContext, PublishResult, SendResult, SocialProvider } from "./types";

const PROVIDERS: Record<string, SocialProvider> = {
  facebook,
  instagram,
  threads,
  whatsapp,
  x,
  tiktok,
  linkedin,
};

export function getProvider(platform: string): SocialProvider | null {
  return PROVIDERS[platform] ?? null;
}

export function contextFor(env: Env, tenant: Tenant): ProviderContext {
  return { env, tenant };
}

export async function ensureFreshChannel(
  env: Env,
  tenant: Tenant,
  channel: Channel,
): Promise<Channel> {
  if (!needsRefresh(channel)) return channel;
  const provider = getProvider(channel.platform);
  if (!provider?.refresh) return channel;

  try {
    const fresh = await provider.refresh(contextFor(env, tenant), channel);
    if (fresh.accessToken) {
      return { ...channel, access_token: fresh.accessToken, token_expires_at: null };
    }
  } catch (err) {
    await markChannelError(contextFor(env, tenant), channel.id, (err as Error).message);
  }
  return channel;
}

export async function publishToChannel(
  env: Env,
  tenant: Tenant,
  channel: Channel,
  input: { content: string; media: Array<{ url: string; type: string }>; options?: Record<string, unknown> },
): Promise<PublishResult> {
  if (!channel.is_active) return { ok: false, error: "Channel sedang nonaktif." };

  const ctx = contextFor(env, tenant);

  // Bridge-backed channels have no local token. Media is imported into the
  // bridge, then the bridge creates and publishes its own post group.
  if (channel.is_bridge) {
    try {
      const result = await publishViaBridge(env, tenant.id, channel, input);
      if (!result.ok) {
        await markChannelError(ctx, channel.id, result.error ?? "publish_failed");
      }
      return result;
    } catch (err: any) {
      const status = err?.status as number | undefined;
      const message = err?.message ?? "Publish bridge gagal";
      await markChannelError(ctx, channel.id, message);
      return { ok: false, error: message, retryable: status === 429 || (status ?? 0) >= 500 };
    }
  }

  const provider = getProvider(channel.platform);
  if (!provider) return { ok: false, error: `Platform ${channel.platform} belum didukung.` };
  if (!provider.supportsPublish) return { ok: false, error: `${provider.label} tidak mendukung posting.` };

  const fresh = await ensureFreshChannel(env, tenant, channel);

  try {
    const result = await provider.publish(ctx, {
      channel: fresh,
      content: input.content,
      media: input.media,
      options: input.options,
    });
    if (!result.ok) {
      await markChannelError(ctx, channel.id, result.error ?? "publish_failed");
    }
    return result;
  } catch (err: any) {
    const status = err?.status as number | undefined;
    const message = err?.message ?? "Publish gagal";
    await markChannelError(ctx, channel.id, message);
    return { ok: false, error: message, retryable: status === 429 || (status ?? 0) >= 500 };
  }
}

export async function sendViaChannel(
  env: Env,
  tenant: Tenant,
  channel: Channel,
  input: { to: string; text: string; attachments?: Array<{ url: string; type?: string }> },
): Promise<SendResult> {
  const provider = getProvider(channel.platform);
  if (!provider?.sendMessage) {
    return { ok: false, error: `Pengiriman pesan untuk ${channel.platform} belum didukung.` };
  }

  const ctx = contextFor(env, tenant);
  const fresh = await ensureFreshChannel(env, tenant, channel);

  try {
    return await provider.sendMessage(ctx, {
      channel: fresh,
      to: input.to,
      text: input.text,
      attachments: input.attachments,
    });
  } catch (err: any) {
    const status = err?.status as number | undefined;
    return {
      ok: false,
      error: err?.message ?? "Gagal mengirim pesan",
      retryable: status === 429 || (status ?? 0) >= 500,
    };
  }
}

export async function channelsFor(db: D1Database, tenantId: string): Promise<Channel[]> {
  return all<Channel>(
    db,
    `SELECT * FROM channels WHERE tenant_id = ? AND is_active = 1 ORDER BY created_at ASC`,
    tenantId,
  );
}

export async function channelById(env: Env, tenantId: string, id: string): Promise<Channel | null> {
  return one<Channel>(
    env.DB,
    `SELECT * FROM channels WHERE id = ? AND tenant_id = ?`,
    id,
    tenantId,
  );
}

export type { PublishResult, SendResult };
