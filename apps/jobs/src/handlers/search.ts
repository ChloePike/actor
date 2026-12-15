import type { Job } from "@app/core";
import * as topics from "@app/domain/topics";
import { jobCtx } from "../ctx.ts";

/** Keeps the contentless FTS tables and topics in sync. Account entries use the "account:<id>" convention. */
export async function indexForSearch(env: Env, job: Extract<Job, { type: "search.index" }>): Promise<void> {
  if (job.postId.startsWith("account:")) {
    const id = job.postId.slice(8);
    const a = await env.DB_CORE.prepare("SELECT rowid, username, display_name, status FROM accounts WHERE id = ?").bind(id).first<{ rowid: number; username: string | null; display_name: string; status: string }>();
    if (!a) return;
    const stmts = [env.DB_CONTENT.prepare("DELETE FROM accounts_fts WHERE rowid = ?").bind(a.rowid)];
    if (a.status === "active" && a.username) stmts.push(env.DB_CONTENT.prepare("INSERT INTO accounts_fts (rowid, username, display_name) VALUES (?, ?, ?)").bind(a.rowid, a.username, a.display_name));
    await env.DB_CONTENT.batch(stmts);
    return;
  }
  const p = await env.DB_CONTENT.prepare("SELECT rowid, text, status FROM posts WHERE id = ?").bind(job.postId).first<{ rowid: number; text: string; status: string }>();
  if (!p) return;
  const published = p.status === "published" && !!p.text;
  const stmts = [env.DB_CONTENT.prepare("DELETE FROM posts_fts WHERE rowid = ?").bind(p.rowid)];
  if (published) stmts.push(env.DB_CONTENT.prepare("INSERT INTO posts_fts (rowid, text) VALUES (?, ?)").bind(p.rowid, p.text));
  await env.DB_CONTENT.batch(stmts);
  // Also for a published post edited down to no text, so its old hashtags are removed
  if (p.status === "published") await topics.indexPost(jobCtx(env), job.postId, p.text);
}
