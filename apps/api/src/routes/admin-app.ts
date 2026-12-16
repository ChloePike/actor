import { router } from "../lib/app.ts";
import { staffGate } from "../lib/staff.ts";
import { adminRoutes } from "./admin.ts";
import { adminAccountRoutes } from "./admin-accounts.ts";
import { adminAuditRoutes } from "./admin-audit.ts";
import { adminConsoleRoutes } from "./admin-console.ts";
import { adminGrowthRoutes } from "./admin-growth.ts";
import { adminLinkRoutes } from "./admin-links.ts";
import { adminModerationRoutes } from "./admin-moderation.ts";
import { adminOidcRoutes } from "./admin-oidc.ts";
import { adminSecurityRoutes } from "./admin-security.ts";
import { adminSoundRoutes } from "./admin-sounds.ts";
import { adminTopicRoutes } from "./admin-topics.ts";

/** Every staff route under /api/v1/admin (sign-in is apart, in auth.ts), behind the role check */
export const adminApp = router()
  .use("*", staffGate)
  .route("/", adminRoutes)
  .route("/", adminAccountRoutes)
  .route("/", adminModerationRoutes)
  .route("/", adminOidcRoutes)
  .route("/", adminTopicRoutes)
  .route("/", adminLinkRoutes)
  .route("/", adminAuditRoutes)
  .route("/", adminConsoleRoutes)
  .route("/", adminGrowthRoutes)
  .route("/", adminSecurityRoutes)
  .route("/", adminSoundRoutes);
