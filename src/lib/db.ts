// Thin D1 helpers. Every tenant-scoped query takes tenant_id explicitly —
// D1 has no row-level security, so isolation is enforced here and in routes.

export async function one<T = Record<string, unknown>>(
  db: D1Database,
  sql: string,
  ...params: unknown[]
): Promise<T | null> {
  const row = await db
    .prepare(sql)
    .bind(...params.map(bindable))
    .first<T>();
  return row ?? null;
}

export async function all<T = Record<string, unknown>>(
  db: D1Database,
  sql: string,
  ...params: unknown[]
): Promise<T[]> {
  const res = await db
    .prepare(sql)
    .bind(...params.map(bindable))
    .all<T>();
  return res.results ?? [];
}

export async function run(
  db: D1Database,
  sql: string,
  ...params: unknown[]
): Promise<D1Result> {
  return db
    .prepare(sql)
    .bind(...params.map(bindable))
    .run();
}

export async function batch(db: D1Database, statements: D1PreparedStatement[]) {
  if (!statements.length) return [];
  return db.batch(statements);
}

/** D1 only accepts null, number, string, boolean→int, ArrayBuffer. */
function bindable(value: unknown): unknown {
  if (value === undefined) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value === null) return null;
  if (typeof value === "object" && !(value instanceof ArrayBuffer) && !(value instanceof Uint8Array)) {
    return JSON.stringify(value);
  }
  return value;
}

export function parseJson<T>(value: unknown, fallback: T): T {
  if (value == null) return fallback;
  if (typeof value === "object") return value as T;
  try {
    return JSON.parse(String(value)) as T;
  } catch {
    return fallback;
  }
}

/**
 * D1 stores `datetime('now')` as "YYYY-MM-DD HH:MM:SS" (UTC, no zone).
 * Normalise to ISO-8601 so browsers parse it consistently — Safari rejects
 * the space-separated form.
 */
export function toIso(value: unknown): string | null {
  if (!value) return null;
  const raw = String(value);
  if (/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:?\d{2})$/.test(raw)) return raw;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(raw)) return `${raw.replace(" ", "T")}Z`;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

/** Cursor pagination: (created_at, id) descending. */
export interface Page<T> {
  data: T[];
  pagination: { hasMore: boolean; nextCursor: string | null; total?: number };
}

export function encodeCursor(createdAt: string, id: string): string {
  return btoa(JSON.stringify({ t: createdAt, i: id }));
}

export function decodeCursor(cursor: string | null | undefined): { t: string; i: string } | null {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(atob(cursor));
    if (typeof parsed.t === "string" && typeof parsed.i === "string") return parsed;
    return null;
  } catch {
    return null;
  }
}

export function clampLimit(raw: string | undefined, def = 25, max = 100): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return def;
  return Math.min(Math.floor(n), max);
}

/** Audit trail helper — fire and forget. */
export async function audit(
  db: D1Database,
  input: {
    tenantId?: string | null;
    userId?: string | null;
    action: string;
    target?: string | null;
    meta?: Record<string, unknown>;
    ip?: string | null;
  },
): Promise<void> {
  try {
    await run(
      db,
      `INSERT INTO audit_log (id, tenant_id, user_id, action, target, meta, ip)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      `aud_${crypto.randomUUID()}`,
      input.tenantId ?? null,
      input.userId ?? null,
      input.action,
      input.target ?? null,
      JSON.stringify(input.meta ?? {}),
      input.ip ?? null,
    );
  } catch {
    // Auditing must never break the request path.
  }
}
