import { Hono } from "hono";
import type { Env } from "../types";
import { hmacHex, safeEqualString, sha256 } from "../lib/crypto";
import { run, one } from "../lib/db";
import {
  parseMetaPayload,
  parseWhatsAppPayload,
  parseXPayload,
} from "../lib/webhooks";

const webhooks = new Hono<{ Bindings: Env }>();

/** Meta/WhatsApp subscription handshake. */
function verifyChallenge(c: any): Response {
  const mode = c.req.query("hub.mode");
  const token = c.req.query("hub.verify_token");
  const challenge = c.req.query("hub.challenge");
  const expected = c.env.META_VERIFY_TOKEN || c.env.WHATSAPP_VERIFY_TOKEN;

  if (mode === "subscribe" && token && expected && safeEqualString(token, expected)) {
    return new Response(challenge ?? "", { status: 200, headers: { "Content-Type": "text/plain" } });
  }
  return new Response("Forbidden", { status: 403 });
}

webhooks.get("/meta", verifyChallenge);
webhooks.get("/whatsapp", verifyChallenge);

async function storeEvent(
  env: Env,
  payload: any,
  raw: string,
  eventType: string,
): Promise<string> {
  const id = String(payload?.id ?? payload?.event_id ?? (await sha256(raw)));
  try {
    await run(
      env.DB,
      `INSERT INTO webhook_events (id, tenant_id, event_type, payload, status)
       VALUES (?, NULL, ?, ?, 'pending')`,
      id,
      eventType,
      raw,
    );
  } catch {
    // Duplicate delivery: the primary key already exists.
  }
  return id;
}

webhooks.post("/meta", async (c) => {
  const raw = await c.req.text();
  const secret = c.env.META_APP_SECRET;
  const signature = c.req.header("x-hub-signature-256") ?? "";

  if (!secret) {
    return c.json({ error: "not_configured", message: "META_APP_SECRET belum diset." }, 503);
  }
  if (!signature.startsWith("sha256=") || !safeEqualString(signature.slice(7), await hmacHex(secret, raw))) {
    return c.json({ error: "invalid_signature" }, 401);
  }

  let payload: any;
  try {
    payload = JSON.parse(raw);
  } catch {
    return c.json({ error: "invalid_json" }, 400);
  }

  const eventId = await storeEvent(c.env, payload, raw, `meta.${payload?.object ?? "unknown"}`);

  // Acknowledge in <5s; processing happens in the queue.
  try {
    await c.env.JOBS.send({ type: "process_webhook", eventRowId: eventId });
  } catch {
    // Queue unavailable (local dev): process inline.
    await c.executionCtx.waitUntil(processInline(c.env, eventId, payload, "meta"));
  }

  return c.json({ ok: true });
});

webhooks.post("/whatsapp", async (c) => {
  const raw = await c.req.text();
  const secret = c.env.WHATSAPP_APP_SECRET || c.env.META_APP_SECRET;
  const signature = c.req.header("x-hub-signature-256") ?? "";

  if (!secret) return c.json({ error: "not_configured" }, 503);
  if (!signature.startsWith("sha256=") || !safeEqualString(signature.slice(7), await hmacHex(secret, raw))) {
    return c.json({ error: "invalid_signature" }, 401);
  }

  let payload: any;
  try {
    payload = JSON.parse(raw);
  } catch {
    return c.json({ error: "invalid_json" }, 400);
  }

  const eventId = await storeEvent(c.env, payload, raw, "whatsapp.message");
  try {
    await c.env.JOBS.send({ type: "process_webhook", eventRowId: eventId });
  } catch {
    await c.executionCtx.waitUntil(processInline(c.env, eventId, payload, "whatsapp"));
  }

  return c.json({ ok: true });
});

webhooks.post("/x", async (c) => {
  const raw = await c.req.text();
  const secret = c.env.X_CLIENT_SECRET;
  const signature = c.req.header("x-twitter-webhooks-signature") ?? "";

  if (!secret) return c.json({ error: "not_configured" }, 503);
  if (!safeEqualString(signature, `sha256=${await hmacHex(secret, raw)}`)) {
    return c.json({ error: "invalid_signature" }, 401);
  }

  let payload: any;
  try {
    payload = JSON.parse(raw);
  } catch {
    return c.json({ error: "invalid_json" }, 400);
  }

  const eventId = await storeEvent(c.env, payload, raw, "x.dm");
  try {
    await c.env.JOBS.send({ type: "process_webhook", eventRowId: eventId });
  } catch {
    await c.executionCtx.waitUntil(processInline(c.env, eventId, payload, "x"));
  }

  return c.json({ ok: true });
});

/** X requires a CRC challenge on webhook registration: sha256=base64(HMAC(secret, crc_token)). */
webhooks.get("/x", async (c) => {
  const crc = c.req.query("crc_token");
  if (!crc) return c.text("ok");

  const secret = c.env.X_CLIENT_SECRET;
  if (!secret) return c.json({ error: "not_configured" }, 503);

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(crc));
  const b64 = btoa(String.fromCharCode(...new Uint8Array(sig)));
  return c.json({ response_token: `sha256=${b64}` });
});

/** Fallback path used when Queues are unavailable (local dev). */
async function processInline(env: Env, eventId: string, payload: any, kind: string) {
  const { ingestIncomingMessage } = await import("../lib/webhooks");
  const messages =
    kind === "whatsapp"
      ? parseWhatsAppPayload(payload)
      : kind === "x"
        ? parseXPayload(payload)
        : parseMetaPayload(payload);

  for (const msg of messages) {
    const result = await ingestIncomingMessage(env, msg);
    if (result.ok && result.tenantId && result.conversationId && !result.duplicate) {
      const convo = await one<any>(
        env.DB,
        `SELECT ai_enabled FROM conversations WHERE id = ? AND tenant_id = ?`,
        result.conversationId,
        result.tenantId,
      );
      if (convo?.ai_enabled) {
        await env.JOBS.send({
          type: "agent_reply",
          conversationId: result.conversationId,
          tenantId: result.tenantId,
          messageId: result.messageId ?? "",
        }).catch(() => undefined);
      }
    }
  }

  await run(
    env.DB,
    `UPDATE webhook_events SET status = 'processed', processed_at = datetime('now') WHERE id = ?`,
    eventId,
  );
}

export default webhooks;
