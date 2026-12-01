// Edge cache helpers built on the Workers Cache API (`caches.default`).
//
// Why not KV: the deploy token has no `Workers KV Storage` scope, and nothing
// here needs globally replicated state. `caches.default` is per-colo, free, and
// needs no binding or extra permission — same reasoning as the README note that
// dropped the unused `CACHE` KV binding.
//
// Scope rule. Only two kinds of data are cached here:
//   1. Immutable content — R2 media, keyed by a unique upload id, never mutated.
//   2. Public, non-user-specific JSON — tenant branding, workspace picker list.
//
// Authenticated payloads are deliberately NOT cached: the cache key would have
// to encode the user, and serving a stale session, role or quota read is a
// correctness bug rather than a performance trade-off. D1 stays the source of
// truth for anything a user can act on.

/**
 * Synthetic origin for cache keys. Requests to this host never leave the
 * Worker, they only exist to give the Cache API a stable, collision-free key.
 */
const KEY_ORIGIN = "https://edge-cache.sahabatkreator.internal";

/** TTLs in seconds, grouped so the numbers are reviewable in one place. */
export const CACHE_TTL = {
  /** Branding is invalidated explicitly on save, so the TTL is only a backstop. */
  branding: 300,
  /** Workspace picker list — changes rarely, safe to hold for two minutes. */
  workspaces: 120,
} as const;

/**
 * `caches.default` is a Workers-only extension. The DOM lib in this project
 * also declares `caches` (as a browser CacheStorage without `.default`), so the
 * lookup is narrowed explicitly and degrades to `null` when unavailable.
 */
export function cacheStore(): Cache | null {
  try {
    const store = caches as unknown as { default?: Cache };
    return store.default ?? null;
  } catch {
    return null;
  }
}

/**
 * The only part of the Workers ExecutionContext this module needs.
 *
 * Declared structurally on purpose: Hono and `@cloudflare/workers-types` v5
 * resolve `ExecutionContext` to slightly different shapes (`mapVirtualHost`,
 * `tracing`, `abort`), and importing either one just to call `waitUntil`
 * creates a version-skew error at every call site.
 */
export type BackgroundTasks = { waitUntil(promise: Promise<unknown>): void };

/**
 * Hono's `c.executionCtx` throws when the runtime provides no ExecutionContext
 * (unit tests, some adapters). Cache writes are best-effort, so this returns
 * `undefined` instead of failing the request.
 */
export function ctxOf(c: { executionCtx: unknown }): BackgroundTasks | undefined {
  try {
    const ctx = c.executionCtx as BackgroundTasks | undefined;
    return typeof ctx?.waitUntil === "function" ? ctx : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Build a cache key from a namespace plus path segments.
 * Returns `null` when no segment survives, which callers treat as "do not
 * cache" — better a miss than a key that accidentally merges two tenants.
 */
export function edgeKey(
  namespace: string,
  ...segments: Array<string | null | undefined>
): Request | null {
  const clean = segments.filter((s): s is string => typeof s === "string" && s.trim().length > 0);
  if (!clean.length) return null;
  const path = [namespace, ...clean.map((s) => encodeURIComponent(s.trim()))].join("/");
  return new Request(`${KEY_ORIGIN}/${path}`, { method: "GET" });
}

async function readJson<T>(key: Request): Promise<T | null> {
  const cache = cacheStore();
  if (!cache) return null;
  try {
    const hit = await cache.match(key);
    if (!hit) return null;
    const text = await hit.text();
    return JSON.parse(text) as T;
  } catch {
    // Corrupt or evicted mid-flight — fall through to the loader.
    return null;
  }
}

function writeJson(key: Request, data: unknown, ttl: number, ctx?: BackgroundTasks): void {
  const cache = cacheStore();
  if (!cache) return;
  const response = new Response(JSON.stringify(data), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      // Stored copy only. Responses handed to clients are marked `no-cache`
      // by the route so a browser never holds stale branding of its own.
      "cache-control": `public, max-age=${ttl}`,
    },
  });
  const put = cache.put(key, response).catch(() => {});
  if (ctx?.waitUntil) ctx.waitUntil(put);
  else void put;
}

/**
 * Read-through cache for small JSON payloads.
 *
 * `load` runs only on a miss, so the D1 query behind it stays off the hot path.
 */
export async function cachedJson<T>(
  key: Request | null,
  ttl: number,
  ctx: BackgroundTasks | undefined,
  load: () => Promise<T>,
): Promise<T> {
  if (!key) return load();

  const hit = await readJson<T>(key);
  if (hit !== null) return hit;

  const fresh = await load();
  writeJson(key, fresh, ttl, ctx);
  return fresh;
}

/** Drop specific cache entries. Failures are ignored: TTL is the backstop. */
export async function purgeKeys(keys: Array<Request | null>): Promise<void> {
  const cache = cacheStore();
  if (!cache) return;
  const targets = keys.filter((k): k is Request => k !== null);
  if (!targets.length) return;
  await Promise.all(targets.map((k) => cache.delete(k).catch(() => false)));
}

/**
 * Cache keys that hold a tenant's public branding.
 *
 * The login page can address a workspace three ways — `?tenant=<slug>`, the
 * request Host (custom domain), or the platform default — so every key that
 * could serve this tenant is returned here and purged together on save.
 */
export function brandingKeys(
  tenant: { slug: string; domain: string | null },
  hosts: Array<string | null | undefined> = [],
): Array<Request | null> {
  const keys: Array<Request | null> = [edgeKey("branding", "slug", tenant.slug)];
  const allHosts = [tenant.domain, ...hosts];
  for (const host of allHosts) {
    const normalised = host?.split(":")[0]?.toLowerCase();
    if (normalised) keys.push(edgeKey("branding", "host", normalised));
  }
  return keys;
}

/** The workspace picker list shows every tenant name/logo, so it is purged with branding. */
export function workspacesKey(): Request | null {
  return edgeKey("workspaces", "list");
}
