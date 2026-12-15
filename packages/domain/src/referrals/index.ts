/**
 * Referrals: one reusable invite code per account. A sign-up with a code pays both sides invite.signup_points; the
 * invitee's first paid subscription pays the inviter invite.subscribe_points. Abuse guards: only active human
 * inviters, no self-invites, at most invite.monthly_cap rewarded sign-ups per inviter per 30 days, and at most
 * invite.per_ip_daily rewarded sign-ups per network (hashed IP) per day. Sign-ups past a guard are recorded as
 * 'capped' and pay nothing, later subscription included. Every credit has an idempotency key.
 */
import type { InviteView, ReferralStats, ReferralStatus } from "@app/contracts";
import { decodeCursor, encodeCursor, idFloor } from "@app/core";
import { many, one, run } from "@app/db";
import * as accounts from "../accounts/index.ts";
import * as commerce from "../commerce/index.ts";
import { CONFIG_DEFAULTS } from "../config/index.ts";
import type { Ctx } from "../context.ts";

const DAY = 86_400_000;
/** No 0/O/1/I, so a code read aloud or retyped survives */
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

type Key = "invite.signup_points" | "invite.subscribe_points" | "invite.monthly_cap" | "invite.per_ip_daily";
const num = (ctx: Ctx, k: Key) => ctx.config.get<number>(k, CONFIG_DEFAULTS[k]);

function randomCode(): string {
  let s = "";
  for (const b of crypto.getRandomValues(new Uint8Array(7))) s += ALPHABET[b % ALPHABET.length];
  return s;
}

/** The account's code, created on first use */
export async function codeOf(ctx: Ctx, accountId: string): Promise<string> {
  const db = ctx.db.primary("core");
  const existing = await one<{ code: string }>(db, "SELECT code FROM invite_codes WHERE account_id = ?", accountId);
  if (existing) return existing.code;
  for (let i = 0; i < 5; i++) {
    const code = randomCode();
    const r = await run(db, "INSERT INTO invite_codes (account_id, code, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING", accountId, code, ctx.now);
    if (r.meta.changes) return code;
    const again = await one<{ code: string }>(db, "SELECT code FROM invite_codes WHERE account_id = ?", accountId);
    if (again) return again.code;
  }
  throw new Error("invite code space exhausted");
}

/** Salted so the stored hash cannot be matched against a list of addresses */
export async function hashIp(ip: string, salt: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${salt}:${ip}`));
  return [...new Uint8Array(d).slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Called once after a sign-up completes. Unknown codes are ignored: the sign-up itself never fails on a bad code.
 * Returns the referral status, or null when no referral was recorded.
 */
export async function attach(ctx: Ctx, inviteeId: string, code: string, ipHash: string | null): Promise<ReferralStatus | null> {
  const core = ctx.db.primary("core");
  const inviter = await one<{ id: string; kind: string; status: string }>(
    core,
    "SELECT a.id, a.kind, a.status FROM invite_codes c JOIN accounts a ON a.id = c.account_id WHERE c.code = ?",
    code.trim(),
  );
  if (!inviter || inviter.id === inviteeId || inviter.kind !== "human" || inviter.status !== "active") return null;
  const [cap, perIp] = await Promise.all([num(ctx, "invite.monthly_cap"), num(ctx, "invite.per_ip_daily")]);
  const [recent, sameIp] = await Promise.all([
    one<{ n: number }>(core, "SELECT COUNT(*) AS n FROM referrals INDEXED BY referrals_inviter WHERE inviter_id = ? AND created_at >= ? AND status <> 'capped'", inviter.id, ctx.now - 30 * DAY),
    ipHash ? one<{ n: number }>(core, "SELECT COUNT(*) AS n FROM referrals INDEXED BY referrals_ip WHERE ip_hash = ? AND created_at >= ? AND status <> 'capped'", ipHash, ctx.now - DAY) : null,
  ]);
  const status: ReferralStatus = (recent?.n ?? 0) >= cap || (sameIp?.n ?? 0) >= perIp ? "capped" : "joined";
  const points = status === "joined" ? await num(ctx, "invite.signup_points") : 0;
  const ins = await run(
    core,
    "INSERT INTO referrals (invitee_id, inviter_id, status, inviter_points, ip_hash, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
    inviteeId, inviter.id, status, points, ipHash, ctx.now,
  );
  if (!ins.meta.changes) return null;
  if (points > 0) {
    await commerce.credit(ctx, inviter.id, points, "invite_reward", { type: "referral", id: inviteeId }, `invite:${inviteeId}:signup:inviter`);
    await commerce.credit(ctx, inviteeId, points, "invite_reward", { type: "referral", id: inviteeId }, `invite:${inviteeId}:signup:invitee`);
    await ctx.jobs.dispatch({ type: "notify", accountId: inviter.id, kind: "invite_reward", actorId: inviteeId, subjectId: inviteeId });
  }
  return status;
}

/** After a paid subscription order: the inviter's reward for the invitee's first one (the job runs per order). */
export async function subscribed(ctx: Ctx, inviteeId: string): Promise<void> {
  const points = await num(ctx, "invite.subscribe_points");
  const r = await one<{ inviter_id: string }>(
    ctx.db.primary("core"),
    "UPDATE referrals SET status = 'subscribed', subscribed_at = ?, inviter_points = inviter_points + ? WHERE invitee_id = ? AND status = 'joined' RETURNING inviter_id",
    ctx.now, points, inviteeId,
  );
  if (!r || points <= 0) return;
  await commerce.credit(ctx, r.inviter_id, points, "invite_reward", { type: "referral", id: inviteeId }, `invite:${inviteeId}:subscribe`);
  await ctx.jobs.dispatch({ type: "notify", accountId: r.inviter_id, kind: "invite_reward", actorId: inviteeId, subjectId: inviteeId });
}

export async function invites(ctx: Ctx, accountId: string, cursor: string | undefined, limit: number): Promise<InviteView> {
  const c = decodeCursor(cursor);
  const core = ctx.db.get("core");
  const [code, signupPoints, subscribePoints, totals, rows] = await Promise.all([
    codeOf(ctx, accountId),
    num(ctx, "invite.signup_points"),
    num(ctx, "invite.subscribe_points"),
    one<{ n: number; earned: number | null }>(core, "SELECT COUNT(*) AS n, SUM(inviter_points) AS earned FROM referrals INDEXED BY referrals_inviter WHERE inviter_id = ?", accountId),
    many<{ invitee_id: string; status: ReferralStatus; inviter_points: number; created_at: number }>(
      core,
      `SELECT invitee_id, status, inviter_points, created_at FROM referrals INDEXED BY referrals_inviter WHERE inviter_id = ?
       ${c ? "AND (created_at, invitee_id) < (?, ?)" : ""} ORDER BY created_at DESC, invitee_id DESC LIMIT ?`,
      ...(c ? [accountId, Number(c[0]), c[1], limit + 1] : [accountId, limit + 1]),
    ),
  ]);
  const page = rows.slice(0, limit);
  const who = await accounts.summaries(ctx, page.map((r) => r.invitee_id));
  const last = page[page.length - 1];
  return {
    code,
    signupPoints,
    subscribePoints,
    invited: totals?.n ?? 0,
    earned: totals?.earned ?? 0,
    items: page.map((r) => ({ account: who.get(r.invitee_id) ?? null, status: r.status, points: r.inviter_points, createdAt: r.created_at })),
    next: rows.length > limit && last ? encodeCursor([String(last.created_at), last.invitee_id]) : null,
  };
}

/**
 * Admin Referrals header for the current UTC month. Invitees are accounts, so their ids are time-ordered and the
 * month is a primary key range; reward points come from the daily rollup (stats_daily, today's row partial).
 */
export async function adminStats(ctx: Ctx): Promise<ReferralStats> {
  const d = new Date(ctx.now);
  const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  const core = ctx.db.get("core");
  const [r, paid] = await Promise.all([
    one<{ joined: number; subscribed: number | null; capped: number | null }>(core, "SELECT COUNT(*) AS joined, SUM(status = 'subscribed') AS subscribed, SUM(status = 'capped') AS capped FROM referrals WHERE invitee_id >= ?", idFloor(start)),
    one<{ n: number | null }>(core, "SELECT SUM(value) AS n FROM stats_daily WHERE metric = 'points:invite_reward' AND day >= ?", new Date(start).toISOString().slice(0, 10)),
  ]);
  return { joined: r?.joined ?? 0, subscribed: r?.subscribed ?? 0, capped: r?.capped ?? 0, rewardPoints: Math.abs(paid?.n ?? 0) };
}
