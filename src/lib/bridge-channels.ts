// Bridge-backed channel helpers.
//
// The bridge owns platform OAuth tokens. Our D1 stores only a reference to the
// bridge account, so from the rest of the app a bridged channel behaves like a
// normal channel (same quota, same publish result shape) without ever holding
// a platform secret.

import type { Env } from "../types";
import { all, one, run } from "./db";
import { requireQuota } from "./limits";
import {
  BRIDGE_PLATFORMS,
  bridgeAccounts,
  bridgeCreatePost,
  bridgeErrorText,
  bridgeImportMedia,
  bridgePublishPost,
  type BridgeAccount,
  type BridgePostItem,
} from "./bridge";
import type { PublishResult } from "./social/types";

const BRIDGE_STATE_PREFIX = "bridge:";

/** Human labels for the bridge's platform ids (which are not all local ids). */
const BRIDGE_LABELS: Record<string, string> = {
  instagram: "Instagram (Facebook Page)",
  instagram_standalone: "Instagram (direct login)",
  facebook: "Facebook Page",
  threads: "Threads",
  tiktok: "TikTok",
  youtube: "YouTube",
  pinterest: "Pinterest",
  linkedin: "LinkedIn",
  linkedin_org: "LinkedIn Company Page",
  bluesky: "Bluesky",
  google_business: "Google Business Profile",
};

export function isBridgePlatform(value: string): value is (typeof BRIDGE_PLATFORMS)[number] {
  return (BRIDGE_PLATFORMS as readonly string[]).includes(value);
}

/** The bridge distinguishes two Instagram/LinkedIn paths we keep as one local platform. */
export function bridgePlatformToLocal(platform: string): string {
  if (platform === "instagram_standalone") return "instagram";
  if (platform === "linkedin_org") return "linkedin";
  return platform;
}

export function bridgePlatformLabel(platform: string): string {
  return BRIDGE_LABELS[platform] ?? platform;
}

export function bridgeStatePlatform(platform: string): string {
  return `${BRIDGE_STATE_PREFIX}${platform}`;
}

export function platformFromBridgeState(value: string): string | null {
  return value.startsWith(BRIDGE_STATE_PREFIX) ? value.slice(BRIDGE_STATE_PREFIX.length) : null;
}

function normalizeUsername(value: string | null | undefined): string {
  return (value ?? "").trim().replace(/^@/, "").toLowerCase();
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

function providerAccountId(account: BridgeAccount): string {
  return account.platformAccountId || account.id;
}

/**
 * An account the tenant already has is an update,
 * not a new channel. Checked before any bridge write so a quota failure never
 * leaves a half-connected workspace.
 */
export async function assertBridgeSlot(
  env: Env,
  tenantId: string,
  accountIds: string[],
  options: { checkQuota?: boolean } = {},
): Promise<string[]> {
  const fresh = unique(accountIds);
  if (!fresh.length || options.checkQuota === false) return fresh;

  const rows = await all<{ provider_account_id: string | null }>(
    env.DB,
    `SELECT provider_account_id FROM channels WHERE tenant_id = ?`,
    tenantId,
  );
  const known = new Set(rows.map((row) => row.provider_account_id));
  const unknown = fresh.filter((id) => !known.has(id));
  if (unknown.length) await requireQuota(env, tenantId, "channels", unknown.length);
  return unknown;
}

/** Insert or refresh one bridge account as a local channel. No token is stored. */
export async function upsertBridgeChannel(
  env: Env,
  tenantId: string,
  account: BridgeAccount,
  options: { checkQuota?: boolean } = {},
): Promise<string> {
  const platform = bridgePlatformToLocal(account.platform);
  const accountId = providerAccountId(account);
  const usable = account.isConnected && !account.needsReconnect;
  const health = usable ? "healthy" : "error";
  const healthReason = usable
    ? null
    : account.lastError || "Akun bridge perlu dihubungkan ulang.";

  await assertBridgeSlot(env, tenantId, [accountId], options);

  const existing = await one<{ id: string }>(
    env.DB,
    `SELECT id FROM channels
     WHERE tenant_id = ? AND platform = ? AND provider_account_id = ?`,
    tenantId,
    platform,
    accountId,
  );

  if (existing) {
    await run(
      env.DB,
      `UPDATE channels SET platform = ?, provider_account_id = ?, username = ?, display_name = ?,
         avatar_url = ?, access_token = NULL, refresh_token = NULL, token_expires_at = ?,
         scopes = NULL, page_id = NULL, is_active = 1, health = ?, health_reason = ?,
         can_publish = ?, can_message = 0, is_demo = 0, last_sync_at = datetime('now'),
         is_bridge = 1, bridge_account_id = ?
       WHERE id = ?`,
      platform,
      accountId,
      account.username ?? null,
      account.displayName ?? null,
      account.avatarUrl ?? null,
      account.tokenExpiresAt ?? null,
      health,
      healthReason,
      usable ? 1 : 0,
      account.id,
      existing.id,
    );
    return existing.id;
  }

  const id = `chn_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  await run(
    env.DB,
    `INSERT INTO channels (id, tenant_id, platform, provider_account_id, username, display_name,
       avatar_url, access_token, refresh_token, token_expires_at, scopes, page_id, is_active,
       health, health_reason, can_publish, can_message, webhook_subscribed, is_demo,
       last_sync_at, is_bridge, bridge_account_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, NULL, 1, ?, ?, ?, 0, 0, 0,
       datetime('now'), 1, ?)`,
    id,
    tenantId,
    platform,
    accountId,
    account.username ?? null,
    account.displayName ?? null,
    account.avatarUrl ?? null,
    account.tokenExpiresAt ?? null,
    health,
    healthReason,
    usable ? 1 : 0,
    account.id,
  );
  return id;
}

function matchBridgeAccount(
  accounts: BridgeAccount[],
  platform: string,
  accountIdOrUsername: string,
): BridgeAccount | null {
  const local = bridgePlatformToLocal(platform);
  const wanted = normalizeUsername(accountIdOrUsername);
  return (
    accounts.find(
      (account) =>
        bridgePlatformToLocal(account.platform) === local &&
        (account.id === accountIdOrUsername ||
          (wanted.length > 0 && normalizeUsername(account.username) === wanted)),
    ) ?? null
  );
}

/** Used by the OAuth callback and by the asset picker. */
export async function connectBridgeAccount(
  env: Env,
  tenantId: string,
  bridgePlatform: string,
  accountIdOrUsername: string,
): Promise<string> {
  const accounts = await bridgeAccounts(env);
  const account = matchBridgeAccount(accounts, bridgePlatform, accountIdOrUsername);
  if (!account) {
    throw new Error("Akun bridge belum muncul di daftar. Coba hubungkan ulang channel ini.");
  }
  return upsertBridgeChannel(env, tenantId, account);
}

function urlFor(env: Env, value: string): string {
  if (/^https?:\/\//i.test(value)) return value;
  const base = (env.APP_URL || "http://localhost:8787").replace(/\/$/, "");
  return `${base}${value.startsWith("/") ? "" : "/"}${value}`;
}

function mediaName(value: string): string {
  try {
    return decodeURIComponent(value.split("/").pop() ?? "media").slice(0, 200) || "media";
  } catch {
    return (value.split("/").pop() ?? "media").slice(0, 200) || "media";
  }
}

function publishError(err: unknown): Error & { status?: number } {
  const source = err as { status?: number; message?: string };
  const wrapped = new Error(bridgeErrorText(err)) as Error & { status?: number };
  wrapped.status = source?.status;
  return wrapped;
}

/** Publish through the bridge instead of calling the platform directly. */
export async function publishViaBridge(
  env: Env,
  _tenantId: string,
  channel: { bridge_account_id?: string | null; platform: string },
  input: { content: string; media: Array<{ url: string; type: string }>; options?: Record<string, unknown> },
): Promise<PublishResult> {
  const accountId = channel.bridge_account_id;
  if (!accountId) return { ok: false, error: "Channel bridge belum memiliki akun tujuan." };

  try {
    const mediaIds: string[] = [];
    for (const item of input.media ?? []) {
      if (!item?.url) continue;
      mediaIds.push(await bridgeImportMedia(env, urlFor(env, item.url), mediaName(item.url)));
    }

    const options = input.options ?? {};
    const item: BridgePostItem = {
      socialAccountId: accountId,
      content: input.content,
      mediaIds,
    };
    if (Array.isArray(options.hashtags)) {
      item.hashtags = options.hashtags.map(String).filter(Boolean);
    }
    if (typeof options.firstComment === "string" && options.firstComment.trim()) {
      item.firstComment = options.firstComment;
    }
    if (options.platformSettings && typeof options.platformSettings === "object") {
      item.platformSettings = options.platformSettings as Record<string, unknown>;
    }

    const postGroupId = await bridgeCreatePost(env, input.content, [item]);
    const published = await bridgePublishPost(env, postGroupId);
    const sent =
      Number(published.published ?? 0) +
      Number(published.queued ?? 0) +
      Number(published.processing ?? 0) +
      Number(published.deferred ?? 0);
    const failed = Number(published.failed ?? 0);

    if (!published.ok || failed > 0 || sent === 0) {
      return {
        ok: false,
        externalPostId: postGroupId,
        error: `Bridge publish: ${sent} masuk antrean, ${failed} gagal.`,
        retryable: failed > 0,
      };
    }

    return { ok: true, externalPostId: postGroupId };
  } catch (err) {
    throw publishError(err);
  }
}
