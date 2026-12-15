import type { PublicConfig, TierEntitlements } from "@app/contracts";
import { priceBounds } from "@app/domain/drama";
import * as stories from "@app/domain/stories";
import { router } from "../lib/app.ts";

/** Public client config. Cached briefly at the edge; clients refetch on a ConfigChanged frame. */
export const configRoutes = router().get("/", async (c) => {
  const cfg = c.get("ctx").config;
  const [tiers, boost, slot, fee, minNsfw, dramaPriceBounds, soundLimits] = await Promise.all([
    cfg.get<Record<string, TierEntitlements>>("tiers", {}),
    cfg.get<number>("boost.points_per_hour", 20),
    cfg.get<number>("character.extra_slot_points", 500),
    cfg.get<number>("commerce.platform_fee_pct", 20),
    cfg.get<number>("age.min_nsfw", 18),
    priceBounds(c.get("ctx")),
    stories.soundLimits(c.get("ctx")),
  ]);
  c.header("cache-control", "public, max-age=15");
  return c.json({ tiers, boostPointsPerHour: boost, extraSlotPoints: slot, platformFeePct: fee, minNsfwAge: minNsfw, dramaPriceBounds, soundLimits, googleClientId: c.env.GOOGLE_CLIENT_ID, turnstileSiteKey: c.env.TURNSTILE_SITE_KEY } satisfies PublicConfig);
});
