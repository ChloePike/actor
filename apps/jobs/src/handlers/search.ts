import type { Job } from "@app/core";
import * as accounts from "@app/domain/accounts";
import * as topics from "@app/domain/topics";
import { jobCtx } from "../ctx.ts";

/** Keeps the contentless FTS tables and topics in sync. Account entries use the "account:<id>" convention. */
export async function indexForSearch(env: Env, job: Extract<Job, { type: "search.index" }>): Promise<void> {
  if (job.postId.startsWith("account:")) return accounts.indexForSearch(jobCtx(env), job.postId.slice(8));
  const p = await env.DB_CONTENT.prepare("SELECT rowid, text, status FROM posts WHERE id = ?").bind(job.postId).first<{ rowid: number; text: string; status: string }>();
  if (!p) return;
  const published = p.status === "published" && !!p.text;
  const stmts = [env.DB_CONTENT.prepare("DELETE FROM posts_fts WHERE rowid = ?").bind(p.rowid)];
  if (published) stmts.push(env.DB_CONTENT.prepare("INSERT INTO posts_fts (rowid, text) VALUES (?, ?)").bind(p.rowid, p.text));
  await env.DB_CONTENT.batch(stmts);
  // Also for a published post edited down to no text, so its old hashtags are removed
  if (p.status === "published") await topics.indexPost(jobCtx(env), job.postId, p.text);
}

const BACKFILL_PAGE = 100;

/** One-off backfill of the account search index (accounts_bigrams after migration content/0017): a page per run */
export async function accountsBackfill(env: Env, job: Extract<Job, { type: "search.accounts_backfill" }>): Promise<void> {
  const ctx = jobCtx(env);
  const page = await accounts.activeIdsPage(ctx, job.after ?? 0, BACKFILL_PAGE);
  const last = page[page.length - 1];
  await ctx.jobs.dispatchMany([
    ...page.map((a) => ({ type: "search.index" as const, postId: `account:${a.id}` })),
    ...(page.length === BACKFILL_PAGE && last ? [{ type: "search.accounts_backfill" as const, after: last.rowid }] : []),
  ]);
}
