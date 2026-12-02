import { describe, expect, it } from "vitest";
import { SELF, env } from "cloudflare:test";

/**
 * Tenant isolation is the security property this app depends on most: D1 has no
 * row-level security, so every route is trusted to scope its own query by
 * `tenant_id`. These tests attack the boundary from the outside, over HTTP, the
 * same way a curious user would.
 *
 * Seed fixtures (migrations/0002_seed.sql) give us two tenants, and the seed
 * owner belongs to *both* (`mem_1`, `mem_4`) — so a third tenant with no
 * membership is created here to test the boundary honestly.
 */

const ORIGIN = "https://app.test";
const OUTSIDER_TENANT = "tnt_outsider";
const OUTSIDER_SLUG = "outsider-co";

async function login(email: string, password: string): Promise<string> {
  const res = await SELF.fetch(`${ORIGIN}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  expect(res.status).toBe(200);
  const cookie = res.headers.get("set-cookie");
  expect(cookie, "login must set a session cookie").toBeTruthy();
  return cookie!.split(";")[0];
}

function get(path: string, cookie?: string, headers: Record<string, string> = {}) {
  return SELF.fetch(`${ORIGIN}${path}`, {
    headers: { ...(cookie ? { cookie } : {}), ...headers },
  });
}

/**
 * A workspace the seed owner has no membership in, plus one contact inside it.
 *
 * Written to be idempotent: this pool version shares D1 storage across tests in
 * a file, so a fixture may run more than once per run.
 */
async function seedOutsiderTenant(): Promise<string> {
  await env.DB.prepare(
    `INSERT OR IGNORE INTO tenants (id, slug, name, plan, status) VALUES (?, ?, 'Outsider Co', 'starter', 'active')`,
  )
    .bind(OUTSIDER_TENANT, OUTSIDER_SLUG)
    .run();
  const contactId = "cnt_outsider";
  await env.DB.prepare(
    `INSERT OR REPLACE INTO contacts (id, tenant_id, name, email) VALUES (?, ?, 'Kontak Outsider', 'x@outsider.example')`,
  )
    .bind(contactId, OUTSIDER_TENANT)
    .run();
  return contactId;
}

describe("tenant isolation", () => {
  it("rejects anonymous requests", async () => {
    const res = await get("/api/dashboard");
    expect(res.status).toBe(401);
  });

  it("resolves the caller's own workspace from membership", async () => {
    const cookie = await login("owner@sahabatkreator.com", "sahabat123");

    const res = await get("/api/auth/me", cookie);
    expect(res.status).toBe(200);

    // The dashboard only succeeds if requireAuth resolved both tenant and role.
    const dash = await get("/api/dashboard", cookie);
    expect(dash.status).toBe(200);
  });

  it("does not leak another tenant's contact by id", async () => {
    const cookie = await login("owner@sahabatkreator.com", "sahabat123");
    const foreignId = await seedOutsiderTenant();

    const res = await get(`/api/contacts/${foreignId}`, cookie);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: "not_found" });
  });

  it("still serves a contact that belongs to the caller", async () => {
    const cookie = await login("owner@sahabatkreator.com", "sahabat123");
    await env.DB.prepare(
      `INSERT OR REPLACE INTO contacts (id, tenant_id, name) VALUES ('cnt_own', 'tnt_sahabat', 'Kontak Sendiri')`,
    ).run();

    const res = await get("/api/contacts/cnt_own", cookie);
    expect(res.status).toBe(200);
  });

  it("refuses an x-tenant switch into a workspace the caller does not belong to", async () => {
    const cookie = await login("owner@sahabatkreator.com", "sahabat123");
    await seedOutsiderTenant();

    const res = await get("/api/dashboard", cookie, { "x-tenant": OUTSIDER_SLUG });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "forbidden" });
  });

  it("allows an x-tenant switch between workspaces the caller does belong to", async () => {
    // The seed owner is a member of both tnt_sahabat and tnt_nusantara, so this
    // must succeed — the previous test would otherwise pass for the wrong reason.
    const cookie = await login("owner@sahabatkreator.com", "sahabat123");

    const res = await get("/api/dashboard", cookie, { "x-tenant": "nusantara-coffee" });
    expect(res.status).toBe(200);
  });

  it("blocks a suspended workspace even for a member", async () => {
    const cookie = await login("owner@sahabatkreator.com", "sahabat123");
    // D1 storage is shared across tests in this file, so the status is restored.
    await env.DB.prepare(`UPDATE tenants SET status = 'suspended' WHERE id = 'tnt_sahabat'`).run();
    try {
      const res = await get("/api/dashboard", cookie);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: "tenant_suspended" });
    } finally {
      await env.DB.prepare(`UPDATE tenants SET status = 'active' WHERE id = 'tnt_sahabat'`).run();
    }
  });

  it("rejects a forged session cookie", async () => {
    const res = await get("/api/dashboard", "sk_session=not-a-real-token");
    expect(res.status).toBe(401);
  });
});
