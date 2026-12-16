import { STAFF_ROLES, staffCan, type StaffRole } from "@app/contracts";
import { AppError } from "@app/core";
import type { Ctx } from "@app/domain/context";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { AppEnv } from "../lib/app.ts";
import { ADMIN_BASE, ADMIN_ROUTES } from "../lib/staff.ts";
import { adminApp } from "./admin-app.ts";

const registered = adminApp.routes.filter((r) => r.method !== "ALL").map((r) => `${r.method} ${r.path}`);

/** The routes a role may call, per the map */
const allowed = (role: StaffRole) => registered.filter((k) => staffCan(role, ADMIN_ROUTES[k]!)).sort();

/** A test app whose viewer has `role`; handlers past the gate fail on the empty ctx, which is fine: only 401/403 count */
function appAs(role: StaffRole | null) {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("ctx", { viewer: role ? { id: "staff1", tier: 0, role } : null, log: { error: () => undefined } } as unknown as Ctx);
    await next();
  });
  app.route(ADMIN_BASE, adminApp);
  app.onError((err, c) => c.body(null, err instanceof AppError ? (err.status as 400) : 500));
  return app;
}

function call(app: Hono<AppEnv>, key: string) {
  const [method, path] = key.split(" ") as [string, string];
  const url = path.replace(/:(\w+)\{([^|}]+)[^}]*\}/g, "$2").replace(/:(\w+)/g, "x");
  return app.request(`${ADMIN_BASE}${url}`, { method });
}

/** Every staff member manages their own second factors */
const SECURITY = [
  "GET /security", "POST /security/totp", "POST /security/totp/confirm", "POST /security/passkeys/options", "POST /security/passkeys",
  "DELETE /security/factors/:id", "POST /security/recovery-codes",
];

describe("admin route permissions", () => {
  it("maps every registered admin route to an area, and nothing else", () => {
    expect(registered.filter((k) => !ADMIN_ROUTES[k])).toEqual([]);
    expect(Object.keys(ADMIN_ROUTES).filter((k) => !registered.includes(k))).toEqual([]);
  });

  it("keeps the moderator scope", () => {
    expect(allowed("moderator")).toEqual(
      [
        "GET /accounts", "GET /accounts/export", "GET /accounts/:id", "PUT /accounts/:id/status", "GET /accounts/:id/penalties", "POST /accounts/:id/penalties",
        "GET /characters", "PUT /characters/:id/paused",
        "GET /reports", "GET /reports/done", "GET /moderation/counts", "POST /reports/:id", "GET /moderation/blocks", "POST /moderation/blocks/:id", "GET /content", "POST /content/group/:id", "POST /content/:kind/:id", "PUT /content/:kind/:id/nsfw",
        "GET /links", "GET /links/domains", "PUT /links/domains", "PUT /links/:code/blocked", "GET /series", "GET /series/rules", "POST /series/:id/reports/dismiss", "GET /appeals", "POST /appeals/:id", "GET /boosts", "GET /boosts/stats", "POST /boosts/:id/stop",
        "GET /inbox", "GET /inbox/unread", "POST /inbox/read", ...SECURITY,
      ].sort(),
    );
  });

  it("gives finance money and config the settings, and neither moderation nor system", () => {
    expect(allowed("finance")).toEqual(
      [
        "GET /dashboard", "GET /dashboard/export", "GET /accounts", "GET /accounts/export", "GET /accounts/:id", "PUT /accounts/:id/cuts", "GET /cuts", "GET /boosts", "GET /boosts/stats", "POST /boosts/:id/stop",
        "GET /orders", "GET /orders/export", "GET /orders/stats", "POST /orders/:id/refund", "GET /subscriptions", "GET /subscriptions/summary", "POST /memberships/:id/cancel", "GET /payouts", "GET /payouts/stats", "POST /payouts/:id", "POST /maintenance/legacy-payouts",
        "GET /heat-pool/runs", "GET /heat-pool/runs/:month", "GET /heat-pool/runs/:month/export", "POST /heat-pool/runs/:month",
        "GET /tips", "GET /tips/export", "GET /messages", "GET /messages/export", "GET /plans", "PUT /plans/:id",
        "GET /inbox", "GET /inbox/unread", "POST /inbox/read", ...SECURITY,
      ].sort(),
    );
    expect(allowed("config")).toEqual(
      [
        "GET /config", "GET /config-values", "GET /config/saved", "PUT /config/:key", "DELETE /config/:key", "GET /referrals/stats", "GET /plans", "PUT /plans/:id",
        "GET /costs", "POST /costs/alerts/:day/:scope/dismiss",
        "GET /announcements", "POST /announcements", "PUT /announcements/:id", "DELETE /announcements/:id", "GET /copy", "PUT /copy", "PUT /copy/import",
        "GET /sounds", "POST /sounds/uploads", "POST /sounds", "PUT /sounds/:id", "POST /sounds/:id",
        "GET /inbox", "GET /inbox/unread", "POST /inbox/read", ...SECURITY,
      ].sort(),
    );
    expect(allowed("admin")).toEqual([...registered].sort());
  });

  it("answers 403 outside the role's areas and lets the rest through, on every route", async () => {
    for (const role of STAFF_ROLES) {
      const app = appAs(role);
      for (const key of registered) {
        const res = await call(app, key);
        expect([key, role, res.status === 403]).toEqual([key, role, !staffCan(role, ADMIN_ROUTES[key]!)]);
      }
    }
  });

  it("answers 401 without a session", async () => {
    const app = appAs(null);
    for (const key of registered) expect([key, (await call(app, key)).status]).toEqual([key, 401]);
  });
});
