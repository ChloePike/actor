import { router } from "../lib/app.ts";

/** Public client config. Cached briefly at the edge; clients refetch on a ConfigChanged frame. */
export const configRoutes = router().get("/", async (c) => {
  const cfg = c.get("ctx").config;
  const [tiers, boost, slot, fee, minNsfw] = await Promise.all([
    cfg.get("tiers", {}),
    cfg.get("boost.points_per_hour", 20),
    cfg.get("character.extra_slot_points", 500),
    cfg.get("commerce.platform_fee_pct", 20),
    cfg.get("age.min_nsfw", 18),
  ]);
  c.header("cache-control", "public, max-age=15");
  return c.json({ tiers, boostPointsPerHour: boost, extraSlotPoints: slot, platformFeePct: fee, minNsfwAge: minNsfw, googleClientId: c.env.GOOGLE_CLIENT_ID, turnstileSiteKey: c.env.TURNSTILE_SITE_KEY });
});
