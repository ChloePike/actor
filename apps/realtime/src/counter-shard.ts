/**
 * CounterShard merges like/reply/repost/view deltas.
 * Each bump is a local SQLite write; every 5 s one D1 batch flushes the shard,
 * so even a viral post costs one D1 write per shard per interval.
 * Keys are post ids, "e:<episodeId>" (episodeCounterKey) for episodes, whose comment count is the replies field, or
 * "c:<commentId>" (commentCounterKey) for episode comments, which only count likes,, "s:<day>:<metric>"
 * (statCounterKey) for a dashboard metric, whose count rides the views field and is flushed into core stats_daily,
 * "l:<code>" (linkClickKey) for short link clicks (views field, flushed into content short_links), "b:<postId>:<day>" (boostCounterKey) for promoted impressions, flushed (views field) into the post's running
 * boost in DB_COMMERCE, or "m:<accountId>" (boostChatKey) for new chats with an account, flushed (views field) into
 * its running boost.
 */
import type { RealtimeEnv } from "./env.ts";
import { DurableObject } from "cloudflare:workers";
import { boostChatKey, boostCounterKey, commentCounterKey, createLogger, episodeCounterKey, linkClickKey, statCounterKey } from "@app/core";

const FLUSH_MS = 5_000;
const log = createLogger({ do: "CounterShard" });
type Field = "likes" | "replies" | "reposts" | "views";
const FIELDS: Field[] = ["likes", "replies", "reposts", "views"];
const EPISODE = episodeCounterKey("");
const COMMENT = commentCounterKey("");
const LINK = linkClickKey("");
const STAT = statCounterKey("", "").slice(0, 2);
const BOOST = boostCounterKey("", 0).slice(0, 2);
const CHATS = boostChatKey("");

/** Impressions after the boost ended are dropped: both statements only touch a running boost. */
function flushBoost(db: D1Database, r: { post_id: string; views: number }): D1PreparedStatement[] {
  if (r.views <= 0) return [];
  const rest = r.post_id.slice(BOOST.length);
  const cut = rest.lastIndexOf(":");
  const postId = rest.slice(0, cut);
  const day = rest.slice(cut + 1);
  return [
    db
      .prepare(
        `INSERT INTO boost_daily (boost_id, day, impressions) SELECT id, ?, ? FROM boosts INDEXED BY boosts_post WHERE post_id = ? AND status = 'active'
         ON CONFLICT(boost_id, day) DO UPDATE SET impressions = impressions + excluded.impressions`,
      )
      .bind(day, r.views, postId),
    db.prepare("UPDATE boosts SET served = served + ? WHERE post_id = ? AND status = 'active'").bind(r.views, postId),
  ];
}

/** New chats with an account count only while one of its posts is boosted */
function flushChats(db: D1Database, r: { post_id: string; views: number }): D1PreparedStatement[] {
  if (r.views <= 0) return [];
  return [db.prepare("UPDATE boosts INDEXED BY boosts_author SET chats = chats + ? WHERE author_id = ? AND status = 'active'").bind(r.views, r.post_id.slice(CHATS.length))];
}

/** D1 statement for a key: posts by id, episodes and episode comments by the id after the prefix */
function target(key: string): { sql: string; id: string } {
  if (key.startsWith(EPISODE)) return { sql: "SELECT likes, comments AS replies, 0 AS reposts, views FROM episodes WHERE id = ?", id: key.slice(EPISODE.length) };
  if (key.startsWith(COMMENT)) return { sql: "SELECT likes, 0 AS replies, 0 AS reposts, 0 AS views FROM episode_comments WHERE id = ?", id: key.slice(COMMENT.length) };
  return { sql: "SELECT likes, replies, reposts, views FROM posts WHERE id = ?", id: key };
}

function flush(db: D1Database, r: { post_id: string } & Record<Field, number>): D1PreparedStatement[] {
  if (r.post_id.startsWith(EPISODE)) {
    const id = r.post_id.slice(EPISODE.length);
    // The reposts field of an episode key counts starts (content/0036); views count plays to the end.
    const out = [db.prepare("UPDATE episodes SET likes = MAX(likes + ?, 0), comments = MAX(comments + ?, 0), views = MAX(views + ?, 0), starts = starts + MAX(?, 0) WHERE id = ?").bind(r.likes, r.replies, r.views, r.reposts, id)];
    // Plays also count for the series: its total and the day's row (weekly chart, content/0030; studio stats)
    if (r.views > 0) out.push(db.prepare("UPDATE series SET views = views + ? WHERE id = (SELECT series_id FROM episodes WHERE id = ?)").bind(r.views, id));
    if (r.views > 0 || r.reposts > 0) {
      out.push(
        db
          .prepare("INSERT INTO series_views_daily (series_id, day, views, starts) SELECT series_id, ?, ?, ? FROM episodes WHERE id = ? ON CONFLICT(series_id, day) DO UPDATE SET views = views + excluded.views, starts = starts + excluded.starts")
          .bind(Math.floor(Date.now() / 86_400_000), Math.max(r.views, 0), Math.max(r.reposts, 0), id),
      );
    }
    return out;
  }
  if (r.post_id.startsWith(LINK)) return r.views > 0 ? [db.prepare("UPDATE short_links SET clicks = clicks + ? WHERE code = ?").bind(r.views, r.post_id.slice(LINK.length))] : [];
  if (r.post_id.startsWith(COMMENT)) return [db.prepare("UPDATE episode_comments SET likes = MAX(likes + ?, 0) WHERE id = ?").bind(r.likes, r.post_id.slice(COMMENT.length))];
  return [db.prepare("UPDATE posts SET likes = MAX(likes + ?, 0), replies = MAX(replies + ?, 0), reposts = MAX(reposts + ?, 0), views = MAX(views + ?, 0) WHERE id = ?").bind(r.likes, r.replies, r.reposts, r.views, r.post_id)];
}

function statFlush(db: D1Database, key: string, n: number): D1PreparedStatement {
  const [, day, metric] = key.split(":");
  return db.prepare("INSERT INTO stats_daily (day, metric, value) VALUES (?, ?, ?) ON CONFLICT(day, metric) DO UPDATE SET value = value + excluded.value").bind(day, metric, n);
}

export class CounterShard extends DurableObject<RealtimeEnv> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: RealtimeEnv) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => {
      this.sql.exec("CREATE TABLE IF NOT EXISTS pending (post_id TEXT PRIMARY KEY, likes INTEGER NOT NULL DEFAULT 0, replies INTEGER NOT NULL DEFAULT 0, reposts INTEGER NOT NULL DEFAULT 0, views INTEGER NOT NULL DEFAULT 0)");
    });
  }

  async bump(key: string, field: Field, delta: number): Promise<void> {
    if (!FIELDS.includes(field)) return;
    this.sql.exec(`INSERT INTO pending (post_id, ${field}) VALUES (?, ?) ON CONFLICT(post_id) DO UPDATE SET ${field} = ${field} + excluded.${field}`, key, delta);
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + FLUSH_MS);
  }

  /** Current count = value in D1 + pending delta */
  async get(key: string): Promise<Record<Field, number>> {
    const t = target(key);
    const base = await this.env.DB_CONTENT.withSession("first-unconstrained").prepare(t.sql).bind(t.id).first<Record<Field, number>>();
    const p = this.sql.exec("SELECT likes, replies, reposts, views FROM pending WHERE post_id = ?", key).toArray()[0] as Record<Field, number> | undefined;
    const out = { likes: 0, replies: 0, reposts: 0, views: 0 };
    for (const f of FIELDS) out[f] = Math.max(0, (base?.[f] ?? 0) + (p?.[f] ?? 0));
    return out;
  }

  override async alarm(): Promise<void> {
    const rows = this.sql.exec("SELECT post_id, likes, replies, reposts, views FROM pending LIMIT 500").toArray() as Array<{ post_id: string } & Record<Field, number>>;
    if (!rows.length) return;
    // Three databases, one batch each: each group's deltas are subtracted only once its own batch succeeded.
    const groups: Array<[D1Database, typeof rows, (db: D1Database, r: (typeof rows)[number]) => D1PreparedStatement[]]> = [
      [this.env.DB_CONTENT, rows.filter((r) => !r.post_id.startsWith(BOOST) && !r.post_id.startsWith(STAT) && !r.post_id.startsWith(CHATS)), flush],
      [this.env.DB_COMMERCE, rows.filter((r) => r.post_id.startsWith(BOOST) || r.post_id.startsWith(CHATS)), (db, r) => (r.post_id.startsWith(CHATS) ? flushChats(db, r) : flushBoost(db, r))],
      [this.env.DB_CORE, rows.filter((r) => r.post_id.startsWith(STAT)), (db, r) => [statFlush(db, r.post_id, r.views)]],
    ];
    for (const [db, part, toStmts] of groups) {
      if (!part.length) continue;
      try {
        const stmts = part.flatMap((r) => toStmts(db, r));
        if (stmts.length) await db.batch(stmts);
        // Subtract only what was flushed (new deltas may have arrived meanwhile)
        for (const r of part) {
          this.sql.exec("UPDATE pending SET likes = likes - ?, replies = replies - ?, reposts = reposts - ?, views = views - ? WHERE post_id = ?", r.likes, r.replies, r.reposts, r.views, r.post_id);
        }
      } catch (e) {
        log.error("flush.failed", { err: String(e), rows: part.length });
      }
    }
    this.sql.exec("DELETE FROM pending WHERE likes = 0 AND replies = 0 AND reposts = 0 AND views = 0");
    const left = this.sql.exec("SELECT COUNT(*) AS n FROM pending").one().n as number;
    if (left) await this.ctx.storage.setAlarm(Date.now() + FLUSH_MS);
  }
}
