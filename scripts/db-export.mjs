// D1 backup helper: `npm run db:export`
//
// Why this is not a thin wrapper around `wrangler d1 export`: that command
// refuses to run at all on a database containing virtual tables, and this schema
// has an FTS5 index (`knowledge_fts`). The workaround is to name the real tables
// explicitly with `--table`, which also keeps the FTS shadow tables
// (`knowledge_fts_data`, `_idx`, `_content`, …) out of the dump — they are
// derived data and would be stale on restore anyway.
//
// The FTS index is rebuilt from `knowledge` by the statement appended to the end
// of the dump, so a restore is a single `d1 execute --file`.
//
// Output lands in ./backups/ (gitignored). It contains real customer data — treat
// it like a database dump, not like source code.

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const DB_NAME = process.env.D1_DATABASE_NAME ?? "sahabatkreator";
const OUT_DIR = "backups";

// Invoke wrangler's JS entry with the current node binary instead of `npx`.
// Going through a shell (required for the npx .cmd shim on Windows) makes cmd.exe
// re-parse the command line: spaces split `--command`, `<>` becomes a redirect
// and `%` starts variable expansion. Running node directly passes argv verbatim.
// `wrangler` does not export its bin path in package.json `exports`, so it is
// resolved from the project's node_modules (npm scripts run from the repo root).
const WRANGLER_BIN = join(process.cwd(), "node_modules", "wrangler", "bin", "wrangler.js");
if (!existsSync(WRANGLER_BIN)) {
  console.error(`wrangler not found at ${WRANGLER_BIN} — run npm install first.`);
  process.exit(1);
}

function wrangler(args, opts = {}) {
  return spawnSync(process.execPath, [WRANGLER_BIN, ...args], {
    stdio: opts.stdio ?? "inherit",
    encoding: "utf8",
  });
}

/** Base tables only: no SQLite internals, no Cloudflare internals, no FTS shadows. */
function listTables() {
  const sql =
    "SELECT name FROM sqlite_master WHERE type='table' " +
    "AND name NOT LIKE 'sqlite_%' AND name != '_cf_KV' AND name NOT LIKE 'knowledge_fts%' " +
    "ORDER BY name;";

  // `--command` is required here: `--file` only reports execution stats, it does
  // not return rows.
  const res = wrangler(["d1", "execute", DB_NAME, "--remote", "--json", "--command", sql], {
    stdio: ["ignore", "pipe", "pipe"],
  });

  if (res.status !== 0) {
    throw new Error(res.stderr?.trim() || `wrangler d1 execute exited with ${res.status}`);
  }

  // Wrangler prints a JSON array, but warnings may precede it on stdout.
  const raw = res.stdout ?? "";
  const start = raw.indexOf("[");
  const end = raw.lastIndexOf("]");
  if (start === -1 || end === -1) throw new Error("Could not parse table list from wrangler output");

  const parsed = JSON.parse(raw.slice(start, end + 1));
  const rows = parsed.flatMap((entry) => entry.results ?? []);
  return rows.map((row) => row.name).filter(Boolean);
}

const stamp = new Date()
  .toISOString()
  .replace(/[:.]/g, "-")
  .replace("T", "_")
  .slice(0, 19); // YYYY-MM-DD_HH-MM-SS

const output = join(OUT_DIR, `${DB_NAME}-${stamp}.sql`);

mkdirSync(OUT_DIR, { recursive: true });

let tables;
try {
  tables = listTables();
} catch (err) {
  console.error("Could not list tables:", err.message);
  console.error("Is CLOUDFLARE_API_TOKEN set with D1:Edit?");
  process.exit(1);
}

if (!tables.length) {
  console.error("No tables returned — refusing to write an empty backup.");
  process.exit(1);
}

console.log(`Exporting ${DB_NAME} → ${output}`);
console.log(`Tables (${tables.length}): ${tables.join(", ")}`);

const args = [
  "d1",
  "export",
  DB_NAME,
  "--remote",
  "--skip-confirmation",
  "--output",
  output,
  ...tables.map((t) => `--table=${t}`),
];

const result = wrangler(args);

if (result.error) {
  console.error("Export failed:", result.error.message);
  process.exit(1);
}
if (result.status !== 0) {
  console.error(`wrangler exited with code ${result.status}`);
  process.exit(result.status ?? 1);
}

// Restore is now a single file: schema + data + FTS rebuild.
appendFileSync(
  output,
  [
    "",
    "-- Rebuild the FTS5 index from `knowledge` (shadow tables are not dumped).",
    "INSERT INTO knowledge_fts(knowledge_fts) VALUES('rebuild');",
    "",
  ].join("\n"),
  "utf8",
);

console.log(`\nDone: ${output}`);
console.log(`Restore with: npx wrangler d1 execute ${DB_NAME} --remote --file=${output}`);
