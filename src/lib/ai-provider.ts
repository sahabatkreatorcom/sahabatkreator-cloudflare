// Provider-agnostic chat transport for the agent and content studio.
//
// Operators choose the transport once in /admin. The rest of the app keeps
// calling one function and receives the same `{ text, tokensIn, tokensOut }`
// shape, whether the request goes to Workers AI or an OpenAI-compatible
// /v1/chat/completions endpoint.
//
// Security rule: the API key is only ever read from the Worker secret
// OPENAI_COMPATIBLE_API_KEY. It is never stored in D1 and never returned to UI.

import type { Env } from "../types";
import { one, run } from "./db";

export const AI_PROVIDER_SECRET = "OPENAI_COMPATIBLE_API_KEY";
export const DEFAULT_WORKERS_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";

export type AiProviderKind = "workers_ai" | "openai_compatible";

export interface AiProviderConfig {
  provider: AiProviderKind;
  workersModel: string;
  baseUrl: string;
  openaiModel: string;
  extraHeaders: Record<string, string>;
  timeoutMs: number;
  fallbackWorkers: boolean;
  enabled: boolean;
  apiKeySecret: string;
  hasApiKey: boolean;
  updatedAt: string | null;
}

export interface AiProviderInput {
  provider?: unknown;
  workersModel?: unknown;
  baseUrl?: unknown;
  openaiModel?: unknown;
  extraHeaders?: unknown;
  timeoutMs?: unknown;
  fallbackWorkers?: unknown;
  enabled?: unknown;
}

export interface ChatMessage {
  role: string;
  content: string;
}

export interface ChatResult {
  text: string;
  tokensIn: number;
  tokensOut: number;
  provider: AiProviderKind;
  model: string;
}

export class AiProviderError extends Error {
  status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "AiProviderError";
    this.status = status;
  }
}

const BASE_FALLBACK: Omit<AiProviderConfig, "workersModel" | "hasApiKey" | "updatedAt"> = {
  provider: "workers_ai",
  baseUrl: "",
  openaiModel: "",
  extraHeaders: {},
  timeoutMs: 30000,
  fallbackWorkers: true,
  enabled: true,
  apiKeySecret: AI_PROVIDER_SECRET,
};

function trim(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value.trim() : fallback;
}

/** Keep operator-supplied headers from overriding auth or transport internals. */
const BLOCKED_HEADERS = new Set([
  "authorization",
  "content-length",
  "connection",
  "host",
  "transfer-encoding",
  "upgrade",
]);

export function normaliseExtraHeaders(value: unknown): Record<string, string> {
  if (value == null || value === "") return {};
  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      throw new AiProviderError("Header tambahan harus JSON objek.");
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new AiProviderError("Header tambahan harus JSON objek.");
  }
  const out: Record<string, string> = {};
  for (const [rawKey, rawValue] of Object.entries(parsed as Record<string, unknown>)) {
    const key = rawKey.trim();
    if (!key || BLOCKED_HEADERS.has(key.toLowerCase())) continue;
    if (typeof rawValue !== "string" && typeof rawValue !== "number") {
      throw new AiProviderError(`Nilai header "${key}" harus string.`);
    }
    out[key] = String(rawValue).slice(0, 500);
  }
  return out;
}

/**
 * Normalise a base URL without assuming every provider ends in `/v1`.
 * Accepts origins, `/v1`, Cloudflare AI Gateway's `/openai`, and a full
 * `/chat/completions` URL.
 */
export function normaliseBaseUrl(value: unknown): string {
  const raw = trim(value);
  if (!raw) return "";
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new AiProviderError("Base URL tidak valid.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new AiProviderError("Base URL harus http atau https.");
  }
  if (url.protocol === "http:" && !["localhost", "127.0.0.1", "::1"].includes(url.hostname)) {
    throw new AiProviderError("http hanya diperbolehkan untuk localhost.");
  }
  url.hash = "";
  url.search = "";
  url.pathname = url.pathname.replace(/\/+$/, "");
  if (url.pathname.endsWith("/chat/completions")) {
    url.pathname = url.pathname.replace(/\/chat\/completions$/, "");
  }
  return url.toString().replace(/\/$/, "");
}

export function chatCompletionsUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  const path = url.pathname.replace(/\/+$/, "");
  if (path.endsWith("/chat/completions")) return url.toString();
  if (path.endsWith("/v1") || /(?:^|\/)(openai|compatible)(?:\/|$)/.test(path)) {
    url.pathname = `${path}/chat/completions`;
  } else {
    url.pathname = `${path}/v1/chat/completions`;
  }
  return url.toString();
}

export function validateAiProviderInput(
  input: AiProviderInput,
  current: AiProviderConfig,
): Partial<AiProviderConfig> {
  const patch: Partial<AiProviderConfig> = {};

  if ("provider" in input) {
    const provider = trim(input.provider);
    if (provider !== "workers_ai" && provider !== "openai_compatible") {
      throw new AiProviderError("Provider harus workers_ai atau openai_compatible.");
    }
    patch.provider = provider;
  }

  if ("workersModel" in input) {
    const workersModel = trim(input.workersModel, current.workersModel);
    if (!workersModel || workersModel.length > 200) {
      throw new AiProviderError("Model Workers AI wajib diisi (maks. 200 karakter).");
    }
    patch.workersModel = workersModel;
  }

  if ("baseUrl" in input) {
    patch.baseUrl = normaliseBaseUrl(input.baseUrl);
  }

  if ("openaiModel" in input) {
    patch.openaiModel = trim(input.openaiModel);
  }

  if ("extraHeaders" in input) {
    patch.extraHeaders = normaliseExtraHeaders(input.extraHeaders);
  }

  if ("timeoutMs" in input) {
    const timeoutMs = Number(input.timeoutMs);
    if (!Number.isFinite(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120000) {
      throw new AiProviderError("Timeout harus antara 1000–120000 ms.");
    }
    patch.timeoutMs = Math.round(timeoutMs);
  }

  if ("fallbackWorkers" in input) {
    patch.fallbackWorkers = input.fallbackWorkers === true || input.fallbackWorkers === 1;
  }
  if ("enabled" in input) {
    patch.enabled = input.enabled !== false && input.enabled !== 0;
  }

  const provider = patch.provider ?? current.provider;
  const baseUrl = patch.baseUrl ?? current.baseUrl;
  const openaiModel = patch.openaiModel ?? current.openaiModel;
  if (provider === "openai_compatible") {
    if (!baseUrl) throw new AiProviderError("Base URL wajib untuk provider OpenAI-compatible.");
    if (!openaiModel) throw new AiProviderError("Model wajib untuk provider OpenAI-compatible.");
  }

  return patch;
}

export async function getAiProviderConfig(env: Env): Promise<AiProviderConfig> {
  const row = await one<any>(
    env.DB,
    `SELECT * FROM ai_provider_settings WHERE id = 'default'`,
  ).catch(() => null);

  const base = row
    ? {
        ...BASE_FALLBACK,
        provider: (row.provider === "openai_compatible" ? "openai_compatible" : "workers_ai") as AiProviderKind,
        workersModel: trim(row.workers_model, env.AI_MODEL || DEFAULT_WORKERS_MODEL),
        baseUrl: trim(row.base_url),
        openaiModel: trim(row.openai_model),
        extraHeaders: normaliseExtraHeaders(row.extra_headers),
        timeoutMs: Number(row.timeout_ms) || 30000,
        fallbackWorkers: row.fallback_workers !== 0,
        enabled: row.enabled !== 0,
        apiKeySecret: AI_PROVIDER_SECRET,
        hasApiKey: Boolean(env.OPENAI_COMPATIBLE_API_KEY),
        updatedAt: row.updated_at ?? null,
      }
    : {
        ...BASE_FALLBACK,
        workersModel: env.AI_MODEL || DEFAULT_WORKERS_MODEL,
        hasApiKey: Boolean(env.OPENAI_COMPATIBLE_API_KEY),
        updatedAt: null,
      };

  return base;
}

export async function saveAiProviderConfig(
  env: Env,
  patch: Partial<AiProviderConfig>,
): Promise<AiProviderConfig> {
  const current = await getAiProviderConfig(env);
  const next: AiProviderConfig = { ...current, ...patch };

  await run(
    env.DB,
    `UPDATE ai_provider_settings SET provider = ?, workers_model = ?, base_url = ?,
       openai_model = ?, extra_headers = ?, timeout_ms = ?, fallback_workers = ?,
       enabled = ?, updated_at = datetime('now')
     WHERE id = 'default'`,
    next.provider,
    next.workersModel,
    next.baseUrl || null,
    next.openaiModel || null,
    JSON.stringify(next.extraHeaders),
    next.timeoutMs,
    next.fallbackWorkers ? 1 : 0,
    next.enabled ? 1 : 0,
  );

  return { ...next, updatedAt: new Date().toISOString() };
}

function estimateTokens(messages: ChatMessage[], text: string): { tokensIn: number; tokensOut: number } {
  return {
    tokensIn: Math.ceil(messages.reduce((n, m) => n + m.content.length, 0) / 4),
    tokensOut: Math.ceil(String(text).length / 4),
  };
}

function contentToString(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object") {
          const item = part as Record<string, unknown>;
          return String(item.text ?? item.content ?? "");
        }
        return "";
      })
      .join("");
  }
  if (value && typeof value === "object") return JSON.stringify(value);
  return "";
}

async function callWorkersAi(
  env: Env,
  model: string,
  messages: ChatMessage[],
  temperature: number,
  maxTokens: number,
): Promise<ChatResult> {
  const res: any = await env.AI.run(model as any, {
    messages,
    temperature,
    max_tokens: maxTokens,
  });

  // Workers AI sometimes hands back an already-parsed object when the model
  // emits JSON. Normalise every known shape before the agent parser sees it.
  let text: string;
  if (typeof res === "string") {
    text = res;
  } else if (typeof res?.response === "string") {
    text = res.response;
  } else if (res?.response && typeof res.response === "object") {
    text = JSON.stringify(res.response);
  } else {
    text = contentToString(res?.result?.response ?? res?.choices?.[0]?.message?.content ?? "");
  }
  const tokens = estimateTokens(messages, text);
  return { text, ...tokens, provider: "workers_ai", model };
}

async function callOpenAiCompatible(
  env: Env,
  config: AiProviderConfig,
  messages: ChatMessage[],
  temperature: number,
  maxTokens: number,
): Promise<ChatResult> {
  const key = env.OPENAI_COMPATIBLE_API_KEY;
  if (!key) {
    throw new AiProviderError(
      `Secret ${AI_PROVIDER_SECRET} belum dipasang. Jalankan: wrangler secret put ${AI_PROVIDER_SECRET}`,
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  let res: Response;
  try {
    res = await fetch(chatCompletionsUrl(config.baseUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
        ...config.extraHeaders,
      },
      body: JSON.stringify({
        model: config.openaiModel,
        messages,
        temperature,
        max_tokens: maxTokens,
        stream: false,
      }),
      signal: controller.signal,
    });
  } catch (err) {
    const message = (err as Error)?.name === "AbortError"
      ? `Provider timeout setelah ${config.timeoutMs} ms.`
      : `Gagal menghubungi provider: ${(err as Error).message}`;
    throw new AiProviderError(message);
  } finally {
    clearTimeout(timer);
  }

  const raw = await res.text();
  let data: any = null;
  if (raw) {
    try {
      data = JSON.parse(raw);
    } catch {
      // handled below with a bounded snippet
    }
  }

  if (!res.ok) {
    const detail =
      data?.error?.message ??
      data?.message ??
      raw.slice(0, 300) ??
      `HTTP ${res.status}`;
    throw new AiProviderError(`OpenAI-compatible error (${res.status}): ${detail}`, res.status);
  }

  const text = contentToString(data?.choices?.[0]?.message?.content);
  const usage = data?.usage ?? {};
  const tokensIn = Number(usage.prompt_tokens) || estimateTokens(messages, text).tokensIn;
  const tokensOut = Number(usage.completion_tokens) || estimateTokens(messages, text).tokensOut;
  return { text, tokensIn, tokensOut, provider: "openai_compatible", model: config.openaiModel };
}

/** The single entry point used by the agent, content studio, and summaries. */
export async function chatCompletion(
  env: Env,
  input: {
    model?: string;
    messages: ChatMessage[];
    temperature?: number;
    maxTokens?: number;
  },
): Promise<ChatResult> {
  const config = await getAiProviderConfig(env);
  const temperature = input.temperature ?? 0.4;
  const maxTokens = input.maxTokens ?? 700;

  // Operator kill switch. Callers already degrade gracefully (retrieval-only
  // agent replies, template posts, inbox summary), so a hard error here is
  // safer than silently spending neurons after AI has been turned off.
  if (!config.enabled) {
    throw new AiProviderError("AI sedang dinonaktifkan oleh admin platform.");
  }

  if (config.provider === "openai_compatible" && config.enabled) {
    try {
      return await callOpenAiCompatible(env, config, input.messages, temperature, maxTokens);
    } catch (err) {
      if (!config.fallbackWorkers || !env.AI) throw err;
      const model = input.model || config.workersModel || env.AI_MODEL || DEFAULT_WORKERS_MODEL;
      const result = await callWorkersAi(env, model, input.messages, temperature, maxTokens);
      return { ...result, provider: "workers_ai", model };
    }
  }

  if (!env.AI) {
    throw new AiProviderError("Workers AI binding tidak tersedia.");
  }
  const model = input.model || config.workersModel || env.AI_MODEL || DEFAULT_WORKERS_MODEL;
  return callWorkersAi(env, model, input.messages, temperature, maxTokens);
}

/** Admin "Test connection" — deliberately does not use the fallback. */
export async function testAiProvider(
  env: Env,
  override?: AiProviderInput,
): Promise<{ ok: boolean; provider: AiProviderKind; model: string; latencyMs: number; text: string; tokensIn: number; tokensOut: number }> {
  const current = await getAiProviderConfig(env);
  const config: AiProviderConfig = override
    ? { ...current, ...validateAiProviderInput(override, current) }
    : current;
  const messages: ChatMessage[] = [
    { role: "system", content: "Balas persis satu kata: OK" },
    { role: "user", content: "ping" },
  ];
  const started = Date.now();
  const result =
    config.provider === "openai_compatible"
      ? await callOpenAiCompatible(env, config, messages, 0, 8)
      : await callWorkersAi(env, config.workersModel, messages, 0, 8);

  return {
    ok: true,
    provider: result.provider,
    model: result.model,
    latencyMs: Date.now() - started,
    text: result.text.slice(0, 80),
    tokensIn: result.tokensIn,
    tokensOut: result.tokensOut,
  };
}
