import type { AccountCard, AccountSearchKind, AccountSummary, MeView, Page } from "@app/contracts";
import { AppError, decodeCursor, encodeCursor } from "@app/core";
import { ftsQuery, many, one, placeholders, run } from "@app/db";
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
  show_nsfw: number;
  status: MeView["status"];
  followers: number;
  following: number;
  posts: number;
  is_private: number;
  role: "admin" | "moderator" | null;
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
const LISTABLE = "a.status = 'active' AND (a.kind = 'human' OR EXISTS (SELECT 1 FROM characters c WHERE c.account_id = a.id AND c.review_status = 'approved'))";

/** Explore "Characters" tab: approved public Characters by followers. Cursor = (followers, id) */
export async function popularCharacters(ctx: Ctx, cursor: string | undefined, limit: number): Promise<Page<AccountCard>> {
  const c = decodeCursor(cursor);
  const rows = await many<CardRow>(
    ctx.db.get("core"),
    `SELECT ${CARD_COLS} FROM accounts a INDEXED BY accounts_character_rank
      WHERE a.kind = 'character' AND a.status = 'active' AND a.is_private = 0 AND ${LISTABLE}
      ${c ? "AND (a.followers, a.id) < (?, ?)" : ""} ORDER BY a.followers DESC, a.id DESC LIMIT ?`,
    ...(c ? [Number(c[0]), c[1], limit + 1] : [limit + 1]),
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { items: await toCards(ctx, page), next: rows.length > limit && last ? encodeCursor([last.followers, last.id]) : null };
}

const HANDLE = /^@?([a-z0-9_]{1,32})$/i;

/**
 * Account search, best matches first (no pagination: it is a top-N list).
 * "@handle" and inputs too short for the trigram index use a username prefix range on the unique index;
 * everything else goes through accounts_fts (content DB, keyed by the accounts rowid) and is re-checked here
 * so suspended, deleted and unapproved accounts never show up even if the index is stale.
 */
export async function search(ctx: Ctx, q: string, kind: AccountSearchKind | undefined, limit: number): Promise<AccountCard[]> {
  const core = ctx.db.get("core");
  const input = q.trim();
  const handle = HANDLE.exec(input)?.[1]?.toLowerCase();
  // Accounts that blocked the viewer do not show up for them.
  const filterSql = `${kind ? "AND a.kind = ?" : ""} ${ctx.viewer ? "AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.account_id = a.id AND b.target_id = ? AND b.kind = 'block')" : ""}`;
  const filterArgs = [...(kind ? [kind] : []), ...(ctx.viewer ? [ctx.viewer.id] : [])];
  if (handle && (input.startsWith("@") || handle.length < 3)) {
    // Usernames are [a-z0-9_], all of which sort below "~".
    const rows = await many<CardRow>(core, `SELECT ${CARD_COLS} FROM accounts a WHERE a.username >= ? AND a.username < ? AND ${LISTABLE} ${filterSql} ORDER BY a.username LIMIT ?`, handle, `${handle}~`, ...filterArgs, limit);
    return toCards(ctx, rows);
  }
  const match = ftsQuery(input);
  if (!match) return [];
  // Over-fetch so the filters still leave a full page; the IN list plus filterArgs must stay within D1's 100 bound parameters.
  const hits = await many<{ rowid: number }>(ctx.db.get("content"), "SELECT rowid FROM accounts_fts WHERE accounts_fts MATCH ? ORDER BY rank LIMIT ?", match, 100 - filterArgs.length);
  if (!hits.length) return [];
  const rows = await many<CardRow & { r: number }>(core, `SELECT a.rowid AS r, ${CARD_COLS} FROM accounts a WHERE a.rowid IN (${placeholders(hits.length)}) AND ${LISTABLE} ${filterSql}`, ...hits.map((h) => h.rowid), ...filterArgs);
  const byRowid = new Map(rows.map((r) => [r.r, r]));
  const ordered = hits.map((h) => byRowid.get(h.rowid)).filter((r): r is CardRow & { r: number } => !!r).slice(0, limit);
  return toCards(ctx, ordered);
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

export async function usernameAvailable(ctx: Ctx, username: string): Promise<boolean> {
  const r = await one<{ id: string }>(ctx.db.get("core"), "SELECT id FROM accounts WHERE username = ?", username);
  return !r;
}

export interface ProfilePatch {
  displayName?: string;
  bio?: string;
  avatarKey?: string | null;
  bannerKey?: string | null;
  link?: string | null;
  location?: string | null;
  isPrivate?: boolean;
  showNsfw?: boolean;
  locale?: string;
}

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
    ["showNsfw", "show_nsfw", (v) => (v ? 1 : 0)],
    ["locale", "locale", (v) => v],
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
  await ctx.jobs.dispatchMany([
    { type: "search.index", postId: `account:${targetId}` },
    ...(patch.isPrivate !== undefined ? [{ type: "posts.privacy" as const, authorId: targetId }] : []),
  ]);
}
export * from "./admin.ts";
