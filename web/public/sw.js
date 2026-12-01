/* SahabatKreator service worker.
 *
 * Strategy split:
 *   /api/*, /webhooks/*, /t/*, /m/*, /health  → network only (never cached)
 *   navigations                              → network-first, offline page fallback
 *   /assets/*  (content-hashed by Vite)      → cache-first
 *   other same-origin GET (icons, manifest)  → stale-while-revalidate
 *
 * Bump VERSION to invalidate everything on the next deploy. Because the app
 * shell and its hashed assets share one cache generation, a version bump can
 * never leave a stale index.html pointing at pruned asset URLs.
 */

const VERSION = "v1";
const SHELL = `sk-shell-${VERSION}`;
const STATIC = `sk-static-${VERSION}`;
// Cloudflare's asset `html_handling` 307s `/offline.html` → `/offline`, so we
// precache the canonical path to avoid storing a redirected response.
const OFFLINE_URL = "/offline";

// Never intercepted: auth-sensitive or always-fresh endpoints.
const NETWORK_ONLY = ["/api/", "/webhooks/", "/t/", "/m/", "/health"];

// Precached on install so the offline fallback works on the very first visit.
const PRECACHE = [
  OFFLINE_URL,
  "/manifest.webmanifest",
  "/icon-192.png",
  "/icon-512.png",
  "/apple-touch-icon.png",
];

// Entries that must survive cache trimming.
const KEEP = new Set(PRECACHE);

// Hashed asset URLs change on every deploy. Without a bound, the cache-first
// bucket would grow forever, so trim the oldest non-essential entries.
async function trim(cache, max = 80) {
  const keys = await cache.keys();
  if (keys.length <= max) return;
  const removable = keys.filter((r) => !KEEP.has(new URL(r.url).pathname));
  for (const r of removable.slice(0, keys.length - max)) await cache.delete(r);
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(STATIC);
      // Individual failures must not abort the install (e.g. a missing icon).
      await Promise.all(
        PRECACHE.map((url) =>
          cache.add(new Request(url, { cache: "reload" })).catch(() => undefined),
        ),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((k) => k !== SHELL && k !== STATIC).map((k) => caches.delete(k)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data === "skip-waiting") self.skipWaiting();
});

function isNetworkOnly(url) {
  return NETWORK_ONLY.some((prefix) => url.pathname.startsWith(prefix));
}

async function networkFirstNavigation(request) {
  const cache = await caches.open(SHELL);
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      // Store the shell under "/" so any deep link can boot the SPA offline.
      cache.put("/", response.clone()).catch(() => undefined);
      cache.put(request, response.clone()).catch(() => undefined);
    }
    return response;
  } catch {
    // Prefer the branded offline page: the SPA has no offline data layer, so a
    // cached shell would boot and then fail every API call. The shell is only a
    // second resort for when the offline page itself is missing.
    const staticCache = await caches.open(STATIC);
    const offline = await staticCache.match(OFFLINE_URL);
    if (offline) return offline;

    const cached = (await cache.match(request)) || (await cache.match("/"));
    if (cached) return cached;

    return new Response(
      "<!doctype html><meta charset=utf-8><title>Offline</title>" +
        "<body style=\"background:#0B0F1A;color:#E8EAF2;font-family:system-ui;padding:2rem\">" +
        "<h1>You are offline</h1><p>Reconnect and try again.</p>",
      { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } },
    );
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(STATIC);
  const cached = await cache.match(request);
  if (cached) return cached;

  const response = await fetch(request);
  if (response && response.ok) {
    cache.put(request, response.clone()).catch(() => undefined);
    trim(cache).catch(() => undefined);
  }
  return response;
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(STATIC);
  const cached = await cache.match(request);
  const network = fetch(request)
    .then((response) => {
      if (response && response.ok) cache.put(request, response.clone()).catch(() => undefined);
      return response;
    })
    .catch(() => undefined);
  return cached || (await network) || Response.error();
}

self.addEventListener("fetch", (event) => {
  const { request } = event;

  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (isNetworkOnly(url)) return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirstNavigation(request));
    return;
  }

  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(cacheFirst(request));
    return;
  }

  event.respondWith(staleWhileRevalidate(request));
});
