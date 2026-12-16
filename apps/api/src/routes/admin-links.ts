import { AdminLinkQuery, SetDomainBlocked, SetLinkBlocked, type BlockedDomainsView } from "@app/contracts";
import * as links from "@app/domain/links";
import { router } from "../lib/app.ts";
import { audit } from "../lib/audit.ts";
import { staffOf } from "../lib/guards.ts";
import { body, limitOf, query } from "../lib/validate.ts";

/** Links in user content (/l/<code>): search, top clicked, block a link or a whole domain (antispam.text.domains). */
export const adminLinkRoutes = router()
  .get("/links", async (c) => {
    staffOf(c);
    return c.json(await links.adminList(c.get("ctx"), query(c, AdminLinkQuery), limitOf(c, 50, 100)));
  })
  .get("/links/domains", async (c) => {
    staffOf(c);
    return c.json({ domains: await links.blockedDomains(c.get("ctx")) } satisfies BlockedDomainsView);
  })
  .put("/links/domains", async (c) => {
    const me = staffOf(c);
    const input = await body(c, SetDomainBlocked);
    const ctx = c.get("ctx");
    const out = await links.setDomainBlocked(ctx, input.domain, input.blocked, me.id);
    ctx.config.invalidate();
    await audit(ctx.db.primary("core"), me.id, "link.domain_blocked", out.domain, input.blocked);
    return c.json({ domains: out.domains } satisfies BlockedDomainsView);
  })
  .put("/links/:code/blocked", async (c) => {
    const me = staffOf(c);
    const { blocked } = await body(c, SetLinkBlocked);
    const ctx = c.get("ctx");
    const view = await links.setBlocked(ctx, c.req.param("code"), blocked);
    await audit(ctx.db.primary("core"), me.id, "link.blocked", view.code, { blocked, url: view.url });
    return c.json(view);
  });
