// Password rotation for a single account: `node scripts/set-password.mjs <email> [options]`
//
// Why this exists: the app has no "forgot password" flow (no email sending is
// configured), so an account whose password is lost — or one that still carries a
// seeded demo credential — can only be recovered by an operator. Hand-editing the
// hash is not an option: it is PBKDF2-SHA256 and must match `src/lib/crypto.ts`
// byte for byte.
//
// Usage
//   node scripts/set-password.mjs owner@example.com --remote
//   node scripts/set-password.mjs owner@example.com --remote --password 'MyOwnPassw0rd'
//   node scripts/set-password.mjs agent@example.com --remote --revoke-sessions
//
// Flags
//   --remote            target the deployed database (default: local .wrangler state)
//   --password <pw>     use this password instead of generating one (min 8 chars)
//   --revoke-sessions   also delete the account's sessions, so any cookie already
//                       handed out stops working. Omit this for the account you are
//                       currently signed in as, or you will sign yourself out.
//   --dry-run           print the SQL that would run and exit
//
// The plaintext password is printed to stdout exactly once, and only when it was
// generated here. Nothing is written to disk except a short-lived SQL file that is
// removed before the script exits.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { pbkdf2, pbkdf2Sync, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { join } from "node:path";

const DB_NAME = process.env.D1_DATABASE_NAME ?? "sahabatkreator";
const PBKDF2_ITERATIONS = 100_000; // must match src/lib/crypto.ts
const MIN_LENGTH = 8;

const WRANGLER_BIN = join(process.cwd(), "node_modules", "wrangler", "bin", "wrangler.js");
if (!existsSync(WRANGLER_BIN)) {
  console.error(`wrangler not found at ${WRANGLER_BIN} — run npm install first.`);
  process.exit(1);
}

// ─── Arguments ──────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);
const flags = new Set(argv.filter((a) => a.startsWith("--") && !a.includes("=")));
const valued = new Map(
  argv
    .filter((a) => a.startsWith("--") && a.includes("="))
    .map((a) => [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)]),
);

const positional = argv.filter((a) => !a.startsWith("--"));
const email = (positional[0] ?? "").trim().toLowerCase();

function flagValue(name) {
  if (valued.has(name)) return valued.get(name);
  const i = argv.indexOf(name);
  if (i !== -1 && argv[i + 1] && !argv[i + 1].startsWith("--")) return argv[i + 1];
  return undefined;
}

const remote = flags.has("--remote");
const dryRun = flags.has("--dry-run");
const revokeSessions = flags.has("--revoke-sessions");
const supplied = flagValue("--password");

if (!email || !email.includes("@")) {
  console.error("Usage: node scripts/set-password.mjs <email> [--remote] [--password <pw>] [--revoke-sessions]");
  process.exit(1);
}
if (supplied !== undefined && supplied.length < MIN_LENGTH) {
  console.error(`Password must be at least ${MIN_LENGTH} characters.`);
  process.exit(1);
}

// ─── Password generation ────────────────────────────────────────────────────

// No 0/O/1/l/I: this gets read off a terminal and typed by hand.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
const SYMBOLS = "!@#$%^&*-_=+";

function generatePassword(length = 20) {
  const chars = [];
  for (let i = 0; i < length - 2; i++) chars.push(ALPHABET[randomInt(ALPHABET.length)]);
  chars.push(SYMBOLS[randomInt(SYMBOLS.length)]);
  chars.push(String(randomInt(10))); // guarantees a digit as well
  // Fisher–Yates: the guaranteed characters must not stay in fixed positions.
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

const generated = supplied === undefined;
const password = generated ? generatePassword() : supplied;

// ─── Hashing (mirrors hashPassword in src/lib/crypto.ts) ────────────────────

const salt = randomBytes(16);
const derived = await new Promise((resolve, reject) => {
  pbkdf2(password, salt, PBKDF2_ITERATIONS, 32, "sha256", (err, key) =>
    err ? reject(err) : resolve(key),
  );
});
const hash = `pbkdf2$${PBKDF2_ITERATIONS}$${salt.toString("base64")}$${derived.toString("base64")}`;

function verify(plain, stored) {
  const [scheme, iterStr, saltB64, hashB64] = stored.split("$");
  if (scheme !== "pbkdf2") return false;
  const expected = Buffer.from(hashB64, "base64");
  const actual = pbkdf2Sync(plain, Buffer.from(saltB64, "base64"), Number(iterStr), 32, "sha256");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// ─── Wrangler helpers ───────────────────────────────────────────────────────

const scope = remote ? "--remote" : "--local";

function wrangler(args, stdio = "inherit") {
  return spawnSync(process.execPath, [WRANGLER_BIN, ...args], { stdio, encoding: "utf8" });
}

/** Run a read-only query and return the result rows. */
function query(sql) {
  const res = wrangler(
    ["d1", "execute", DB_NAME, scope, "--json", "--command", sql],
    ["ignore", "pipe", "pipe"],
  );
  if (res.status !== 0) {
    throw new Error(res.stderr?.trim() || `wrangler d1 execute exited with ${res.status}`);
  }
  const raw = res.stdout ?? "";
  const start = raw.indexOf("[");
  const end = raw.lastIndexOf("]");
  if (start === -1 || end === -1) throw new Error("Could not parse wrangler output");
  return JSON.parse(raw.slice(start, end + 1)).flatMap((e) => e.results ?? []);
}

const sqlLiteral = (value) => `'${String(value).replace(/'/g, "''")}'`;

// ─── Locate the account ─────────────────────────────────────────────────────

let user;
try {
  [user] = query(
    `SELECT id, email, is_super_admin FROM users WHERE lower(email) = ${sqlLiteral(email)} LIMIT 1`,
  );
} catch (err) {
  console.error("Lookup failed:", err.message);
  console.error("Is CLOUDFLARE_API_TOKEN set with D1:Edit?");
  process.exit(1);
}

if (!user) {
  console.error(`No account with email ${email}.`);
  process.exit(1);
}

// ─── Build and run the change ───────────────────────────────────────────────

const statements = [
  `UPDATE users SET password_hash = ${sqlLiteral(hash)} WHERE id = ${sqlLiteral(user.id)};`,
];
if (revokeSessions) {
  statements.push(`DELETE FROM sessions WHERE user_id = ${sqlLiteral(user.id)};`);
}

console.log(`Target : ${user.email} (${user.id})${user.is_super_admin ? " [super admin]" : ""}`);
console.log(`Database: ${DB_NAME} ${remote ? "(remote)" : "(local)"}`);
console.log(`Sessions: ${revokeSessions ? "revoked" : "kept (existing logins stay valid)"}`);

if (dryRun) {
  console.log("\n--dry-run, SQL not executed:\n" + statements.join("\n"));
  process.exit(0);
}

// `--file` keeps the hash out of the command line, where `$` and quoting would
// otherwise need escaping per shell. Wrangler reports stats only for `--file`,
// so the result is verified by re-reading the row afterwards.
mkdirSync("tmp", { recursive: true });
const sqlFile = join("tmp", `set-password-${Date.now()}.sql`);
writeFileSync(sqlFile, statements.join("\n") + "\n", "utf8");

let status = 0;
try {
  const res = wrangler(["d1", "execute", DB_NAME, scope, `--file=${sqlFile}`]);
  status = res.status ?? 1;
} finally {
  rmSync(sqlFile, { force: true });
}

if (status !== 0) {
  console.error(`\nUpdate failed (exit ${status}). Password was NOT changed.`);
  process.exit(status || 1);
}

// ─── Verify against the stored value ────────────────────────────────────────

const [check] = query(`SELECT password_hash FROM users WHERE id = ${sqlLiteral(user.id)} LIMIT 1`);
const ok = check && verify(password, check.password_hash);

if (!ok) {
  console.error("\nStored hash does not match the new password — investigate before relying on it.");
  process.exit(1);
}

console.log("\nVerified: the new password matches the stored hash.");
if (generated) {
  console.log(`\n  Password: ${password}\n`);
  console.log("Store it now — it is not recoverable from the database.");
} else {
  console.log("Password set from --password (not echoed).");
}
