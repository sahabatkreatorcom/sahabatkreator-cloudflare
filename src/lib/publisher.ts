// Post publisher — the piece that turns a scheduled row into real posts.
//
// Called from three places: the "publish now" route, the queue consumer, and
// the 5-minute cron sweeper. All three go through `publishPost` so the status
// machine stays in one place.

import type { Env, Tenant } from "../types";
import { one, run, parseJson } from "./db";
import { channelById, publishToChannel } from "./social";

export interface PublishTarget {
  channelId?: string;
  platform: string;
  accountId?: string;
}

export interface PlatformResult {
  platform: string;
  channelId: string | null;
  ok: boolean;
  externalPostId?: string;
  url?: string;
  error?: string;
  simulated?: boolean;
}

export interface PublishOutcome {
  status: "published" | "partial" | "failed" | "scheduled";
  results: PlatformResult[];
  publishedAt?: string;
}

export async function publishPost(
  env: Env,
  tenant: Tenant,
  postId: string,
): Promise<PublishOutcome> {
  const post = await one<any>(
    env.DB,
    `SELECT * FROM posts WHERE id = ? AND tenant_id = ?`,
    postId,
    tenant.id,
  );
  if (!post) return { status: "failed", results: [] };

  const targets = parseJson<PublishTarget[]>(post.platforms, []);
  if (!targets.length) {
    await run(
      env.DB,
      `UPDATE posts SET status = 'failed', error = ?, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`,
      "Tidak ada platform tujuan.",
      postId,
      tenant.id,
    );
    return { status: "failed", results: [] };
  }

  await run(
    env.DB,
    `UPDATE posts SET status = 'publishing', error = NULL, updated_at = datetime('now')
     WHERE id = ? AND tenant_id = ?`,
    postId,
    tenant.id,
  );

  const media = parseJson<Array<{ url: string; type: string }>>(post.media, []);
  const results: PlatformResult[] = [];

  for (const target of targets) {
    // Resolve the channel: explicit id, else first matching platform.
    let channel = target.channelId
      ? await channelById(env, tenant.id, target.channelId)
      : await one<any>(
          env.DB,
          `SELECT * FROM channels WHERE tenant_id = ? AND platform = ? AND is_active = 1
           ORDER BY created_at ASC LIMIT 1`,
          tenant.id,
          target.platform,
        );

    if (!channel) {
      results.push({
        platform: target.platform,
        channelId: null,
        ok: false,
        error: "Channel belum terhubung untuk platform ini.",
      });
      continue;
    }

    const result = await publishToChannel(env, tenant, channel, {
      content: post.content,
      media,
      options: {},
    });

    results.push({
      platform: target.platform,
      channelId: channel.id,
      ok: result.ok,
      externalPostId: result.externalPostId,
      url: result.url,
      error: result.error,
      simulated: result.simulated,
    });
  }

  const successCount = results.filter((r) => r.ok).length;
  const status: PublishOutcome["status"] =
    successCount === 0 ? "failed" : successCount === results.length ? "published" : "partial";

  const errorSummary =
    status === "failed"
      ? results.map((r) => `${r.platform}: ${r.error}`).join("; ").slice(0, 500)
      : null;

  await run(
    env.DB,
    `UPDATE posts SET status = ?, results = ?, error = ?, published_at = ?, updated_at = datetime('now')
     WHERE id = ? AND tenant_id = ?`,
    status,
    JSON.stringify(results),
    errorSummary,
    status === "failed" ? null : new Date().toISOString(),
    postId,
    tenant.id,
  );

  return { status, results, publishedAt: status === "failed" ? undefined : new Date().toISOString() };
}

/** Posts whose scheduled time has passed and still need publishing. */
export async function duePosts(env: Env, limit = 25): Promise<Array<{ id: string; tenant_id: string }>> {
  const rows = await env.DB.prepare(
    `SELECT id, tenant_id FROM posts
     WHERE status = 'scheduled' AND scheduled_for IS NOT NULL
       AND datetime(scheduled_for) <= datetime('now')
     ORDER BY scheduled_for ASC LIMIT ?`,
  )
    .bind(limit)
    .all<{ id: string; tenant_id: string }>();
  return rows.results ?? [];
}

/** Posts stuck in `publishing` for over 15 minutes (worker died mid-flight). */
export async function stuckPosts(env: Env, limit = 10) {
  const rows = await env.DB.prepare(
    `SELECT id, tenant_id FROM posts
     WHERE status = 'publishing' AND datetime(updated_at) <= datetime('now','-15 minutes')
     LIMIT ?`,
  )
    .bind(limit)
    .all<{ id: string; tenant_id: string }>();
  return rows.results ?? [];
}
