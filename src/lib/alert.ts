// Error alerting to Telegram.
//
// The operator turns this on from the console (bot token + chat id, stored in
// `platform_integrations`). When it is off, every function here is a no-op — the
// worker must never fail because alerting is unavailable.
//
// Two safeguards, because an alerting channel that spams is an alerting channel
// that gets muted:
//   1. Fingerprint dedupe — the same error signature is reported at most once
//      per `DEDUPE_MINUTES`.
//   2. A hard cap of `MAX_PER_WINDOW` messages per `WINDOW_MINUTES`, so a total
//      outage that produces a different error on every request cannot flood the
//      chat.
//
// Both counters reuse `audit_log` (action = 'alert.sent'), the same trick
// `throttle.ts` uses — no extra storage, no extra binding.

import type { Env } from "../types";
import { one } from "./db";
import { sha256 } from "./crypto";
import { loadIntegration } from "./integrations";

const TIMEOUT_MS = 8_000;
const DEDUPE_MINUTES = 10;
const WINDOW_MINUTES = 5;
const MAX_PER_WINDOW = 20;

export type AlertLevel = "error" | "warn" | "info";

export interface AlertInput {
  title: string;
  detail?: string;
  level?: AlertLevel;
  /** Request path or job type, so the operator knows where it came from. */
  path?: string;
  requestId?: string;
}

const LEVEL_ICON: Record<AlertLevel, string> = {
  error: "🔴",
  warn: "🟠",
  info: "🔵",
};

export type SendResult =
  | { ok: true }
  | { ok: false; error: string; message: string; skipped?: boolean };

/** Raw Telegram send. Exposed so the console's "send test" button can use it. */
export async function sendTelegram(env: Env, text: string): Promise<SendResult> {
  const integration = await loadIntegration(env, "telegram");
  const token = integration.secret.botToken;
  const chatId = integration.config.chatId;

  if (!token || !chatId) {
    return {
      ok: false,
      skipped: true,
      error: "telegram_not_configured",
      message: "Integrasi Telegram belum diatur. Atur di Konsol Admin → Integrasi.",
    };
  }

  let res: Response;
  try {
    res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        disable_web_page_preview: true,
        // No parse_mode: alert bodies contain user-controlled text, and HTML or
        // Markdown escaping is exactly the kind of thing that breaks a message
        // precisely when something is already wrong.
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    return {
      ok: false,
      error: "telegram_transport_failed",
      message: (err as Error).message || "Tidak bisa menghubungi Telegram.",
    };
  }

  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const payload = (await res.json()) as { description?: string };
      detail = payload.description ?? detail;
    } catch {
      /* not JSON */
    }
    return { ok: false, error: `telegram_${res.status}`, message: detail };
  }

  return { ok: true };
}

/** Message body — plain text, newest information first. */
export function formatAlert(env: Env, input: AlertInput): string {
  const level = input.level ?? "error";
  const lines = [
    `${LEVEL_ICON[level]} ${env.APP_NAME ?? "SahabatKreator"} — ${input.title}`,
    "",
  ];

  if (input.path) lines.push(`Lokasi: ${input.path}`);
  if (input.requestId) lines.push(`Request: ${input.requestId}`);
  if (input.path || input.requestId) lines.push("");

  if (input.detail) {
    // Telegram rejects messages over 4096 characters; leave room for the header.
    const trimmed = input.detail.length > 2500 ? `${input.detail.slice(0, 2500)}…` : input.detail;
    lines.push(trimmed);
  }

  lines.push("", new Date().toISOString().replace("T", " ").slice(0, 19) + " UTC");
  return lines.join("\n");
}

/**
 * Report a problem. Never throws, never blocks the caller for long — wrap the
 * call in `waitUntil` where possible.
 */
export async function alert(env: Env, input: AlertInput): Promise<boolean> {
  try {
    const integration = await loadIntegration(env, "telegram");
    if (!integration.enabled || !integration.secret.botToken || !integration.config.chatId) {
      return false;
    }

    const fingerprint = (await sha256(`${input.title}|${(input.detail ?? "").slice(0, 200)}`)).slice(0, 32);

    const recent = await one<{ c: number }>(
      env.DB,
      `SELECT COUNT(*) AS c FROM audit_log
       WHERE action = 'alert.sent' AND target = ? AND created_at >= datetime('now', ?)`,
      fingerprint,
      `-${DEDUPE_MINUTES} minutes`,
    );
    if ((recent?.c ?? 0) > 0) return false;

    const burst = await one<{ c: number }>(
      env.DB,
      `SELECT COUNT(*) AS c FROM audit_log
       WHERE action = 'alert.sent' AND created_at >= datetime('now', ?)`,
      `-${WINDOW_MINUTES} minutes`,
    );
    if ((burst?.c ?? 0) >= MAX_PER_WINDOW) return false;

    const result = await sendTelegram(env, formatAlert(env, input));
    if (!result.ok) {
      // Deliberately not audited: a failing alert must not itself become load.
      console.warn("alert_failed", result.error, result.message);
      return false;
    }

    // The counter row is what makes dedupe work; it is not an audit of the error
    // itself (that is already in the log line above).
    await env.DB.prepare(
      `INSERT INTO audit_log (id, tenant_id, user_id, action, target, meta, ip)
       VALUES (?, NULL, NULL, 'alert.sent', ?, ?, NULL)`,
    )
      .bind(`aud_${crypto.randomUUID()}`, fingerprint, JSON.stringify({ title: input.title, level: input.level ?? "error" }))
      .run()
      .catch(() => undefined);

    return true;
  } catch (err) {
    console.warn("alert_threw", (err as Error).message);
    return false;
  }
}

/** Convenience wrapper for exception handlers. */
export function alertError(env: Env, err: unknown, context: { path?: string; requestId?: string } = {}) {
  const error = err instanceof Error ? err : new Error(String(err));
  return alert(env, {
    level: "error",
    title: error.name && error.name !== "Error" ? error.name : "Unhandled error",
    detail: `${error.message}\n\n${(error.stack ?? "").split("\n").slice(0, 8).join("\n")}`.trim(),
    path: context.path,
    requestId: context.requestId,
  });
}
