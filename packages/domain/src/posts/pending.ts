import type { Page, PendingPostEntry, PostDetailView, PostView } from "@app/contracts";
import type { Ctx } from "../context.ts";

/**
 * Posts the viewer published through the queue that the page may not have yet (posts.publishAsync). Asked for only by
 * requests that carry `x-pending-posts: 1`, so ordinary reads never call the viewer's hub. Failed entries are never
 * shown; a written one is deduped by id against what D1 returned.
 */
async function entries(ctx: Ctx): Promise<PendingPostEntry[]> {
  const viewer = ctx.viewer?.id;
  const port = ctx.realtime.pendingPosts;
  if (!viewer || !port) return [];
  return (await port.list(viewer)).filter((e) => !e.error);
}

/** The first page of a list with the viewer's matching pending posts in front; later pages are left alone */
export async function mergePending(ctx: Ctx, page: Page<PostView>, cursor: string | undefined, match: (e: PendingPostEntry) => boolean): Promise<Page<PostView>> {
  if (cursor) return page;
  const seen = new Set(page.items.map((p) => p.id));
  const extra = (await entries(ctx)).filter((e) => match(e) && !seen.has(e.id)).map((e) => e.view);
  return extra.length ? { ...page, items: [...extra, ...page.items] } : page;
}

/** A pending post opened by id (the post page, right after publishing), in the detail shape */
export async function pendingDetail(ctx: Ctx, id: string): Promise<PostDetailView | null> {
  const e = (await entries(ctx)).find((x) => x.id === id);
  return e ? { ...e.view, tippable: false, canReply: false } : null;
}
