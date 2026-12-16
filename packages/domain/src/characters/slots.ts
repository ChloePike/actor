/**
 * Extra Character slots (functional spec): bought one at a time on any tier, with points (30 days each, renewed from
 * the balance by the 10-minute cron until stopped) or paid once in money (a permanent slot, order sku "permanent").
 * Dollar slots from before were 30-day periods (sku "new" or the slot renewed) and run to their end. Characters beyond
 * the owner's slots are paused, newest first, and resume when slots come back; nothing is deleted.
 */
import type { CharacterSlots, CharacterSlotView, TierEntitlements } from "@app/contracts";
import { AppError, newId } from "@app/core";
import { batch, many, one, run, stmt } from "@app/db";
import * as commerce from "../commerce/index.ts";
import { CONFIG_DEFAULTS, effectiveTier } from "../config/index.ts";
import type { Ctx } from "../context.ts";

export const SLOT_PERIOD_MS = 30 * 86_400_000;
/** paid_until of a permanent slot: the largest JS date, so every "paid_until > now" check keeps it */
export const PERMANENT_UNTIL = 8_640_000_000_000_000;
/** Order sku of a permanent slot (its id is the order's) */
export const PERMANENT_SKU = "permanent";

export async function slotPrice(ctx: Ctx): Promise<{ points: number; priceMinor: number; currency: string }> {
  const [points, price] = await Promise.all([
    ctx.config.get<number>("character.extra_slot_points", 200),
    ctx.config.get<{ priceMinor: number; currency: string }>("character.permanent_slot_price", CONFIG_DEFAULTS["character.permanent_slot_price"]),
  ]);
  return { points, priceMinor: price.priceMinor, currency: price.currency.toUpperCase() };
}

async function included(ctx: Ctx, ownerId: string): Promise<number> {
  const [o, tiers] = await Promise.all([
    one<{ tier: number; verified: string | null }>(ctx.db.primary("core"), "SELECT tier, verified FROM accounts WHERE id = ?", ownerId),
    ctx.config.get<Record<string, TierEntitlements>>("tiers", {}),
  ]);
  return tiers[String(effectiveTier(o?.tier ?? 0, o?.verified ?? null))]?.characterSlots ?? 1;
}

/** Slots the owner may run Characters in now: the tier's plus the extra slots paid up to now or later */
export async function allowance(ctx: Ctx, ownerId: string): Promise<number> {
  const [base, extra] = await Promise.all([
    included(ctx, ownerId),
    one<{ n: number }>(ctx.db.primary("core"), "SELECT COUNT(*) AS n FROM character_slots WHERE owner_id = ? AND paid_until > ?", ownerId, ctx.now),
  ]);
  return base + (extra?.n ?? 0);
}

export async function slotsOf(ctx: Ctx, ownerId: string): Promise<CharacterSlots> {
  const core = ctx.db.primary("core");
  const [base, rows, used, price] = await Promise.all([
    included(ctx, ownerId),
    many<{ id: string; method: CharacterSlotView["method"]; paid_until: number; renew: number }>(
      core,
      "SELECT id, method, paid_until, renew FROM character_slots WHERE owner_id = ? AND paid_until > ? ORDER BY paid_until LIMIT 100",
      ownerId,
      ctx.now,
    ),
    one<{ n: number }>(core, "SELECT COUNT(*) AS n FROM accounts WHERE owner_id = ? AND kind = 'character' AND status NOT IN ('deleting', 'deleted')", ownerId),
    slotPrice(ctx),
  ]);
  return {
    included: base,
    extra: rows.map((r) => ({ id: r.id, method: r.method, paidUntil: r.paid_until >= PERMANENT_UNTIL ? null : r.paid_until, renew: !!r.renew })),
    used: used?.n ?? 0,
    pricePoints: price.points,
    priceMinor: price.priceMinor,
    currency: price.currency,
  };
}

/** A slot paid with points; the first period is charged at once (402 payment_required when the balance is short). */
export async function buyWithPoints(ctx: Ctx, ownerId: string): Promise<string> {
  const id = newId(ctx.now);
  const { points } = await slotPrice(ctx);
  const core = ctx.db.primary("core");
  await run(core, "INSERT INTO character_slots (id, owner_id, method, paid_until, renew, periods, created_at) VALUES (?, ?, 'points', ?, 1, 0, ?)", id, ownerId, ctx.now, ctx.now);
  try {
    await commerce.spend(ctx, ownerId, points, "character_slot", { type: "slot", id }, `slot:${id}:0`);
  } catch (e) {
    await run(core, "DELETE FROM character_slots WHERE id = ?", id);
    throw e;
  }
  await run(core, "UPDATE character_slots SET paid_until = ?, periods = 1 WHERE id = ?", ctx.now + SLOT_PERIOD_MS, id);
  await syncSlots(ctx, ownerId);
  return id;
}

/** Stop or resume renewing a points slot; a stopped slot runs to the end of its period. */
export async function setRenewal(ctx: Ctx, ownerId: string, slotId: string, renew: boolean): Promise<void> {
  const r = await run(ctx.db.primary("core"), "UPDATE character_slots SET renew = ? WHERE id = ? AND owner_id = ? AND method = 'points' AND paid_until > ?", renew ? 1 : 0, slotId, ownerId, ctx.now);
  if (!r.meta.changes) throw new AppError("not_found");
}

/**
 * A paid order. sku "permanent": a slot of its own (its id is the order's) that never ends. Orders from before
 * permanent slots: a new 30-day slot ("new") or one more period of an existing one, from its end or from now if it
 * lapsed. Redelivery adds nothing: the slot keeps the last order it was paid by.
 */
export async function addPaidPeriod(ctx: Ctx, ownerId: string, orderId: string, sku: string): Promise<void> {
  const core = ctx.db.primary("core");
  if (sku === PERMANENT_SKU || sku === "new") {
    await run(
      core,
      "INSERT OR IGNORE INTO character_slots (id, owner_id, method, paid_until, renew, periods, last_order, created_at) VALUES (?, ?, 'order', ?, 0, 1, ?, ?)",
      orderId, ownerId, sku === PERMANENT_SKU ? PERMANENT_UNTIL : ctx.now + SLOT_PERIOD_MS, orderId, ctx.now,
    );
  } else {
    await run(
      core,
      "UPDATE character_slots SET paid_until = MAX(paid_until, ?1) + ?2, periods = periods + 1, last_order = ?3 WHERE id = ?4 AND owner_id = ?5 AND last_order IS NOT ?3",
      ctx.now, SLOT_PERIOD_MS, orderId, sku, ownerId,
    );
  }
  await syncSlots(ctx, ownerId);
}

/** A refunded or disputed order takes its slot back: a permanent one ends now, a period from now if it already started. */
export async function revokePaidPeriod(ctx: Ctx, ownerId: string, orderId: string, sku: string): Promise<void> {
  const core = ctx.db.primary("core");
  if (sku === PERMANENT_SKU) await run(core, "UPDATE character_slots SET paid_until = MIN(paid_until, ?) WHERE id = ? AND owner_id = ?", ctx.now, orderId, ownerId);
  else await run(core, "UPDATE character_slots SET paid_until = MAX(?, paid_until - ?) WHERE id = ? AND owner_id = ?", ctx.now, SLOT_PERIOD_MS, sku === "new" ? orderId : sku, ownerId);
  await syncSlots(ctx, ownerId);
}

/** A dispute closed in our favour gives a permanent slot back; a 30-day period it ended is not reinstated. */
export async function restorePaidSlot(ctx: Ctx, ownerId: string, orderId: string, sku: string): Promise<void> {
  if (sku !== PERMANENT_SKU) return;
  await run(ctx.db.primary("core"), "UPDATE character_slots SET paid_until = ? WHERE id = ? AND owner_id = ?", PERMANENT_UNTIL, orderId, ownerId);
  await syncSlots(ctx, ownerId);
}

/**
 * Pauses the Characters beyond the owner's slots (the newest first) and resumes the others. Runs whenever slots or
 * the tier change, and when a Character is created or deleted.
 */
export async function syncSlots(ctx: Ctx, ownerId: string): Promise<void> {
  const core = ctx.db.primary("core");
  const [allowed, overflow, rows] = await Promise.all([
    allowance(ctx, ownerId),
    ctx.config.get<"pause" | "keep">("character.slot_overflow", "pause"),
    many<{ id: string; slot_paused: number }>(
      core,
      `SELECT a.id, c.slot_paused FROM accounts a JOIN characters c ON c.account_id = a.id
        WHERE a.owner_id = ? AND a.kind = 'character' AND a.status NOT IN ('deleting', 'deleted') ORDER BY a.created_at, a.id LIMIT 500`,
      ownerId,
    ),
  ]);
  const writes = rows.flatMap((r, i) => {
    // "keep" leaves running Characters as they are; slots still limit creating new ones
    const paused = i >= allowed ? (overflow === "keep" ? r.slot_paused : 1) : 0;
    return r.slot_paused === paused ? [] : [stmt(core, "UPDATE characters SET slot_paused = ?, updated_at = ? WHERE account_id = ?", paused, ctx.now, r.id)];
  });
  if (writes.length) await batch(core, writes);
}

/**
 * 10-minute cron: charge the next period of points slots that are due (a short balance stops the renewal, so the
 * slot lapses), then re-check the owners whose slots ran out since the last run.
 */
export async function slotTick(ctx: Ctx): Promise<void> {
  const core = ctx.db.primary("core");
  const { points } = await slotPrice(ctx);
  const due = await many<{ id: string; owner_id: string; periods: number; paid_until: number }>(
    core,
    "SELECT id, owner_id, periods, paid_until FROM character_slots WHERE renew = 1 AND method = 'points' AND paid_until <= ? ORDER BY paid_until LIMIT 200",
    ctx.now,
  );
  const owners = new Set<string>();
  for (const s of due) {
    try {
      await commerce.spend(ctx, s.owner_id, points, "character_slot", { type: "slot", id: s.id }, `slot:${s.id}:${s.periods}`);
    } catch (e) {
      if (e instanceof AppError && e.code === "payment_required") {
        await run(core, "UPDATE character_slots SET renew = 0 WHERE id = ? AND periods = ?", s.id, s.periods);
        await ctx.jobs.dispatch({ type: "notify", accountId: s.owner_id, kind: "character_slot_lapsed", actorId: "", subjectId: s.id });
        owners.add(s.owner_id);
        continue;
      }
      // Charged by an earlier run that stopped before extending the period
      if (!String(e).includes("idem_key")) throw e;
    }
    await run(core, "UPDATE character_slots SET paid_until = MAX(paid_until, ?1 - ?2) + ?2, periods = periods + 1 WHERE id = ?3 AND periods = ?4", ctx.now, SLOT_PERIOD_MS, s.id, s.periods);
  }
  const lapsed = await many<{ owner_id: string }>(
    core,
    "SELECT DISTINCT owner_id FROM character_slots WHERE paid_until <= ? AND paid_until > ? AND renew = 0 LIMIT 500",
    ctx.now,
    ctx.now - 20 * 60_000,
  );
  for (const r of lapsed) owners.add(r.owner_id);
  for (const id of owners) await syncSlots(ctx, id);
}
