// Grant or revoke platform-operator rights for one account.
//
// `is_super_admin` is the only thing that unlocks the platform console, and it
// cannot be set from the app itself (that would be a privilege-escalation hole),
// so it needs an operator-side command.
//
// Usage
//   node scripts/promote-user.mjs <email> --remote            # grant
//   node scripts/promote-user.mjs <email> --remote --demote   # revoke
//
// Safety rail: revoking the last remaining super admin would lock everybody out
// of the console, so the script refuses unless --force is also passed.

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
const email = (argv.find((a) => !a.startsWith("--")) ?? "").trim().toLowerCase();
const remote = argv.includes("--remote");
const demote = argv.includes("--demote");
const force = argv.includes("--force");
const scope = remote ? "--remote" : "--local";

if (!email || !email.includes("@")) {
  console.error("Usage: node scripts/promote-user.mjs <email> [--remote] [--demote] [--force]");
  process.exit(1);
}

const sqlLiteral = (value) => `'${String(value).replace(/'/g, "''")}'`;

function wrangler(args, stdio = "inherit") {
  return spawnSync(process.execPath, [WRANGLER_BIN, ...args], { stdio, encoding: "utf8" });
}

function query(sql) {
  const res = wrangler(
    ["d1", "execute", DB_NAME, scope, "--json", "--command", sql],
    ["ignore", "pipe", "pipe"],
  );
  if (res.status !== 0) throw new Error(res.stderr?.trim() || `wrangler exited with ${res.status}`);
  const raw = res.stdout ?? "";
  const start = raw.indexOf("[");
  const end = raw.lastIndexOf("]");
  if (start === -1 || end === -1) throw new Error("Could not parse wrangler output");
  return JSON.parse(raw.slice(start, end + 1)).flatMap((e) => e.results ?? []);
}

let user;
try {
  [user] = query(
    `SELECT id, email, is_super_admin FROM users WHERE lower(email) = ${sqlLiteral(email)} LIMIT 1`,
  );
} catch (err) {
  console.error("Lookup failed:", err.message);
  process.exit(1);
}

if (!user) {
  console.error(`No account with email ${email}. Sign up first, then run this again.`);
  process.exit(1);
}

if (demote) {
  const [row] = query(`SELECT COUNT(*) AS c FROM users WHERE is_super_admin = 1`);
  const remaining = (row?.c ?? 0) - 1;
  if (remaining < 1 && !force) {
    console.error(
      "That is the last super admin. Revoking it would lock everyone out of the console.\n" +
        "Promote a replacement first, or pass --force if you really mean it.",
    );
    process.exit(1);
  }
}

const res = wrangler([
  "d1",
  "execute",
  DB_NAME,
  scope,
  "--command",
  `UPDATE users SET is_super_admin = ${demote ? 0 : 1} WHERE id = ${sqlLiteral(user.id)};`,
]);

if (res.status !== 0) {
  console.error(`Update failed (exit ${res.status}).`);
  process.exit(res.status || 1);
}

const [after] = query(`SELECT is_super_admin FROM users WHERE id = ${sqlLiteral(user.id)} LIMIT 1`);

console.log(`${user.email} (${user.id})`);
console.log(`is_super_admin: ${after?.is_super_admin ? 1 : 0}`);
