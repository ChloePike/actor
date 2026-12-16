import type { FeatureFlags, LegalValues, PublicConfig, TierEntitlements } from "@app/contracts";
import { EXPORT_RETENTION_DAYS, type ConfigCache } from "@app/core";
import { settings as boostSettings } from "@app/domain/boost";
import { heatSettings } from "@app/domain/creator";
import { CONFIG_DEFAULTS } from "@app/domain/config";
import { priceBounds } from "@app/domain/drama";
import * as geo from "@app/domain/geo";
import * as stories from "@app/domain/stories";
import { router } from "../lib/app.ts";

/** Values for the legal documents' placeholders: operator details from `legal.*`, and the rules the texts cite. */
async function legalValues(cfg: ConfigCache): Promise<LegalValues> {
  const text = (key: string) => cfg.get<string>(`legal.${key}`, "");
  const [service, company, address, jurisdiction, contactEmail, effectiveDate, minAge, nsfwAge, deleteUndoDays] = await Promise.all([
    text("service_name"),
    text("company"),
    text("address"),
    text("jurisdiction"),
    text("contact_email"),
    text("effective_date"),
    cfg.get<number>("age.min_signup", CONFIG_DEFAULTS["age.min_signup"]),
    cfg.get<number>("age.min_nsfw", CONFIG_DEFAULTS["age.min_nsfw"]),
    cfg.get<number>("account.delete_undo_days", CONFIG_DEFAULTS["account.delete_undo_days"]),
  ]);
  return { service, company, address, jurisdiction, contactEmail, effectiveDate, minAge, nsfwAge, deleteUndoDays, exportDays: EXPORT_RETENTION_DAYS };
}

/** Public client config. Cached briefly at the edge; clients refetch on a ConfigChanged frame. */
export const configRoutes = router().get("/", async (c) => {
  const ctx = c.get("ctx");
  const cfg = ctx.config;
  const [tiers, boost, slot, cuts, minNsfw, minSignup, undoDays, imagePoints, generationPoints, centsPerPoint, dramaPriceBounds, soundLimits, features, geoProvider, legal, heat] = await Promise.all([
    cfg.get<Record<string, TierEntitlements>>("tiers", {}),
    boostSettings(ctx),
    cfg.get<number>("character.extra_slot_points", CONFIG_DEFAULTS["character.extra_slot_points"]),
    cfg.get<Record<string, number>>("commerce.cuts", CONFIG_DEFAULTS["commerce.cuts"]),
    cfg.get<number>("age.min_nsfw", 18),
    cfg.get<number>("age.min_signup", CONFIG_DEFAULTS["age.min_signup"]),
    cfg.get<number>("account.delete_undo_days", CONFIG_DEFAULTS["account.delete_undo_days"]),
    cfg.get<number>("creation.image_points", CONFIG_DEFAULTS["creation.image_points"]),
    cfg.get<{ image: number; video: number }>("character.generation_points", CONFIG_DEFAULTS["character.generation_points"]),
    cfg.get<number>("points.usd_cents_per_point", CONFIG_DEFAULTS["points.usd_cents_per_point"]),
    priceBounds(ctx),
    stories.soundLimits(ctx),
    cfg.get<Partial<FeatureFlags>>("features", {}),
    geo.provider(ctx),
    legalValues(cfg),
    heatSettings(ctx),
  ]);
  c.header("cache-control", "public, max-age=15");
  return c.json({
    tiers,
    boost: { pointsPer1000: boost.pointsPer1000, minPoints: boost.minPoints, maxPoints: boost.maxPoints, maxDays: boost.maxDays },
    extraSlotPoints: slot,
    cuts,
    minNsfwAge: minNsfw,
    minSignupAge: minSignup,
    deleteUndoDays: undoDays,
    pointPrices: { image: imagePoints, video: generationPoints.video, centsPerPoint },
    dramaPriceBounds,
    soundLimits,
    googleClientId: c.env.GOOGLE_CLIENT_ID,
    turnstileSiteKey: c.env.TURNSTILE_SITE_KEY,
    vapidPublicKey: c.env.VAPID_PUBLIC_KEY,
    features: { signupOpen: features.signupOpen !== false, paidMessages: features.paidMessages !== false, boost: features.boost !== false, nsfwGeneration: features.nsfwGeneration !== false },
    placeSearch: geoProvider !== "off",
    legal,
    heatPoolShare: heat.enabled ? Math.round(heat.share * 1000) / 10 : null,
  } satisfies PublicConfig);
});
