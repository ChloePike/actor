import { defineConfig } from "vitest/config";

// Edge Worker unit tests run in Node without the Cloudflare plugin (the SPA is covered by e2e).
export default defineConfig({ test: { include: ["src/edge/**/*.test.ts"] } });
