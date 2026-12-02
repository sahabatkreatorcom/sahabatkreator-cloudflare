import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";

/**
 * Tests run inside the real Workers runtime (workerd) with real D1/R2/Queues
 * bindings, because the thing most worth testing here — tenant isolation — is
 * enforced by SQL and middleware, not by pure functions.
 *
 * Migrations are read once at config time and handed to the test worker as a
 * binding, then applied in `test/setup.ts`. `readD1Migrations` splits the files
 * properly, which naive `exec()` does not (0004 contains triggers with
 * semicolons inside BEGIN…END).
 */
export default defineConfig(async () => {
  // Schema and demo fixtures are read separately: `seeds/` is deliberately not
  // part of `migrations/` so `wrangler d1 migrations apply` can never push demo
  // accounts into a real environment.
  const [migrations, seed] = await Promise.all([
    readD1Migrations("./migrations"),
    readD1Migrations("./seeds"),
  ]);

  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        // Never reach for real Cloudflare resources from a test run.
        remoteBindings: false,
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            TEST_SEED: seed,
            // Required by the integration tests: secrets are refused without it,
            // which is the production behaviour too (see lib/integrations.ts).
            ENCRYPTION_KEY: "vitest-encryption-key-not-a-real-secret",
          },
        },
      }),
    ],
    test: {
      include: ["test/**/*.test.ts"],
      setupFiles: ["./test/setup.ts"],
    },
  };
});
