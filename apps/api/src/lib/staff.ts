import { staffCan, type StaffArea } from "@app/contracts";
import { AppError } from "@app/core";
import type { MiddlewareHandler } from "hono";
import { matchedRoutes } from "hono/route";
import type { AppEnv } from "./app.ts";

export const ADMIN_BASE = "/api/v1/admin";

/**
 * The console area of every admin route, keyed "METHOD /path" as registered (below /api/v1/admin). A route missing
 * here answers 403 to everyone; routes.test.ts keeps this map and the registered routes in step.
 */
export const ADMIN_ROUTES: Record<string, StaffArea> = {
  "GET /dashboard": "dashboard",
  "GET /dashboard/export": "dashboard",

  "GET /accounts": "accounts",
  "GET /accounts/export": "accounts",
  "GET /accounts/:id": "accounts",
  "PUT /accounts/:id/status": "standing",
  "GET /accounts/:id/penalties": "standing",
  "POST /accounts/:id/penalties": "standing",
  "PUT /accounts/:id/verified": "grants",
  "POST /accounts/:id/points": "grants",
  "PUT /accounts/:id/tier": "grants",
  "PUT /accounts/:id/cuts": "cuts",

  "GET /characters": "characters",
  "PUT /characters/:id/paused": "characters",
  "PUT /characters/:id/official": "curation",
  "POST /characters": "curation",

  "GET /reports": "moderation",
  "GET /reports/done": "moderation",
  "GET /moderation/counts": "moderation",
  "POST /reports/:id": "moderation",
  "GET /moderation/blocks": "moderation",
  "POST /moderation/blocks/:id": "moderation",
  "GET /content": "moderation",
  "POST /content/group/:id": "moderation",
  "POST /content/:kind/:id": "moderation",
  "PUT /content/:kind/:id/nsfw": "moderation",
  "GET /series": "moderation",
  "GET /series/rules": "moderation",
  "POST /series/:id/reports/dismiss": "moderation",
  "GET /links": "moderation",
  "GET /links/domains": "moderation",
  "PUT /links/domains": "moderation",
  "PUT /links/:code/blocked": "moderation",
  "GET /appeals": "moderation",
  "POST /appeals/:id": "moderation",

  "GET /featured": "curation",
  "POST /featured": "curation",
  "DELETE /featured/:id": "curation",
  "GET /charts/:chart/hidden": "curation",
  "GET /charts/:chart/ranking": "curation",
  "PUT /charts/:chart/:id": "curation",
  "GET /drama/categories/:key": "curation",
  "GET /series/:id/categories": "curation",
  "PUT /series/:id/categories": "curation",
  "GET /topics": "curation",
  "PUT /topics/:tag/blocked": "curation",
  "PUT /topics/:tag/curation": "curation",

  "GET /boosts": "boosts",
  "GET /boosts/stats": "boosts",
  "POST /boosts/:id/stop": "boosts",
  "GET /orders": "orders",
  "GET /orders/export": "orders",
  "GET /orders/stats": "orders",
  "GET /payouts/stats": "payouts",
  "POST /orders/:id/refund": "orders",
  "GET /subscriptions": "subscriptions",
  "GET /subscriptions/summary": "subscriptions",
  "POST /memberships/:id/cancel": "subscriptions",
  "GET /payouts": "payouts",
  "POST /payouts/:id": "payouts",
  "GET /tips": "tips",
  "GET /tips/export": "tips",
  "GET /messages": "tips",
  "GET /messages/export": "tips",
  "GET /cuts": "cuts",
  "GET /plans": "plans",
  "PUT /plans/:id": "plans",

  "GET /config": "config",
  "GET /config-values": "config",
  "GET /config/saved": "config",
  "PUT /config/:key": "config",
  "GET /referrals/stats": "config",
  "DELETE /config/:key": "config",
  "GET /costs": "costs",
  "POST /costs/alerts/:day/:scope/dismiss": "costs",
  "GET /announcements": "announcements",
  "POST /announcements": "announcements",
  "PUT /announcements/:id": "announcements",
  "DELETE /announcements/:id": "announcements",
  "GET /copy": "copy",
  "PUT /copy": "copy",
  "PUT /copy/import": "copy",

  "GET /inbox": "inbox",
  "GET /inbox/unread": "inbox",
  "POST /inbox/read": "inbox",

  "GET /creator-applications": "creators",
  "POST /creator-applications/:id": "creators",
  "GET /creators": "creators",
  "POST /creators/:id/suspend": "creators",
  "POST /creators/:id/reinstate": "creators",
  "GET /oidc-clients": "oidc",
  "POST /oidc-clients": "oidc",
  "POST /oidc-clients/:id/rotate-secret": "oidc",
  "PUT /oidc-clients/:id/disabled": "oidc",
  "GET /staff": "system",
  "PUT /staff": "system",
  "DELETE /staff/:id/2fa": "system",

  "GET /security": "security",
  "POST /security/totp": "security",
  "POST /security/totp/confirm": "security",
  "POST /security/passkeys/options": "security",
  "POST /security/passkeys": "security",
  "DELETE /security/factors/:id": "security",
  "POST /security/recovery-codes": "security",

  "GET /sounds": "sounds",
  "POST /sounds/uploads": "sounds",
  "POST /sounds": "sounds",
  "PUT /sounds/:id": "sounds",
  "POST /sounds/:id": "sounds",
  "GET /reserved-usernames": "system",
  "PUT /reserved-usernames": "system",
  "DELETE /reserved-usernames/:name": "system",
  "POST /maintenance/post-privacy": "system",
  "POST /maintenance/account-search": "system",
  "POST /maintenance/relationship-chats": "system",
  "POST /maintenance/series-search": "system",
  "POST /maintenance/legacy-payouts": "payouts",
  "GET /heat-pool/runs": "payouts",
  "GET /heat-pool/runs/:month": "payouts",
  "GET /heat-pool/runs/:month/export": "payouts",
  "POST /heat-pool/runs/:month": "payouts",
  "POST /recommend/reindex/:subject{post|series}": "system",
  "GET /audit": "audit",
  "GET /audit/export": "audit",
};

/** "METHOD /path" of the handler that answers this request, or null when none matched (a 404) */
export function adminRouteKey(c: Parameters<MiddlewareHandler<AppEnv>>[0]): string | null {
  const r = matchedRoutes(c).find((m) => m.method !== "ALL");
  return r ? `${r.method} ${r.path.slice(ADMIN_BASE.length)}` : null;
}

/** Runs before every admin route except sign-in (/admin/auth/*) */
export const staffGate: MiddlewareHandler<AppEnv> = async (c, next) => {
  const key = adminRouteKey(c);
  if (!key || key.includes(" /auth/")) return next();
  const viewer = c.get("ctx").viewer;
  if (!viewer) throw new AppError("unauthorized");
  const area = ADMIN_ROUTES[key];
  if (!area || !staffCan(viewer.role, area)) throw new AppError("forbidden");
  await next();
};
