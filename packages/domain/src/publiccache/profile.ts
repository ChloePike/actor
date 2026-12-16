import { AppError } from "@app/core";
import type { ProfileView } from "@app/contracts";
import * as accounts from "../accounts/index.ts";
import * as characters from "../characters/index.ts";
import type { Ctx } from "../context.ts";
import * as creator from "../creator/index.ts";
import * as graph from "../graph/index.ts";
import * as links from "../links/index.ts";
import * as posts from "../posts/index.ts";
import * as stories from "../stories/index.ts";

/** Names shown in "followed by x, y and N others you follow" */
const KNOWN_SAMPLE = 3;

/** The profile page for the context's viewer (signed-out when `ctx.viewer` is null). Throws not_found when it must look missing. */
export async function view(ctx: Ctx, a: accounts.AccountRow): Promise<ProfileView> {
  const viewerId = ctx.viewer?.id ?? null;
  const [summaries, rel, ring, card, tippable, known, subscribed] = await Promise.all([
    accounts.summaries(ctx, [a.id]),
    graph.relationship(ctx, a.id),
    stories.ringOf(ctx, a),
    a.kind === "character" ? characters.card(ctx, a.id) : Promise.resolve(null),
    creator.approvedAmong(ctx, [a.id]),
    viewerId && viewerId !== a.id ? graph.knownFollowers(ctx, viewerId, a.id, KNOWN_SAMPLE) : Promise.resolve(null),
    viewerId && viewerId !== a.id ? graph.subscribed(ctx, viewerId, a.id) : Promise.resolve(false),
  ]);
  const summary = summaries.get(a.id);
  // An account that blocked the viewer looks like a missing one.
  if (!summary || rel.blockedBy) throw new AppError("not_found");
  const [pinned, knownNames] = await Promise.all([
    a.pinned_post_id && rel.canView ? posts.hydrate(ctx, [a.pinned_post_id], { direct: true }) : Promise.resolve([]),
    known?.ids.length ? accounts.summaries(ctx, known.ids) : Promise.resolve(new Map()),
  ]);
  const linksOf = await links.lookup(ctx, [{ text: a.bio, by: a.id }, { text: a.link_url ?? "", by: a.id }]);
  return {
    ...summary,
    ...links.withLinks({ ...linksOf(a.bio), ...linksOf(a.link_url ?? "") }),
    bio: a.bio,
    banner: a.banner_key ? ctx.media.publicUrl(a.banner_key) : null,
    link: a.link_url,
    location: a.location,
    counts: { followers: a.followers, following: a.following, posts: a.posts },
    isPrivate: !!a.is_private,
    nsfw: !!a.nsfw_account,
    likesPrivate: !!a.likes_private,
    pinned: pinned[0] ?? null,
    character: card,
    tippable: tippable.has(a.id),
    knownFollowers: known ? { sample: known.ids.flatMap((id) => knownNames.get(id) ?? []), total: known.total } : null,
    viewer: { following: rel.following, followsYou: rel.followsYou, requested: rel.requested, isSelf: ctx.viewer?.id === a.id, manages: rel.manages, canView: rel.canView, blocking: rel.blocking, muting: rel.muting, subscribed },
    createdAt: new Date(a.created_at).toISOString(),
    stories: ring,
  } satisfies ProfileView;
}
