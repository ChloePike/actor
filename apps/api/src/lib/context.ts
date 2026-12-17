import { originHosts } from "@app/contracts";
import { BOOKMARK_HEADER, ConfigCache, ConfigStore, DbSessions, analyticsEventLog, createLogger, manualStablecoinPayouts, parseBookmarks, queueJobBus, kvPublicCache, vectorizeIndex, verifyToken } from "@app/core";
import { d1ConfigSource } from "@app/domain/config";
import type { Ctx } from "@app/domain/context";
import type { MiddlewareHandler } from "hono";
import { r2MediaStore } from "../adapters/media.ts";
import { apiPaymentProvider } from "../adapters/payments.ts";
import { hubRateLimiter, hubRecommendStore, realtimePort } from "../adapters/realtime.ts";
import type { AppEnv } from "./app.ts";

// One config store per isolate; revalidated by version row (see @app/core ConfigCache).
const configStore = new ConfigStore();
const baseLog = createLogger({ worker: "api" });

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * What a suspended account's token still reaches: its own account, standing, decisions and appeals, and signing out.
 * Elsewhere it counts as signed out (public reads still work) and signed-in routes answer account_suspended.
 */
const SUSPENDED_ROUTES = /^(GET \/api\/v1\/accounts\/me|GET \/api\/v1\/me\/standing|GET \/api\/v1\/me\/decisions\/[^/]+|POST \/api\/v1\/me\/decisions\/[^/]+\/appeal|POST \/api\/v1\/auth\/logout)$/;
export const suspendedMayCall = (method: string, path: string) => SUSPENDED_ROUTES.test(`${method} ${path}`);

/**
 * Builds the per-request domain context:
 * - D1 sessions: reads go to the nearest replica unless the client sent a bookmark;
 *   writes start on the primary. The updated bookmark is returned in x-d1-bookmark.
 * - Viewer from the bearer token (one HMAC, no database lookup).
 */
export const contextMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const env = c.env;
  const config = new ConfigCache(d1ConfigSource(env.DB_CORE.withSession("first-unconstrained")), configStore);
  const write = WRITE_METHODS.has(c.req.method);
  const db = new DbSessions({ core: env.DB_CORE, content: env.DB_CONTENT, commerce: env.DB_COMMERCE }, parseBookmarks(c.req.header(BOOKMARK_HEADER) ?? null), write);

  let viewer: Ctx["viewer"] = null;
  let sessionId: string | null = null;
  let suspended = false;
  const auth = c.req.header("authorization");
  if (auth?.startsWith("Bearer ")) {
    const claims = await verifyToken(auth.slice(7), env.TOKEN_SECRET, "access");
    if (claims?.sus && !suspendedMayCall(c.req.method, c.req.path)) suspended = true;
    else if (claims) {
      viewer = { id: claims.sub, tier: claims.tier ?? 0, role: claims.role };
      sessionId = claims.sid;
    }
  }

  const ctx: Ctx = {
    db,
    jobs: queueJobBus(env.JOBS),
    config,
    realtime: realtimePort(env),
    media: r2MediaStore(env),
    payments: apiPaymentProvider(env),
    stablecoins: manualStablecoinPayouts,
    log: baseLog.child({ path: c.req.path, method: c.req.method }),
    recommend: { vectors: vectorizeIndex(env.VECTORS), store: hubRecommendStore(env), events: analyticsEventLog(env.RECOMMEND_EVENTS) },
    rate: hubRateLimiter(env),
    ownHosts: originHosts([env.PUBLIC_ORIGIN, env.MEDIA_ORIGIN, env.ADMIN_ORIGIN]),
    publicCache: env.PUBLIC_CACHE ? kvPublicCache(env.PUBLIC_CACHE) : undefined,
    now: Date.now(),
    viewer,
  };
  c.set("ctx", ctx);
  c.set("sessionId", sessionId);
  c.set("suspended", suspended);
  await next();
  const bm = db.bookmarkHeader();
  if (bm) c.header(BOOKMARK_HEADER, bm);
};
