// Cloudflare Queue consumer — the async backbone.
//
// Webhooks are acknowledged in milliseconds and processed here; scheduled posts
// are published here; agent replies are generated here so a slow model never
// blocks an inbound webhook.

import type { Env, JobMessage } from "./types";
import { all, one, run } from "./lib/db";
import { ingestIncomingMessage, parseMetaPayload, parseWhatsAppPayload, parseXPayload } from "./lib/webhooks";
import { publishPost } from "./lib/publisher";
import { executeAgentReply } from "./lib/agentRunner";
import { runFlowsForMessage } from "./lib/flows";
import { ensureFreshChannel } from "./lib/social";
import { alertError } from "./lib/alert";
import type { Tenant, Channel } from "./types";

export async function handleQueue(batch: MessageBatch<JobMessage>, env: Env): Promise<void> {
  for (const message of batch.messages) {
    try {
      await handleJob(env, message.body);
      message.ack();
    } catch (err) {
      console.error("job_failed", message.body?.type, (err as Error).message);

      // A job that keeps failing ends up in the DLQ, where nothing looks at it.
      // Alerting here is the only way an operator finds out before a customer
      // does. `alert()` dedupes, so a hot loop reports once, not per message.
      void alertError(env, err, { path: `queue:${message.body?.type ?? "unknown"}` }).catch(
        () => undefined,
      );

      message.retry({ delaySeconds: Math.min(60, 5 * message.attempts) });
    }
  }
}

async function handleJob(env: Env, job: JobMessage): Promise<void> {
  switch (job.type) {
    case "process_webhook":
      return processWebhookJob(env, job.eventRowId);
    case "agent_reply":
      return agentReplyJob(env, job.tenantId, job.conversationId);
    case "publish_post":
      return publishPostJob(env, job.tenantId, job.postId);
    case "refresh_tokens":
      return refreshTokensJob(env, job.tenantId);
    default:
      return;
  }
}

async function processWebhookJob(env: Env, eventRowId: string): Promise<void> {
  const row = await one<any>(env.DB, `SELECT * FROM webhook_events WHERE id = ?`, eventRowId);
  if (!row || row.status === "processed") return;

  let payload: any;
  try {
    payload = JSON.parse(row.payload);
  } catch {
    await run(
      env.DB,
      `UPDATE webhook_events SET status='failed', error='invalid_json' WHERE id = ?`,
      eventRowId,
    );
    return;
  }

  const kind = String(row.event_type ?? "");
  const messages = kind.startsWith("whatsapp")
    ? parseWhatsAppPayload(payload)
    : kind.startsWith("x.")
      ? parseXPayload(payload)
      : parseMetaPayload(payload);

  let processed = 0;

  for (const msg of messages) {
    const result = await ingestIncomingMessage(env, msg);
    if (!result.ok) {
      console.warn("ingest_skipped", result.reason);
      continue;
    }
    processed++;

    if (result.duplicate || !result.tenantId || !result.conversationId) continue;

    const convo = await one<any>(
      env.DB,
      `SELECT ai_enabled, contact_id FROM conversations WHERE id = ? AND tenant_id = ?`,
      result.conversationId,
      result.tenantId,
    );

    // Flows run first: an automation that answers takes precedence over the
    // generic AI auto-reply, so a customer never gets two responses.
    let flowHandled = false;
    try {
      const outcome = await runFlowsForMessage(env, {
        tenantId: result.tenantId,
        conversationId: result.conversationId,
        contactId: convo?.contact_id ?? null,
        platform: msg.platform,
        text: msg.text,
      });
      flowHandled = outcome.handled;
    } catch (err) {
      console.error("flow_run_failed", (err as Error).message);
    }

    if (!flowHandled && convo?.ai_enabled) {
      await env.JOBS.send({
        type: "agent_reply",
        conversationId: result.conversationId,
        tenantId: result.tenantId,
        messageId: result.messageId ?? "",
      });
    }
  }

  await run(
    env.DB,
    `UPDATE webhook_events SET status='processed', processed_at=datetime('now'), attempts=attempts+1
     WHERE id = ?`,
    eventRowId,
  );
}

async function agentReplyJob(env: Env, tenantId: string, conversationId: string): Promise<void> {
  const agent = await one<any>(
    env.DB,
    `SELECT id, auto_reply, is_active FROM agents WHERE tenant_id = ? AND is_active = 1 LIMIT 1`,
    tenantId,
  );
  // auto_reply = 0 means "draft only": the agent runs when a human asks, not on its own.
  if (!agent || !agent.auto_reply) return;

  await executeAgentReply(env, tenantId, conversationId);
}

async function publishPostJob(env: Env, tenantId: string, postId: string): Promise<void> {
  const tenant = await one<Tenant>(env.DB, `SELECT * FROM tenants WHERE id = ?`, tenantId);
  if (!tenant) return;
  await publishPost(env, tenant, postId);
}

/** Refreshes OAuth tokens that are about to expire (runs daily via cron). */
async function refreshTokensJob(env: Env, tenantId: string): Promise<void> {
  const tenant = await one<Tenant>(env.DB, `SELECT * FROM tenants WHERE id = ?`, tenantId);
  if (!tenant) return;

  const channels = await all<Channel>(
    env.DB,
    `SELECT * FROM channels WHERE tenant_id = ? AND is_active = 1 AND is_demo = 0
       AND token_expires_at IS NOT NULL
       AND datetime(token_expires_at) <= datetime('now','+2 days')`,
    tenantId,
  );

  for (const channel of channels) {
    await ensureFreshChannel(env, tenant, channel);
  }
}
