// Token + HTTP helpers shared by the runtime provider adapters.

import type { Env } from "../../types";
import { decryptSecret, encryptSecret } from "../crypto";
import { run } from "../db";
import type { ProviderContext } from "./types";

export async function jsonFetch<T = any>(
  url: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 15000);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const text = await res.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text };
    }
    if (!res.ok) {
      const message =
        data?.error?.message ||
        data?.error_description ||
        data?.message ||
        data?.detail ||
        `HTTP ${res.status}`;
      const err = new Error(message) as Error & { status?: number; payload?: unknown };
      err.status = res.status;
      err.payload = data;
      throw err;
    }
    return data as T;
  } finally {
    clearTimeout(timer);
  }
}

export function formEncode(data: Record<string, string | undefined>): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(data)) if (v !== undefined) params.set(k, v);
  return params.toString();
}

export async function accessToken(env: Env, channel: { access_token: string | null }): Promise<string | null> {
  return decryptSecret(channel.access_token, env.ENCRYPTION_KEY ?? "");
}

export async function refreshToken(env: Env, channel: { refresh_token: string | null }): Promise<string | null> {
  return decryptSecret(channel.refresh_token, env.ENCRYPTION_KEY ?? "");
}

/** Persists fresh tokens on a channel. */
export async function saveTokens(
  ctx: ProviderContext,
  channelId: string,
  tokens: {
    accessToken?: string;
    refreshToken?: string | null;
    expiresIn?: number;
    scopes?: string[];
  },
): Promise<void> {
  const key = ctx.env.ENCRYPTION_KEY ?? "";
  const sets: string[] = [];
  const values: unknown[] = [];

  if (tokens.accessToken) {
    sets.push("access_token = ?");
    values.push(await encryptSecret(tokens.accessToken, key));
  }
  if (tokens.refreshToken !== undefined && tokens.refreshToken !== null) {
    sets.push("refresh_token = ?");
    values.push(await encryptSecret(tokens.refreshToken, key));
  }
  if (tokens.expiresIn) {
    sets.push("token_expires_at = ?");
    values.push(new Date(Date.now() + tokens.expiresIn * 1000).toISOString());
  }
  if (tokens.scopes?.length) {
    sets.push("scopes = ?");
    values.push(tokens.scopes.join(" "));
  }
  if (!sets.length) return;

  sets.push("health = 'healthy'", "health_reason = NULL");
  await run(
    ctx.env.DB,
    `UPDATE channels SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ?`,
    ...values,
    channelId,
    ctx.tenant.id,
  );
}

/** Token is missing, or expires within the next 5 minutes. */
export function needsRefresh(channel: { token_expires_at: string | null }): boolean {
  if (!channel.token_expires_at) return false;
  return new Date(channel.token_expires_at).getTime() - Date.now() < 5 * 60 * 1000;
}

export async function markChannelError(
  ctx: ProviderContext,
  channelId: string,
  reason: string,
): Promise<void> {
  await run(
    ctx.env.DB,
    `UPDATE channels SET health = 'error', health_reason = ? WHERE id = ? AND tenant_id = ?`,
    reason.slice(0, 300),
    channelId,
    ctx.tenant.id,
  );
}

/** Deterministic demo ids so the demo workspace behaves like a real one. */
export function demoId(prefix: string): string {
  return `demo_${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}
