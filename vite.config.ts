import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The web app builds to dist/web and is served by the Worker's ASSETS binding.
// During development Vite proxies /api and /webhooks to `wrangler dev`.
export default defineConfig({
  plugins: [react()],
  root: "web",
  build: {
    outDir: "../dist/web",
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    port: 5173,
    // Regex keys (they start with `^`): a plain "/api" key also matches the
    // module URL /api.ts, which the proxy would then hand to the Worker and get
    // index.html back for — breaking the SPA in dev.
    proxy: {
      "^/api/": {
        target: "http://127.0.0.1:8787",
        changeOrigin: true,
      },
      "^/webhooks/": {
        target: "http://127.0.0.1:8787",
        changeOrigin: true,
      },
    },
  },
});
