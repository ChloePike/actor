/**
 * Character studio: settings within the owner's tier, status, the auto-post plan, generated content intake, and agency
 * members. Who may do what comes from accounts.access: owners and managers configure, editors only work the queue.
 * Auto-interaction is in interact.ts, the scheduler in schedule.ts, extra slots in slots.ts, templates in studio.ts
 * (the dashboard is creator.analytics).
 */
import type {
  AgencyInvite,
  AgencyMember,
  AgencyRole,
  CharacterCard,
  CharacterSettings,
  CharacterStatus,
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
import * as moderation from "../moderation/index.ts";
import { effectiveTier } from "../config/index.ts";
import type { Ctx } from "../context.ts";
import * as posts from "../posts/index.ts";
import { dueInSlot, hash, type Window } from "./schedule.ts";
import { allowance, syncSlots } from "./slots.ts";

export * from "./interact.ts";
export * from "./schedule.ts";
export * from "./slots.ts";
export * from "./studio.ts";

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
  time_zone: string;
  active_from: number;
  active_to: number;
  initiate: number;
  paused: number;
  slot_paused: number;
  ref_images: string;
  style_lock: string;
  template: number;
}

export const statusOf = (r: { paused: number }, onlyMe: number): CharacterStatus => (onlyMe ? "only_me" : r.paused ? "paused" : "active");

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
  style?: CharacterStyle[];
  topics?: string[];
}): Promise<string> {
  const core = ctx.db.get("core");
  const owned = await one<{ n: number }>(ctx.db.primary("core"), "SELECT COUNT(*) AS n FROM accounts WHERE owner_id = ? AND kind = 'character' AND status NOT IN ('deleting', 'deleted')", actor.id);
  if ((owned?.n ?? 0) >= (await allowance(ctx, actor.id))) throw new AppError("character_slots_full");
  if (input.avatarKey && !input.avatarKey.startsWith(`u/${actor.id}/`)) throw new AppError("forbidden");
  await accounts.assertUsernameFree(ctx, input.username);
  const id = newId(ctx.now);
  // A profile its owner wrote is live at once; the AI check of it is a spot check (moderation.sample_rate).
  const checked = await moderation.sampled(ctx, actor.id);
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
    stmt(
      core,
      "INSERT INTO characters (account_id, persona, greeting, nsfw, review, style, topics, review_status, time_zone, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, COALESCE((SELECT time_zone FROM accounts WHERE id = ?), 'UTC'), ?, ?)",
      id, input.persona, input.greeting, input.nsfw ? 1 : 0, input.review ? 1 : 0, JSON.stringify([...new Set(input.style ?? [])]), JSON.stringify([...new Set(input.topics ?? [])]), checked ? "pending" : "approved", actor.id, ctx.now, ctx.now,
    ),
  ]);
  await ctx.jobs.dispatchMany([...(checked ? [{ type: "moderation.scan" as const, subject: "character" as const, id }] : []), { type: "search.index", postId: `account:${id}` }]);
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
    isOwner: account.owner_id === actorId,
    timeZone: row.time_zone,
    activeFrom: row.active_from,
    activeTo: row.active_to,
    initiate: !!row.initiate,
    status: statusOf(row, account.only_me),
    slotPaused: !!row.slot_paused,
    refImages: (JSON.parse(row.ref_images) as string[]).map((key) => ({ key, url: ctx.media.publicUrl(key) })),
    styleLock: row.style_lock,
    template: !!row.template,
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

  // Reference pictures, like avatars, must be the actor's own uploads.
  if (input.refImages?.some((k) => !k.startsWith(`u/${actorId}/`))) throw new AppError("forbidden");
  const { displayName, bio, avatarKey, bannerKey } = input;
  if ([displayName, bio, avatarKey, bannerKey].some((v) => v !== undefined)) await accounts.updateProfile(ctx, actorId, id, { displayName, bio, avatarKey, bannerKey });

  const cols: Array<[string, unknown]> = [];
  const checked = input.persona !== undefined && (await moderation.sampled(ctx, actorId));
  if (input.persona !== undefined) cols.push(["persona", input.persona], ["review_status", checked ? "pending" : "approved"]);
  if (input.greeting !== undefined) cols.push(["greeting", input.greeting]);
  if (input.style !== undefined) cols.push(["style", JSON.stringify([...new Set(input.style)])]);
  if (input.topics !== undefined) cols.push(["topics", JSON.stringify([...new Set(input.topics)])]);
  if (input.appearance !== undefined) cols.push(["appearance", input.appearance]);
  if (input.nsfw !== undefined) cols.push(["nsfw", input.nsfw ? 1 : 0]);
  if (input.review !== undefined) cols.push(["review", input.review ? 1 : 0]);
  if (input.comments !== undefined) cols.push(["proactive", LEVELS.indexOf(input.comments)]);
  if (input.autopost !== undefined) cols.push(["autopost", JSON.stringify(input.autopost)]);
  if (input.timeZone !== undefined) cols.push(["time_zone", input.timeZone]);
  if (input.activeFrom !== undefined) cols.push(["active_from", input.activeFrom]);
  if (input.activeTo !== undefined) cols.push(["active_to", input.activeTo]);
  if (input.initiate !== undefined) cols.push(["initiate", input.initiate ? 1 : 0]);
  if (input.refImages !== undefined) cols.push(["ref_images", JSON.stringify([...new Set(input.refImages)])]);
  if (input.styleLock !== undefined) cols.push(["style_lock", input.styleLock]);
  if (input.template !== undefined) cols.push(["template", input.template ? 1 : 0]);
  const core = ctx.db.get("core");
  const writes = [];
  if (cols.length) {
    writes.push(stmt(core, `UPDATE characters SET ${cols.map(([c]) => `${c} = ?`).join(", ")}, updated_at = ? WHERE account_id = ?`, ...cols.map(([, v]) => v), ctx.now, id));
  }
  if (input.publishMode !== undefined) writes.push(stmt(core, "UPDATE accounts SET publish_mode = ?, updated_at = ? WHERE id = ?", input.publishMode, ctx.now, id));
  await batch(core, writes);
  if (checked) await ctx.jobs.dispatch({ type: "moderation.scan", subject: "character", id });
}

interface ManagedRow {
  id: string;
  publish_mode: PublishMode | null;
  review: number;
  role: AgencyRole | "owner" | null;
  paused: number;
  slot_paused: number;
  only_me: number;
  followers: number;
}

/** Characters the actor owns or manages through an accepted agency membership (at most 100, oldest first) */
async function managed(ctx: Ctx, actorId: string): Promise<ManagedRow[]> {
  return many<ManagedRow>(
    ctx.db.get("core"),
    `SELECT a.id, a.publish_mode, c.review, NULL AS role, c.paused, c.slot_paused, a.only_me, a.followers FROM accounts a JOIN characters c ON c.account_id = a.id
      WHERE a.owner_id = ? AND a.kind = 'character' AND a.status NOT IN ('deleting', 'deleted')
     UNION ALL
     SELECT a.id, a.publish_mode, c.review, m.role, c.paused, c.slot_paused, a.only_me, a.followers FROM agency_members m
       JOIN accounts a ON a.owner_id = m.agency_id JOIN characters c ON c.account_id = a.id
      WHERE m.member_id = ? AND m.accepted_at IS NOT NULL AND a.kind = 'character' AND a.status NOT IN ('deleting', 'deleted')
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
    return [{ account, publishMode: r.publish_mode ?? "self", review: !!r.review, pending: pending.get(r.id) ?? 0, role, status: statusOf(r, r.only_me), slotPaused: !!r.slot_paused, followers: r.followers }];
  });
}

/**
 * Content a Character wrote on its own. Nothing is posted while an operator publishes by hand (publish mode
 * "agency") or while the Character is paused or only visible to its managers. It goes live only after the AI check;
 * with review on, it first waits in the queue. Media are generated pictures already scanned and stored as the
 * Character's own.
 */
export async function publishGenerated(
  ctx: Ctx,
  characterId: string,
  text: string,
  opts: { replyTo?: string; quoteOf?: string; media?: posts.GeneratedMedia[]; notifyOwner?: boolean } = {},
): Promise<string | null> {
  const { notifyOwner, ...input } = opts;
  const r = await one<{ publish_mode: PublishMode | null; review: number; nsfw: number; owner_id: string | null }>(
    ctx.db.get("core"),
    `SELECT a.publish_mode, c.review, c.nsfw, a.owner_id FROM accounts a JOIN characters c ON c.account_id = a.id
      WHERE a.id = ? AND a.status = 'active' AND a.only_me = 0 AND c.review_status = 'approved' AND c.paused = 0 AND c.slot_paused = 0`,
    characterId,
  );
  if (!r || r.publish_mode === "agency") return null;
  const id = await posts.createGenerated(ctx, characterId, { text, nsfw: !!r.nsfw, review: !!r.review, ...input });
  // Board Notifications "Your Character": a post waiting for the owner in the content queue. One that goes out by
  // itself is announced when the AI check publishes it (posts.applyScan).
  if (notifyOwner && r.review && r.owner_id) {
    await ctx.jobs.dispatch({ type: "notify", accountId: r.owner_id, kind: "queue_pending", actorId: characterId, subjectId: id });
  }
  return id;
}

interface AutopostRow {
  account_id: string;
  autopost: string;
  tier: number;
  verified: string | null;
  time_zone: string;
  active_from: number;
  active_to: number;
}

/**
 * Characters due for an auto-post or auto Story in this 10-minute slot. Posts per day are clamped to the owner's
 * current tier, so a downgrade takes effect without touching the stored plan; Stories need the tier's autoStory and
 * come once a day. Runs are spread evenly over the Character's active hours, offset by a hash of its id.
 */
export async function dueAutoposts(ctx: Ctx): Promise<Array<{ characterId: string; kind: "post" | "story" }>> {
  if ((await ctx.config.get<{ autopost?: boolean }>("features", {})).autopost === false) return [];
  const rows = await many<AutopostRow>(
    ctx.db.get("core"),
    `SELECT c.account_id, c.autopost, o.tier, o.verified, c.time_zone, c.active_from, c.active_to FROM characters c
       JOIN accounts a ON a.id = c.account_id JOIN accounts o ON o.id = a.owner_id
      WHERE c.review_status = 'approved' AND c.autopost <> '{}' AND c.paused = 0 AND c.slot_paused = 0 AND c.production_paused_at IS NULL
        AND a.status = 'active' AND a.only_me = 0 AND COALESCE(a.publish_mode, 'self') = 'self'
      LIMIT 500`,
  );
  const tiers = await ctx.config.get<Record<string, TierEntitlements>>("tiers", {});
  const due: Array<{ characterId: string; kind: "post" | "story" }> = [];
  for (const r of rows) {
    const ent = tiers[String(effectiveTier(r.tier, r.verified))];
    const plan = schedule(r.autopost);
    const w: Window = { timeZone: r.time_zone, from: r.active_from, to: r.active_to };
    const perDay = Math.min(plan.postsPerDay, ent?.autoPostsPerDay ?? 0, 24);
    if (dueInSlot(w, ctx.now, perDay, hash(r.account_id))) due.push({ characterId: r.account_id, kind: "post" });
    if (plan.story && ent?.autoStory && dueInSlot(w, ctx.now, 1, hash(r.account_id) >> 3)) due.push({ characterId: r.account_id, kind: "story" });
  }
  // Generation costs money: stop writing while a backlog (unreviewed, in the AI check or flagged) sits in the queue.
  const out: Array<{ characterId: string; kind: "post" | "story" }> = [];
  for (let i = 0; i < due.length; i += 100) {
    const chunk = due.slice(i, i + 100);
    const pending = await posts.backlogCounts(ctx, [...new Set(chunk.map((d) => d.characterId))]);
    out.push(...chunk.filter((d) => (pending.get(d.characterId) ?? 0) < MAX_PENDING));
  }
  return out;
}

/** Generated drafts not yet live after which a Character stops auto-posting */
export const MAX_PENDING = 20;

/**
 * Status management: running, paused (no posts, replies or chat; the profile stays), or only visible to its
 * managers. Only-me changes who sees its posts, so their privacy copy and search entry are refreshed.
 */
export async function setStatus(ctx: Ctx, actorId: string, id: string, status: CharacterStatus): Promise<void> {
  if (!(await accounts.canConfigure(ctx, actorId, id))) throw new AppError("forbidden");
  const { account } = await load(ctx, id);
  const onlyMe = status === "only_me" ? 1 : 0;
  const core = ctx.db.get("core");
  await batch(core, [
    stmt(core, "UPDATE characters SET paused = ?, updated_at = ? WHERE account_id = ?", status === "paused" ? 1 : 0, ctx.now, id),
    stmt(core, "UPDATE accounts SET only_me = ?, updated_at = ? WHERE id = ?", onlyMe, ctx.now, id),
  ]);
  if (account.only_me !== onlyMe) {
    await ctx.jobs.dispatchMany([
      { type: "posts.privacy", authorId: id },
      { type: "search.index", postId: `account:${id}` },
    ]);
  }
}

/** Deleting a Character is the owner's alone; it goes through account deletion and frees its slot at once. */
export async function remove(ctx: Ctx, actorId: string, id: string): Promise<void> {
  if ((await accounts.access(ctx, actorId, id)) !== "owner") throw new AppError("forbidden");
  await load(ctx, id);
  const r = await run(ctx.db.get("core"), "UPDATE accounts SET status = 'deleting', updated_at = ? WHERE id = ? AND status = 'active'", ctx.now, id);
  if (!r.meta.changes) throw new AppError("conflict");
  await ctx.jobs.dispatch({ type: "delete.account", accountId: id });
  await syncSlots(ctx, actorId);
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

export * from "./admin.ts";
