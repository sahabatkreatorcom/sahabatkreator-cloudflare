import { beforeAll } from "vitest";
import { applyD1Migrations, env } from "cloudflare:test";

// Schema + seed fixtures, applied once per test file. With isolated storage on,
// each test gets its own overlay of this state, so tests can insert fixtures
// without leaking into each other.
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  await applyD1Migrations(env.DB, env.TEST_SEED);
});
