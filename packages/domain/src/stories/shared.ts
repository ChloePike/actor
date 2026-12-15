import type { AccountSummary, MediaView, StoryOverlay, StoryView } from "@app/contracts";
import * as accounts from "../accounts/index.ts";
import type { Ctx } from "../context.ts";
import * as creator from "../creator/index.ts";
import * as graph from "../graph/index.ts";

export const DAY = 24 * 3600_000;

export interface StoredMedia {
  key: string;
  kind: "image" | "video";
  width: number;
  height: number;
  durationMs?: number;
  /** Set by the transcode job */
  hls?: string;
  poster?: string | null;
}

/**
 * Whether the viewer may see the author's Stories (reel and Highlights alike): managers always; blocked viewers
 * never; private accounts only their followers. null = hidden.
 */
export async function access(ctx: Ctx, authorId: string): Promise<{ canManage: boolean } | null> {
  // Blocked viewers and non-followers of a private account get the same answer as for a missing reel.
  const rel = await graph.relationship(ctx, authorId);
  return rel.canView ? { canManage: rel.manages } : null;
}

/** Whether the viewer gets a tip button: not on Stories they manage, and only for creator-program members */
export async function tippable(ctx: Ctx, authorId: string, canManage: boolean): Promise<boolean> {
  return !canManage && (await creator.status(ctx, authorId)) === "approved";
}

/** HLS output prefix of a video upload; the transcode job writes there */
export function hlsPrefix(key: string): string {
  return key.replace(/\.[a-z0-9]+$/, "") + "/hls";
}

export function mediaView(ctx: Ctx, m: StoredMedia): MediaView {
  return {
    url: ctx.media.publicUrl(m.key),
    kind: m.kind,
    width: m.width,
    height: m.height,
    hls: m.hls ? ctx.media.publicUrl(m.hls) : undefined,
    poster: m.poster ? ctx.media.publicUrl(m.poster) : undefined,
  };
}

/** Story columns plus the viewer's own state; bind the viewer id three times, before the query's own parameters. */
export const STORY_SELECT = `SELECT s.id, s.media, s.nsfw, s.views, s.likes, s.answers, s.overlays, s.poll_counts, s.created_at,
    v.viewer_id IS NOT NULL AS seen, COALESCE(v.liked, 0) AS liked, v.reaction, p.option AS voted, a.story_id IS NOT NULL AS answered
  FROM stories s
  LEFT JOIN story_views v ON v.story_id = s.id AND v.viewer_id = ?
  LEFT JOIN story_poll_votes p ON p.story_id = s.id AND p.voter_id = ?
  LEFT JOIN story_answers a ON a.story_id = s.id AND a.responder_id = ?`;

export interface StoryRow {
  id: string;
  media: string;
  nsfw: number;
  views: number;
  likes: number;
  answers: number;
  overlays: string | null;
  poll_counts: string | null;
  created_at: number;
  seen: number;
  liked: number;
  reaction: string | null;
  voted: number | null;
  answered: number;
}

/**
 * Rows to views. Mentions are re-resolved so a renamed account still links to its profile, and a deleted one
 * disappears. Poll results go to managers and to viewers who voted.
 */
export async function storyViews(ctx: Ctx, rows: StoryRow[], canManage: boolean): Promise<StoryView[]> {
  const overlays = rows.map((r) => (r.overlays ? (JSON.parse(r.overlays) as StoryOverlay[]) : []));
  const mentioned = [...new Set(overlays.flat().flatMap((o) => (o.type === "mention" ? [o.accountId] : [])))];
  const people = mentioned.length ? await accounts.summaries(ctx, mentioned) : new Map<string, AccountSummary>();
  return rows.map((r, i): StoryView => {
    const counts = r.poll_counts ? (JSON.parse(r.poll_counts) as number[]) : null;
    return {
      id: r.id,
      media: mediaView(ctx, JSON.parse(r.media) as StoredMedia),
      nsfw: !!r.nsfw,
      createdAt: new Date(r.created_at).toISOString(),
      seen: !!r.seen,
      views: canManage ? r.views : null,
      overlays: overlays[i]!.flatMap((o): StoryOverlay[] => {
        if (o.type !== "mention") return [o];
        const a = people.get(o.accountId);
        return a ? [{ ...o, username: a.username }] : [];
      }),
      poll: counts ? { counts: canManage || r.voted !== null ? counts : null, voted: r.voted } : null,
      liked: !!r.liked,
      likes: canManage ? r.likes : null,
      answered: !!r.answered,
      answers: canManage ? r.answers : null,
      reaction: r.reaction,
    };
  });
}
