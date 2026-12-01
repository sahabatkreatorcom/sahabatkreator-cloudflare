// WhatsApp Cloud API runtime adapter. Messaging only — WhatsApp has no public
// "post" concept, so `supportsPublish` is false.
//
// Account connection is bridge-only. This adapter keeps existing/demo channels
// able to send replies and verifies inbound webhook signatures.

import type { Env } from "../../../types";
import { hmacHex, safeEqualString } from "../../crypto";
import type {
  ProviderContext,
  PublishResult,
  SendResult,
  SocialProvider,
} from "../types";
import { accessToken, jsonFetch } from "./shared";

const GRAPH = "https://graph.facebook.com/v21.0";

export const whatsapp: SocialProvider = {
  id: "whatsapp",
  label: "WhatsApp Business",
  supportsPublish: false,
  supportsInbox: true,

  async publish(): Promise<PublishResult> {
    return {
      ok: false,
      error: "WhatsApp tidak mendukung posting feed. Gunakan untuk pesan langsung.",
    };
  },

  async sendMessage(ctx, req): Promise<SendResult> {
    const token = await accessToken(ctx.env, req.channel);
    const phoneNumberId = req.channel.provider_account_id;
    if (!token || !phoneNumberId) {
      return { ok: false, error: "Phone Number ID atau token belum diset." };
    }

    // WhatsApp accepts free-form text only inside the 24h customer service window.
    try {
      const res = await jsonFetch<any>(`${GRAPH}/${phoneNumberId}/messages`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: req.to.replace(/[^\d]/g, ""),
          type: "text",
          text: { preview_url: true, body: req.text },
        }),
      });
      return { ok: true, externalMessageId: res?.messages?.[0]?.id };
    } catch (err: any) {
      const code = err?.payload?.error?.code;
      if (code === 131047 || code === 131026) {
        return {
          ok: false,
          error: "Di luar jendela 24 jam. Kirim template message yang sudah disetujui Meta.",
        };
      }
      throw err;
    }
  },

  async verifyWebhook(ctx: ProviderContext, raw: string, headers: Headers) {
    const secret = ctx.env.WHATSAPP_APP_SECRET || ctx.env.META_APP_SECRET;
    if (!secret) return false;
    const header = headers.get("x-hub-signature-256") ?? "";
    if (!header.startsWith("sha256=")) return false;
    return safeEqualString(header.slice(7), await hmacHex(secret, raw));
  },
};

/** Verifies a WhatsApp phone number and returns its profile. */
export async function fetchWhatsAppProfile(env: Env, token: string, phoneNumberId: string) {
  return jsonFetch<any>(
    `${GRAPH}/${phoneNumberId}?fields=display_phone_number,verified_name,quality_rating`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
}
