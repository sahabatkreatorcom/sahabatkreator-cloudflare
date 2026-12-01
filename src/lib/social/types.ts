// Runtime provider contracts.
//
// OAuth and account connection are handled by the bridge service. These types
// describe only the publish/send/refresh/webhook surface still used by
// existing direct channels, demo channels and inbox ingestion.

import type { Channel, Env, Tenant } from "../../types";

export interface ProviderContext {
  env: Env;
  tenant: Tenant;
}

export interface RefreshedTokens {
  accessToken?: string;
  refreshToken?: string | null;
  expiresIn?: number;
  scopes?: string[];
}

export interface PublishRequest {
  channel: Channel;
  content: string;
  media: Array<{ url: string; type: string }>;
  options?: Record<string, unknown>;
}

export interface PublishResult {
  ok: boolean;
  externalPostId?: string;
  url?: string;
  error?: string;
  retryable?: boolean;
  /** True when nothing was sent because the channel has no live token. */
  simulated?: boolean;
}

export interface SendRequest {
  channel: Channel;
  /** Platform-side conversation/thread id, or recipient id for DMs. */
  to: string;
  text: string;
  attachments?: Array<{ url: string; type?: string }>;
}

export interface SendResult {
  ok: boolean;
  externalMessageId?: string;
  error?: string;
  retryable?: boolean;
  simulated?: boolean;
}

export interface SocialProvider {
  id: string;
  label: string;
  supportsPublish: boolean;
  supportsInbox: boolean;
  refresh?(ctx: ProviderContext, channel: Channel): Promise<RefreshedTokens>;
  publish(ctx: ProviderContext, req: PublishRequest): Promise<PublishResult>;
  sendMessage?(ctx: ProviderContext, req: SendRequest): Promise<SendResult>;
  /** Verifies the provider's webhook signature against the raw body. */
  verifyWebhook?(ctx: ProviderContext, raw: string, headers: Headers): Promise<boolean>;
}
