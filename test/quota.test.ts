import { describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { quotaFor } from "../src/lib/limits";
import { clampLimit, decodeCursor, encodeCursor } from "../src/lib/db";

describe("plan quota", () => {
  it("blocks the addition that would cross the limit", async () => {
    await env.DB.prepare(
      `INSERT OR REPLACE INTO plans (code, name, price_monthly, seats, channels, contacts, features, sort_order, is_public)
       VALUES ('test_tiny', 'Tiny', 0, 1, 1, 1, '[]', 99, 0)`,
    ).run();
    await env.DB.prepare(`UPDATE tenants SET plan = 'test_tiny' WHERE id = 'tnt_nusantara'`).run();
    await env.DB.prepare(
      `INSERT INTO contacts (id, tenant_id, name) VALUES ('cnt_quota_1', 'tnt_nusantara', 'Satu')`,
    ).run();

    const state = await quotaFor(env, "tnt_nusantara", "contacts", 1);
    expect(state.used).toBe(1);
    expect(state.limit).toBe(1);
    expect(state.projected).toBe(2);
    expect(state.ok).toBe(false);
  });

  it("allows the addition while there is headroom", async () => {
    const state = await quotaFor(env, "tnt_sahabat", "contacts", 1);
    expect(state.ok).toBe(true);
    expect(state.remaining).toBeGreaterThan(0);
  });
});

describe("db helpers", () => {
  it("round-trips a pagination cursor", () => {
    const cursor = encodeCursor("2026-01-02 03:04:05", "cnt_1");
    expect(decodeCursor(cursor)).toEqual({ t: "2026-01-02 03:04:05", i: "cnt_1" });
  });

  it("treats a malformed cursor as absent", () => {
    expect(decodeCursor("not-base64-json")).toBeNull();
    expect(decodeCursor(null)).toBeNull();
  });

  it("clamps limit to the allowed range", () => {
    expect(clampLimit(undefined)).toBe(25);
    expect(clampLimit("0")).toBe(25);
    expect(clampLimit("abc")).toBe(25);
    expect(clampLimit("10")).toBe(10);
    expect(clampLimit("9999")).toBe(100);
  });
});
