import type { Env } from "../types";

/**
 * Best-effort fan-out to the tenant's Durable Object. A failed broadcast must
 * never fail the write that triggered it — the client also polls as a fallback.
 */
export async function broadcast(
  env: Env,
  tenantId: string,
  event: { type: string; payload: unknown },
): Promise<void> {
  try {
    const id = env.INBOX_ROOM.idFromName(tenantId);
    const stub = env.INBOX_ROOM.get(id);
    await stub.fetch("https://inbox/broadcast", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(event),
    });
  } catch {
    // Realtime is an enhancement, not a guarantee.
  }
}
