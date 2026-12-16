/**
 * The AI check a first report on an item starts (config moderation.check_on_report). Its verdict is filed beside the
 * report (`report_checks`) so the queue can flag likely violations; nothing is taken down by it, staff decide.
 */
import type { ReportSubject } from "@app/contracts";
import { one, run } from "@app/db";
import type { Ctx } from "../context.ts";

export const CHECKED_SUBJECTS = ["post", "story", "comment", "account", "series", "episode"] as const;
export type CheckedSubject = (typeof CHECKED_SUBJECTS)[number];
export const isCheckedSubject = (s: ReportSubject): s is CheckedSubject => (CHECKED_SUBJECTS as readonly string[]).includes(s);

/** Text and pictures of a reported item. Pictures sit in the public bucket, except an episode poster (private). */
export interface CheckSource { text: string; images: Array<{ key: string; bucket: "media" | "episodes" }> }

interface Media { key: string; kind: "image" | "video"; poster?: string | null }
const stillOf = (m: Media): string | null => (m.kind === "image" ? m.key : (m.poster ?? null));
const MAX_IMAGES = 4;

export async function checkSource(ctx: Ctx, subject: CheckedSubject, id: string): Promise<CheckSource | null> {
  const content = ctx.db.primary("content");
  const pub = (keys: Array<string | null | undefined>): CheckSource["images"] => keys.flatMap((k) => (k ? [{ key: k, bucket: "media" as const }] : [])).slice(0, MAX_IMAGES);
  if (subject === "post") {
    const p = await one<{ text: string; media: string }>(content, "SELECT text, media FROM posts WHERE id = ? AND status = 'published'", id);
    return p && { text: p.text, images: pub((JSON.parse(p.media) as Media[]).map(stillOf)) };
  }
  if (subject === "story") {
    const s = await one<{ media: string }>(content, "SELECT media FROM stories WHERE id = ? AND removed_at IS NULL", id);
    return s && { text: "", images: pub([stillOf(JSON.parse(s.media) as Media)]) };
  }
  if (subject === "comment") {
    const c = await one<{ text: string }>(content, "SELECT text FROM episode_comments WHERE id = ? AND removed_at IS NULL", id);
    return c && { text: c.text, images: [] };
  }
  if (subject === "series") {
    const s = await one<{ title: string; synopsis: string | null; cover_key: string | null }>(content, "SELECT title, synopsis, cover_key FROM series WHERE id = ?", id);
    return s && { text: [s.title, s.synopsis].filter(Boolean).join("\n"), images: pub([s.cover_key]) };
  }
  if (subject === "episode") {
    const e = await one<{ title: string; poster_key: string | null; poster_moderation: string | null }>(content, "SELECT title, poster_key, poster_moderation FROM episodes WHERE id = ?", id);
    return e && { text: e.title, images: e.poster_key && e.poster_moderation !== "blocked" ? [{ key: e.poster_key, bucket: "episodes" }] : [] };
  }
  const a = await one<{ display_name: string; bio: string | null; avatar_key: string | null; banner_key: string | null }>(ctx.db.primary("core"), "SELECT display_name, bio, avatar_key, banner_key FROM accounts WHERE id = ?", id);
  return a && { text: [a.display_name, a.bio].filter(Boolean).join("\n"), images: pub([a.avatar_key, a.banner_key]) };
}

/** Files the verdict of a report-triggered check (the latest one of an item wins) */
export async function saveCheck(ctx: Ctx, subject: CheckedSubject, id: string, v: { labels: string[]; scores: Record<string, number>; likely: boolean }): Promise<void> {
  await run(
    ctx.db.get("content"),
    "INSERT INTO report_checks (subject, subject_id, labels, scores, likely, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (subject, subject_id) DO UPDATE SET labels = excluded.labels, scores = excluded.scores, likely = excluded.likely, created_at = excluded.created_at",
    subject, id, JSON.stringify(v.labels), JSON.stringify(v.scores), v.likely ? 1 : 0, ctx.now,
  );
}

