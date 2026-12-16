/**
 * Creator program: gates wallet, payouts, tips, paid messages and drama pricing. Membership is per operator account
 * and covers its Characters: a Character without its own row has its owner's status.
 */
import type { CreatorAnalytics, CreatorCheck, CreatorRates, CreatorStatus, CreatorView } from "@app/contracts";
import { AppError, decodeCursor, encodeCursor, idFloor } from "@app/core";
import { many, one, placeholders, run } from "@app/db";
import * as commerce from "../commerce/index.ts";
import { CONFIG_DEFAULTS, entitlementsOf } from "../config/index.ts";
import type { Ctx } from "../context.ts";
import { heatSettings } from "./heat.ts";

export type { CreatorStatus };
export * from "./heat.ts";

const DAY = 86_400_000;

export async function status(ctx: Ctx, accountId: string): Promise<CreatorStatus> {
  const r = await one<{ status: CreatorStatus }>(
    ctx.db.get("core"),
    `SELECT COALESCE(own.status, op.status) AS status FROM accounts a
     LEFT JOIN creator_program own ON own.account_id = a.id LEFT JOIN creator_program op ON op.account_id = a.owner_id WHERE a.id = ?`,
    accountId,
  );
  return r?.status ?? "none";
}

/** Which of these accounts are approved creators, themselves or through their owner (and so can receive tips) */
export async function approvedAmong(ctx: Ctx, ids: string[]): Promise<Set<string>> {
  const uniq = [...new Set(ids)];
  if (!uniq.length) return new Set();
  const rows = await many<{ id: string }>(
    ctx.db.get("core"),
    `SELECT a.id FROM accounts a LEFT JOIN creator_program own ON own.account_id = a.id LEFT JOIN creator_program op ON op.account_id = a.owner_id
     WHERE a.id IN (${placeholders(uniq.length)}) AND COALESCE(own.status, op.status) = 'approved'`,
    ...uniq,
  );
  return new Set(rows.map((r) => r.id));
}

/** Guard for creator-only actions; the client routes the error code to the join page */
export async function requireCreator(ctx: Ctx, accountId: string): Promise<void> {
  if ((await status(ctx, accountId)) !== "approved") throw new AppError("creator_program_required", "creator program required");
}

/** Payouts stay open after removal from the program: earned balance can still be withdrawn */
export async function requireCanWithdraw(ctx: Ctx, accountId: string): Promise<void> {
  const s = await status(ctx, accountId);
  if (s !== "approved" && s !== "suspended") throw new AppError("creator_program_required", "creator program required");
}

type Num = "creator.min_followers" | "creator.min_posts_30d" | "creator.clean_days" | "creator.reapply_days";
const num = (ctx: Ctx, k: Num) => ctx.config.get<number>(k, CONFIG_DEFAULTS[k]);

/** The operator and its Characters */
async function family(ctx: Ctx, accountId: string): Promise<string[]> {
  const rows = await many<{ id: string }>(ctx.db.get("core"), "SELECT id FROM accounts INDEXED BY accounts_owner WHERE owner_id = ?", accountId);
  return [accountId, ...rows.map((r) => r.id)];
}

/**
 * The spec's requirements: a tier with monetization (Blue), followers across the account and its Characters,
 * posts in the last 30 days, and no takedowns or rate limits in the last creator.clean_days.
 */
export async function checks(ctx: Ctx, accountId: string): Promise<CreatorCheck[]> {
  const [minFollowers, minPosts, cleanDays, ids, ent] = await Promise.all([
    num(ctx, "creator.min_followers"),
    num(ctx, "creator.min_posts_30d"),
    num(ctx, "creator.clean_days"),
    family(ctx, accountId),
    entitlementsOf(ctx, accountId),
  ]);
  const core = ctx.db.get("core");
  const [followers, postCount, strikes] = await Promise.all([
    one<{ n: number | null }>(core, `SELECT SUM(followers) AS n FROM accounts WHERE id IN (${placeholders(ids.length)}) AND status = 'active'`, ...ids),
    one<{ n: number }>(
      ctx.db.get("content"),
      `SELECT COUNT(*) AS n FROM posts INDEXED BY posts_author WHERE author_id IN (${placeholders(ids.length)}) AND status = 'published' AND kind <> 'reply' AND id >= ?`,
      ...ids,
      idFloor(ctx.now - 30 * DAY),
    ),
    one<{ n: number }>(
      core,
      `SELECT COUNT(*) AS n FROM account_penalties WHERE account_id IN (${placeholders(ids.length)}) AND kind IN ('takedown', 'restrict') AND reversed_at IS NULL AND created_at >= ?`,
      ...ids,
      ctx.now - cleanDays * DAY,
    ),
  ]);
  return [
    { key: "tier", ok: !!ent?.monetization, value: ent?.monetization ? 1 : 0, required: 1 },
    { key: "followers", ok: (followers?.n ?? 0) >= minFollowers, value: followers?.n ?? 0, required: minFollowers },
    { key: "posts", ok: (postCount?.n ?? 0) >= minPosts, value: postCount?.n ?? 0, required: minPosts },
    { key: "clean", ok: !strikes?.n, value: strikes?.n ?? 0, required: 0 },
  ];
}

export async function view(ctx: Ctx, accountId: string): Promise<CreatorView> {
  const core = ctx.db.get("core");
  const [row, list, agreement, reapplyDays, cleanDays, ids] = await Promise.all([
    one<{ status: CreatorStatus; applied_at: number | null; decided_at: number | null }>(core, "SELECT status, applied_at, decided_at FROM creator_program WHERE account_id = ?", accountId),
    checks(ctx, accountId),
    ctx.config.get<string>("creator.agreement_version", CONFIG_DEFAULTS["creator.agreement_version"]),
    num(ctx, "creator.reapply_days"),
    num(ctx, "creator.clean_days"),
    family(ctx, accountId),
  ]);
  const [strike, priced] = await Promise.all([
    list.find((c) => c.key === "clean")?.ok
      ? null
      : one<{ id: string }>(
          core,
          `SELECT id FROM account_penalties WHERE account_id IN (${placeholders(ids.length)}) AND kind IN ('takedown', 'restrict') AND reversed_at IS NULL AND created_at >= ? ORDER BY created_at DESC LIMIT 1`,
          ...ids,
          ctx.now - cleanDays * DAY,
        ),
    one<{ n: number }>(core, `SELECT COUNT(*) AS n FROM message_pricing WHERE account_id IN (${placeholders(ids.length)}) AND (start_price > 0 OR per_message > 0)`, ...ids),
  ]);
  const reapplyAt = row?.status === "rejected" && row.decided_at ? row.decided_at + reapplyDays * DAY : null;
  return {
    status: row?.status ?? "none",
    checks: list,
    eligible: list.every((c) => c.ok) && !(reapplyAt && reapplyAt > ctx.now),
    reapplyAt: reapplyAt && reapplyAt > ctx.now ? reapplyAt : null,
    agreement,
    appliedAt: row?.applied_at ?? null,
    decidedAt: row?.decided_at ?? null,
    strikeId: strike?.id ?? null,
    pricedAccounts: priced?.n ?? 0,
  };
}

/** Applying accepts the current creator agreement; requirements are checked here and again in manual review. */
export async function apply(ctx: Ctx, accountId: string, agreement: string): Promise<void> {
  const acct = await one<{ kind: string }>(ctx.db.get("core"), "SELECT kind FROM accounts WHERE id = ?", accountId);
  if (acct?.kind !== "human") throw new AppError("forbidden");
  const v = await view(ctx, accountId);
  if (v.status === "approved" || v.status === "applied") return;
  if (v.status === "suspended") throw new AppError("forbidden");
  if (agreement !== v.agreement) throw new AppError("bad_request", "agreement version");
  if (!v.eligible) throw new AppError("creator_not_eligible", "requirements not met", { checks: v.checks, reapplyAt: v.reapplyAt });
  await run(
    ctx.db.get("core"),
    `INSERT INTO creator_program (account_id, status, applied_at, agreement) VALUES (?, 'applied', ?, ?)
     ON CONFLICT(account_id) DO UPDATE SET status = 'applied', applied_at = excluded.applied_at, agreement = excluded.agreement, decided_at = NULL, decided_by = NULL, note = NULL`,
    accountId,
    ctx.now,
    agreement,
  );
}

/** Decides an open application; a decided one (approved, suspended, rejected) is left as it is, so a retry is a no-op */
export async function decide(ctx: Ctx, adminId: string, accountId: string, approve: boolean, note?: string): Promise<void> {
  const r = await run(ctx.db.get("core"), "UPDATE creator_program SET status = ?, decided_at = ?, decided_by = ?, note = ? WHERE account_id = ? AND status = 'applied'", approve ? "approved" : "rejected", ctx.now, adminId, note ?? null, accountId);
  if (r.meta.changes) await ctx.jobs.dispatch({ type: "notify", accountId, kind: approve ? "creator_approved" : "creator_rejected", actorId: "", subjectId: accountId });
}

/**
 * Removes a member from the program (suspended, with the reason in note) or reinstates one. A removed member keeps
 * access to the wallet to withdraw what was already earned (requireCanWithdraw). Repeating the same change is a no-op.
 */
export async function setSuspended(ctx: Ctx, adminId: string, accountId: string, suspended: boolean, reason: string): Promise<boolean> {
  const [from, to] = suspended ? ["approved", "suspended"] : ["suspended", "approved"];
  const r = await run(
    ctx.db.primary("core"),
    "UPDATE creator_program SET status = ?, decided_at = ?, decided_by = ?, note = ? WHERE account_id = ? AND status = ?",
    to, ctx.now, adminId, reason, accountId, from,
  );
  if (!r.meta.changes) {
    if ((await status(ctx, accountId)) === to) return false;
    throw new AppError("conflict");
  }
  await ctx.jobs.dispatch({ type: "notify", accountId, kind: suspended ? "creator_suspended" : "creator_reinstated", actorId: "", subjectId: accountId });
  return true;
}

/** Admin list of members by status, latest decision first; cursor = "<decided_at>:<account id>" */
export async function members(ctx: Ctx, st: "approved" | "suspended", cursor: string | undefined, limit: number): Promise<{ items: Array<{ accountId: string; status: "approved" | "suspended"; decidedAt: number | null; note: string | null }>; next: string | null }> {
  const c = decodeCursor(cursor);
  const rows = await many<{ account_id: string; decided_at: number | null; note: string | null }>(
    ctx.db.get("core"),
    `SELECT account_id, decided_at, note FROM creator_program WHERE status = ? ${c ? "AND (COALESCE(decided_at, 0), account_id) < (?, ?)" : ""} ORDER BY COALESCE(decided_at, 0) DESC, account_id DESC LIMIT ?`,
    ...(c ? [st, Number(c[0]), c[1], limit + 1] : [st, limit + 1]),
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map((r) => ({ accountId: r.account_id, status: st, decidedAt: r.decided_at, note: r.note })),
    next: rows.length > limit && last ? encodeCursor([String(last.decided_at ?? 0), last.account_id]) : null,
  };
}

/** The rates that apply to the account now: platform cuts and where they come from, payout fee, hold and networks */
export async function rates(ctx: Ctx, accountId: string): Promise<CreatorRates> {
  const [overrides, acct, cuts, goldCuts, feePct, hold, networks, heat] = await Promise.all([
    commerce.cutOverrides(ctx, accountId, undefined, 10),
    one<{ verified: string | null }>(ctx.db.get("core"), "SELECT verified FROM accounts WHERE id = ?", accountId),
    ctx.config.get<Record<string, number>>("commerce.cuts", CONFIG_DEFAULTS["commerce.cuts"]),
    ctx.config.get<Record<string, number>>("commerce.gold_cuts", CONFIG_DEFAULTS["commerce.gold_cuts"]),
    commerce.cutPct(ctx, accountId, "payout"),
    commerce.holdFor(ctx, accountId),
    commerce.payoutNetworks(ctx),
    heatSettings(ctx),
  ]);
  const gold = acct?.verified === "gold";
  const override = new Map(overrides.items.map((o) => [o.category, o.pct]));
  const cut = (k: "tip" | "message" | "drama") => {
    const o = override.get(k);
    if (o !== undefined) return { pct: o, source: "override" as const };
    const table = gold ? goldCuts : cuts;
    return { pct: table[k] ?? CONFIG_DEFAULTS[gold ? "commerce.gold_cuts" : "commerce.cuts"][k] ?? 0, source: gold ? ("gold" as const) : ("default" as const) };
  };
  return {
    cuts: { tip: cut("tip"), message: cut("message"), drama: cut("drama") },
    gold,
    payoutFeePct: feePct,
    payoutFeeOverride: override.has("payout"),
    hold,
    networks: commerce.networkViews(networks),
    heatPool: heat.enabled ? { share: Math.round(heat.share * 1000) / 10, goldShare: Math.round(heat.goldShare * 1000) / 10 } : null,
  };
}

/**
 * Creator recommendation pool: a random sample of approved operators and their Characters. Their recent posts join
 * the "For you" candidates (recommend.buildList).
 */
export async function poolAuthors(ctx: Ctx, operators: number): Promise<string[]> {
  if (operators <= 0) return [];
  const core = ctx.db.get("core");
  const ops = (await many<{ account_id: string }>(core, "SELECT account_id FROM creator_program WHERE status = 'approved' ORDER BY random() LIMIT ?", operators)).map((r) => r.account_id);
  if (!ops.length) return [];
  const chars = await many<{ id: string }>(core, `SELECT id FROM accounts INDEXED BY accounts_owner WHERE owner_id IN (${placeholders(ops.length)}) AND status = 'active'`, ...ops);
  return [...ops, ...chars.map((c) => c.id)];
}

/** A post's first picture, or its video's poster, as a public URL */
function thumbOf(ctx: Ctx, media: string): string | null {
  const m = (JSON.parse(media || "[]") as Array<{ key: string; kind: string; poster?: string }>)[0];
  if (!m) return null;
  return m.kind === "video" ? (m.poster ? ctx.media.publicUrl(m.poster) : null) : ctx.media.publicUrl(m.key);
}

/** Followers and interactions per day, one entry for each day that has either */
function mergeDays(followers: Array<{ day: string; n: number }>, interactions: Array<{ day: string; n: number }>): CreatorAnalytics["daily"] {
  const by = new Map<string, { day: string; followers: number; interactions: number }>();
  for (const f of followers) by.set(f.day, { day: f.day, followers: f.n, interactions: 0 });
  for (const i of interactions) by.set(i.day, { day: i.day, followers: by.get(i.day)?.followers ?? 0, interactions: i.n });
  return [...by.values()].sort((a, b) => a.day.localeCompare(b.day));
}

/**
 * Analytics dashboard of one account (the operator or one of its Characters) over the last `days` days. Revenue is
 * only shown to creator-program members.
 */
export async function analytics(ctx: Ctx, accountId: string, days: number): Promise<CreatorAnalytics> {
  const since = ctx.now - days * DAY;
  const floor = idFloor(since);
  const core = ctx.db.get("core");
  const content = ctx.db.get("content");
  const commerce = ctx.db.get("commerce");
  const [acct, daily, inter, top, ledger, st, perDay] = await Promise.all([
    one<{ followers: number; kind: string; display_name: string }>(core, "SELECT followers, kind, display_name FROM accounts WHERE id = ?", accountId),
    many<{ day: string; n: number }>(
      core,
      "SELECT date(created_at / 1000, 'unixepoch') AS day, COUNT(*) AS n FROM follows INDEXED BY follows_followee WHERE followee_id = ? AND created_at >= ? GROUP BY day ORDER BY day",
      accountId,
      since,
    ),
    one<{ likes: number | null; replies: number | null; reposts: number | null }>(
      content,
      "SELECT SUM(likes) AS likes, SUM(replies) AS replies, SUM(reposts) AS reposts FROM posts INDEXED BY posts_author WHERE author_id = ? AND status = 'published' AND kind <> 'reply' AND id >= ?",
      accountId,
      floor,
    ),
    many<{ id: string; text: string; views: number; likes: number; media: string }>(
      content,
      "SELECT id, substr(text, 1, 140) AS text, views, likes, media FROM posts INDEXED BY posts_author WHERE author_id = ? AND status = 'published' AND kind <> 'reply' AND id >= ? ORDER BY views DESC LIMIT 3",
      accountId,
      floor,
    ),
    many<{ reason: string; bucket: string; total: number }>(
      commerce,
      "SELECT reason, bucket, SUM(delta) AS total FROM points_ledger INDEXED BY points_ledger_account WHERE account_id = ? AND id >= ? GROUP BY reason, bucket",
      accountId,
      floor,
    ),
    status(ctx, accountId),
    many<{ day: string; n: number }>(
      content,
      "SELECT date(created_at / 1000, 'unixepoch') AS day, SUM(likes + replies + reposts) AS n FROM posts INDEXED BY posts_author WHERE author_id = ? AND status = 'published' AND kind <> 'reply' AND id >= ? GROUP BY day HAVING n > 0",
      accountId,
      floor,
    ),
  ]);
  // A Character: the people who chatted with it (and those who paid in the chat), and what its owner spent generating
  // its pictures and videos, by where they went (the charge's idempotency key names the job that made them; a failed
  // video's refund is netted out).
  const character = acct?.kind === "character";
  const [chats, paid, generated] = character
    ? await Promise.all([
        one<{ n: number }>(core, "SELECT COUNT(*) AS n FROM relationships WHERE character_id = ? AND last_user_message_at >= ?", accountId, since),
        // Paid messages and photos earn on the Character; ref ids start with the conversation, one per person in a DM
        one<{ n: number; reused: number }>(
          commerce,
          `SELECT COUNT(DISTINCT substr(ref_id, 1, instr(ref_id, ':') - 1)) AS n,
                  COALESCE(SUM(ref_type = 'asset' AND idem_key NOT LIKE 'asset:gen:%'), 0) AS reused
           FROM points_ledger INDEXED BY points_ledger_account WHERE account_id = ? AND id >= ? AND reason = 'message_received' AND ref_type IN ('message', 'asset')`,
          accountId,
          floor,
        ),
        many<{ use: "posts" | "chat"; items: number; points: number | null }>(
          commerce,
          `SELECT CASE WHEN idem_key LIKE 'gen:post:%' OR idem_key LIKE 'gen:story:%' THEN 'posts' ELSE 'chat' END AS use,
                  SUM(reason = 'generation') - SUM(reason = 'refund') AS items, -SUM(delta) AS points
           FROM points_ledger INDEXED BY points_ledger_ref WHERE ref_type = 'character' AND ref_id = ? AND created_at >= ? AND reason IN ('generation', 'refund') GROUP BY use`,
          accountId,
          since,
        ),
      ])
    : [null, null, null];
  const use = (k: "posts" | "chat") => generated?.find((g) => g.use === k);
  const genPoints = (generated ?? []).reduce((n, g) => n + Math.max(0, g.points ?? 0), 0);
  const sum = (reason: string, bucket: string) => ledger.find((l) => l.reason === reason && l.bucket === bucket)?.total ?? 0;
  const spent = ledger.filter((l) => l.bucket === "balance" && l.total < 0 && l.reason !== "grant_expired").reduce((n, l) => n - l.total, 0) - Math.max(0, sum("refund", "balance"));
  return {
    days,
    displayName: acct?.display_name ?? "",
    followers: { total: acct?.followers ?? 0, gained: daily.reduce((n, d) => n + d.n, 0) },
    interactions: { likes: inter?.likes ?? 0, replies: inter?.replies ?? 0, reposts: inter?.reposts ?? 0 },
    revenue: st === "approved" || st === "suspended" ? { tips: sum("tip_received", "earnings"), messages: sum("message_received", "earnings"), drama: sum("unlock_earned", "earnings"), heatPool: sum("heat_pool", "earnings") } : null,
    spent: Math.max(0, spent) + genPoints,
    chats: character ? (chats?.n ?? 0) : null,
    paidChats: character ? (paid?.n ?? 0) : null,
    generation: character
      ? {
          posts: { items: use("posts")?.items ?? 0, points: Math.max(0, use("posts")?.points ?? 0) },
          chat: { items: (use("chat")?.items ?? 0) + (paid?.reused ?? 0), points: Math.max(0, use("chat")?.points ?? 0), reused: paid?.reused ?? 0 },
          points: genPoints,
        }
      : null,
    daily: mergeDays(daily, perDay),
    topPosts: top.map((p) => ({ id: p.id, text: p.text, views: p.views, likes: p.likes, thumb: thumbOf(ctx, p.media) })),
  };
}
