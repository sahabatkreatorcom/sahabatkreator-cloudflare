import type { Env, Variables } from "../types";
import type { Context } from "hono";
import { one } from "./db";

/**
 * Plan quota enforcement.
 *
 * Limits live in the `plans` table (see migration 0007) so the operator console
 * can change them without a deploy. This module is the single place that reads
 * them — routes ask, they never compute a limit themselves.
 *
 * Deliberate scope: only *user-initiated* creation is blocked. Inbound webhooks
 * still create contacts at quota, because dropping a customer's incoming message
 * is worse than briefly exceeding a contact limit. See README → Admin platform.
 */

export type QuotaResource = "seats" | "channels" | "contacts";

const LABEL: Record<QuotaResource, string> = {
  seats: "anggota",
  channels: "channel",
  contacts: "kontak",
};

const COUNT_SQL: Record<QuotaResource, string> = {
  seats: `SELECT COUNT(*) AS c FROM memberships WHERE tenant_id = ? AND status = 'active'`,
  channels: `SELECT COUNT(*) AS c FROM channels WHERE tenant_id = ? AND is_active = 1`,
  contacts: `SELECT COUNT(*) AS c FROM contacts WHERE tenant_id = ?`,
};

/** Used when a tenant sits on a plan code that no longer exists. */
const FALLBACK = { seats: 10, channels: 10, contacts: 25000 };

export interface QuotaState {
  resource: QuotaResource;
  plan: string;
  used: number;
  limit: number;
  /** Usage once the requested addition lands. */
  projected: number;
  remaining: number;
  ok: boolean;
}

export function quotaMessage(state: QuotaState): string {
  const label = LABEL[state.resource];
  return `Kuota ${label} paket ${state.plan} sudah penuh (${state.used}/${state.limit}). Naikkan paket untuk menambah.`;
}

export function quotaPayload(state: QuotaState) {
  return {
    error: "limit_reached",
    message: quotaMessage(state),
    resource: state.resource,
    plan: state.plan,
    used: state.used,
    limit: state.limit,
  };
}

/** Thrown from shared library code that cannot return an HTTP response. */
export class QuotaExceededError extends Error {
  state: QuotaState;

  constructor(state: QuotaState) {
    super(quotaMessage(state));
    this.name = "QuotaExceededError";
    this.state = state;
  }
}

async function limitsFor(env: Env, tenantId: string) {
  const row = await one<{
    plan: string;
    seats: number | null;
    channels: number | null;
    contacts: number | null;
  }>(
    env.DB,
    `SELECT t.plan, p.seats, p.channels, p.contacts
     FROM tenants t LEFT JOIN plans p ON p.code = t.plan
     WHERE t.id = ?`,
    tenantId,
  );

  const plan = row?.plan ?? "growth";
  let { seats, channels, contacts } = row ?? { seats: null, channels: null, contacts: null };

  if (seats == null || channels == null || contacts == null) {
    const fallback = await one<{ seats: number; channels: number; contacts: number }>(
      env.DB,
      `SELECT seats, channels, contacts FROM plans WHERE code = 'growth'`,
    );
    seats = seats ?? fallback?.seats ?? FALLBACK.seats;
    channels = channels ?? fallback?.channels ?? FALLBACK.channels;
    contacts = contacts ?? fallback?.contacts ?? FALLBACK.contacts;
  }

  return { plan, limits: { seats, channels, contacts } };
}

/** Current usage against the tenant's plan for one resource. */
export async function quotaFor(
  env: Env,
  tenantId: string,
  resource: QuotaResource,
  add = 1,
): Promise<QuotaState> {
  const { plan, limits } = await limitsFor(env, tenantId);
  const used = (await one<{ c: number }>(env.DB, COUNT_SQL[resource], tenantId))?.c ?? 0;
  const limit = limits[resource];
  const projected = used + add;

  return {
    resource,
    plan,
    used,
    limit,
    projected,
    remaining: Math.max(limit - used, 0),
    ok: projected <= limit,
  };
}

/** All three quotas at once — used by Settings and the admin console. */
export async function quotaSummary(env: Env, tenantId: string) {
  const [seats, channels, contacts] = await Promise.all([
    quotaFor(env, tenantId, "seats", 0),
    quotaFor(env, tenantId, "channels", 0),
    quotaFor(env, tenantId, "contacts", 0),
  ]);
  return {
    plan: seats.plan,
    seats: { used: seats.used, limit: seats.limit },
    channels: { used: channels.used, limit: channels.limit },
    contacts: { used: contacts.used, limit: contacts.limit },
  };
}

/**
 * Route helper: returns a ready-to-send 402 when the tenant is at its limit,
 * or `null` when the caller may proceed.
 *
 *   const blocked = await enforceQuota(c, "contacts");
 *   if (blocked) return blocked;
 */
export async function enforceQuota(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  resource: QuotaResource,
  add = 1,
): Promise<Response | null> {
  const state = await quotaFor(c.env, c.get("auth").tenant.id, resource, add);
  if (state.ok) return null;
  // 402 Payment Required: the request is valid, the plan is the blocker.
  return c.json(quotaPayload(state), 402);
}

/** Library-code variant that throws instead of returning a response. */
export async function requireQuota(
  env: Env,
  tenantId: string,
  resource: QuotaResource,
  add = 1,
): Promise<void> {
  const state = await quotaFor(env, tenantId, resource, add);
  if (!state.ok) throw new QuotaExceededError(state);
}
