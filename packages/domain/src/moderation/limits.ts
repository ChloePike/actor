/**
 * Per-action rate limits (antispam.limits): at most `max` actions per `minutes` per account. A rate-limited account
 * (penalties.ts) gets antispam.restricted_factor of each limit. Counting lives in the account's UserHub (RateLimiter),
 * so a check is one Durable Object call and no D1 write.
 */
import { AppError } from "@app/core";
import { CONFIG_DEFAULTS } from "../config/index.ts";
import type { Ctx } from "../context.ts";

export type LimitedAction = "post" | "reply" | "comment" | "message" | "follow" | "ai_copy" | "geo_search" | "post_views" | "staff_2fa";

export interface RateLimiter {
  /** Records the action and says whether it fits: `max` per window, `restrictedMax` while the account is restricted */
  hit(accountId: string, action: LimitedAction, limit: { max: number; restrictedMax: number; windowMs: number }, now: number): Promise<boolean>;
  /** Mirrors accounts.restricted_until into the counter store (null = not restricted) */
  restrict(accountId: string, until: number | null): Promise<void>;
}

export async function checkRate(ctx: Ctx, accountId: string, action: LimitedAction): Promise<void> {
  if (!ctx.rate) return;
  const [limits, factor] = await Promise.all([
    ctx.config.get<Record<string, { max: number; minutes: number }>>("antispam.limits", CONFIG_DEFAULTS["antispam.limits"]),
    ctx.config.get<number>("antispam.restricted_factor", CONFIG_DEFAULTS["antispam.restricted_factor"]),
  ]);
  // A stored value saved before an action was added still limits it by its default
  const l = limits[action] ?? CONFIG_DEFAULTS["antispam.limits"][action];
  if (!l || l.max <= 0) return;
  const ok = await ctx.rate.hit(accountId, action, { max: l.max, restrictedMax: Math.max(1, Math.floor(l.max * factor)), windowMs: l.minutes * 60_000 }, ctx.now);
  if (!ok) throw new AppError("rate_limited");
}
