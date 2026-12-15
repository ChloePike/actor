import type { FeatureFlags, PublicConfig, TierEntitlements } from "@app/contracts";
import { settings as boostSettings } from "@app/domain/boost";
import { CONFIG_DEFAULTS } from "@app/domain/config";
import { priceBounds } from "@app/domain/drama";
import * as geo from "@app/domain/geo";
import * as stories from "@app/domain/stories";
import { router } from "../lib/app.ts";

/** Public client config. Cached briefly at the edge; clients refetch on a ConfigChanged frame. */
export const configRoutes = router().get("/", async (c) => {
  const ctx = c.get("ctx");
  const cfg = ctx.config;
  const [tiers, boost, slot, cuts, minNsfw, dramaPriceBounds, soundLimits, features, geoProvider] = await Promise.all([
    cfg.get<Record<string, TierEntitlements>>("tiers", {}),
    boostSettings(ctx),
    cfg.get<number>("character.extra_slot_points", CONFIG_DEFAULTS["character.extra_slot_points"]),
    cfg.get<Record<string, number>>("commerce.cuts", CONFIG_DEFAULTS["commerce.cuts"]),
    cfg.get<number>("age.min_nsfw", 18),
    priceBounds(ctx),
    stories.soundLimits(ctx),
    cfg.get<Partial<FeatureFlags>>("features", {}),
    geo.provider(ctx),
  ]);
  c.header("cache-control", "public, max-age=15");
  return c.json({
    tiers,
    boost: { pointsPer1000: boost.pointsPer1000, minPoints: boost.minPoints, maxPoints: boost.maxPoints, maxDays: boost.maxDays },
    extraSlotPoints: slot,
    cuts,
    minNsfwAge: minNsfw,
    dramaPriceBounds,
    soundLimits,
    googleClientId: c.env.GOOGLE_CLIENT_ID,
    turnstileSiteKey: c.env.TURNSTILE_SITE_KEY,
    vapidPublicKey: c.env.VAPID_PUBLIC_KEY,
    features: { signupOpen: features.signupOpen !== false, paidMessages: features.paidMessages !== false },
    placeSearch: geoProvider !== "off",
  } satisfies PublicConfig);
});
