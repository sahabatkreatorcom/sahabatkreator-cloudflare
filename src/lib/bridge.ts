// Thin client for the interim bridge service (sahabatkreator.com).
//
// The bridge holds the platform OAuth tokens while our own platform app
// approvals are pending. We only ever store an account *reference* locally;
// there is no platform credential in our D1 for bridge-backed channels.
//
// Contract source: https://sahabatkreator.com/v1/openapi.json (OpenAPI 3.1).

import type { Env } from "../types";

const DEFAULT_BASE = "https://sahabatkreator.com";

export interface BridgeAccount {
  id: string;
  platform: string;
  platformAccountId: string | null;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  isConnected: boolean;
  needsReconnect: boolean;
  lastSyncedAt: string | null;
  lastError: string | null;
  tokenExpiresAt: string | null;
  hasRefreshToken: boolean;
  createdAt: string;
  isBridge: boolean;
}

export interface BridgeAsset {
  id: string;
  name: string;
  username: string | null;
  picture: string | null;
  hasInstagram: boolean;
  isPersonal: boolean;
}

export type BridgeConnectResult =
  | { kind: "account"; accountId: string }
  | { kind: "pending"; pendingId: string; assets: BridgeAsset[] };

export class BridgeError extends Error {
  status: number;
  code: string;
  retryAfter: number | null;
  scope: string | null;
  meta: Record<string, unknown>;

  constructor(args: {
    status: number;
    code: string;
    message: string;
    retryAfter?: number | null;
    scope?: string | null;
    meta?: Record<string, unknown>;
  }) {
    super(args.message);
    this.name = "BridgeError";
    this.status = args.status;
    this.code = args.code;
    this.retryAfter = args.retryAfter ?? null;
    this.scope = args.scope ?? null;
    this.meta = args.meta ?? {};
  }
}

/** Platform identifiers accepted by the bridge's /v1/accounts/{platform} routes. */
export const BRIDGE_PLATFORMS = [
  "instagram",
  "instagram_standalone",
  "facebook",
  "threads",
  "tiktok",
  "youtube",
  "pinterest",
  "linkedin",
  "linkedin_org",
  "bluesky",
  "google_business",
] as const;

export function bridgeConfigured(env: Env): boolean {
  return Boolean(env.BRIDGE_API_KEY);
}

function baseUrl(env: Env): string {
  return (env.BRIDGE_BASE_URL || DEFAULT_BASE).replace(/\/$/, "");
}

function newIdempotencyKey(): string {
  return `skbridge_${crypto.randomUUID().replace(/-/g, "")}`;
}

/** Single request path for every bridge call: auth, error mapping, retry hints. */
async function request<T>(
  env: Env,
  path: string,
  init: { method?: string; body?: unknown; idempotent?: boolean } = {},
): Promise<T> {
  if (!env.BRIDGE_API_KEY) throw new BridgeError({
    status: 503,
    code: "bridge_not_configured",
    message: "Bridge belum dikonfigurasi (BRIDGE_API_KEY kosong).",
  });

  const headers: Record<string, string> = {
    Authorization: `Bearer ${env.BRIDGE_API_KEY}`,
    "X-API-Key": env.BRIDGE_API_KEY,
    Accept: "application/json",
  };
  let body: string | undefined;
  if (init.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(init.body);
  }
  if (init.idempotent) headers["Idempotency-Key"] = newIdempotencyKey();

  let res: Response;
  try {
    res = await fetch(`${baseUrl(env)}${path}`, {
      method: init.method ?? "GET",
      headers,
      body,
    });
  } catch (err) {
    throw new BridgeError({
      status: 502,
      code: "bridge_unreachable",
      message: `Bridge tidak dapat dijangkau: ${(err as Error).message}`,
    });
  }

  const text = await res.text();
  let data: any = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    throw new BridgeError({
      status: res.status,
      code: data?.code ?? `http_${res.status}`,
      message: data?.message ?? `Bridge mengembalikan ${res.status}.`,
      retryAfter: Number(res.headers.get("Retry-After") || 0) || null,
      scope: data?.meta?.scope ?? null,
      meta: data?.meta ?? {},
    });
  }

  return data as T;
}

// ─── Accounts / OAuth ──────────────────────────────────────────────────────

export async function bridgeAccounts(env: Env): Promise<BridgeAccount[]> {
  const data = await request<{ accounts: BridgeAccount[] }>(env, "/v1/accounts");
  return data.accounts ?? [];
}

export async function bridgeAuthorize(
  env: Env,
  platform: string,
  redirect: string,
): Promise<{ authorizeUrl: string; state: string }> {
  const path = `/v1/accounts/${encodeURIComponent(platform)}/authorize?redirect=${encodeURIComponent(redirect)}`;
  const data = await request<{ authorizeUrl: string }>(env, path);
  const url = new URL(data.authorizeUrl);
  const state = url.searchParams.get("state");
  if (!state) throw new BridgeError({
    status: 502,
    code: "bridge_state_missing",
    message: "Bridge tidak mengembalikan state OAuth.",
  });
  return { authorizeUrl: data.authorizeUrl, state };
}

export async function bridgeConnect(
  env: Env,
  platform: string,
  code: string,
): Promise<BridgeConnectResult> {
  const data = await request<Record<string, any>>(
    env,
    `/v1/accounts/${encodeURIComponent(platform)}/connect`,
    { method: "POST", body: { code }, idempotent: true },
  );
  if (data?.accountId) return { kind: "account", accountId: data.accountId as string };
  if (data?.pendingId) {
    return { kind: "pending", pendingId: data.pendingId as string, assets: data.assets ?? [] };
  }
  throw new BridgeError({
    status: 502,
    code: "bridge_connect_unexpected",
    message: "Respons connect bridge tidak dikenal.",
  });
}

export async function bridgePending(env: Env, pendingId: string): Promise<BridgeAsset[]> {
  const data = await request<{ assets?: BridgeAsset[] }>(
    env,
    `/v1/accounts/pending/${encodeURIComponent(pendingId)}`,
  );
  return data.assets ?? [];
}

export async function bridgeSelect(
  env: Env,
  pendingId: string,
  assetId: string,
): Promise<{ ok: boolean; username: string }> {
  return request(env, `/v1/accounts/pending/${encodeURIComponent(pendingId)}/select`, {
    method: "POST",
    body: { assetId },
    idempotent: true,
  });
}

// ─── Media / publishing ────────────────────────────────────────────────────

export async function bridgeImportMedia(
  env: Env,
  url: string,
  name?: string,
): Promise<string> {
  const data = await request<{ media: { id: string } }>(env, "/v1/media/import", {
    method: "POST",
    body: { url, name: name ?? url.split("/").pop()?.slice(0, 200) ?? "media" },
    idempotent: true,
  });
  if (!data?.media?.id) throw new BridgeError({
    status: 502,
    code: "bridge_media_unexpected",
    message: "Bridge tidak mengembalikan media id.",
  });
  return data.media.id;
}

export interface BridgePostItem {
  socialAccountId: string;
  content: string;
  hashtags?: string[];
  firstComment?: string;
  mediaIds?: string[];
  platformSettings?: Record<string, unknown>;
}

export async function bridgeCreatePost(
  env: Env,
  content: string,
  items: BridgePostItem[],
): Promise<string> {
  const data = await request<{ postGroupId: string }>(env, "/v1/posts", {
    method: "POST",
    body: { content, items, timezone: "Asia/Jakarta" },
    idempotent: true,
  });
  if (!data?.postGroupId) throw new BridgeError({
    status: 502,
    code: "bridge_post_unexpected",
    message: "Bridge tidak mengembalikan postGroupId.",
  });
  return data.postGroupId;
}

export async function bridgePublishPost(
  env: Env,
  postGroupId: string,
): Promise<{
  ok: boolean;
  queued: number;
  published: number;
  processing: number;
  deferred?: number;
  failed: number;
}> {
  return request(env, `/v1/posts/${encodeURIComponent(postGroupId)}/publish`, {
    method: "POST",
    idempotent: true,
  });
}

/** Human-facing message for the errors an operator is likely to see. */
export function bridgeErrorText(err: unknown): string {
  if (err instanceof BridgeError) {
    switch (err.code) {
      case "feature_locked":
        return "Bridge: fitur ini tidak termasuk paket service (butuh Business+ / api_write).";
      case "insufficient_scope":
        return `Bridge: API key tidak punya scope yang diperlukan (${String(err.meta?.required ?? "api_write")}).`;
      case "invalid_api_key":
      case "missing_api_key":
        return "Bridge: API key tidak valid atau tidak dikirim.";
      case "rate_limited":
        return `Bridge: kuota permintaan habis, coba lagi dalam ${err.retryAfter ?? 30} detik.`;
      case "bridge_not_configured":
        return "Bridge belum dikonfigurasi di Worker.";
      default:
        return err.message;
    }
  }
  return (err as Error)?.message ?? "Bridge error";
}
