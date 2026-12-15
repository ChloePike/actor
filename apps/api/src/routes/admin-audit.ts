import { AuditQuery } from "@app/contracts";
import * as accounts from "@app/domain/accounts";
import { router } from "../lib/app.ts";
import { adminOf } from "../lib/guards.ts";
import { query } from "../lib/validate.ts";

/** Read-only audit log for admins (moderators' own actions are in it, so they do not get to read it). */
export const adminAuditRoutes = router().get("/audit", async (c) => {
  adminOf(c);
  const { actor, action, cursor, limit } = query(c, AuditQuery);
  return c.json(await accounts.auditLog(c.get("ctx"), { actor: actor || undefined, action: action || undefined }, cursor, limit));
});
