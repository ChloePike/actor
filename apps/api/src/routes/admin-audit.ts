import { AuditQuery } from "@app/contracts";
import * as accounts from "@app/domain/accounts";
import { stream } from "hono/streaming";
import { router } from "../lib/app.ts";
import { staffOf } from "../lib/guards.ts";
import { query } from "../lib/validate.ts";

const MAX_EXPORT_ROWS = 50_000;

/** Read-only audit log for admins (moderators' own actions are in it, so they do not get to read it). */
export const adminAuditRoutes = router()
  .get("/audit", async (c) => {
    staffOf(c);
    const { actor, action, category, target, cursor, limit } = query(c, AuditQuery);
    return c.json(await accounts.auditLog(c.get("ctx"), { actor: actor || undefined, action: action || undefined, category, target: target || undefined }, cursor, limit));
  })
  .get("/audit/export", async (c) => {
    staffOf(c);
    const { actor, action, category, target } = query(c, AuditQuery);
    const ctx = c.get("ctx");
    c.header("content-type", "text/csv; charset=utf-8");
    c.header("content-disposition", 'attachment; filename="audit.csv"');
    return stream(
      c,
      async (s) => {
        for await (const chunk of accounts.auditCsv(ctx, { actor: actor || undefined, action: action || undefined, category, target: target || undefined }, MAX_EXPORT_ROWS)) await s.write(chunk);
      },
      (e) => ctx.log.error("audit export failed", { err: String(e) }),
    );
  });
