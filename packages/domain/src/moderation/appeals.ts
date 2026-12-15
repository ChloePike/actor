/**
 * Appeals (internal complaint handling): the account a decision is about (or the owner of that Character) contests a
 * takedown or penalty once, within moderation.appeal_days; staff uphold or reverse it. A reversal restores the item
 * through the staff restore path, or lifts the penalty, and no longer counts against the account.
 */
import type { AdminAppealView, AppealStatus, Page, PenaltyView } from "@app/contracts";
import { AppError, decodeCursor, encodeCursor, newId } from "@app/core";
import { batch, many, one, run, stmt } from "@app/db";
import * as accounts from "../accounts/index.ts";
import type { Ctx } from "../context.ts";
import * as system from "../system/index.ts";
import { setRemoved } from "./index.ts";
import { decision, noticeRecipient, type PenaltyRow } from "./penalties.ts";
import { appealDecided, type Restored } from "./review.ts";

/** Takedown subjects the domain restores; a group lives in its Conversation object and is restored by the caller */
const RESTORABLE = new Set(["post", "story", "comment", "episode", "series", "sound"]);

export async function fileAppeal(ctx: Ctx, viewerId: string, penaltyId: string, text: string): Promise<PenaltyView> {
  const d = await decision(ctx, viewerId, penaltyId);
  if (d.appeal) throw new AppError("appeal_exists");
  if (d.appealUntil === null || d.appealUntil < ctx.now) throw new AppError("appeal_closed");
  const id = newId(ctx.now);
  const r = await run(
    ctx.db.primary("core"),
    "INSERT INTO appeals (id, penalty_id, account_id, text, status, created_at) VALUES (?, ?, ?, ?, 'open', ?) ON CONFLICT (penalty_id) DO NOTHING",
    id, penaltyId, d.accountId, text, ctx.now,
  );
  if (!r.meta.changes) throw new AppError("appeal_exists");
  const name = (await accounts.usernames(ctx, [d.accountId])).get(d.accountId) ?? null;
  await system.notifyStaff(ctx, [{ area: "moderation", notice: { kind: "appeal", appealId: id, decision: d.kind as AdminAppealView["decision"]["kind"], account: { id: d.accountId, username: name } } }]);
  return { ...d, appeal: { id, status: "open", text, note: null, createdAt: ctx.now, decidedAt: null } };
}

type AppealRow = { id: string; penalty_id: string; account_id: string; text: string; status: AppealStatus; decided_by: string | null; note: string | null; decided_at: number | null; created_at: number };

/** Staff list, newest first, one status at a time. Cursor = appeal id. */
export async function adminAppeals(ctx: Ctx, f: { status: AppealStatus; accountId: string | null }, cursor: string | undefined, limit: number): Promise<Page<AdminAppealView>> {
  const c = decodeCursor(cursor);
  const core = ctx.db.get("core");
  const rows = await many<AppealRow & { p_kind: AdminAppealView["decision"]["kind"]; p_reason: string; p_until: number | null; p_subject: string | null; p_subject_id: string | null; p_created_at: number; p_actor_id: string | null }>(
    core,
    `SELECT a.id, a.penalty_id, a.account_id, a.text, a.status, a.decided_by, a.note, a.decided_at, a.created_at,
       p.kind AS p_kind, p.reason AS p_reason, p.until AS p_until, p.subject AS p_subject, p.subject_id AS p_subject_id, p.created_at AS p_created_at, p.actor_id AS p_actor_id
     FROM appeals a JOIN account_penalties p ON p.id = a.penalty_id
     WHERE a.status = ? ${f.accountId ? "AND a.account_id = ?" : ""} ${c ? "AND a.id < ?" : ""} ORDER BY a.id DESC LIMIT ?`,
    f.status, ...(f.accountId ? [f.accountId] : []), ...(c ? [c[0]] : []), limit + 1,
  );
  const page = rows.slice(0, limit);
  const names = await accounts.usernames(ctx, page.flatMap((r) => (r.decided_by ? [r.account_id, r.decided_by] : [r.account_id])));
  const who = (id: string) => ({ id, username: names.get(id) ?? null });
  const last = page[page.length - 1];
  return {
    items: page.map((r) => ({
      id: r.id,
      status: r.status,
      text: r.text,
      note: r.note,
      createdAt: r.created_at,
      decidedAt: r.decided_at,
      decidedBy: r.decided_by ? who(r.decided_by) : null,
      account: who(r.account_id),
      decision: { id: r.penalty_id, kind: r.p_kind, reason: r.p_reason, until: r.p_until, subject: r.p_subject, subjectId: r.p_subject_id, createdAt: r.p_created_at, actorId: r.p_actor_id },
    })),
    next: rows.length > limit && last ? encodeCursor([last.id]) : null,
  };
}

/**
 * Uphold or reverse an open appeal. Staff cannot decide an appeal about their own decision. Reversing marks the decision
 * reversed and undoes it: the item is restored (a group or a chat image is left to the caller: `restoreGroup`,
 * `restoreMessage`), a rate limit or suspension is lifted. An AI block behind the decision follows the outcome
 * (review.appealDecided). The appellant is told the outcome either way.
 */
export async function decideAppeal(
  ctx: Ctx,
  staffId: string,
  appealId: string,
  outcome: "upheld" | "reversed",
  note: string | null,
): Promise<{ accountId: string; penaltyId: string; restoreGroup: string | null; restoreMessage: Restored["message"] }> {
  const core = ctx.db.primary("core");
  const a = await one<{ penalty_id: string; status: AppealStatus } & PenaltyRow>(
    core,
    `SELECT a.penalty_id, a.status, p.id, p.account_id, p.kind, p.reason, p.note, p.until, p.actor_id, p.subject, p.subject_id, p.reversed_at, p.created_at
       FROM appeals a JOIN account_penalties p ON p.id = a.penalty_id WHERE a.id = ?`,
    appealId,
  );
  if (!a) throw new AppError("not_found");
  if (a.actor_id === staffId) throw new AppError("appeal_own_decision");
  // Claim the appeal first, so two staff members cannot both act on it
  const claimed = await run(core, "UPDATE appeals SET status = ?, decided_by = ?, note = ?, decided_at = ? WHERE id = ? AND status = 'open'", outcome, staffId, note, ctx.now, appealId);
  if (!claimed.meta.changes) throw new AppError("conflict");
  let restoreGroup: string | null = null;
  if (outcome === "reversed") {
    await run(core, "UPDATE account_penalties SET reversed_at = ? WHERE id = ?", ctx.now, a.id);
    restoreGroup = await undoDecision(ctx, a);
  }
  const { message } = await appealDecided(ctx, staffId, a.id, outcome);
  await ctx.jobs.dispatch({ type: "notify", accountId: await noticeRecipient(ctx, a.account_id), kind: `appeal_${outcome}`, actorId: "", subjectId: a.id });
  return { accountId: a.account_id, penaltyId: a.id, restoreGroup, restoreMessage: message };
}

/** Undoes a reversed decision; returns a group for the caller to restore in its Conversation object */
export async function undoDecision(ctx: Ctx, p: PenaltyRow): Promise<string | null> {
  const core = ctx.db.primary("core");
  if (p.kind === "restrict") {
    // The rate limit that is left: the longest running one set after the last lift, other than reversed ones
    const left = await one<{ until: number | null }>(
      core,
      `SELECT MAX(until) AS until FROM account_penalties WHERE account_id = ?1 AND kind = 'restrict' AND reversed_at IS NULL AND until > ?2
         AND created_at > COALESCE((SELECT MAX(created_at) FROM account_penalties WHERE account_id = ?1 AND kind = 'lift'), 0)`,
      p.account_id, ctx.now,
    );
    const until = left?.until ?? null;
    await run(core, "UPDATE accounts SET restricted_until = ? WHERE id = ?", until, p.account_id);
    await ctx.rate?.restrict(p.account_id, until);
    return null;
  }
  if (p.kind === "suspend") {
    // Only while this suspension is the account's latest suspend or lift; an older one has already been lifted
    const latest = await one<{ id: string }>(
      core,
      "SELECT id FROM account_penalties WHERE account_id = ? AND kind IN ('suspend', 'lift') ORDER BY created_at DESC, id DESC LIMIT 1",
      p.account_id,
    );
    if (latest?.id === p.id) await run(core, "UPDATE accounts SET status = 'active', updated_at = ? WHERE id = ? AND status = 'suspended'", ctx.now, p.account_id);
    return null;
  }
  if (p.kind !== "takedown" || !p.subject || !p.subject_id) return null;
  if (p.subject === "group") return p.subject_id;
  if (RESTORABLE.has(p.subject)) {
    try {
      await setRemoved(ctx, p.subject as Parameters<typeof setRemoved>[1], p.subject_id, false);
    } catch (e) {
      // Deleted since: nothing left to restore
      if (!(e instanceof AppError && e.code === "not_found")) throw e;
    }
    return null;
  }
  if (p.subject === "answer") {
    const [storyId, responderId] = p.subject_id.split(":");
    const content = ctx.db.primary("content");
    await batch(content, [
      stmt(content, "UPDATE story_answers SET removed_at = NULL WHERE story_id = ? AND responder_id = ? AND removed_at IS NOT NULL", storyId ?? "", responderId ?? ""),
      stmt(content, "UPDATE stories SET answers = answers + 1 WHERE id = ? AND changes() = 1", storyId ?? ""),
    ]);
    return null;
  }
  if (p.subject === "character") {
    await run(core, "UPDATE characters SET review_status = 'approved', review_note = NULL, updated_at = ? WHERE account_id = ? AND review_status = 'rejected'", ctx.now, p.subject_id);
  }
  // A blocked upload ("media") is put back from quarantine by review.appealDecided / reviewBlock.
  return null;
}

/**
 * A card dispute we won: the rate limit a lost dispute of the same order set (reason chargeback, note = order id) is
 * reversed like an upheld appeal, and the account is told. No-op when there is none or it was reversed already.
 */
export async function liftChargeback(ctx: Ctx, accountId: string, orderId: string): Promise<void> {
  const core = ctx.db.primary("core");
  const p = await one<PenaltyRow>(
    core,
    "SELECT * FROM account_penalties INDEXED BY account_penalties_account WHERE account_id = ? AND kind = 'restrict' AND reason = 'chargeback' AND note = ? AND reversed_at IS NULL",
    accountId, orderId,
  );
  if (!p) return;
  const r = await run(core, "UPDATE account_penalties SET reversed_at = ? WHERE id = ? AND reversed_at IS NULL", ctx.now, p.id);
  if (!r.meta.changes) return;
  await undoDecision(ctx, p);
  await ctx.jobs.dispatch({ type: "notify", accountId: await noticeRecipient(ctx, accountId), kind: "penalty_lift", actorId: "", subjectId: p.id });
}
