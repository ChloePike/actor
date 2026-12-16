import { AnnouncementSeen, FEATURED_PLACEMENTS, type FeaturedItem, type LiveAnnouncement } from "@app/contracts";
import * as publiccache from "@app/domain/publiccache";
import * as system from "@app/domain/system";
import { LOCALES, resolveLocale } from "@app/i18n";
import * as v from "valibot";
import { router } from "../lib/app.ts";
import { body } from "../lib/validate.ts";

/** Site-wide content staff manage in the console: announcement banners, copy overrides, featured slots. */
export const siteRoutes = router()
  .get("/announcements", async (c) => {
    const ctx = c.get("ctx");
    const locale = resolveLocale(c.req.query("locale"));
    c.header("cache-control", `${ctx.viewer ? "private" : "public"}, max-age=60`);
    return c.json({ items: ctx.viewer ? await system.live(ctx, ctx.viewer.tier, locale) : await publiccache.liveAnnouncements(ctx, locale) } satisfies { items: LiveAnnouncement[] });
  })
  // Read stats: the web app reports a banner shown or dismissed once per device
  .post("/announcements/:id/seen", async (c) => {
    const { event } = await body(c, AnnouncementSeen);
    await system.announcementSeen(c.get("ctx"), c.req.param("id"), event);
    return c.body(null, 204);
  })
  // Overrides of the bundled catalog for one locale, merged over it by the web app
  .get("/copy/:locale", async (c) => {
    const locale = c.req.param("locale");
    if (!(locale in LOCALES)) return c.json({ values: {} });
    c.header("cache-control", "public, max-age=60");
    return c.json({ values: await publiccache.copyValues(c.get("ctx"), locale) } satisfies { values: Record<string, string> });
  })
  .get("/featured/:placement", async (c) => {
    const r = v.safeParse(v.picklist(FEATURED_PLACEMENTS), c.req.param("placement"));
    if (!r.success) return c.json({ items: [] });
    const placement = r.output;
    const ctx = c.get("ctx");
    c.header("cache-control", `${ctx.viewer ? "private" : "public"}, max-age=60`);
    return c.json({ items: await publiccache.featuredSlots(ctx, placement) } satisfies { items: FeaturedItem[] });
  });
