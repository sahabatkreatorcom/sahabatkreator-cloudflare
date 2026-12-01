import { Hono } from "hono";
import type { Env, Variables } from "../types";
import { all, run, one, audit } from "../lib/db";
import { requireAuth, requireRole } from "../lib/auth";
import { newId } from "../lib/crypto";

const media = new Hono<{ Bindings: Env; Variables: Variables }>();

const MAX_BYTES = 25 * 1024 * 1024; // 25 MB
const ALLOWED = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "video/mp4",
  "video/quicktime",
  "video/webm",
]);

const EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
};

media.use("*", requireAuth);

media.get("/", async (c) => {
  const { tenant } = c.get("auth");
  const rows = await all<any>(
    c.env.DB,
    `SELECT id, url, filename, mime_type, size_bytes, width, height, created_at
     FROM media_assets WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 100`,
    tenant.id,
  );
  return c.json({ media: rows });
});

media.post("/upload", requireRole("agent", "admin", "owner"), async (c) => {
  const { tenant, user } = c.get("auth");

  const form = await c.req.formData().catch(() => null);
  const file = form?.get("file");
  if (!file || typeof file === "string") {
    return c.json({ error: "invalid_input", message: "File tidak ditemukan." }, 400);
  }

  const mime = file.type || "application/octet-stream";
  if (!ALLOWED.has(mime)) {
    return c.json({ error: "unsupported_type", message: `Tipe ${mime} tidak didukung.` }, 415);
  }
  if (file.size > MAX_BYTES) {
    return c.json({ error: "too_large", message: "Maksimal 25 MB." }, 413);
  }

  const id = newId("md");
  const key = `${tenant.id}/${id}.${EXT[mime] ?? "bin"}`;

  await c.env.MEDIA.put(key, file.stream(), {
    httpMetadata: { contentType: mime, cacheControl: "public, max-age=31536000, immutable" },
    customMetadata: { tenantId: tenant.id, uploadedBy: user.id },
  });

  const base = (c.env.APP_URL || new URL(c.req.url).origin).replace(/\/$/, "");
  const url = `${base}/m/${key}`;

  await run(
    c.env.DB,
    `INSERT INTO media_assets (id, tenant_id, r2_key, url, filename, mime_type, size_bytes, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    tenant.id,
    key,
    url,
    file.name ?? null,
    mime,
    file.size,
    user.id,
  );

  await audit(c.env.DB, {
    tenantId: tenant.id,
    userId: user.id,
    action: "media.uploaded",
    target: id,
    meta: { mime, size: file.size },
  });

  return c.json(
    {
      ok: true,
      media: {
        id,
        url,
        key,
        type: mime.startsWith("video") ? "video" : "image",
        filename: file.name,
        size: file.size,
      },
    },
    201,
  );
});

media.delete("/:id", requireRole("admin", "owner"), async (c) => {
  const { tenant } = c.get("auth");
  const id = c.req.param("id");
  const asset = await one<any>(
    c.env.DB,
    `SELECT id, r2_key FROM media_assets WHERE id = ? AND tenant_id = ?`,
    id,
    tenant.id,
  );
  if (!asset) return c.json({ error: "not_found" }, 404);

  await c.env.MEDIA.delete(asset.r2_key);
  await run(c.env.DB, `DELETE FROM media_assets WHERE id = ? AND tenant_id = ?`, id, tenant.id);
  return c.json({ ok: true });
});

/**
 * Public media serving. Instagram, TikTok and Facebook fetch these URLs
 * server-side, so this route is intentionally unauthenticated — keys contain a
 * random id and are not guessable.
 */
export async function serveMedia(env: Env, key: string): Promise<Response> {
  const object = await env.MEDIA.get(key);
  if (!object) return new Response("Not found", { status: 404 });

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  headers.set("cache-control", "public, max-age=31536000, immutable");
  headers.set("access-control-allow-origin", "*");
  return new Response(object.body, { headers });
}

export default media;
