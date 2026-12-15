import { defineConfig, defineWorker } from "cf/config";
import { COMPAT_DATE, HOST, WORKERS } from "../../infra/resources.ts";

/**
 * Admin console: a static SPA on its own hostname (assets only, no Worker code).
 * It calls the same API with an admin account's token; the API enforces roles.
 * Put the hostname behind Cloudflare Access for an extra gate.
 */
export const worker = defineWorker({
  name: WORKERS.admin,
  compatibilityDate: COMPAT_DATE,
  domains: [process.env.ADMIN_HOST ?? `admin.${HOST}`],
  assets: { notFoundHandling: "single-page-application" },
});

export default defineConfig({ worker });
