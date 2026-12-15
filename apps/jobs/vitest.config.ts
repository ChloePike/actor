import { defineConfig } from "vitest/config";

// Unit tests run in Node without the Cloudflare plugin: only modules that don't import cloudflare:workers are tested.
export default defineConfig({ test: { include: ["src/**/*.test.ts"] } });
