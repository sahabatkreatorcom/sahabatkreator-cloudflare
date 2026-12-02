// Outbound email via Resend.
//
// Everything here is best-effort by design: a password reset must not 500
// because the mail provider is down or because the operator has not filled in
// the integration form yet. Callers get a structured result and decide what to
// tell the user.
//
// Credentials come from `platform_integrations` (see integrations.ts), so no
// redeploy is needed to rotate the key.

import type { Env } from "../types";
import { loadIntegration } from "./integrations";

const RESEND_ENDPOINT = "https://api.resend.com/emails";
const TIMEOUT_MS = 10_000;

export interface SendEmailInput {
  to: string;
  subject: string;
  html: string;
  /** Plain-text alternative. Generated from `html` when omitted. */
  text?: string;
  replyTo?: string;
}

export type SendEmailResult =
  | { ok: true; id: string | null }
  | { ok: false; error: string; message: string; skipped?: boolean };

/** HTML → a readable plain-text body, so a text-only client still gets sense. */
function htmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h1|h2|h3|tr|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export async function sendEmail(env: Env, input: SendEmailInput): Promise<SendEmailResult> {
  const integration = await loadIntegration(env, "email");
  const apiKey = integration.secret.apiKey;
  const fromAddress = integration.config.fromAddress;

  if (!integration.enabled || !apiKey || !fromAddress) {
    return {
      ok: false,
      skipped: true,
      error: "email_not_configured",
      message: "Integrasi email belum aktif. Atur di Konsol Admin → Integrasi.",
    };
  }

  const from = integration.config.fromName
    ? `${integration.config.fromName} <${fromAddress}>`
    : fromAddress;

  const body = {
    from,
    to: [input.to],
    subject: input.subject,
    html: input.html,
    text: input.text ?? htmlToText(input.html),
    ...(input.replyTo ?? integration.config.replyTo
      ? { reply_to: input.replyTo ?? integration.config.replyTo }
      : {}),
  };

  let res: Response;
  try {
    res = await fetch(RESEND_ENDPOINT, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    return {
      ok: false,
      error: "email_transport_failed",
      message: (err as Error).message || "Tidak bisa menghubungi Resend.",
    };
  }

  if (!res.ok) {
    // Resend returns `{ message }` or `{ error: { message } }` depending on the
    // failure class; surface whichever is present.
    let detail = `HTTP ${res.status}`;
    try {
      const payload = (await res.json()) as { message?: string; error?: { message?: string } };
      detail = payload.message ?? payload.error?.message ?? detail;
    } catch {
      /* body was not JSON */
    }
    return { ok: false, error: `resend_${res.status}`, message: detail };
  }

  let id: string | null = null;
  try {
    const payload = (await res.json()) as { id?: string };
    id = payload.id ?? null;
  } catch {
    /* accepted without a body — still a success */
  }

  return { ok: true, id };
}

// ─── Templates ──────────────────────────────────────────────────────────────

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

interface ShellOptions {
  appName: string;
  primaryColor: string;
  title: string;
  bodyHtml: string;
  footer?: string;
}

/** Minimal inline-styled shell — email clients do not load stylesheets. */
function shell({ appName, primaryColor, title, bodyHtml, footer }: ShellOptions): string {
  return `<!doctype html>
<html><body style="margin:0;padding:0;background:#f4f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f9;padding:32px 12px">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:14px;padding:32px">
        <tr><td>
          <div style="font-size:13px;font-weight:700;letter-spacing:.02em;color:${primaryColor};margin-bottom:18px">${escapeHtml(appName)}</div>
          <h1 style="margin:0 0 14px;font-size:20px;line-height:1.3;color:#14161d">${escapeHtml(title)}</h1>
          ${bodyHtml}
        </td></tr>
      </table>
      <div style="max-width:520px;margin:14px auto 0;font-size:11.5px;line-height:1.6;color:#8b90a0;text-align:center">
        ${footer ?? `Email ini dikirim otomatis oleh ${escapeHtml(appName)}.`}
      </div>
    </td></tr>
  </table>
</body></html>`;
}

export function passwordResetEmail(input: {
  appName: string;
  primaryColor: string;
  name: string;
  resetUrl: string;
  expiresMinutes: number;
}): { subject: string; html: string } {
  const { appName, primaryColor, name, resetUrl, expiresMinutes } = input;

  return {
    subject: `Atur ulang password ${appName}`,
    html: shell({
      appName,
      primaryColor,
      title: "Atur ulang password",
      bodyHtml: `
        <p style="margin:0 0 14px;font-size:14px;line-height:1.65;color:#3c4050">
          Halo ${escapeHtml(name)}, kami menerima permintaan untuk mengatur ulang password akun
          ${escapeHtml(appName)} Anda.
        </p>
        <p style="margin:0 0 22px">
          <a href="${escapeHtml(resetUrl)}"
             style="display:inline-block;background:${primaryColor};color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;padding:12px 22px;border-radius:9px">
            Buat password baru
          </a>
        </p>
        <p style="margin:0 0 10px;font-size:12.5px;line-height:1.65;color:#6b7080">
          Tautan berlaku ${expiresMinutes} menit dan hanya bisa dipakai sekali.
          Kalau tombol di atas tidak berfungsi, salin alamat berikut:
        </p>
        <p style="margin:0 0 18px;font-size:12px;line-height:1.6;color:${primaryColor};word-break:break-all">
          ${escapeHtml(resetUrl)}
        </p>
        <p style="margin:0;font-size:12.5px;line-height:1.65;color:#6b7080">
          Tidak merasa meminta ini? Abaikan email ini — password Anda tidak berubah.
        </p>`,
    }),
  };
}

export function testEmail(input: { appName: string; primaryColor: string }): {
  subject: string;
  html: string;
} {
  return {
    subject: `Tes email ${input.appName}`,
    html: shell({
      appName: input.appName,
      primaryColor: input.primaryColor,
      title: "Integrasi email berfungsi",
      bodyHtml: `
        <p style="margin:0 0 12px;font-size:14px;line-height:1.65;color:#3c4050">
          Kalau Anda membaca ini, Resend sudah terhubung dengan benar dan aplikasi bisa
          mengirim email — termasuk tautan atur ulang password.
        </p>
        <p style="margin:0;font-size:12.5px;line-height:1.65;color:#6b7080">
          Dikirim pada ${escapeHtml(new Date().toISOString())}.
        </p>`,
    }),
  };
}
