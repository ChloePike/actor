import { defineConfig } from "vitest/config";

// Edge Worker and lib unit tests run in Node without the Cloudflare plugin (the screens are covered by e2e).
export default defineConfig({ test: { include: ["src/edge/**/*.test.ts", "src/lib/**/*.test.ts"] } });
