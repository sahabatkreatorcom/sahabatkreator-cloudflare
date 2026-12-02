import { describe, expect, it } from "vitest";
import { SELF, env } from "cloudflare:test";
import { hashPassword } from "../src/lib/crypto";

/**
 * Covers the two things that make a stolen password less useful: a self-service
 * rotation that also kills other sessions, and a throttle in front of the login
 * endpoint.
 */

const ORIGIN = "https://app.test";

const PW_EMAIL = "pwtest@example.test";
const PW_USER = "usr_pwtest";
const OLD_PASSWORD = "oldpassword1";
const NEW_PASSWORD = "newpassword2";

async function seedPasswordUser(): Promise<void> {
  // Re-seeded each time: this pool shares D1 storage across tests in a file.
  await env.DB.prepare(
    `INSERT OR REPLACE INTO users (id, email, password_hash, name, is_super_admin)
     VALUES (?, ?, ?, 'PW Test', 0)`,
  )
    .bind(PW_USER, PW_EMAIL, await hashPassword(OLD_PASSWORD))
    .run();
  await env.DB.prepare(
    `INSERT OR REPLACE INTO memberships (id, tenant_id, user_id, role, status)
     VALUES ('mem_pwtest', 'tnt_sahabat', ?, 'agent', 'active')`,
  )
    .bind(PW_USER)
    .run();
}

async function login(email: string, password: string): Promise<Response> {
  return SELF.fetch(`${ORIGIN}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
}

async function loginCookie(email: string, password: string): Promise<string> {
  const res = await login(email, password);
  expect(res.status).toBe(200);
  return (res.headers.get("set-cookie") ?? "").split(";")[0];
}

function changePassword(cookie: string, body: Record<string, string>) {
  return SELF.fetch(`${ORIGIN}/api/settings/password`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify(body),
  });
}

describe("password change", () => {
  it("rejects a wrong current password", async () => {
    await seedPasswordUser();
    const cookie = await loginCookie(PW_EMAIL, OLD_PASSWORD);

    const res = await changePassword(cookie, {
      currentPassword: "not-my-password",
      newPassword: NEW_PASSWORD,
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_current_password" });
  });

  it("rejects a short or unchanged password", async () => {
    await seedPasswordUser();
    const cookie = await loginCookie(PW_EMAIL, OLD_PASSWORD);

    const short = await changePassword(cookie, { currentPassword: OLD_PASSWORD, newPassword: "abc" });
    expect(short.status).toBe(400);
    expect(await short.json()).toMatchObject({ error: "weak_password" });

    const same = await changePassword(cookie, {
      currentPassword: OLD_PASSWORD,
      newPassword: OLD_PASSWORD,
    });
    expect(same.status).toBe(400);
    expect(await same.json()).toMatchObject({ error: "same_password" });
  });

  it("rotates the password and revokes the other sessions", async () => {
    await seedPasswordUser();
    const sessionA = await loginCookie(PW_EMAIL, OLD_PASSWORD);
    const sessionB = await loginCookie(PW_EMAIL, OLD_PASSWORD);

    const res = await changePassword(sessionA, {
      currentPassword: OLD_PASSWORD,
      newPassword: NEW_PASSWORD,
    });
    expect(res.status).toBe(200);

    // `/api/auth/me` answers 200 with `{user: null}` for a dead session, so the
    // session check has to use a route behind requireAuth.
    const kept = await SELF.fetch(`${ORIGIN}/api/dashboard`, { headers: { cookie: sessionA } });
    expect(kept.status).toBe(200);

    const dropped = await SELF.fetch(`${ORIGIN}/api/dashboard`, { headers: { cookie: sessionB } });
    expect(dropped.status).toBe(401);

    // And the credential actually changed.
    expect((await login(PW_EMAIL, OLD_PASSWORD)).status).toBe(401);
    expect((await login(PW_EMAIL, NEW_PASSWORD)).status).toBe(200);
  });
});

describe("login throttle", () => {
  it("locks out an email after repeated failures", async () => {
    // A dedicated address: the counter is per email, and this pool shares D1
    // storage across the whole file.
    const victim = "throttled@example.test";

    for (let i = 0; i < 5; i++) {
      const res = await login(victim, "wrong-password");
      expect(res.status).toBe(401);
    }

    const blocked = await login(victim, "wrong-password");
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toMatchObject({ error: "too_many_attempts" });
    expect(blocked.headers.get("retry-after")).toBe("900");
  });

  it("does not affect a different account", async () => {
    const res = await login("someone-else@example.test", "wrong-password");
    expect(res.status).toBe(401);
  });
});
