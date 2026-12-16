import { defineConfig } from "@playwright/test";
import { WEB } from "./support/env.ts";

/**
 * End-to-end suite against a running local stack (docs/dev.md, "End-to-end tests").
 * One worker: specs share stable accounts whose refresh tokens rotate, and the stack is a single local instance.
 */
export default defineConfig({
  testDir: "./specs",
  outputDir: "./test-results",
  workers: 1,
  fullyParallel: false,
  // A first run signs every account up, and sign-in waits out the auth rate limit shared with everything on the machine
  timeout: 180_000,
  expect: { timeout: 10_000 },
  // On a fresh stack (CI) the four local processes sharing one SQLite state can hit SQLITE_BUSY now and then
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"]],
  use: {
    baseURL: WEB,
    trace: "off",
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    launchOptions: process.env.E2E_CHROMIUM ? { executablePath: process.env.E2E_CHROMIUM } : {},
  },
});
