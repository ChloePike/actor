import type { AccountCard, AccountSearchFilter, AccountSearchKind, AccountSummary, GrowthPeriod, MeView, NsfwDisplay, Page, RisingCharacterCard, StaffRole, TextFirstRate } from "@app/contracts";
import { AppError, decodeCursor, encodeCursor } from "@app/core";
import { batch, ftsQuery, many, one, placeholders, run, stmt } from "@app/db";
import { isReserved } from "./staff.ts";
import type { Ctx } from "../context.ts";
import * as graph from "../graph/index.ts";

export interface AccountRow {
  id: string;
  kind: "human" | "character";
  username: string | null;
  display_name: string;
  bio: string;
  avatar_key: string | null;
  banner_key: string | null;
  verified: "blue" | "gold" | null;
  owner_id: string | null;
  publish_mode: "self" | "agency" | null;
  tier: number;
  birthday: string | null;
  nsfw_display: NsfwDisplay;
  nsfw_account: number;
  likes_private: number;
  pinned_post_id: string | null;
  username_changed_at: number | null;
  delete_after: number | null;
  link_url: string | null;
  location: string | null;
  status: MeView["status"];
  followers: number;
  following: number;
  posts: number;
  is_private: number;
  role: StaffRole | null;
  time_zone: string | null;
  text_first: number;
  text_first_rate: TextFirstRate;
  only_me: number;
  created_at: number;
}

const SUMMARY_COLS = "id, kind, username, display_name, avatar_key, verified, owner_id";
type SummaryRow = Pick<AccountRow, "id" | "kind" | "username" | "display_name" | "avatar_key" | "verified" | "owner_id">;

/**
 * Batch-load account summaries (authors, commenters): one IN query plus one for Character creators,
 * so a page of posts costs at most two queries.
 */
export async function summaries(ctx: Ctx, ids: string[]): Promise<Map<string, AccountSummary>> {
  const uniq = [...new Set(ids)];
  if (!uniq.length) return new Map();
  const rows = await many<SummaryRow>(ctx.db.get("core"), `SELECT ${SUMMARY_COLS} FROM accounts WHERE id IN (${placeholders(uniq.length)})`, ...uniq);
  return toSummaries(ctx, rows);
}

async function toSummaries(ctx: Ctx, rows: SummaryRow[]): Promise<Map<string, AccountSummary>> {
  const out = new Map<string, AccountSummary>();
  const ownerIds = [...new Set(rows.map((r) => r.owner_id).filter((x): x is string => !!x))];
  const owners = ownerIds.length
    ? await many<{ id: string; username: string }>(ctx.db.get("core"), `SELECT id, username FROM accounts WHERE id IN (${placeholders(ownerIds.length)})`, ...ownerIds)
    : [];
  const ownerMap = new Map(owners.map((o) => [o.id, o]));
  for (const r of rows) {
    const owner = r.owner_id ? ownerMap.get(r.owner_id) : undefined;
    out.set(r.id, {
      id: r.id,
      kind: r.kind,
      username: r.username ?? "",
      displayName: r.display_name,
      avatar: r.avatar_key ? ctx.media.publicUrl(r.avatar_key) : null,
      verified: r.verified,
      creator: owner ? { id: owner.id, username: owner.username } : null,
    });
  }
  return out;
}

type CardRow = SummaryRow & Pick<AccountRow, "bio" | "followers">;
const CARD_COLS = SUMMARY_COLS.split(", ").map((c) => `a.${c}`).join(", ") + ", a.bio, a.followers";

/** Rows (already filtered and ordered) to cards, plus the viewer's follow state in one extra query */
async function toCards(ctx: Ctx, rows: CardRow[]): Promise<AccountCard[]> {
  if (!rows.length) return [];
  const viewer = ctx.viewer?.id;
  const [sums, followed] = await Promise.all([toSummaries(ctx, rows), viewer ? graph.isFollowing(ctx, viewer, rows.map((r) => r.id)) : Promise.resolve(null)]);
  return rows.map((r) => ({ ...sums.get(r.id)!, bio: r.bio, followers: r.followers, following: followed && r.id !== viewer ? followed.has(r.id) : null }));
}

// Characters only become visible in Explore and search once approved.
const LISTABLE = "a.status = 'active' AND a.only_me = 0 AND (a.kind = 'human' OR EXISTS (SELECT 1 FROM characters c WHERE c.account_id = a.id AND c.review_status = 'approved'))";

/**
 * Drops ranking rows the viewer must not see: accounts that blocked them, and accounts they blocked or muted.
 * Private accounts are already excluded in SQL, so anonymous viewers need no check.
 */
async function forViewer<T extends { id: string }>(ctx: Ctx, rows: T[]): Promise<T[]> {
  if (!ctx.viewer || !rows.length) return rows;
  const vis = await graph.visibility(ctx, rows.map((r) => r.id));
  return rows.filter((r) => !vis.hidden.has(r.id) && !vis.filtered.has(r.id));
}

/** Cards for a page of accounts in the given order (follower lists): bio and the viewer's follow state, no listing filter. */
export async function cards(ctx: Ctx, ids: string[]): Promise<AccountCard[]> {
  if (!ids.length) return [];
  const rows = await many<CardRow>(ctx.db.get("core"), `SELECT ${CARD_COLS} FROM accounts a WHERE a.id IN (${placeholders(ids.length)})`, ...ids);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return toCards(ctx, ids.map((id) => byId.get(id)).filter((r): r is CardRow => !!r));
}

/** Cards for hand-picked accounts (featured slots), in the given order; unlisted, private and hidden ones are dropped. */
export async function cardsByIds(ctx: Ctx, ids: string[]): Promise<AccountCard[]> {
  if (!ids.length) return [];
  const rows = await many<CardRow>(ctx.db.get("core"), `SELECT ${CARD_COLS} FROM accounts a WHERE a.id IN (${placeholders(ids.length)}) AND a.is_private = 0 AND ${LISTABLE}`, ...ids);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return toCards(ctx, await forViewer(ctx, ids.map((id) => byId.get(id)).filter((r): r is CardRow => !!r)));
}

/**
 * Explore "Characters", most followed: approved public Characters by followers. Cursor = (followers, id).
 * The cursor follows the last row read, so a page can come back short after the viewer filter.
 */
export async function popularCharacters(ctx: Ctx, cursor: string | undefined, limit: number): Promise<Page<AccountCard>> {
  const c = decodeCursor(cursor);
  const rules = await chartRules(ctx);
  const rows = await many<CardRow>(
    ctx.db.get("core"),
    `SELECT ${CARD_COLS} FROM accounts a INDEXED BY accounts_character_rank
      WHERE a.kind = 'character' AND a.status = 'active' AND a.is_private = 0 AND ${LISTABLE} AND a.followers >= ? ${rules.nsfw}
      ${c ? "AND (a.followers, a.id) < (?, ?)" : ""} ORDER BY a.followers DESC, a.id DESC LIMIT ?`,
    rules.minFollowers,
    ...(c ? [Number(c[0]), c[1], limit + 1] : [limit + 1]),
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { items: await toCards(ctx, await forViewer(ctx, page)), next: rows.length > limit && last ? encodeCursor([last.followers, last.id]) : null };
}

/** Explore rising accounts: net follower growth over the period (graph.GROWTH_PERIODS, rebuilt hourly). Cursor = (growth, id) */
export async function risingAccounts(ctx: Ctx, kind: "human" | "character", cursor: string | undefined, limit: number, period: GrowthPeriod = "week"): Promise<Page<RisingCharacterCard>> {
  const c = decodeCursor(cursor);
  // The chart rules (admin Charts) apply to the Character chart only
  const rules = kind === "character" ? await chartRules(ctx) : { minFollowers: 0, nsfw: "" };
  const rows = await many<CardRow & { growth: number }>(
    ctx.db.get("core"),
    `SELECT ${CARD_COLS}, g.growth FROM account_growth g INDEXED BY account_growth_rank JOIN accounts a ON a.id = g.account_id
      WHERE g.period = ? AND a.kind = ? AND a.is_private = 0 AND ${LISTABLE} AND a.followers >= ? ${rules.nsfw}
      ${c ? "AND (g.growth, g.account_id) < (?, ?)" : ""} ORDER BY g.growth DESC, g.account_id DESC LIMIT ?`,
    period,
    kind,
    rules.minFollowers,
    ...(c ? [Number(c[0]), c[1], limit + 1] : [limit + 1]),
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const visible = await forViewer(ctx, page);
  const cards = await toCards(ctx, visible);
  return {
    items: cards.map((card, i) => ({ ...card, growth: visible[i]!.growth })),
    next: rows.length > limit && last ? encodeCursor([last.growth, last.id]) : null,
  };
}

async function chartRules(ctx: Ctx): Promise<{ minFollowers: number; nsfw: string }> {
  const [minFollowers, allowNsfw] = await Promise.all([ctx.config.get<number>("charts.min_followers", 0), ctx.config.get<boolean>("charts.allow_nsfw", true)]);
  return { minFollowers: Math.max(0, Number(minFollowers) || 0), nsfw: allowNsfw ? "" : "AND a.nsfw_account = 0" };
}

/** Pinned rising entries (admin charts), in the given order, with their growth over the period (0 when none) */
export async function risingByIds(ctx: Ctx, ids: string[], period: GrowthPeriod = "week"): Promise<RisingCharacterCard[]> {
  if (!ids.length) return [];
  const [cards, growth] = await Promise.all([
    cardsByIds(ctx, ids),
    many<{ account_id: string; growth: number }>(ctx.db.get("core"), `SELECT account_id, growth FROM account_growth WHERE period = ? AND account_id IN (${placeholders(ids.length)})`, period, ...ids),
  ]);
  const by = new Map(growth.map((g) => [g.account_id, g.growth]));
  return cards.map((card) => ({ ...card, growth: by.get(card.id) ?? 0 }));
}

export const risingCharacters = (ctx: Ctx, cursor: string | undefined, limit: number, period?: GrowthPeriod) => risingAccounts(ctx, "character", cursor, limit, period);

/** Pool read per source of suggested follows; the viewer filter and exclusions then cut it down */
const SUGGEST_POOL = 40;
/** Rows of the friends-of-friends join, and the followees it starts from (most recent first) */
const FOF_ROWS = 2000;
const FOF_FOLLOWEES = 50;

/**
 * Suggested follows (onboarding and the right rail), interleaved from three sources: accounts followed by the people
 * the viewer follows (most shared first), `seeds` (authors of top posts in the viewer's topics, from
 * topics.topAuthors), and the most followed public people and Characters. The viewer, accounts they follow or asked
 * to follow, and blocked or muted accounts are left out.
 */
/** pinned: staff-featured accounts (featured slots, placement onboarding), placed first */
export async function suggestions(ctx: Ctx, seeds: string[], limit: number, pinned: string[] = []): Promise<AccountCard[]> {
  const core = ctx.db.get("core");
  const viewer = ctx.viewer?.id ?? null;
  const [fof, humans, characters] = await Promise.all([
    viewer
      ? many<{ id: string }>(
          core,
          `SELECT id FROM (
             SELECT f2.followee_id AS id FROM (SELECT followee_id FROM follows INDEXED BY follows_follower_time WHERE follower_id = ?1 ORDER BY created_at DESC LIMIT ?2) mine
             JOIN follows f2 ON f2.follower_id = mine.followee_id LIMIT ?3)
           GROUP BY id ORDER BY COUNT(*) DESC, id LIMIT ?4`,
          viewer,
          FOF_FOLLOWEES,
          FOF_ROWS,
          SUGGEST_POOL,
        )
      : Promise.resolve([]),
    many<{ id: string }>(core, "SELECT id FROM accounts INDEXED BY accounts_human_rank WHERE kind = 'human' AND status = 'active' AND is_private = 0 ORDER BY followers DESC, id DESC LIMIT ?", SUGGEST_POOL),
    many<{ id: string }>(core, "SELECT id FROM accounts INDEXED BY accounts_character_rank WHERE kind = 'character' AND status = 'active' AND is_private = 0 ORDER BY followers DESC, id DESC LIMIT ?", SUGGEST_POOL),
  ]);
  const order: string[] = [...new Set(pinned)];
  const lists = [fof.map((r) => r.id), seeds.slice(0, SUGGEST_POOL), humans.map((r) => r.id), characters.map((r) => r.id)];
  for (let i = 0; lists.some((l) => i < l.length); i++) for (const l of lists) if (i < l.length && !order.includes(l[i]!)) order.push(l[i]!);
  const candidates = order.filter((id) => id !== viewer).slice(0, 90);
  if (!candidates.length) return [];
  const rows = await many<CardRow>(
    core,
    `SELECT ${CARD_COLS} FROM accounts a WHERE a.id IN (SELECT value FROM json_each(?1)) AND a.is_private = 0 AND ${LISTABLE}
       ${viewer ? "AND NOT EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = ?2 AND f.followee_id = a.id) AND NOT EXISTS (SELECT 1 FROM follow_requests r WHERE r.requester_id = ?2 AND r.target_id = a.id)" : ""}`,
    JSON.stringify(candidates),
    ...(viewer ? [viewer] : []),
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  const ordered = candidates.map((id) => byId.get(id)).filter((r): r is CardRow => !!r);
  return toCards(ctx, (await forViewer(ctx, ordered)).slice(0, limit));
}

const SIMILAR_FOLLOWERS = 200;
const SIMILAR_ROWS = 4000;

/**
 * A Character profile's "similar Characters" rail: other public Characters followed by the Character's latest
 * followers, most shared first, then the most followed Characters to fill up. Bounded reads (latest followers, then
 * at most SIMILAR_ROWS of their follows).
 */
export async function similarCharacters(ctx: Ctx, characterId: string, limit: number): Promise<AccountCard[]> {
  const core = ctx.db.get("core");
  const viewer = ctx.viewer?.id ?? "";
  const [shared, top] = await Promise.all([
    many<{ id: string }>(
      core,
      `SELECT id FROM (
         SELECT f2.followee_id AS id FROM (SELECT follower_id FROM follows INDEXED BY follows_followee WHERE followee_id = ?1 ORDER BY created_at DESC LIMIT ?2) fans
           JOIN follows f2 ON f2.follower_id = fans.follower_id WHERE f2.followee_id <> ?1 LIMIT ?3)
       GROUP BY id ORDER BY COUNT(*) DESC, id LIMIT ?4`,
      characterId,
      SIMILAR_FOLLOWERS,
      SIMILAR_ROWS,
      SUGGEST_POOL,
    ),
    many<{ id: string }>(core, "SELECT id FROM accounts INDEXED BY accounts_character_rank WHERE kind = 'character' AND status = 'active' AND is_private = 0 ORDER BY followers DESC, id DESC LIMIT ?", SUGGEST_POOL),
  ]);
  const candidates = [...new Set([...shared, ...top].map((r) => r.id))].filter((id) => id !== characterId && id !== viewer).slice(0, 90);
  if (!candidates.length) return [];
  const rows = await many<CardRow>(core, `SELECT ${CARD_COLS} FROM accounts a WHERE a.id IN (SELECT value FROM json_each(?)) AND a.kind = 'character' AND a.is_private = 0 AND ${LISTABLE}`, JSON.stringify(candidates));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const ordered = candidates.map((id) => byId.get(id)).filter((r): r is CardRow => !!r);
  return toCards(ctx, (await forViewer(ctx, ordered)).slice(0, limit));
}

/** The profile's "Characters" list: public, approved Characters the account owns, most followed first */
export async function ownedCharacters(ctx: Ctx, ownerId: string, limit: number): Promise<AccountCard[]> {
  const rows = await many<CardRow>(
    ctx.db.get("core"),
    `SELECT ${CARD_COLS} FROM accounts a INDEXED BY accounts_owner WHERE a.owner_id = ? AND a.kind = 'character' AND a.is_private = 0 AND ${LISTABLE} ORDER BY a.followers DESC, a.id LIMIT ?`,
    ownerId,
    limit,
  );
  return toCards(ctx, await forViewer(ctx, rows));
}

const HANDLE = /^@?([a-z0-9_]{1,32})$/i;

/** Search folding, the same as lower() in accounts_display_prefix: NFKC, then ASCII case only. */
const fold = (s: string) => s.normalize("NFKC").replace(/[A-Z]/g, (ch) => ch.toLowerCase());

/** Letters and digits outside ASCII; ASCII names are short-searched by prefix only, where a bigram would be noise. */
const GRAM_CHAR = /^[\p{L}\p{N}]$/u;
const isGram = (cps: string[]) => cps.length === 2 && cps.every((ch) => ch.codePointAt(0)! > 0x7f && GRAM_CHAR.test(ch));

/** Distinct bigrams of a display name for accounts_bigrams */
export function displayBigrams(name: string): string[] {
  const cps = [...fold(name)];
  const grams = new Set<string>();
  for (let i = 0; i + 1 < cps.length; i++) if (isGram([cps[i]!, cps[i + 1]!])) grams.add(cps[i]! + cps[i + 1]!);
  return [...grams];
}

/**
 * search.index job for an account: rewrites its accounts_fts row and display-name bigrams (content DB, keyed by the
 * accounts rowid). Inactive accounts and accounts without a username are dropped from both.
 */
export async function indexForSearch(ctx: Ctx, accountId: string): Promise<void> {
  const a = await one<{ rowid: number; username: string | null; display_name: string; status: string }>(ctx.db.primary("core"), "SELECT rowid, username, display_name, status FROM accounts WHERE id = ?", accountId);
  if (!a) return;
  const db = ctx.db.get("content");
  const stmts = [stmt(db, "DELETE FROM accounts_fts WHERE rowid = ?", a.rowid), stmt(db, "DELETE FROM accounts_bigrams WHERE account_rowid = ?", a.rowid)];
  if (a.status === "active" && a.username) {
    stmts.push(stmt(db, "INSERT INTO accounts_fts (rowid, username, display_name) VALUES (?, ?, ?)", a.rowid, a.username, a.display_name));
    stmts.push(stmt(db, "INSERT INTO accounts_bigrams (gram, account_rowid) SELECT value, ? FROM json_each(?)", a.rowid, JSON.stringify(displayBigrams(a.display_name))));
  }
  await batch(db, stmts);
}

/** Active account ids after a rowid, for the account search backfill (one ordered pass over the rowid) */
export async function activeIdsPage(ctx: Ctx, afterRowid: number, limit: number): Promise<Array<{ id: string; rowid: number }>> {
  return many<{ id: string; rowid: number }>(ctx.db.get("core"), "SELECT id, rowid FROM accounts WHERE rowid > ? AND status = 'active' ORDER BY rowid LIMIT ?", afterRowid, limit);
}

/** Whether account `a` lets the bound account (?) @mention it (accounts.mention_policy) */
/** Accounts whose "who can message me" admits the viewer (bound parameter: the viewer id, "" when signed out) */
const MESSAGEABLE = "(a.dm_policy = 'everyone' OR (a.dm_policy = 'following' AND EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = a.id AND f.followee_id = ?)))";

const MENTIONABLE = "(a.mention_policy = 'everyone' OR (a.mention_policy = 'following' AND EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = a.id AND f.followee_id = ?)))";

/**
 * The accounts among `ids` that let `actorId` @mention them (who can @mention me: everyone, accounts they follow,
 * nobody). The others are not notified, not offered in pickers and not marked in group chats; the text stays as written.
 */
export async function mentionable(ctx: Ctx, actorId: string, ids: string[]): Promise<Set<string>> {
  const uniq = [...new Set(ids)];
  if (!uniq.length) return new Set();
  const rows = await many<{ id: string }>(ctx.db.get("core"), `SELECT a.id FROM accounts a WHERE a.id IN (SELECT value FROM json_each(?)) AND ${MENTIONABLE}`, JSON.stringify(uniq), actorId);
  return new Set(rows.map((r) => r.id));
}

/** Display-name bigram hits get re-checked in core; capped so a common gram stays one bounded read. */
const BIGRAM_HITS = 200;

/**
 * Account search, best matches first (no pagination: it is a top-N list).
 * "@handle" uses a username prefix range on the unique index. Inputs with a term of 3+ characters go through
 * accounts_fts (trigram, content DB, keyed by the accounts rowid) and are re-checked here so suspended, deleted and
 * unapproved accounts never show up even if the index is stale. Shorter inputs, which trigram cannot match (a
 * 2-character CJK name, say), use prefix ranges: usernames, then display names on accounts_display_prefix; an input
 * of exactly two non-ASCII letters also matches inside names through accounts_bigrams (most followed first).
 * A mention picker with only "@" typed gets the accounts the viewer followed last, then the most followed ones.
 */
export async function search(
  ctx: Ctx,
  q: string,
  kind: AccountSearchKind | undefined,
  limit: number,
  opts: { mention?: boolean; filter?: AccountSearchFilter } = {},
): Promise<AccountCard[]> {
  const core = ctx.db.get("core");
  const input = q.trim();
  const handle = HANDLE.exec(input)?.[1]?.toLowerCase();
  // Accounts that blocked the viewer do not show up for them; a mention picker also leaves out those the viewer may
  // not @mention.
  const mention = !!opts.mention && !!ctx.viewer;
  const viewerId = ctx.viewer?.id ?? "";
  const extra =
    opts.filter === "blue"
      ? { sql: "AND a.verified = 'blue'", args: [] }
      : opts.filter === "dm"
        ? { sql: `AND ${MESSAGEABLE}`, args: [viewerId] }
        : opts.filter === "free"
          ? { sql: `AND ${MESSAGEABLE} AND NOT EXISTS (SELECT 1 FROM message_pricing mp WHERE mp.account_id = a.id AND (mp.start_price > 0 OR mp.per_message > 0))`, args: [viewerId] }
          : { sql: "", args: [] };
  const filterSql = `${kind ? "AND a.kind = ?" : ""} ${ctx.viewer ? "AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.account_id = a.id AND b.target_id = ? AND b.kind = 'block')" : ""} ${mention ? `AND ${MENTIONABLE}` : ""} ${extra.sql}`;
  const filterArgs = [...(kind ? [kind] : []), ...(ctx.viewer ? [ctx.viewer.id] : []), ...(mention ? [ctx.viewer!.id] : []), ...extra.args];
  // Usernames are [a-z0-9_], all of which sort below "~".
  const usernamePrefix = (prefix: string) =>
    many<CardRow>(core, `SELECT ${CARD_COLS} FROM accounts a WHERE a.username >= ? AND a.username < ? AND ${LISTABLE} ${filterSql} ORDER BY a.username LIMIT ?`, prefix, `${prefix}~`, ...filterArgs, limit);
  if (handle && input.startsWith("@")) return toCards(ctx, await usernamePrefix(handle));
  const unique = (rows: CardRow[]) => [...new Map(rows.map((r) => [r.id, r])).values()].slice(0, limit);
  if (mention && input === "@") {
    const ranked = (k: AccountSearchKind) =>
      many<CardRow>(core, `SELECT ${CARD_COLS} FROM accounts a INDEXED BY accounts_${k}_rank WHERE a.kind = '${k}' AND a.status = 'active' AND a.is_private = 0 AND a.id <> ? AND ${LISTABLE} ${filterSql} ORDER BY a.followers DESC, a.id DESC LIMIT ?`, viewerId, ...filterArgs, limit);
    const [followed, characters, humans] = await Promise.all([
      many<CardRow>(
        core,
        `SELECT ${CARD_COLS} FROM follows f INDEXED BY follows_follower_time JOIN accounts a ON a.id = f.followee_id WHERE f.follower_id = ? AND ${LISTABLE} ${filterSql} ORDER BY f.created_at DESC LIMIT ?`,
        viewerId,
        ...filterArgs,
        limit,
      ),
      ranked("character"),
      ranked("human"),
    ]);
    return toCards(ctx, unique([...followed, ...humans.flatMap((h, i) => (characters[i] ? [h, characters[i]] : [h])), ...characters]));
  }
  const match = ftsQuery(input);
  if (!match) {
    if (!input) return [];
    // U+10FFFF sorts after every character that can follow the prefix.
    const prefix = fold(input);
    const inside = async (): Promise<CardRow[]> => {
      const hits = await many<{ account_rowid: number }>(ctx.db.get("content"), "SELECT account_rowid FROM accounts_bigrams WHERE gram = ? LIMIT ?", prefix, BIGRAM_HITS);
      if (!hits.length) return [];
      return many<CardRow>(
        core,
        `SELECT ${CARD_COLS} FROM accounts a WHERE a.rowid IN (SELECT value FROM json_each(?)) AND ${LISTABLE} ${filterSql} ORDER BY a.followers DESC, a.id LIMIT ?`,
        JSON.stringify(hits.map((h) => h.account_rowid)),
        ...filterArgs,
        limit,
      );
    };
    const [users, names, infix] = await Promise.all([
      handle ? usernamePrefix(handle) : Promise.resolve([]),
      many<CardRow>(
        core,
        `SELECT ${CARD_COLS} FROM accounts a INDEXED BY accounts_display_prefix
          WHERE lower(a.display_name) >= ? AND lower(a.display_name) < ? AND ${LISTABLE} ${filterSql}
          ORDER BY lower(a.display_name) LIMIT ?`,
        prefix,
        `${prefix}\u{10FFFF}`,
        ...filterArgs,
        limit,
      ),
      isGram([...prefix]) ? inside() : Promise.resolve([]),
    ]);
    return toCards(ctx, unique([...users, ...names, ...infix]));
  }
  // Over-fetch so the filters still leave a full page; the IN list plus filterArgs must stay within D1's 100 bound parameters.
  // A mention picker completes the username being typed first; names that match come after
  const [hits, typed] = await Promise.all([
    many<{ rowid: number }>(ctx.db.get("content"), "SELECT rowid FROM accounts_fts WHERE accounts_fts MATCH ? ORDER BY rank LIMIT ?", match, 100 - filterArgs.length),
    mention && handle ? usernamePrefix(handle) : Promise.resolve([]),
  ]);
  if (!hits.length) return toCards(ctx, typed);
  const rows = await many<CardRow & { r: number }>(core, `SELECT a.rowid AS r, ${CARD_COLS} FROM accounts a WHERE a.rowid IN (${placeholders(hits.length)}) AND ${LISTABLE} ${filterSql}`, ...hits.map((h) => h.rowid), ...filterArgs);
  const byRowid = new Map(rows.map((r) => [r.r, r]));
  return toCards(ctx, unique([...typed, ...hits.flatMap((h) => byRowid.get(h.rowid) ?? [])]));
}

export async function byUsername(ctx: Ctx, username: string): Promise<AccountRow | null> {
  return one<AccountRow>(ctx.db.get("core"), "SELECT * FROM accounts WHERE username = ? AND status = 'active'", username);
}

/** Private accounts after the given id, for the posts.privacy backfill (one ordered pass over the primary key) */
export async function privateIdsPage(ctx: Ctx, after: string | null, limit: number): Promise<string[]> {
  const rows = await many<{ id: string }>(
    ctx.db.get("core"),
    `SELECT id FROM accounts WHERE is_private = 1 ${after ? "AND id > ?" : ""} ORDER BY id LIMIT ?`,
    ...(after ? [after, limit] : [limit]),
  );
  return rows.map((r) => r.id);
}

export async function byId(ctx: Ctx, id: string): Promise<AccountRow | null> {
  return one<AccountRow>(ctx.db.get("core"), "SELECT * FROM accounts WHERE id = ?", id);
}

/** The browser's time zone, kept on sign-in by an account that has none yet. */
export async function adoptTimeZone(ctx: Ctx, accountId: string, timeZone: string): Promise<void> {
  await run(ctx.db.get("core"), "UPDATE accounts SET time_zone = ? WHERE id = ? AND time_zone IS NULL", timeZone, accountId);
}

export async function usernameAvailable(ctx: Ctx, username: string): Promise<boolean> {
  const [r, reserved] = await Promise.all([one<{ id: string }>(ctx.db.get("core"), "SELECT id FROM accounts WHERE username = ?", username), isReserved(ctx, username)]);
  return !r && !reserved;
}

export interface ProfilePatch {
  displayName?: string;
  bio?: string;
  avatarKey?: string | null;
  bannerKey?: string | null;
  link?: string | null;
  location?: string | null;
  isPrivate?: boolean;
  nsfwAccount?: boolean;
  likesPrivate?: boolean;
  locale?: string;
  /** Validated by the route (contracts `TimeZone`) */
  timeZone?: string;
  textFirst?: boolean;
  textFirstRate?: TextFirstRate;
}

/** Fields that are Character-chat settings only: changing them leaves search and post privacy alone. */
const CHAT_SETTINGS: ReadonlySet<keyof ProfilePatch> = new Set(["timeZone", "textFirst", "textFirstRate"]);

/**
 * How actor relates to target: itself, the Character's owner, or an accepted member of the owning agency.
 * Pending invitations grant nothing. Agency rows with role 'owner' count as managers.
 */
export async function access(ctx: Ctx, actorId: string, targetId: string): Promise<ManageRole | null> {
  if (actorId === targetId) return "self";
  const r = await one<{ owner_id: string | null; role: string | null }>(
    ctx.db.get("core"),
    `SELECT a.owner_id, m.role FROM accounts a
       LEFT JOIN agency_members m ON m.agency_id = a.owner_id AND m.member_id = ? AND m.accepted_at IS NOT NULL
      WHERE a.id = ?`,
    actorId,
    targetId,
  );
  if (!r) return null;
  if (r.owner_id === actorId) return "owner";
  if (r.role === "editor") return "editor";
  return r.role ? "manager" : null;
}

export type ManageRole = "self" | "owner" | "manager" | "editor";

/** Whether actor may post and work the content queue for target */
export async function canManage(ctx: Ctx, actorId: string, targetId: string): Promise<boolean> {
  return (await access(ctx, actorId, targetId)) !== null;
}

/** Whether actor may change target's profile and settings (editors may not) */
export async function canConfigure(ctx: Ctx, actorId: string, targetId: string): Promise<boolean> {
  const r = await access(ctx, actorId, targetId);
  return r !== null && r !== "editor";
}

export async function updateProfile(ctx: Ctx, actorId: string, targetId: string, patch: ProfilePatch): Promise<void> {
  if (!(await canConfigure(ctx, actorId, targetId))) throw new AppError("forbidden");
  // Avatars and banners must be the actor's own uploads (keys are namespaced per uploader).
  for (const key of [patch.avatarKey, patch.bannerKey]) if (key && !key.startsWith(`u/${actorId}/`)) throw new AppError("forbidden");
  const sets: string[] = [];
  const vals: unknown[] = [];
  const map: Array<[keyof ProfilePatch, string, (v: unknown) => unknown]> = [
    ["displayName", "display_name", (v) => v],
    ["bio", "bio", (v) => v],
    ["avatarKey", "avatar_key", (v) => v],
    ["bannerKey", "banner_key", (v) => v],
    ["link", "link_url", (v) => v],
    ["location", "location", (v) => v],
    ["isPrivate", "is_private", (v) => (v ? 1 : 0)],
    ["nsfwAccount", "nsfw_account", (v) => (v ? 1 : 0)],
    ["likesPrivate", "likes_private", (v) => (v ? 1 : 0)],
    ["locale", "locale", (v) => v],
    ["timeZone", "time_zone", (v) => v],
    ["textFirst", "text_first", (v) => (v ? 1 : 0)],
    ["textFirstRate", "text_first_rate", (v) => v],
  ];
  for (const [k, col, f] of map) {
    if (patch[k] !== undefined) {
      sets.push(`${col} = ?`);
      vals.push(f(patch[k]));
    }
  }
  if (!sets.length) return;
  sets.push("updated_at = ?");
  vals.push(ctx.now, targetId);
  await run(ctx.db.get("core"), `UPDATE accounts SET ${sets.join(", ")} WHERE id = ?`, ...vals);
  if (patch.isPrivate === false) await graph.acceptAllFollowRequests(ctx, targetId);
  if ((Object.keys(patch) as (keyof ProfilePatch)[]).every((k) => CHAT_SETTINGS.has(k) || patch[k] === undefined)) return;
  await ctx.jobs.dispatchMany([
    { type: "search.index", postId: `account:${targetId}` },
    { type: "public.refresh", subject: "profile", id: targetId },
    ...(patch.isPrivate !== undefined ? [{ type: "posts.privacy" as const, authorId: targetId }] : []),
  ]);
}
export * from "./admin.ts";
export * from "./staff.ts";
export * from "./notifications.ts";
export * from "./settings.ts";
export * from "./exports.ts";
