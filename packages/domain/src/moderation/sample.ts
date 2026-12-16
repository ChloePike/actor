import { CONFIG_DEFAULTS } from "../config/index.ts";
import type { Ctx } from "../context.ts";
import { one } from "@app/db";

const DAY = 86_400_000;

/**
 * Whether this item of a person's is one of the random spot checks (config moderation.sample_rate, and
 * moderation.sample_rate_new for accounts younger than moderation.new_account_days). Everything else a person
 * publishes gets only the rule-based spam check, and reports. Content our own models generate never asks: it is
 * always checked.
 */
export async function sampled(ctx: Ctx, accountId: string): Promise<boolean> {
  const [rate, newRate] = await Promise.all([
    ctx.config.get<number>("moderation.sample_rate", CONFIG_DEFAULTS["moderation.sample_rate"]),
    ctx.config.get<number>("moderation.sample_rate_new", CONFIG_DEFAULTS["moderation.sample_rate_new"]),
  ]);
  if (rate <= 0 && newRate <= 0) return false;
  let p = rate;
  if (newRate > rate) {
    const days = await ctx.config.get<number>("moderation.new_account_days", CONFIG_DEFAULTS["moderation.new_account_days"]);
    const a = await one<{ created_at: number }>(ctx.db.get("core"), "SELECT created_at FROM accounts WHERE id = ?", accountId);
    if (a && ctx.now - a.created_at < days * DAY) p = newRate;
  }
  return Math.random() < p;
}
