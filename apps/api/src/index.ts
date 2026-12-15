import { AppError } from "@app/core";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { contextMiddleware } from "./lib/context.ts";
import type { AppEnv } from "./lib/app.ts";
import { accountRoutes } from "./routes/accounts.ts";
import { adminRoutes } from "./routes/admin.ts";
import { adminAccountRoutes } from "./routes/admin-accounts.ts";
import { adminAuditRoutes } from "./routes/admin-audit.ts";
import { adminModerationRoutes } from "./routes/admin-moderation.ts";
import { adminOidcRoutes } from "./routes/admin-oidc.ts";
import { adminTopicRoutes } from "./routes/admin-topics.ts";
import { adminConsoleRoutes } from "./routes/admin-console.ts";
import { siteRoutes } from "./routes/site.ts";
import { adminAuthRoutes, authRoutes } from "./routes/auth.ts";
import { characterRoutes } from "./routes/characters.ts";
import { chatRoutes } from "./routes/chat.ts";
import { aiRoutes } from "./routes/ai.ts";
import { configRoutes } from "./routes/config.ts";
import { contentRoutes } from "./routes/content.ts";
import { dramaRoutes } from "./routes/drama.ts";
import { exploreRoutes } from "./routes/explore.ts";
import { adminGrowthRoutes } from "./routes/admin-growth.ts";
import { growthRoutes } from "./routes/growth.ts";
import { graphqlRoutes } from "./routes/graphql.ts";
import { meRoutes } from "./routes/me.ts";
import { oauthRoutes, wellKnownRoutes } from "./routes/oidc.ts";
import { partnerRoutes } from "./routes/partner.ts";
import { paymentRoutes } from "./routes/payments.ts";

const app = new Hono<AppEnv>();

// Only the admin console is cross-origin; every other client is same-origin and never preflights.
// Credentials carry the console's refresh cookie to /api/v1/admin/auth/*; the bookmark keeps reads after writes consistent.
app.use("/api/v1/admin/*", (c, next) =>
  cors({ origin: c.env.ADMIN_ORIGIN, credentials: true, allowHeaders: ["authorization", "content-type", "x-d1-bookmark", "idempotency-key"], exposeHeaders: ["x-d1-bookmark"], maxAge: 86400 })(c, next),
);
app.use("*", contextMiddleware);

app.onError((err, c) => {
  if (err instanceof AppError) return c.json({ error: { code: err.code, message: err.message, details: err.details } }, err.status as 400);
  c.get("ctx")?.log.error("unhandled", { err: String(err), stack: err instanceof Error ? err.stack : undefined });
  return c.json({ error: { code: "internal", message: "internal error" } }, 500);
});
app.notFound((c) => c.json({ error: { code: "not_found", message: "not found" } }, 404));

const v1 = new Hono<AppEnv>()
  .route("/auth", authRoutes)
  .route("/accounts", accountRoutes)
  .route("/characters", characterRoutes)
  .route("/", contentRoutes)
  .route("/", exploreRoutes)
  .route("/", growthRoutes)
  .route("/drama", dramaRoutes)
  .route("/chat", chatRoutes)
  .route("/ai", aiRoutes)
  .route("/me", meRoutes)
  .route("/payments", paymentRoutes)
  .route("/config", configRoutes)
  .route("/graphql", graphqlRoutes)
  .route("/partner", partnerRoutes)
  .route("/admin/auth", adminAuthRoutes)
  .route("/admin", adminRoutes)
  .route("/admin", adminAccountRoutes)
  .route("/admin", adminModerationRoutes)
  .route("/admin", adminOidcRoutes)
  .route("/admin", adminTopicRoutes)
  .route("/admin", adminAuditRoutes)
  .route("/admin", adminConsoleRoutes)
  .route("/admin", adminGrowthRoutes)
  .route("/", siteRoutes);

app.route("/api/v1", v1);
app.route("/oauth", oauthRoutes);
app.route("/.well-known", wellKnownRoutes);

export default { fetch: app.fetch } satisfies ExportedHandler<Env>;
export type ApiApp = typeof v1;
