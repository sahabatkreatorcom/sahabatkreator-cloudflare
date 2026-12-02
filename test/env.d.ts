import type { Env as WorkerEnv } from "../src/types";
import type { D1Migration } from "@cloudflare/vitest-plugin";

/**
 * `cloudflare:test` exposes `env` as `Cloudflare.Env` (see
 * `@cloudflare/vitest-pool-workers/types`), not as the Worker's own `Env` type.
 * Augmenting the global namespace is what makes `env.DB`, `env.MEDIA`, … typed
 * inside tests exactly as they are in production code.
 */
declare global {
  namespace Cloudflare {
    interface Env extends WorkerEnv {
      /** Injected by vitest.config.ts via `miniflare.bindings`. */
      TEST_MIGRATIONS: D1Migration[];
      /** Demo fixtures from `seeds/`, applied after the schema. */
      TEST_SEED: D1Migration[];
    }
  }
}

export {};
