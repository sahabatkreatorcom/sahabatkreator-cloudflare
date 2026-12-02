// D1 backup helper: `npm run db:export`
//
// Wraps `wrangler d1 export` with a timestamped filename so repeated backups do
// not overwrite each other. Kept as a Node script rather than an inline npm
// script because `$(date)` does not expand when npm runs scripts through cmd.exe
// on Windows.
//
// The output lands in ./backups/ (gitignored). It contains real customer data —
// treat it like a database dump, not like source code: do not commit it, and
// move it to encrypted storage if it leaves the machine.

import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const DB_NAME = process.env.D1_DATABASE_NAME ?? "sahabatkreator";
const OUT_DIR = "backups";

const stamp = new Date()
  .toISOString()
  .replace(/[:.]/g, "-")
  .replace("T", "_")
  .slice(0, 19); // YYYY-MM-DD_HH-MM-SS

const output = join(OUT_DIR, `${DB_NAME}-${stamp}.sql`);

mkdirSync(OUT_DIR, { recursive: true });

console.log(`Exporting ${DB_NAME} → ${output}`);
console.log("Requires CLOUDFLARE_API_TOKEN with D1:Edit and Account Settings:Read.");

const result = spawnSync(
  "npx",
  ["wrangler", "d1", "export", DB_NAME, "--remote", "--output", output],
  {
    stdio: "inherit",
    // .cmd shims on Windows need a shell to resolve `npx`.
    shell: process.platform === "win32",
  },
);

if (result.error) {
  console.error("Export failed:", result.error.message);
  process.exit(1);
}

if (result.status !== 0) {
  console.error(`wrangler exited with code ${result.status}`);
  process.exit(result.status ?? 1);
}

console.log(`\nDone: ${output}`);
console.log("Restore with: npx wrangler d1 execute " + DB_NAME + " --remote --file=" + output);
