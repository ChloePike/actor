/** Studio analytics and public templates. */
import type { CharacterAnalytics, CharacterStyle, CharacterTemplate } from "@app/contracts";
import { AppError } from "@app/core";
import { many, one } from "@app/db";
import * as accounts from "../accounts/index.ts";
import type { Ctx } from "../context.ts";

const DAY = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * Followers, engagement, chats, earnings and points spent over the last `days`, from the tables that already hold
 * them: follows (unfollowed people are not counted), the Character's posts, relationships, and the points ledger.
 */
export async function analytics(ctx: Ctx, actorId: string, id: string, days: number): Promise<CharacterAnalytics> {
  if (!(await accounts.canManage(ctx, actorId, id))) throw new AppError("forbidden");
  const account = await accounts.byId(ctx, id);
  if (account?.kind !== "character") throw new AppError("not_found");
  const since = Math.floor((ctx.now - days * DAY) / DAY) * DAY + DAY;
  const core = ctx.db.get("core");
  const content = ctx.db.get("content");
  const commerce = ctx.db.get("commerce");
  const [followsByDay, postsByDay, top, chats, earned, spent] = await Promise.all([
    many<{ d: number; n: number }>(core, "SELECT created_at / 86400000 AS d, COUNT(*) AS n FROM follows WHERE followee_id = ? AND created_at >= ? GROUP BY d", id, since),
    many<{ d: number; likes: number; replies: number; reposts: number }>(
      content,
      "SELECT created_at / 86400000 AS d, SUM(likes) AS likes, SUM(replies) AS replies, SUM(reposts) AS reposts FROM posts WHERE author_id = ? AND status = 'published' AND created_at >= ? GROUP BY d",
      id,
      since,
    ),
    many<{ id: string; text: string; views: number; likes: number }>(
      content,
      "SELECT id, text, views, likes FROM posts WHERE author_id = ? AND status = 'published' AND kind <> 'reply' AND created_at >= ? ORDER BY views DESC LIMIT 3",
      id,
      since,
    ),
    one<{ n: number }>(core, "SELECT COUNT(*) AS n FROM relationships WHERE character_id = ? AND last_user_message_at >= ?", id, since),
    many<{ reason: string; n: number }>(commerce, "SELECT reason, SUM(delta) AS n FROM points_ledger WHERE account_id = ? AND bucket = 'earnings' AND delta > 0 AND created_at >= ? GROUP BY reason", id, since),
    one<{ n: number | null }>(commerce, "SELECT -SUM(delta) AS n FROM points_ledger WHERE ref_type = 'character' AND ref_id = ? AND created_at >= ?", id, since),
  ]);
  const follows = new Map(followsByDay.map((r) => [r.d, r.n]));
  const engaged = new Map(postsByDay.map((r) => [r.d, r.likes + r.replies + r.reposts]));
  const sum = (k: "likes" | "replies" | "reposts") => postsByDay.reduce((n, r) => n + r[k], 0);
  const earnedBy = (reason: string) => earned.find((e) => e.reason === reason)?.n ?? 0;
  const total = earned.reduce((n, e) => n + e.n, 0);
  const first = since / DAY;
  return {
    days,
    followers: { total: account.followers, gained: followsByDay.reduce((n, r) => n + r.n, 0) },
    engagement: { total: sum("likes") + sum("replies") + sum("reposts"), likes: sum("likes"), replies: sum("replies"), reposts: sum("reposts") },
    chats: chats?.n ?? 0,
    earnings: { total, tips: earnedBy("tip_received"), messages: earnedBy("message_received"), other: total - earnedBy("tip_received") - earnedBy("message_received") },
    pointsSpent: spent?.n ?? 0,
    daily: Array.from({ length: days }, (_, i) => ({ day: isoDay((first + i) * DAY), followers: follows.get(first + i) ?? 0, engagement: engaged.get(first + i) ?? 0 })),
    topPosts: top,
  };
}

/**
 * Characters whose owners offer them as templates, most followed first. Only their persona details are copied into
 * the new Character; NSFW, private and only-me Characters are never offered.
 */
export async function templates(ctx: Ctx): Promise<CharacterTemplate[]> {
  const rows = await many<{ account_id: string; persona: string; greeting: string; style: string; topics: string }>(
    ctx.db.get("core"),
    `SELECT c.account_id, c.persona, c.greeting, c.style, c.topics FROM characters c JOIN accounts a ON a.id = c.account_id
      WHERE c.template = 1 AND c.review_status = 'approved' AND c.nsfw = 0 AND a.status = 'active' AND a.is_private = 0 AND a.only_me = 0
      ORDER BY a.followers DESC LIMIT 30`,
  );
  const people = await accounts.summaries(ctx, rows.map((r) => r.account_id));
  return rows.flatMap((r) => {
    const account = people.get(r.account_id);
    return account ? [{ account, persona: r.persona, greeting: r.greeting, style: JSON.parse(r.style) as CharacterStyle[], topics: JSON.parse(r.topics) as string[] }] : [];
  });
}
