import type { Job } from "@app/core";

/** Keeps the contentless FTS tables in sync. Account entries use the "account:<id>" convention. */
export async function indexForSearch(env: Env, job: Extract<Job, { type: "search.index" }>): Promise<void> {
  if (job.postId.startsWith("account:")) {
    const id = job.postId.slice(8);
    const a = await env.DB_CORE.prepare("SELECT rowid, username, display_name FROM accounts WHERE id = ?").bind(id).first<{ rowid: number; username: string; display_name: string }>();
    if (!a) return;
    await env.DB_CONTENT.batch([
      env.DB_CONTENT.prepare("DELETE FROM accounts_fts WHERE rowid = ?").bind(a.rowid),
      env.DB_CONTENT.prepare("INSERT INTO accounts_fts (rowid, username, display_name) VALUES (?, ?, ?)").bind(a.rowid, a.username, a.display_name),
    ]);
    return;
  }
  const p = await env.DB_CONTENT.prepare("SELECT rowid, text, status FROM posts WHERE id = ?").bind(job.postId).first<{ rowid: number; text: string; status: string }>();
  if (!p) return;
  const stmts = [env.DB_CONTENT.prepare("DELETE FROM posts_fts WHERE rowid = ?").bind(p.rowid)];
  if (p.status === "published" && p.text) stmts.push(env.DB_CONTENT.prepare("INSERT INTO posts_fts (rowid, text) VALUES (?, ?)").bind(p.rowid, p.text));
  await env.DB_CONTENT.batch(stmts);
}
