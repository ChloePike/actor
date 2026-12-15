/**
 * Character studio: settings within the owner's tier, the auto-post plan, generated content intake, and agency
 * members. Who may do what comes from accounts.access: owners and managers configure, editors only work the queue.
 */
import type {
  AgencyInvite,
  AgencyMember,
  AgencyRole,
  CharacterCard,
  CharacterSettings,
  CharacterStyle,
  CommentLevel,
  PublishMode,
  StudioCharacter,
  TierEntitlements,
  UpdateCharacterInput,
} from "@app/contracts";
import { AppError, newId } from "@app/core";
import { batch, many, one, run, stmt } from "@app/db";
import * as accounts from "../accounts/index.ts";
import { effectiveTier } from "../config/index.ts";
import type { Ctx } from "../context.ts";
import * as posts from "../posts/index.ts";

interface CharacterRow {
  account_id: string;
  persona: string;
  greeting: string;
  proactive: number;
  autopost: string;
  nsfw: number;
  review: number;
  style: string;
  topics: string;
  appearance: string;
  review_status: CharacterSettings["reviewStatus"];
}

/** characters.proactive holds the comment level as 0/1/2 */
const LEVELS: readonly CommentLevel[] = ["off", "passive", "proactive"];

type Limits = CharacterSettings["limits"];

function schedule(json: string): CharacterSettings["autopost"] {
  const p = JSON.parse(json) as { postsPerDay?: number; story?: boolean };
  return { postsPerDay: p.postsPerDay ?? 0, story: !!p.story };
}

/** Entitlements come from the owner's tier, whoever is editing (an agency member may be on a lower tier). */
async function limitsOf(ctx: Ctx, ownerId: string | null): Promise<Limits> {
  const owner = ownerId ? await accounts.byId(ctx, ownerId) : null;
  const tiers = await ctx.config.get<Record<string, TierEntitlements>>("tiers", {});
  const ent = owner ? tiers[String(effectiveTier(owner.tier, owner.verified))] : undefined;
  return { autoPostsPerDay: ent?.autoPostsPerDay ?? 0, autoStory: !!ent?.autoStory, proactiveComments: !!ent?.proactiveComments };
}

export async function create(ctx: Ctx, actor: { id: string; tier: number }, input: {
  username: string;
  displayName: string;
  bio: string;
  persona: string;
  greeting: string;
  avatarKey?: string;
  nsfw: boolean;
  publishMode: PublishMode;
  review: boolean;
}): Promise<string> {
  const core = ctx.db.get("core");
  const tiers = await ctx.config.get<Record<string, TierEntitlements>>("tiers", {});
  const owned = await one<{ n: number }>(core, "SELECT COUNT(*) AS n FROM accounts WHERE owner_id = ? AND kind = 'character' AND status <> 'deleted'", actor.id);
  const extra = await one<{ n: number }>(ctx.db.get("commerce"), "SELECT COUNT(*) AS n FROM points_ledger WHERE account_id = ? AND reason = 'character_slot'", actor.id);
  const slots = (tiers[String(actor.tier)]?.characterSlots ?? 1) + (extra?.n ?? 0);
  if ((owned?.n ?? 0) >= slots) throw new AppError("payment_required", "character slots exhausted");
  if (input.avatarKey && !input.avatarKey.startsWith(`u/${actor.id}/`)) throw new AppError("forbidden");
  if (await one(core, "SELECT 1 FROM accounts WHERE username = ?", input.username)) throw new AppError("conflict", "username taken");
  const id = newId(ctx.now);
  await batch(core, [
    stmt(
      core,
      "INSERT INTO accounts (id, kind, username, display_name, bio, avatar_key, owner_id, publish_mode, status, created_at, updated_at) VALUES (?, 'character', ?, ?, ?, ?, ?, ?, 'active', ?, ?)",
      id,
      input.username,
      input.displayName,
      input.bio,
      input.avatarKey ?? null,
      actor.id,
      input.publishMode,
      ctx.now,
      ctx.now,
    ),
    stmt(core, "INSERT INTO characters (account_id, persona, greeting, nsfw, review, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)", id, input.persona, input.greeting, input.nsfw ? 1 : 0, input.review ? 1 : 0, ctx.now, ctx.now),
  ]);
  // User-created Characters are reviewed by AI before they can post or chat proactively.
  await ctx.jobs.dispatchMany([
    { type: "moderation.scan", subject: "character", id },
    { type: "search.index", postId: `account:${id}` },
  ]);
  return id;
}

async function load(ctx: Ctx, id: string): Promise<{ account: accounts.AccountRow; row: CharacterRow }> {
  const account = await accounts.byId(ctx, id);
  const row = account?.kind === "character" && account.status !== "deleted" ? await one<CharacterRow>(ctx.db.get("core"), "SELECT * FROM characters WHERE account_id = ?", id) : null;
  if (!account || !row) throw new AppError("not_found");
  return { account, row };
}

export async function settings(ctx: Ctx, actorId: string, id: string): Promise<CharacterSettings> {
  const role = await accounts.access(ctx, actorId, id);
  if (!role) throw new AppError("forbidden");
  const { account, row } = await load(ctx, id);
  const [summary, limits, pending] = await Promise.all([accounts.summaries(ctx, [id]), limitsOf(ctx, account.owner_id), posts.pendingCounts(ctx, [id])]);
  return {
    account: summary.get(id)!,
    bio: account.bio,
    banner: account.banner_key ? ctx.media.publicUrl(account.banner_key) : null,
    persona: row.persona,
    greeting: row.greeting,
    style: JSON.parse(row.style) as CharacterStyle[],
    topics: JSON.parse(row.topics) as string[],
    appearance: row.appearance,
    nsfw: !!row.nsfw,
    publishMode: account.publish_mode ?? "self",
    review: !!row.review,
    comments: LEVELS[row.proactive] ?? "off",
    autopost: schedule(row.autopost),
    reviewStatus: row.review_status,
    limits,
    pending: pending.get(id) ?? 0,
    canConfigure: role !== "editor",
  };
}

/**
 * Owner takeover: reading the Character's chats and writing in them as the Character. Chats are private, so owners
 * and managers only; editors work the content queue and nothing else.
 */
export async function assertCanChatAs(ctx: Ctx, actorId: string, id: string): Promise<void> {
  const role = await accounts.access(ctx, actorId, id);
  if (role !== "owner" && role !== "manager") throw new AppError("forbidden");
  const account = await accounts.byId(ctx, id);
  if (account?.kind !== "character" || account.status !== "active") throw new AppError("not_found");
}

/**
 * Settings and profile in one call. Tier limits apply only to values that change, so a Character whose owner
 * moved to a lower tier can still be edited; lowering a value is always allowed.
 */
export async function update(ctx: Ctx, actorId: string, id: string, input: UpdateCharacterInput): Promise<void> {
  if (!(await accounts.canConfigure(ctx, actorId, id))) throw new AppError("forbidden");
  const { account, row } = await load(ctx, id);
  const limits = await limitsOf(ctx, account.owner_id);
  const current = schedule(row.autopost);
  if (input.autopost && input.autopost.postsPerDay > Math.max(limits.autoPostsPerDay, current.postsPerDay)) {
    throw new AppError("tier_required", "auto-post cap exceeded for this tier", { limit: limits.autoPostsPerDay });
  }
  if (input.autopost?.story && !current.story && !limits.autoStory) throw new AppError("tier_required", "auto Story requires a higher tier");
  if (input.comments === "proactive" && LEVELS[row.proactive] !== "proactive" && !limits.proactiveComments) {
    throw new AppError("tier_required", "proactive comments require a higher tier");
  }

  const { displayName, bio, avatarKey, bannerKey } = input;
  if ([displayName, bio, avatarKey, bannerKey].some((v) => v !== undefined)) await accounts.updateProfile(ctx, actorId, id, { displayName, bio, avatarKey, bannerKey });

  const cols: Array<[string, unknown]> = [];
  if (input.persona !== undefined) cols.push(["persona", input.persona], ["review_status", "pending"]);
  if (input.greeting !== undefined) cols.push(["greeting", input.greeting]);
  if (input.style !== undefined) cols.push(["style", JSON.stringify([...new Set(input.style)])]);
  if (input.topics !== undefined) cols.push(["topics", JSON.stringify([...new Set(input.topics)])]);
  if (input.appearance !== undefined) cols.push(["appearance", input.appearance]);
  if (input.nsfw !== undefined) cols.push(["nsfw", input.nsfw ? 1 : 0]);
  if (input.review !== undefined) cols.push(["review", input.review ? 1 : 0]);
  if (input.comments !== undefined) cols.push(["proactive", LEVELS.indexOf(input.comments)]);
  if (input.autopost !== undefined) cols.push(["autopost", JSON.stringify(input.autopost)]);
  const core = ctx.db.get("core");
  const writes = [];
  if (cols.length) {
    writes.push(stmt(core, `UPDATE characters SET ${cols.map(([c]) => `${c} = ?`).join(", ")}, updated_at = ? WHERE account_id = ?`, ...cols.map(([, v]) => v), ctx.now, id));
  }
  if (input.publishMode !== undefined) writes.push(stmt(core, "UPDATE accounts SET publish_mode = ?, updated_at = ? WHERE id = ?", input.publishMode, ctx.now, id));
  await batch(core, writes);
  if (input.persona !== undefined) await ctx.jobs.dispatch({ type: "moderation.scan", subject: "character", id });
}

interface ManagedRow {
  id: string;
  publish_mode: PublishMode | null;
  review: number;
  role: AgencyRole | "owner" | null;
}

/** Characters the actor owns or manages through an accepted agency membership (at most 100, oldest first) */
async function managed(ctx: Ctx, actorId: string): Promise<ManagedRow[]> {
  return many<ManagedRow>(
    ctx.db.get("core"),
    `SELECT a.id, a.publish_mode, c.review, NULL AS role FROM accounts a JOIN characters c ON c.account_id = a.id
      WHERE a.owner_id = ? AND a.kind = 'character' AND a.status <> 'deleted'
     UNION ALL
     SELECT a.id, a.publish_mode, c.review, m.role FROM agency_members m
       JOIN accounts a ON a.owner_id = m.agency_id JOIN characters c ON c.account_id = a.id
      WHERE m.member_id = ? AND m.accepted_at IS NOT NULL AND a.kind = 'character' AND a.status <> 'deleted'
     ORDER BY 1 LIMIT 100`,
    actorId,
    actorId,
  );
}

export async function managedIds(ctx: Ctx, actorId: string): Promise<string[]> {
  return (await managed(ctx, actorId)).map((r) => r.id);
}

/** The public persona summary on an approved Character's profile; the persona prompt itself stays private. */
export async function card(ctx: Ctx, accountId: string): Promise<CharacterCard | null> {
  const r = await one<{ style: string; topics: string; greeting: string }>(ctx.db.get("core"), "SELECT style, topics, greeting FROM characters WHERE account_id = ? AND review_status = 'approved'", accountId);
  return r ? { style: JSON.parse(r.style) as CharacterStyle[], topics: JSON.parse(r.topics) as string[], greeting: r.greeting } : null;
}

export async function studio(ctx: Ctx, actorId: string): Promise<StudioCharacter[]> {
  const rows = await managed(ctx, actorId);
  const ids = rows.map((r) => r.id);
  const [people, pending] = await Promise.all([accounts.summaries(ctx, ids), posts.pendingCounts(ctx, ids)]);
  return rows.flatMap((r) => {
    const account = people.get(r.id);
    if (!account) return [];
    const role = r.role === null ? null : r.role === "editor" ? "editor" : "manager";
    return [{ account, publishMode: r.publish_mode ?? "self", review: !!r.review, pending: pending.get(r.id) ?? 0, role }];
  });
}

/**
 * Text a Character wrote on its own schedule. Nothing is posted while an operator publishes by hand
 * (publish mode "agency"). It goes live only after the AI check; with review on, it first waits in the queue.
 */
export async function publishGenerated(ctx: Ctx, characterId: string, text: string, opts: { replyTo?: string } = {}): Promise<string | null> {
  const r = await one<{ publish_mode: PublishMode | null; review: number; nsfw: number }>(
    ctx.db.get("core"),
    "SELECT a.publish_mode, c.review, c.nsfw FROM accounts a JOIN characters c ON c.account_id = a.id WHERE a.id = ? AND a.status = 'active' AND c.review_status = 'approved'",
    characterId,
  );
  if (!r || r.publish_mode === "agency") return null;
  return posts.createGenerated(ctx, characterId, { text, nsfw: !!r.nsfw, review: !!r.review, ...opts });
}

/**
 * Characters due for an auto-post in this 10-minute slot. Posts per day are clamped to the owner's current tier,
 * so a downgrade takes effect without touching the stored plan. 144 slots per day; each Character gets an
 * evenly spaced subset, offset by a hash of its id.
 */
export async function dueAutoposts(ctx: Ctx): Promise<string[]> {
  const rows = await many<{ account_id: string; autopost: string; tier: number; verified: string | null }>(
    ctx.db.get("core"),
    `SELECT c.account_id, c.autopost, o.tier, o.verified FROM characters c
       JOIN accounts a ON a.id = c.account_id JOIN accounts o ON o.id = a.owner_id
      WHERE c.review_status = 'approved' AND c.autopost <> '{}' AND a.status = 'active' AND COALESCE(a.publish_mode, 'self') = 'self'
      LIMIT 500`,
  );
  const tiers = await ctx.config.get<Record<string, TierEntitlements>>("tiers", {});
  const slot = Math.floor(ctx.now / 600_000);
  const due = rows
    .filter((r) => {
      const cap = tiers[String(effectiveTier(r.tier, r.verified))]?.autoPostsPerDay ?? 0;
      const perDay = Math.min(schedule(r.autopost).postsPerDay, cap, 24);
      return perDay > 0 && (hash(r.account_id) + slot) % Math.floor(144 / perDay) === 0;
    })
    .map((r) => r.account_id);
  // Generation costs money: stop writing while a backlog (unreviewed, in the AI check or flagged) sits in the queue.
  const out: string[] = [];
  for (let i = 0; i < due.length; i += 100) {
    const chunk = due.slice(i, i + 100);
    const pending = await posts.backlogCounts(ctx, chunk);
    out.push(...chunk.filter((id) => (pending.get(id) ?? 0) < MAX_PENDING));
  }
  return out;
}

/** Generated drafts not yet live after which a Character stops auto-posting */
export const MAX_PENDING = 20;

function hash(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return Math.abs(h);
}

// Agency members. Any human account can act as an agency for the Characters it owns.

export async function members(ctx: Ctx, agencyId: string): Promise<AgencyMember[]> {
  const rows = await many<{ member_id: string; role: string; accepted_at: number | null }>(
    ctx.db.get("core"),
    "SELECT member_id, role, accepted_at FROM agency_members WHERE agency_id = ? ORDER BY created_at LIMIT 100",
    agencyId,
  );
  const people = await accounts.summaries(ctx, rows.map((r) => r.member_id));
  return rows.flatMap((r) => {
    const account = people.get(r.member_id);
    return account ? [{ account, role: r.role === "editor" ? ("editor" as const) : ("manager" as const), accepted: r.accepted_at !== null }] : [];
  });
}

/** Invite by username, or change the role of an existing member (keeping their acceptance) */
export async function invite(ctx: Ctx, agencyId: string, username: string, role: AgencyRole): Promise<void> {
  const agency = await accounts.byId(ctx, agencyId);
  if (agency?.kind !== "human") throw new AppError("forbidden");
  const member = await accounts.byUsername(ctx, username);
  if (!member || member.kind !== "human") throw new AppError("not_found");
  if (member.id === agencyId) throw new AppError("bad_request", "cannot invite yourself");
  const core = ctx.db.get("core");
  const r = await run(core, "INSERT INTO agency_members (agency_id, member_id, role, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (agency_id, member_id) DO NOTHING", agencyId, member.id, role, ctx.now);
  if (r.meta.changes) await ctx.jobs.dispatch({ type: "notify", accountId: member.id, kind: "agency_invite", actorId: agencyId, subjectId: agencyId });
  else await run(core, "UPDATE agency_members SET role = ? WHERE agency_id = ? AND member_id = ?", role, agencyId, member.id);
}

export async function removeMember(ctx: Ctx, agencyId: string, memberId: string): Promise<void> {
  await run(ctx.db.get("core"), "DELETE FROM agency_members WHERE agency_id = ? AND member_id = ?", agencyId, memberId);
}

export async function invites(ctx: Ctx, memberId: string): Promise<AgencyInvite[]> {
  const rows = await many<{ agency_id: string; role: string }>(
    ctx.db.get("core"),
    "SELECT agency_id, role FROM agency_members WHERE member_id = ? AND accepted_at IS NULL ORDER BY created_at LIMIT 100",
    memberId,
  );
  const people = await accounts.summaries(ctx, rows.map((r) => r.agency_id));
  return rows.flatMap((r) => {
    const agency = people.get(r.agency_id);
    return agency ? [{ agency, role: r.role === "editor" ? ("editor" as const) : ("manager" as const) }] : [];
  });
}

export async function accept(ctx: Ctx, memberId: string, agencyId: string): Promise<void> {
  const r = await run(ctx.db.get("core"), "UPDATE agency_members SET accepted_at = ? WHERE agency_id = ? AND member_id = ? AND accepted_at IS NULL", ctx.now, agencyId, memberId);
  if (!r.meta.changes) throw new AppError("not_found");
}

/** Decline an invitation or leave an agency */
export async function leave(ctx: Ctx, memberId: string, agencyId: string): Promise<void> {
  await removeMember(ctx, agencyId, memberId);
}
