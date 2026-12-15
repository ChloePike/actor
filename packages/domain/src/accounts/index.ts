import type { AccountSummary } from "@app/contracts";
import { AppError } from "@app/core";
import { many, one, placeholders, run } from "@app/db";
import type { Ctx } from "../context.ts";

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
  tier: number;
  birthday: string | null;
  show_nsfw: number;
  status: string;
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
  const out = new Map<string, AccountSummary>();
  if (!uniq.length) return out;
  const db = ctx.db.get("core");
  const rows = await many<SummaryRow>(db, `SELECT ${SUMMARY_COLS} FROM accounts WHERE id IN (${placeholders(uniq.length)})`, ...uniq);
  const ownerIds = [...new Set(rows.map((r) => r.owner_id).filter((x): x is string => !!x))];
  const owners = ownerIds.length
    ? await many<{ id: string; username: string }>(db, `SELECT id, username FROM accounts WHERE id IN (${placeholders(ownerIds.length)})`, ...ownerIds)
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

export async function byUsername(ctx: Ctx, username: string): Promise<AccountRow | null> {
  return one<AccountRow>(ctx.db.get("core"), "SELECT * FROM accounts WHERE username = ? AND status = 'active'", username);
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

/** Whether actor may manage target (self, Character owner, or member of the owning agency) */
export async function canManage(ctx: Ctx, actorId: string, targetId: string): Promise<boolean> {
  if (actorId === targetId) return true;
  const db = ctx.db.get("core");
  const r = await one<{ ok: number }>(
    db,
    `SELECT 1 AS ok FROM accounts a
       LEFT JOIN agency_members m ON m.agency_id = a.owner_id AND m.member_id = ?
      WHERE a.id = ? AND (a.owner_id = ? OR m.member_id IS NOT NULL)`,
    actorId,
    targetId,
    actorId,
  );
  return !!r;
}

export async function updateProfile(ctx: Ctx, actorId: string, targetId: string, patch: ProfilePatch): Promise<void> {
  if (!(await canManage(ctx, actorId, targetId))) throw new AppError("forbidden");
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
  await ctx.jobs.dispatch({ type: "search.index", postId: `account:${targetId}` });
}
