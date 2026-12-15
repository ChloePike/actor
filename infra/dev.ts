import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { PluginConfig } from "@cloudflare/vite-plugin";
import { D1 } from "./resources.ts";

/**
 * Local development wiring shared by every app's vite.config.ts (only applied to `vite serve`, never to builds).
 *
 * Without it each `cf dev` process keeps its own state next to its cloudflare.config.ts and names local D1
 * databases `<binding>-<worker>`, so api, realtime, jobs and web would each see different empty databases.
 * Here all processes persist to one directory and bind each D1 database by a fixed local ID, which is also
 * what `scripts/migrate.sh --local` migrates.
 */

/** Shared local state: `<repo>/.cloudflare/state/v3`. */
export const LOCAL_STATE_DIR = fileURLToPath(new URL("../.cloudflare/state", import.meta.url));

/** Local-only D1 IDs (`cf d1 ... --local` requires an ID). Never used for deploys. */
export const LOCAL_D1_IDS: Record<string, string> = {
  [D1.core]: "00000000-0000-4000-8000-000000000001",
  [D1.content]: "00000000-0000-4000-8000-000000000002",
  [D1.commerce]: "00000000-0000-4000-8000-000000000003",
};

/**
 * Fixed dev ports so the web dev server can proxy same-origin routes to the other Workers. DEV_PORT_OFFSET shifts all
 * of them, for a second stack next to a running one (scripts/e2e-stack.sh).
 */
const PORT_OFFSET = Number(process.env.DEV_PORT_OFFSET ?? 0);
export const DEV_PORTS = { web: 5173 + PORT_OFFSET, admin: 5174 + PORT_OFFSET, api: 8787 + PORT_OFFSET, realtime: 8788 + PORT_OFFSET, jobs: 8789 + PORT_OFFSET };

type LoadedConfig = Parameters<NonNullable<PluginConfig["config"]>>[0];

/** `.dev.vars` of the app being served (cf dev runs in the app directory). */
function devVars(): Record<string, string> {
  const file = resolve(process.cwd(), ".dev.vars");
  if (!existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) out[m[1]!] = m[2]!.replace(/^"(.*)"$/, "$1");
  }
  return out;
}

/**
 * - D1 bindings get the fixed local IDs.
 * - Text bindings take their value from `.dev.vars` when it names them (the plugin only reads secrets from it),
 *   so PUBLIC_ORIGIN, PAYMENT_PROVIDER etc. can point at localhost.
 * - Workers AI and Vectorize only run remotely, which needs Cloudflare credentials and bills the account: they are
 *   dropped unless CLOUDFLARE_API_TOKEN is set. Without Vectorize, recall and recommendations use their fallbacks.
 * - The ffmpeg container needs Docker and a long image build: it is dropped unless DEV_CONTAINERS=1.
 */
function localConfig(config: LoadedConfig): LoadedConfig {
  type AnyBinding = { type: string; name?: string; id?: string };
  const vars = devVars();
  const env: Record<string, AnyBinding> = {};
  for (const [key, binding] of Object.entries(config.worker.env ?? {}) as [string, AnyBinding][]) {
    if ((binding.type === "ai" || binding.type === "vectorize") && !process.env.CLOUDFLARE_API_TOKEN) continue;
    if (binding.type === "d1" && binding.name && LOCAL_D1_IDS[binding.name]) env[key] = { ...binding, id: LOCAL_D1_IDS[binding.name] };
    else if (binding.type === "text" && vars[key] !== undefined) env[key] = { ...binding, value: vars[key] } as AnyBinding;
    else env[key] = binding;
  }
  const worker = { ...config.worker, env: env as LoadedConfig["worker"]["env"] };
  if (process.env.DEV_CONTAINERS === "1") return { ...config, worker };
  const exports = Object.fromEntries(
    Object.entries(config.worker.exports ?? {}).map(([name, value]) => {
      if (!value || typeof value !== "object" || !("container" in value)) return [name, value];
      const { container: _container, ...rest } = value as Record<string, unknown>;
      return [name, rest];
    }),
  );
  return { ...config, containers: [], worker: { ...worker, exports: exports as LoadedConfig["worker"]["exports"] } };
}

/** Options for `cloudflare()`: shared persistence and pinned D1 IDs when serving, defaults otherwise. */
export function cloudflareDev(command: "serve" | "build"): PluginConfig {
  if (command !== "serve") return {};
  return { persistState: { path: LOCAL_STATE_DIR }, config: localConfig };
}
