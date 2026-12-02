import { describe, expect, it } from "vitest";
import { SELF, env } from "cloudflare:test";
import { hashPassword, sha256, encryptSecret } from "../src/lib/crypto";

/**
 * Integrations (Resend + Telegram) and the password-reset flow.
 *
 * The two are tested together on purpose: the reset link is the first thing that
 * actually depends on outbound email working, so a regression in either one shows
 * up here rather than in production.
 *
 * No network is available in this runtime, so `sendEmail` always fails. That is
 * exactly the interesting case — the reset request must still succeed and must
 * still not reveal whether the address exists.
 */

const ORIGIN = "https://app.test";

const RESET_EMAIL = "reset-target@example.test";
const RESET_USER = "usr_reset_target";
const OLD_PASSWORD = "oldpassword1";
const NEW_PASSWORD = "newpassword2";

function json(path: string, method: string, body: unknown, cookie?: string) {
  return SELF.fetch(`${ORIGIN}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  });
}

async function superAdminCookie(): Promise<string> {
  // `usr_owner` comes from the demo seed and is the platform operator fixture.
  const res = await json("/api/auth/login", "POST", {
    email: "owner@sahabatkreator.com",
    password: "sahabat123",
  });
  expect(res.status).toBe(200);
  return (res.headers.get("set-cookie") ?? "").split(";")[0];
}

async function configureEmail(enabled = true): Promise<void> {
  // The secret has to be encrypted exactly as the admin console would store it;
  // without one, `/forgot` correctly answers 503 instead of pretending to send.
  const secretEnc = await encryptSecret(
    JSON.stringify({ apiKey: "re_test_key_for_vitest_only" }),
    env.ENCRYPTION_KEY as string,
  );

  await env.DB.prepare(
    `INSERT INTO platform_integrations (id, enabled, config, secret_enc, updated_at)
     VALUES ('email', ?, ?, ?, datetime('now'))
     ON CONFLICT(id) DO UPDATE SET
       enabled = excluded.enabled,
       config = excluded.config,
       secret_enc = excluded.secret_enc`,
  )
    .bind(
      enabled ? 1 : 0,
      JSON.stringify({ fromAddress: "no-reply@test.dev", fromName: "Test" }),
      enabled ? secretEnc : null,
    )
    .run();
}

async function seedResetUser(): Promise<void> {
  await env.DB.prepare(
    `INSERT OR REPLACE INTO users (id, email, password_hash, name, is_super_admin)
     VALUES (?, ?, ?, 'Reset Target', 0)`,
  )
    .bind(RESET_USER, RESET_EMAIL, await hashPassword(OLD_PASSWORD))
    .run();
}

// ─── Password reset ─────────────────────────────────────────────────────────

describe("password reset", () => {
  it("says so plainly when email delivery is not configured", async () => {
    await configureEmail(false);

    const res = await json("/api/auth/forgot", "POST", { email: "whoever@example.test" });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: "email_not_configured" });
  });

  it("answers identically for known and unknown addresses", async () => {
    await configureEmail(true);
    await seedResetUser();

    const known = await json("/api/auth/forgot", "POST", { email: RESET_EMAIL });
    const unknown = await json("/api/auth/forgot", "POST", { email: "nobody-here@example.test" });

    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(await known.json()).toEqual(await unknown.json());
  });

  it("stores only a hash of the token, and only for real accounts", async () => {
    await configureEmail(true);
    await seedResetUser();
    await json("/api/auth/forgot", "POST", { email: RESET_EMAIL });
    await json("/api/auth/forgot", "POST", { email: "nobody-here@example.test" });

    const rows = await env.DB.prepare(`SELECT token_hash FROM password_resets WHERE user_id = ?`)
      .bind(RESET_USER)
      .all<{ token_hash: string }>();

    expect(rows.results.length).toBe(1);
    // A 32-byte token is 43 base64url characters; the column holds a 64-char hex
    // digest instead, so a dump of this table cannot be replayed.
    expect(rows.results[0].token_hash).toMatch(/^[a-f0-9]{64}$/);

    const orphans = await env.DB.prepare(
      `SELECT COUNT(*) AS c FROM password_resets WHERE user_id NOT IN (SELECT id FROM users)`,
    ).first<{ c: number }>();
    expect(orphans?.c).toBe(0);
  });

  it("rejects an unknown token", async () => {
    const res = await json("/api/auth/reset", "POST", { token: "not-a-real-token", password: NEW_PASSWORD });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_token" });
  });

  it("rotates the password once and refuses to reuse the link", async () => {
    await seedResetUser();

    // Issued directly: the token is generated here so the test does not need the
    // emailed plaintext.
    const token = "test-reset-token-value";
    await env.DB.prepare(
      `INSERT OR REPLACE INTO password_resets (id, user_id, token_hash, expires_at)
       VALUES ('pr_test', ?, ?, datetime('now','+60 minutes'))`,
    )
      .bind(RESET_USER, await sha256(token))
      .run();

    // A live session must not survive the reset.
    const login = await json("/api/auth/login", "POST", { email: RESET_EMAIL, password: OLD_PASSWORD });
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];

    const first = await json("/api/auth/reset", "POST", { token, password: NEW_PASSWORD });
    expect(first.status).toBe(200);

    const dashboard = await SELF.fetch(`${ORIGIN}/api/dashboard`, { headers: { cookie } });
    expect(dashboard.status).toBe(401);

    const replay = await json("/api/auth/reset", "POST", { token, password: "anotherpass3" });
    expect(replay.status).toBe(400);

    expect((await json("/api/auth/login", "POST", { email: RESET_EMAIL, password: OLD_PASSWORD })).status).toBe(401);
    expect((await json("/api/auth/login", "POST", { email: RESET_EMAIL, password: NEW_PASSWORD })).status).toBe(200);
  });

  it("rejects a token that has expired", async () => {
    await seedResetUser();
    const token = "expired-reset-token";
    await env.DB.prepare(
      `INSERT OR REPLACE INTO password_resets (id, user_id, token_hash, expires_at)
       VALUES ('pr_expired', ?, ?, datetime('now','-1 minutes'))`,
    )
      .bind(RESET_USER, await sha256(token))
      .run();

    const res = await json("/api/auth/reset", "POST", { token, password: NEW_PASSWORD });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_token" });
  });
});

// ─── Integrations console ───────────────────────────────────────────────────

describe("integrations console", () => {
  it("is closed to non-operators", async () => {
    // Re-seeding resets the password to OLD_PASSWORD, so sign in with that.
    await seedResetUser();
    const login = await json("/api/auth/login", "POST", { email: RESET_EMAIL, password: OLD_PASSWORD });
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];

    const res = await SELF.fetch(`${ORIGIN}/api/admin/integrations`, { headers: { cookie } });
    expect(res.status).toBe(403);
  });

  it("never returns the stored secret", async () => {
    const cookie = await superAdminCookie();
    const apiKey = "re_live_this_must_not_echo_back";

    const save = await json(
      "/api/admin/integrations/email",
      "PUT",
      {
        enabled: true,
        config: { fromAddress: "no-reply@test.dev", fromName: "Test" },
        secret: { apiKey },
      },
      cookie,
    );
    expect(save.status).toBe(200);

    const read = await SELF.fetch(`${ORIGIN}/api/admin/integrations`, { headers: { cookie } });
    expect(read.status).toBe(200);

    const body = await read.text();
    expect(body).not.toContain(apiKey);
    expect(body).not.toContain("re_live_this");

    const payload = JSON.parse(body);
    expect(payload.email).toMatchObject({ enabled: true, configured: true, hasApiKey: true });
    expect(payload.encryptionAvailable).toBe(true);
  });

  it("stores the credential encrypted at rest", async () => {
    const row = await env.DB.prepare(`SELECT secret_enc FROM platform_integrations WHERE id = 'email'`).first<{
      secret_enc: string;
    }>();

    expect(row?.secret_enc).toBeTruthy();
    expect(row?.secret_enc.startsWith("v1:")).toBe(true);
    expect(row?.secret_enc).not.toContain("re_live");
  });

  it("refuses to enable an integration that is not fully configured", async () => {
    const cookie = await superAdminCookie();

    const res = await json(
      "/api/admin/integrations/telegram",
      "PUT",
      { enabled: true, config: { chatId: "" }, secret: {} },
      cookie,
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_integration" });
  });

  it("rejects an obviously wrong Resend key", async () => {
    const cookie = await superAdminCookie();

    const res = await json(
      "/api/admin/integrations/email",
      "PUT",
      {
        enabled: false,
        config: { fromAddress: "no-reply@test.dev" },
        secret: { apiKey: "not-a-resend-key" },
      },
      cookie,
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_integration" });
  });

  it("will not test an integration that is switched off", async () => {
    const cookie = await superAdminCookie();
    await env.DB.prepare(`UPDATE platform_integrations SET enabled = 0 WHERE id = 'telegram'`).run();

    const res = await json("/api/admin/integrations/telegram/test", "POST", {}, cookie);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "not_enabled" });
  });
});
