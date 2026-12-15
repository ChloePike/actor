import { ModelError, type CompletionRequest, type CompletionResult, type EmbedPurpose, type ModelBackend, type ModelCall, type ModelProvider, type Purpose } from "./provider.ts";

/** Where a purpose's calls go: a backend by name and the model id there. */
export interface Route {
  provider: string;
  model: string;
  /** Another id of the same model, for a hedged request (`hedgeAfterMs`). Unset: the same id again. */
  hedge?: string;
  /** No answer in this long: the call fails (the callers' own shorter bounds still apply). Unset: `defaultTimeoutMs`. */
  timeoutMs?: number;
  /** Video routes: the shortest and longest clip the model makes, in seconds */
  seconds?: [number, number];
}

export interface RouterOptions {
  routes: Record<Purpose, Route>;
  embedRoutes: Record<EmbedPurpose, Route>;
  /** The backends by the names routes use ("openai", "workers-ai"). A route to a missing backend fails its calls. */
  backends: Record<string, ModelBackend | undefined>;
  defaultTimeoutMs: number;
  /** Called once per call, after it settles (the apps write it to Analytics Engine when bound). */
  onCall?: (call: ModelCall) => void;
}

/** The one `ModelProvider` the apps use: each call goes to the backend and model its purpose is routed to. */
export function routedModel(opts: RouterOptions): ModelProvider {
  const backend = (route: Route): ModelBackend => {
    const b = opts.backends[route.provider];
    if (!b) throw new ModelError(`No model backend "${route.provider}" is configured`, 501, "unsupported");
    return b;
  };

  const logged = async (req: CompletionRequest, route: Route, model: string, signal: AbortSignal): Promise<CompletionResult> => {
    const started = Date.now();
    let result: CompletionResult | undefined;
    const timeout = AbortSignal.timeout(route.timeoutMs ?? opts.defaultTimeoutMs);
    const both = AbortSignal.any([signal, timeout]);
    try {
      const stopped = new Promise<never>((_, reject) => both.addEventListener("abort", () => reject(new ModelError(timeout.aborted ? "Model call timed out" : "Model call cancelled", 504, "timeout")), { once: true }));
      // Settles after the race too, when the hedge is cancelled: nobody is waiting on it then.
      stopped.catch(() => {});
      result = await Promise.race([backend(route).complete(req, model, both), stopped]);
      return result;
    } finally {
      // A request cancelled because the other answered first is not a failure of the route; it is not counted.
      if (!signal.aborted || result) opts.onCall?.({ purpose: req.purpose, provider: route.provider, model, served: result?.model, ok: !!result, latencyMs: Date.now() - started, usage: result?.usage });
    }
  };

  return {
    async complete(req) {
      const route = opts.routes[req.purpose];
      if (req.hedgeAfterMs === undefined) return logged(req, route, route.model, new AbortController().signal);
      // The second request goes only if the first is still out at `hedgeAfterMs`; whichever answers first wins and the
      // other is cancelled. One that fails leaves the other to answer.
      const first = new AbortController();
      const second = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const primary = logged(req, route, route.model, first.signal);
      const hedged = new Promise<CompletionResult>((resolve, reject) => {
        let asked = false;
        const ask = () => {
          if (asked) return;
          asked = true;
          logged(req, route, route.hedge ?? route.model, second.signal).then(resolve, reject);
        };
        timer = setTimeout(ask, req.hedgeAfterMs);
        // A first request that fails before then has the second asked at once.
        primary.catch(ask);
      });
      try {
        return await Promise.any([primary, hedged]);
      } catch (e) {
        throw e instanceof AggregateError ? e.errors[0] : e;
      } finally {
        if (timer) clearTimeout(timer);
        first.abort();
        second.abort();
      }
    },

    async embed(texts, purpose) {
      const route = opts.embedRoutes[purpose];
      const b = backend(route);
      if (!b.embed) throw new ModelError(`Backend "${route.provider}" does not embed`, 501, "unsupported");
      const started = Date.now();
      let ok = false;
      try {
        const out = await b.embed(texts, route.model);
        ok = true;
        return out;
      } finally {
        opts.onCall?.({ purpose: `embed:${purpose}`, provider: route.provider, model: route.model, ok, latencyMs: Date.now() - started });
      }
    },
  };
}
