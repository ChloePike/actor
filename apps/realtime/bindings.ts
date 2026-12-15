import { bindings } from "cf/config";
import { D1, QUEUES } from "../../infra/resources.ts";

/** Kept apart from cloudflare.config.ts so source files can derive their Env type without a cycle. */
export const realtimeBindings = {
  DB_CORE: bindings.d1({ name: D1.core }),
  DB_CONTENT: bindings.d1({ name: D1.content }),
  DB_COMMERCE: bindings.d1({ name: D1.commerce }),
  JOBS: bindings.queue<import("@app/core").Job>({ name: QUEUES.jobs }),
  TOKEN_SECRET: bindings.secret(),
};
