// Login throttling.
//
// There is no KV and no rate-limit service in this project, but every failed
// login is already written to `audit_log` with the attempted email in `target`
// and the caller IP in `ip`. That table is therefore a ready-made counter — no
// new storage, no extra binding, no extra token scope.
//
// Deliberately counting *failures* only: a legitimate user who mistypes twice
// and then succeeds is never punished, and a successful login does not need to
// reset anything because the window is short.
//
// Scope note: this is per-colo in the sense that it reads D1, so it is global —
// unlike the Cache API layer in `cache.ts`.

import type { Env } from "../types";
import { one } from "./db";

/** Failures are counted inside this rolling window. */
export const THROTTLE_WINDOW_MINUTES = 15;

/** One account can be attacked from many IPs, and one IP can spray many accounts. */
const MAX_FAILURES_PER_EMAIL = 5;
const MAX_FAILURES_PER_IP = 20;

export interface ThrottleState {
  blocked: boolean;
  /** Which counter tripped — useful in logs, never returned to the client. */
  scope: "email" | "ip" | null;
  retryAfterSeconds: number;
}

const ALLOWED: ThrottleState = { blocked: false, scope: null, retryAfterSeconds: 0 };

/**
 * Count recent failures for this email / IP and decide whether to refuse the
 * attempt before spending PBKDF2 time on it.
 */
export async function loginThrottle(
  env: Env,
  email: string,
  ip: string | null,
): Promise<ThrottleState> {
  const windowArg = `-${THROTTLE_WINDOW_MINUTES} minutes`;
  const retryAfterSeconds = THROTTLE_WINDOW_MINUTES * 60;

  const byEmail = await one<{ c: number }>(
    env.DB,
    `SELECT COUNT(*) AS c FROM audit_log
     WHERE action = 'login.failed' AND target = ? AND created_at >= datetime('now', ?)`,
    email,
    windowArg,
  );

  if ((byEmail?.c ?? 0) >= MAX_FAILURES_PER_EMAIL) {
    return { blocked: true, scope: "email", retryAfterSeconds };
  }

  // No IP means no IP-based limit — better to allow than to lock out a whole
  // shared egress on a missing header.
  if (!ip) return ALLOWED;

  const byIp = await one<{ c: number }>(
    env.DB,
    `SELECT COUNT(*) AS c FROM audit_log
     WHERE action = 'login.failed' AND ip = ? AND created_at >= datetime('now', ?)`,
    ip,
    windowArg,
  );

  if ((byIp?.c ?? 0) >= MAX_FAILURES_PER_IP) {
    return { blocked: true, scope: "ip", retryAfterSeconds };
  }

  return ALLOWED;
}
