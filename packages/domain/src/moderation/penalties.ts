/**
 * Account penalties: warnings, rate limits (tighter action limits until a time, see limits.ts), suspensions, and the
 * takedown record that creator-program eligibility reads. Each staff penalty notifies the account.
 */
import type { AccountStanding, PenaltyKind, PenaltyView } from "@app/contracts";
import { AppError, decodeCursor, encodeCursor, newId } from "@app/core";
import { many, one, run } from "@app/db";
import { CONFIG_DEFAULTS } from "../config/index.ts";
import type { Ctx } from "../context.ts";

const HOUR = 3_600_000;

type Row = { id: string; kind: PenaltyKind; reason: string; note: string | null; until: number | null; created_at: number };
const toView = (r: Row): PenaltyView => ({ id: r.id, kind: r.kind, reason: r.reason, note: r.note, until: r.until, createdAt: r.created_at });

async function record(ctx: Ctx, accountId: string, kind: PenaltyKind, reason: string, note: string | null, until: number | null, actorId: string | null): Promise<string> {
  const id = newId(ctx.now);
  await run(
    ctx.db.get("core"),
    "INSERT INTO account_penalties (id, account_id, kind, reason, note, until, actor_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    id, accountId, kind, reason, note, until, actorId, ctx.now,
  );
  return id;
}

/**
 * A staff (actorId) or automatic (null) penalty. restrict tightens the account's action limits for `hours`
 * (antispam.restrict_hours by default) and never shortens a longer running one; lift ends it.
 */
export async function penalize(
  ctx: Ctx,
  actorId: string | null,
  accountId: string,
  input: { kind: "warn" | "restrict" | "lift"; reason: string; note?: string; hours?: number },
): Promise<{ restrictedUntil: number | null }> {
  const core = ctx.db.get("core");
  const a = await one<{ restricted_until: number | null }>(core, "SELECT restricted_until FROM accounts WHERE id = ?", accountId);
  if (!a) throw new AppError("not_found");
  let restrictedUntil = a.restricted_until && a.restricted_until > ctx.now ? a.restricted_until : null;
  let until: number | null = null;
  if (input.kind === "restrict") {
    const hours = input.hours ?? (await ctx.config.get<number>("antispam.restrict_hours", CONFIG_DEFAULTS["antispam.restrict_hours"]));
    until = ctx.now + hours * HOUR;
    restrictedUntil = Math.max(restrictedUntil ?? 0, until);
    await run(core, "UPDATE accounts SET restricted_until = ? WHERE id = ?", restrictedUntil, accountId);
  } else if (input.kind === "lift") {
    if (!restrictedUntil) throw new AppError("conflict");
    restrictedUntil = null;
    await run(core, "UPDATE accounts SET restricted_until = NULL WHERE id = ?", accountId);
  }
  const id = await record(ctx, accountId, input.kind, input.reason, input.note ?? null, until, actorId);
  if (input.kind !== "warn") await ctx.rate?.restrict(accountId, restrictedUntil);
  await ctx.jobs.dispatch({ type: "notify", accountId, kind: `penalty_${input.kind}`, actorId: "", subjectId: id });
  return { restrictedUntil };
}

/** Suspension and its lifting go through the admin status change; this records them and tells the account. */
export async function recordSuspension(ctx: Ctx, actorId: string, accountId: string, suspended: boolean, reason: string, note: string | null): Promise<void> {
  const id = await record(ctx, accountId, suspended ? "suspend" : "lift", reason, note, null, actorId);
  await ctx.jobs.dispatch({ type: "notify", accountId, kind: suspended ? "penalty_suspend" : "penalty_lift", actorId: "", subjectId: id });
}

/**
 * A takedown or AI block of the account's content. Spam blocks also count toward an automatic rate limit:
 * antispam.auto_restrict_after of them within a day restricts the account.
 */
export async function recordTakedown(ctx: Ctx, ownerId: string, reason: string): Promise<void> {
  await record(ctx, ownerId, "takedown", reason, null, null, null);
  if (reason !== "spam") return;
  const after = await ctx.config.get<number>("antispam.auto_restrict_after", CONFIG_DEFAULTS["antispam.auto_restrict_after"]);
  if (after <= 0) return;
  const core = ctx.db.get("core");
  const [n, a] = await Promise.all([
    one<{ n: number }>(core, "SELECT COUNT(*) AS n FROM account_penalties INDEXED BY account_penalties_account WHERE account_id = ? AND created_at >= ? AND kind = 'takedown' AND reason = 'spam'", ownerId, ctx.now - 24 * HOUR),
    one<{ restricted_until: number | null }>(core, "SELECT restricted_until FROM accounts WHERE id = ?", ownerId),
  ]);
  if ((n?.n ?? 0) >= after && !((a?.restricted_until ?? 0) > ctx.now)) await penalize(ctx, null, ownerId, { kind: "restrict", reason: "spam" });
}

/** The account's own view: the current rate limit and its penalty history, newest first */
export async function standing(ctx: Ctx, accountId: string, cursor: string | undefined, limit: number): Promise<AccountStanding & { next: string | null }> {
  const [a, page] = await Promise.all([
    one<{ restricted_until: number | null }>(ctx.db.get("core"), "SELECT restricted_until FROM accounts WHERE id = ?", accountId),
    history(ctx, accountId, cursor, limit),
  ]);
  return { restrictedUntil: a?.restricted_until && a.restricted_until > ctx.now ? a.restricted_until : null, ...page };
}

export async function history(ctx: Ctx, accountId: string, cursor: string | undefined, limit: number): Promise<{ items: PenaltyView[]; next: string | null }> {
  const c = decodeCursor(cursor);
  const rows = await many<Row>(
    ctx.db.get("core"),
    `SELECT id, kind, reason, note, until, created_at FROM account_penalties INDEXED BY account_penalties_account WHERE account_id = ?
     ${c ? "AND (created_at, id) < (?, ?)" : ""} ORDER BY created_at DESC, id DESC LIMIT ?`,
    ...(c ? [accountId, Number(c[0]), c[1], limit + 1] : [accountId, limit + 1]),
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { items: page.map(toView), next: rows.length > limit && last ? encodeCursor([String(last.created_at), last.id]) : null };
}
