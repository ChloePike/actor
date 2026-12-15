/**
 * Account penalties: warnings, rate limits (tighter action limits until a time, see limits.ts), suspensions, and the
 * takedown record that creator-program eligibility reads. Each decision notifies the account (a Character's owner)
 * with its statement of reasons; appeals.ts handles contesting them.
 */
import { APPEALABLE_KINDS, type AccountStanding, type AppealStatus, type DecisionSummary, type PenaltyKind, type PenaltyView } from "@app/contracts";
import { AppError, decodeCursor, encodeCursor, newId } from "@app/core";
import { many, one, placeholders, run } from "@app/db";
import { CONFIG_DEFAULTS } from "../config/index.ts";
import type { Ctx } from "../context.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const APPEALABLE = new Set<string>(APPEALABLE_KINDS);

export type PenaltyRow = {
  id: string;
  account_id: string;
  kind: PenaltyKind;
  reason: string;
  note: string | null;
  until: number | null;
  actor_id: string | null;
  subject: string | null;
  subject_id: string | null;
  reversed_at: number | null;
  created_at: number;
};
type AppealCols = { appeal_id: string | null; appeal_status: AppealStatus | null; appeal_text: string | null; appeal_note: string | null; appeal_created_at: number | null; appeal_decided_at: number | null };

/** Columns and join of a decision with its appeal, if any */
export const PENALTY_COLS = `p.id, p.account_id, p.kind, p.reason, p.note, p.until, p.actor_id, p.subject, p.subject_id, p.reversed_at, p.created_at,
  a.id AS appeal_id, a.status AS appeal_status, a.text AS appeal_text, a.note AS appeal_note, a.created_at AS appeal_created_at, a.decided_at AS appeal_decided_at`;
export const PENALTY_FROM = "account_penalties p LEFT JOIN appeals a ON a.penalty_id = p.id";
export type PenaltyWithAppeal = PenaltyRow & AppealCols;

export async function appealDays(ctx: Ctx): Promise<number> {
  return ctx.config.get<number>("moderation.appeal_days", CONFIG_DEFAULTS["moderation.appeal_days"]);
}

export const appealable = (r: Pick<PenaltyRow, "kind" | "reversed_at">) => APPEALABLE.has(r.kind) && r.reversed_at === null;

export function toView(r: PenaltyWithAppeal, days: number): PenaltyView {
  return {
    id: r.id,
    accountId: r.account_id,
    kind: r.kind,
    reason: r.reason,
    note: r.note,
    until: r.until,
    createdAt: r.created_at,
    automated: r.actor_id === null,
    subject: r.subject,
    subjectId: r.subject_id,
    reversed: r.reversed_at !== null,
    appealUntil: appealable(r) ? r.created_at + days * DAY : null,
    appeal: r.appeal_id
      ? { id: r.appeal_id, status: r.appeal_status!, text: r.appeal_text!, note: r.appeal_note, createdAt: r.appeal_created_at!, decidedAt: r.appeal_decided_at }
      : null,
  };
}

/** Decision notices go to the account itself, or to the owner of a Character */
export async function noticeRecipient(ctx: Ctx, accountId: string): Promise<string> {
  const a = await one<{ owner_id: string | null }>(ctx.db.get("core"), "SELECT owner_id FROM accounts WHERE id = ?", accountId);
  return a?.owner_id ?? accountId;
}

async function record(
  ctx: Ctx,
  accountId: string,
  kind: PenaltyKind,
  reason: string,
  note: string | null,
  until: number | null,
  actorId: string | null,
  item: { subject: string; subjectId: string } | null = null,
): Promise<string> {
  const id = newId(ctx.now);
  await run(
    ctx.db.get("core"),
    "INSERT INTO account_penalties (id, account_id, kind, reason, note, until, actor_id, subject, subject_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    id, accountId, kind, reason, note, until, actorId, item?.subject ?? null, item?.subjectId ?? null, ctx.now,
  );
  return id;
}

async function notice(ctx: Ctx, accountId: string, kind: string, penaltyId: string): Promise<void> {
  await ctx.jobs.dispatch({ type: "notify", accountId: await noticeRecipient(ctx, accountId), kind, actorId: "", subjectId: penaltyId });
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
  await notice(ctx, accountId, `penalty_${input.kind}`, id);
  return { restrictedUntil };
}

/** Suspension and its lifting go through the admin status change; this records them and tells the account. */
export async function recordSuspension(ctx: Ctx, actorId: string, accountId: string, suspended: boolean, reason: string, note: string | null): Promise<void> {
  const id = await record(ctx, accountId, suspended ? "suspend" : "lift", reason, note, null, actorId);
  await notice(ctx, accountId, suspended ? "penalty_suspend" : "penalty_lift", id);
}

/**
 * A takedown or AI block of the account's content: what was removed, why (a REPORT_REASONS code or an AI label) and who
 * decided (null = automated). The owner gets the statement of reasons. Automated spam blocks also count toward an
 * automatic rate limit: antispam.auto_restrict_after of them within a day restricts the account.
 */
export async function recordTakedown(ctx: Ctx, ownerId: string, t: { reason: string; subject: string; subjectId: string; actorId: string | null }): Promise<string> {
  const id = await record(ctx, ownerId, "takedown", t.reason, null, null, t.actorId, t);
  await notice(ctx, ownerId, "content_removed", id);
  if (t.reason !== "spam" || t.actorId !== null) return id;
  const after = await ctx.config.get<number>("antispam.auto_restrict_after", CONFIG_DEFAULTS["antispam.auto_restrict_after"]);
  if (after <= 0) return id;
  const core = ctx.db.get("core");
  const [n, a] = await Promise.all([
    one<{ n: number }>(
      core,
      "SELECT COUNT(*) AS n FROM account_penalties INDEXED BY account_penalties_account WHERE account_id = ? AND created_at >= ? AND kind = 'takedown' AND reason = 'spam' AND actor_id IS NULL AND reversed_at IS NULL",
      ownerId, ctx.now - DAY,
    ),
    one<{ restricted_until: number | null }>(core, "SELECT restricted_until FROM accounts WHERE id = ?", ownerId),
  ]);
  if ((n?.n ?? 0) >= after && !((a?.restricted_until ?? 0) > ctx.now)) await penalize(ctx, null, ownerId, { kind: "restrict", reason: "spam" });
  return id;
}

/** Sets the account's rate limit to what is left: the longest running one after the last lift, other than reversed ones */
export async function syncRestriction(ctx: Ctx, accountId: string): Promise<void> {
  const core = ctx.db.primary("core");
  const left = await one<{ until: number | null }>(
    core,
    `SELECT MAX(until) AS until FROM account_penalties WHERE account_id = ?1 AND kind = 'restrict' AND reversed_at IS NULL AND until > ?2
       AND created_at > COALESCE((SELECT MAX(created_at) FROM account_penalties WHERE account_id = ?1 AND kind = 'lift'), 0)`,
    accountId, ctx.now,
  );
  const until = left?.until ?? null;
  await run(core, "UPDATE accounts SET restricted_until = ? WHERE id = ?", until, accountId);
  await ctx.rate?.restrict(accountId, until);
}

/**
 * An automated spam takedown was reversed (overturned block or appeal): automatic rate limits it helped trigger (set
 * within a day after it) are reversed too, unless the spam blocks left still reach antispam.auto_restrict_after within
 * a day at the limit's start or later (a later block would have set the limit itself). Staff rate limits stay.
 */
export async function liftAutoRestriction(ctx: Ctx, takedown: PenaltyRow): Promise<void> {
  if (takedown.reason !== "spam" || takedown.actor_id !== null) return;
  const core = ctx.db.primary("core");
  const limits = await many<{ id: string; created_at: number }>(
    core,
    `SELECT id, created_at FROM account_penalties INDEXED BY account_penalties_account WHERE account_id = ? AND created_at >= ? AND created_at <= ?
       AND kind = 'restrict' AND reason = 'spam' AND actor_id IS NULL AND reversed_at IS NULL AND until > ?`,
    takedown.account_id, takedown.created_at, takedown.created_at + DAY, ctx.now,
  );
  if (!limits.length) return;
  const after = await ctx.config.get<number>("antispam.auto_restrict_after", CONFIG_DEFAULTS["antispam.auto_restrict_after"]);
  const from = Math.min(...limits.map((l) => l.created_at)) - DAY;
  const times = (
    await many<{ created_at: number }>(
      core,
      `SELECT created_at FROM account_penalties INDEXED BY account_penalties_account WHERE account_id = ? AND created_at >= ?
         AND kind = 'takedown' AND reason = 'spam' AND actor_id IS NULL AND reversed_at IS NULL ORDER BY created_at`,
      takedown.account_id, from,
    )
  ).map((r) => r.created_at);
  // Whether `after` blocks fall within one day ending at a block at or after `start`
  const reached = (start: number) => times.some((t, i) => t >= start && i + 1 - times.findIndex((x) => x >= t - DAY) >= after);
  let lifted = 0;
  for (const l of limits) {
    if (after > 0 && reached(l.created_at)) continue;
    lifted += (await run(core, "UPDATE account_penalties SET reversed_at = ? WHERE id = ? AND reversed_at IS NULL", ctx.now, l.id)).meta.changes;
  }
  if (lifted) await syncRestriction(ctx, takedown.account_id);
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
  const [rows, days] = await Promise.all([
    many<PenaltyWithAppeal>(
      ctx.db.get("core"),
      `SELECT ${PENALTY_COLS} FROM ${PENALTY_FROM} WHERE p.account_id = ? ${c ? "AND (p.created_at, p.id) < (?, ?)" : ""} ORDER BY p.created_at DESC, p.id DESC LIMIT ?`,
      ...(c ? [accountId, Number(c[0]), c[1], limit + 1] : [accountId, limit + 1]),
    ),
    appealDays(ctx),
  ]);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { items: page.map((r) => toView(r, days)), next: rows.length > limit && last ? encodeCursor([String(last.created_at), last.id]) : null };
}

/** One decision for the account it is about, or the owner of that Character */
export async function decision(ctx: Ctx, viewerId: string, penaltyId: string): Promise<PenaltyView> {
  const r = await one<PenaltyWithAppeal & { owner_id: string | null }>(
    ctx.db.get("core"),
    `SELECT ${PENALTY_COLS}, o.owner_id FROM ${PENALTY_FROM} JOIN accounts o ON o.id = p.account_id WHERE p.id = ?`,
    penaltyId,
  );
  if (!r || (r.account_id !== viewerId && r.owner_id !== viewerId)) throw new AppError("not_found");
  return toView(r, await appealDays(ctx));
}

/** Statements of reasons for decision notices (a page of notifications), keyed by decision id */
export async function decisionSummaries(ctx: Ctx, ids: string[]): Promise<Map<string, DecisionSummary>> {
  if (!ids.length) return new Map();
  const [rows, days] = await Promise.all([
    many<Pick<PenaltyRow, "id" | "kind" | "reason" | "actor_id" | "reversed_at" | "created_at"> & { appealed: number }>(
      ctx.db.get("core"),
      `SELECT p.id, p.kind, p.reason, p.actor_id, p.reversed_at, p.created_at, EXISTS (SELECT 1 FROM appeals a WHERE a.penalty_id = p.id) AS appealed
        FROM account_penalties p WHERE p.id IN (${placeholders(ids.length)})`,
      ...ids,
    ),
    appealDays(ctx),
  ]);
  return new Map(rows.map((r) => [r.id, { reason: r.reason, automated: r.actor_id === null, appealable: appealable(r) && !r.appealed && r.created_at + days * DAY >= ctx.now }]));
}
