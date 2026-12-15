import { AppError } from "@app/core";
import { many, placeholders } from "@app/db";
import type { Ctx } from "../context.ts";

/**
 * Who may see an account's content (posts, likes, follow lists, Stories). The rules, in order:
 * 1. The account itself and anyone who can manage it (Character owner, member of the owning agency) see everything.
 * 2. An account that blocked the viewer is invisible to them.
 * 3. A private account is visible only to approved followers (anonymous viewers never qualify).
 * 4. A Character set to "only me" is visible to nobody else.
 * Separately, accounts the viewer blocked or muted are "filtered": dropped from feeds and lists, but their own profile
 * still opens so the viewer can undo it.
 *
 * Accounts live in the core database and posts in content, so this cannot be a JOIN: callers fetch candidate rows,
 * then drop the authors returned here. One core query per batch.
 */
export interface Visibility {
  hidden: Set<string>;
  filtered: Set<string>;
  /** Visible accounts the viewer manages, and visible accounts the viewer follows (per-post audiences need both) */
  managed: Set<string>;
  followed: Set<string>;
}

export interface Relationship {
  exists: boolean;
  isPrivate: boolean;
  manages: boolean;
  following: boolean;
  followsYou: boolean;
  requested: boolean;
  blockedBy: boolean;
  blocking: boolean;
  muting: boolean;
  canView: boolean;
}

interface RelationRow {
  id: string;
  is_private: number;
  only_me: number;
  manages: number;
  follows: number;
  follows_you: number;
  requested: number;
  blocked_by: number;
  my_filter: "block" | "mute" | null;
}

// Mirrors accounts.canManage, in a form that works per row of a batch.
const RELATION_COLS = `a.id, a.is_private, a.only_me,
  (a.id = ?1 OR a.owner_id = ?1 OR EXISTS (SELECT 1 FROM agency_members m WHERE m.agency_id = a.owner_id AND m.member_id = ?1)) AS manages,
  EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = ?1 AND f.followee_id = a.id) AS follows,
  EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = a.id AND f.followee_id = ?1) AS follows_you,
  EXISTS (SELECT 1 FROM follow_requests r WHERE r.requester_id = ?1 AND r.target_id = a.id) AS requested,
  EXISTS (SELECT 1 FROM blocks b WHERE b.account_id = a.id AND b.target_id = ?1 AND b.kind = 'block') AS blocked_by,
  (SELECT b.kind FROM blocks b WHERE b.account_id = ?1 AND b.target_id = a.id) AS my_filter`;

function toRelationship(r: RelationRow): Relationship {
  const manages = !!r.manages;
  return {
    exists: true,
    isPrivate: !!r.is_private,
    manages,
    following: !!r.follows,
    followsYou: !!r.follows_you,
    requested: !!r.requested,
    blockedBy: !manages && !!r.blocked_by,
    blocking: r.my_filter === "block",
    muting: r.my_filter === "mute",
    canView: manages || (!r.only_me && !r.blocked_by && (!r.is_private || !!r.follows)),
  };
}

// D1 allows 100 bound parameters; the viewer takes one.
const CHUNK = 99;

async function relations(ctx: Ctx, ids: string[], viewer: string | null): Promise<RelationRow[]> {
  if (ids.length > CHUNK) {
    const parts = await Promise.all(Array.from({ length: Math.ceil(ids.length / CHUNK) }, (_, i) => relations(ctx, ids.slice(i * CHUNK, (i + 1) * CHUNK), viewer)));
    return parts.flat();
  }
  const db = ctx.db.get("core");
  if (!viewer) {
    return many<RelationRow>(
      db,
      `SELECT id, is_private, only_me, 0 AS manages, 0 AS follows, 0 AS follows_you, 0 AS requested, 0 AS blocked_by, NULL AS my_filter FROM accounts WHERE id IN (${placeholders(ids.length)})`,
      ...ids,
    );
  }
  // ?1 is the viewer; the IN list continues at ?2.
  return many<RelationRow>(db, `SELECT ${RELATION_COLS} FROM accounts a WHERE a.id IN (${ids.map((_, i) => `?${i + 2}`).join(", ")})`, viewer, ...ids);
}

/** viewerId defaults to the signed-in viewer; jobs and writes on behalf of another account pass it explicitly. */
export async function visibility(ctx: Ctx, accountIds: string[], viewerId: string | null = ctx.viewer?.id ?? null): Promise<Visibility> {
  const out: Visibility = { hidden: new Set(), filtered: new Set(), managed: new Set(), followed: new Set() };
  const uniq = [...new Set(accountIds)];
  if (!uniq.length) return out;
  for (const r of await relations(ctx, uniq, viewerId)) {
    const rel = toRelationship(r);
    if (!rel.canView) {
      out.hidden.add(r.id);
      continue;
    }
    if (rel.manages) out.managed.add(r.id);
    else if (rel.blocking || rel.muting) out.filtered.add(r.id);
    if (rel.following) out.followed.add(r.id);
  }
  return out;
}

/** The viewer's relationship with one account (profile header, gating a profile's tabs). */
export async function relationship(ctx: Ctx, accountId: string): Promise<Relationship> {
  const [r] = await relations(ctx, [accountId], ctx.viewer?.id ?? null);
  if (r) return toRelationship(r);
  return { exists: false, isPrivate: false, manages: false, following: false, followsYou: false, requested: false, blockedBy: false, blocking: false, muting: false, canView: false };
}

/** Throws not_found when the account blocked the viewer (or does not exist), private_account when it is private. */
export async function assertCanView(ctx: Ctx, accountId: string): Promise<Relationship> {
  const rel = await relationship(ctx, accountId);
  if (!rel.exists || rel.blockedBy) throw new AppError("not_found");
  if (!rel.canView) throw new AppError("private_account");
  return rel;
}

/** Beyond this many, the rest of the set is left to the read-side filter (graph.visibility) */
const EXCLUDED_CAP = 1000;

/**
 * Authors to drop from the viewer's post lists in SQL, as a JSON array for `author_id NOT IN (SELECT value FROM
 * json_each(?))` (one bound parameter whatever the size): accounts the viewer blocked or muted, and accounts that
 * blocked the viewer. Two indexed range reads on core. Anonymous viewers get "[]".
 */
export async function excludedAuthors(ctx: Ctx, viewerId: string | null = ctx.viewer?.id ?? null): Promise<string> {
  if (!viewerId) return "[]";
  const rows = await many<{ id: string }>(
    ctx.db.get("core"),
    "SELECT target_id AS id FROM blocks WHERE account_id = ?1 UNION SELECT account_id FROM blocks INDEXED BY blocks_target WHERE target_id = ?1 AND kind = 'block' LIMIT ?2",
    viewerId,
    EXCLUDED_CAP,
  );
  return JSON.stringify(rows.map((r) => r.id));
}
