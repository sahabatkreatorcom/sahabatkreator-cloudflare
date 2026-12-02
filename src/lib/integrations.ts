// Operator-configured integrations: outbound email (Resend) and error alerting
// (Telegram).
//
// These are deliberately NOT Worker secrets. The operator rotates a Resend key or
// a bot token from the console, and requiring `wrangler secret put` + a redeploy
// for that is friction that leads to stale, shared credentials. The trade-off is
// that the credential now lives in D1, so it is stored encrypted with
// ENCRYPTION_KEY (AES-GCM, same helper the tenant API keys use) and never
// returned to any API — `publicIntegration` masks it.
//
// If ENCRYPTION_KEY is missing, saving a secret is refused rather than falling
// back to the plaintext path in `encryptSecret`: an operator must not be able to
// silently write an API key in the clear.

import type { Env } from "../types";
import { one, run } from "./db";
import { decryptSecret, encryptSecret, maskSecret } from "./crypto";

export type IntegrationId = "email" | "telegram";

export const INTEGRATION_IDS: IntegrationId[] = ["email", "telegram"];

export class IntegrationError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "IntegrationError";
    this.status = status;
  }
}

interface StoredRow {
  id: string;
  enabled: number;
  config: string;
  secret_enc: string | null;
  updated_at: string;
}

export interface LoadedIntegration {
  id: IntegrationId;
  enabled: boolean;
  /** Non-secret settings, already JSON-parsed. */
  config: Record<string, string>;
  /** Decrypted secrets. Empty object when nothing is stored. */
  secret: Record<string, string>;
  updatedAt: string | null;
}

// ─── Field definitions ──────────────────────────────────────────────────────
//
// `config` = safe to show in the UI. `secret` = write-only.

const EMAIL_CONFIG_KEYS = ["fromAddress", "fromName", "replyTo"] as const;
const EMAIL_SECRET_KEYS = ["apiKey"] as const;
const TELEGRAM_CONFIG_KEYS = ["chatId"] as const;
const TELEGRAM_SECRET_KEYS = ["botToken"] as const;

function keysFor(id: IntegrationId) {
  return id === "email"
    ? { config: EMAIL_CONFIG_KEYS as readonly string[], secret: EMAIL_SECRET_KEYS as readonly string[] }
    : { config: TELEGRAM_CONFIG_KEYS as readonly string[], secret: TELEGRAM_SECRET_KEYS as readonly string[] };
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

// ─── Read ───────────────────────────────────────────────────────────────────

export async function loadIntegration(env: Env, id: IntegrationId): Promise<LoadedIntegration> {
  const row = await one<StoredRow>(
    env.DB,
    `SELECT id, enabled, config, secret_enc, updated_at FROM platform_integrations WHERE id = ?`,
    id,
  );

  if (!row) {
    return { id, enabled: false, config: {}, secret: {}, updatedAt: null };
  }

  let config: Record<string, string> = {};
  try {
    const parsed = JSON.parse(row.config || "{}");
    if (parsed && typeof parsed === "object") {
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === "string") config[k] = v;
      }
    }
  } catch {
    // A corrupted row must not take the worker down; treat it as unconfigured.
    config = {};
  }

  let secret: Record<string, string> = {};
  if (row.secret_enc) {
    const plain = await decryptSecret(row.secret_enc, env.ENCRYPTION_KEY ?? "");
    if (plain) {
      try {
        const parsed = JSON.parse(plain);
        if (parsed && typeof parsed === "object") {
          for (const [k, v] of Object.entries(parsed)) {
            if (typeof v === "string" && v) secret[k] = v;
          }
        }
      } catch {
        secret = {};
      }
    }
  }

  return { id, enabled: !!row.enabled, config, secret, updatedAt: row.updated_at ?? null };
}

// ─── Validation ─────────────────────────────────────────────────────────────

function normaliseConfig(id: IntegrationId, input: Record<string, unknown>, current: Record<string, string>) {
  const next: Record<string, string> = { ...current };

  if (id === "email") {
    if ("fromAddress" in input) {
      const value = String(input.fromAddress ?? "").trim();
      if (value && !EMAIL_RE.test(value)) {
        throw new IntegrationError("Alamat pengirim bukan email yang valid.");
      }
      next.fromAddress = value;
    }
    if ("fromName" in input) next.fromName = String(input.fromName ?? "").trim().slice(0, 80);
    if ("replyTo" in input) {
      const value = String(input.replyTo ?? "").trim();
      if (value && !EMAIL_RE.test(value)) {
        throw new IntegrationError("Alamat reply-to bukan email yang valid.");
      }
      next.replyTo = value;
    }
  }

  if (id === "telegram") {
    if ("chatId" in input) {
      const value = String(input.chatId ?? "").trim();
      // Numeric (groups are negative) or a public @channel.
      if (value && !/^(-?\d+|@[A-Za-z][A-Za-z0-9_]{4,})$/.test(value)) {
        throw new IntegrationError("Chat ID harus angka (grup: negatif) atau @namakanal.");
      }
      next.chatId = value;
    }
  }

  return next;
}

function normaliseSecret(id: IntegrationId, input: Record<string, unknown>, current: Record<string, string>) {
  const next: Record<string, string> = { ...current };

  for (const key of keysFor(id).secret) {
    if (!(key in input)) continue; // omitted = keep what is stored
    const raw = input[key];
    if (raw === null || raw === "") {
      delete next[key]; // explicit empty string clears it
      continue;
    }
    const value = String(raw).trim();

    if (id === "email" && key === "apiKey") {
      if (!value.startsWith("re_")) {
        throw new IntegrationError("API key Resend biasanya diawali `re_`. Periksa kembali.");
      }
    }
    if (id === "telegram" && key === "botToken") {
      if (!/^\d{6,}:[A-Za-z0-9_-]{30,}$/.test(value)) {
        throw new IntegrationError("Format bot token Telegram: <angka>:<35+ karakter>.");
      }
    }
    next[key] = value;
  }

  return next;
}

// ─── Write ──────────────────────────────────────────────────────────────────

export interface SaveIntegrationInput {
  enabled?: unknown;
  config?: Record<string, unknown>;
  secret?: Record<string, unknown>;
}

export async function saveIntegration(
  env: Env,
  id: IntegrationId,
  input: SaveIntegrationInput,
): Promise<LoadedIntegration> {
  const current = await loadIntegration(env, id);
  const config = normaliseConfig(id, input.config ?? {}, current.config);
  const secret = normaliseSecret(id, input.secret ?? {}, current.secret);

  const enabled = "enabled" in input ? !!input.enabled : current.enabled;

  // Enabling something half-configured produces a "saved" banner followed by
  // silent non-delivery, which is the worst of both worlds.
  if (enabled) {
    if (id === "email" && (!secret.apiKey || !config.fromAddress)) {
      throw new IntegrationError("Isi API key Resend dan alamat pengirim sebelum mengaktifkan email.");
    }
    if (id === "telegram" && (!secret.botToken || !config.chatId)) {
      throw new IntegrationError("Isi bot token dan chat ID sebelum mengaktifkan alert Telegram.");
    }
  }

  // Refuse to persist a secret we cannot encrypt. `encryptSecret` degrades to
  // plaintext when no key is set, which is fine for a tenant's own API key in
  // dev but not for a platform-wide credential.
  let secretEnc: string | null = null;
  if (Object.keys(secret).length) {
    if (!env.ENCRYPTION_KEY) {
      throw new IntegrationError(
        "ENCRYPTION_KEY belum dipasang, jadi kredensial tidak bisa disimpan dengan aman. Jalankan `wrangler secret put ENCRYPTION_KEY` dulu.",
        409,
      );
    }
    secretEnc = await encryptSecret(JSON.stringify(secret), env.ENCRYPTION_KEY);
  }

  await run(
    env.DB,
    `INSERT INTO platform_integrations (id, enabled, config, secret_enc, updated_at)
     VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(id) DO UPDATE SET
       enabled = excluded.enabled,
       config = excluded.config,
       secret_enc = excluded.secret_enc,
       updated_at = datetime('now')`,
    id,
    enabled ? 1 : 0,
    JSON.stringify(config),
    secretEnc,
  );

  return { id, enabled, config, secret, updatedAt: new Date().toISOString() };
}

// ─── Public shape (never leaks the secret) ──────────────────────────────────

export function publicIntegration(loaded: LoadedIntegration) {
  const { config, secret } = loaded;
  const hasSecret = Object.keys(secret).length > 0;

  if (loaded.id === "email") {
    return {
      id: loaded.id,
      enabled: loaded.enabled,
      configured: !!(secret.apiKey && config.fromAddress),
      fromAddress: config.fromAddress ?? "",
      fromName: config.fromName ?? "",
      replyTo: config.replyTo ?? "",
      apiKeyMasked: maskSecret(secret.apiKey ?? null),
      hasApiKey: !!secret.apiKey,
      updatedAt: loaded.updatedAt,
    };
  }

  return {
    id: loaded.id,
    enabled: loaded.enabled,
    configured: !!(secret.botToken && config.chatId),
    chatId: config.chatId ?? "",
    botTokenMasked: maskSecret(secret.botToken ?? null),
    hasBotToken: !!secret.botToken,
    updatedAt: loaded.updatedAt,
  };
}

/** Both integrations, for the console. */
export async function integrationStatus(env: Env) {
  const [email, telegram] = await Promise.all([
    loadIntegration(env, "email"),
    loadIntegration(env, "telegram"),
  ]);
  return {
    email: publicIntegration(email),
    telegram: publicIntegration(telegram),
    encryptionAvailable: !!env.ENCRYPTION_KEY,
  };
}
