// Wipe all business data, keeping the schema and platform configuration.
//
// Destructive by definition, so it is deliberately awkward to run:
//   * `--yes` is mandatory; without it the script only prints what it would do.
//   * It refuses to touch anything until a fresh backup exists (see below).
//   * `plans`, `ai_provider_settings` and `platform_integrations` are kept: they
//     are configuration seeded by migrations, not customer data. Deleting
//     `plans` would leave every tenant row pointing at a plan that no longer
//     exists.
//
// Usage
//   node scripts/db-reset.mjs --remote --yes
//   node scripts/db-reset.mjs --remote --yes --skip-backup   # only if you mean it
//
// After a reset there is no account left, so sign up once through the UI (or
// `POST /api/auth/signup`) and then promote that account:
//   node scripts/set-password.mjs <email> --remote
//   npm run user:promote -- <email> --remote

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const DB_NAME = process.env.D1_DATABASE_NAME ?? "sahabatkreator";

const WRANGLER_BIN = join(process.cwd(), "node_modules", "wrangler", "bin", "wrangler.js");
if (!existsSync(WRANGLER_BIN)) {
  console.error(`wrangler not found at ${WRANGLER_BIN} — run npm install first.`);
  process.exit(1);
}

const argv = process.argv.slice(2);
const remote = argv.includes("--remote");
const confirmed = argv.includes("--yes");
const skipBackup = argv.includes("--skip-backup");
const scope = remote ? "--remote" : "--local";

/**
 * Child tables first. Most foreign keys cascade from `tenants`/`users`, but
 * relying on the cascade alone makes the order invisible — and a future schema
 * change to `ON DELETE RESTRICT` would turn that into a failed reset at 2am.
 */
const DATA_TABLES = [
  "flow_steps",
  "flow_runs",
  "flow_enrollments",
  "saved_replies",
  "flows",
  "messages",
  "contact_identities",
  "deals",
  "media_assets",
  "queue_slots",
  "posts",
  "conversations",
  "contacts",
  "channels",
  "oauth_states",
  "api_keys",
  "invites",
  "memberships",
  "agents",
  "ai_runs",
  "webhook_events",
  "bridge_pending",
  "audit_log",
  "password_resets",
  "sessions",
  "users",
  "tenants",
];

/** Configuration that must survive a reset. */
const KEEP_TABLES = ["plans", "ai_provider_settings", "platform_integrations"];

function wrangler(args, stdio = "inherit") {
  return spawnSync(process.execPath, [WRANGLER_BIN, ...args], { stdio, encoding: "utf8" });
}

function query(sql) {
  const res = wrangler(
    ["d1", "execute", DB_NAME, scope, "--json", "--command", sql],
    ["ignore", "pipe", "pipe"],
  );
  if (res.status !== 0) {
    throw new Error(res.stderr?.trim() || `wrangler exited with ${res.status}`);
  }
  const raw = res.stdout ?? "";
  const start = raw.indexOf("[");
  const end = raw.lastIndexOf("]");
  if (start === -1 || end === -1) throw new Error("Could not parse wrangler output");
  return JSON.parse(raw.slice(start, end + 1)).flatMap((e) => e.results ?? []);
}

// ─── What exists? ───────────────────────────────────────────────────────────

const existing = new Set(
  query(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`)
    .map((r) => r.name)
    .filter(Boolean),
);

const targets = DATA_TABLES.filter((t) => existing.has(t));
const missing = DATA_TABLES.filter((t) => !existing.has(t));

if (!targets.length) {
  console.error("No data tables found — is the database initialised?");
  process.exit(1);
}

// ─── Before ─────────────────────────────────────────────────────────────────

const counts = [];
for (const table of targets) {
  const [row] = query(`SELECT COUNT(*) AS c FROM ${table}`);
  counts.push({ table, rows: row?.c ?? 0 });
}

const totalRows = counts.reduce((sum, c) => sum + c.rows, 0);

console.log(`Database: ${DB_NAME} ${remote ? "(REMOTE)" : "(local)"}`);
console.log(`Tables to clear: ${targets.length}   rows: ${totalRows}`);
if (missing.length) console.log(`Not present (skipped): ${missing.join(", ")}`);
console.log(`Kept: ${KEEP_TABLES.filter((t) => existing.has(t)).join(", ")}`);

for (const c of counts) {
  if (c.rows > 0) console.log(`  ${c.table.padEnd(22)} ${c.rows}`);
}

if (!confirmed) {
  console.log("\nDry run. Re-run with --yes to delete this data.");
  process.exit(0);
}

// ─── Backup first ───────────────────────────────────────────────────────────

if (remote && !skipBackup) {
  console.log("\nTaking a backup before deleting anything…");
  const backup = spawnSync(process.execPath, [join("scripts", "db-export.mjs")], {
    stdio: "inherit",
    encoding: "utf8",
  });
  if (backup.status !== 0) {
    console.error("Backup failed — refusing to reset. Fix the backup first, or pass --skip-backup.");
    process.exit(1);
  }
}

// ─── Delete ─────────────────────────────────────────────────────────────────

const statements = targets.map((t) => `DELETE FROM ${t};`);

// FTS5 keeps its own shadow tables; `rebuild` re-derives the index from
// `knowledge`, which is now empty. Without this the index still answers queries
// for rows that no longer exist.
if (existing.has("knowledge")) statements.push(`INSERT INTO knowledge_fts(knowledge_fts) VALUES('rebuild');`);

// Restore the singleton rows a fresh migration would have inserted.
if (existing.has("platform_integrations")) {
  statements.push(`INSERT OR IGNORE INTO platform_integrations (id, enabled) VALUES ('email', 0);`);
  statements.push(`INSERT OR IGNORE INTO platform_integrations (id, enabled) VALUES ('telegram', 0);`);
}

const sql = statements.join("\n");
console.log(`\nExecuting ${statements.length} statements…`);

// `--command` keeps this dependency-free; the SQL is generated here and contains
// no user input.
const res = wrangler(["d1", "execute", DB_NAME, scope, "--command", sql]);
if (res.status !== 0) {
  console.error(`Reset failed (exit ${res.status}).`);
  process.exit(res.status || 1);
}

// ─── After ──────────────────────────────────────────────────────────────────

const leftovers = [];
for (const table of targets) {
  const [row] = query(`SELECT COUNT(*) AS c FROM ${table}`);
  if ((row?.c ?? 0) > 0) leftovers.push(`${table}=${row.c}`);
}

if (leftovers.length) {
  console.error(`\nReset incomplete — rows remain: ${leftovers.join(", ")}`);
  process.exit(1);
}

console.log("\nDone. All data tables are empty; schema and configuration kept.");
console.log("Next: sign up once, then promote that account with `npm run user:promote -- <email> --remote`.");
