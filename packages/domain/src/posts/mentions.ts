import { USERNAME_RE } from "@app/contracts";
import { many, one, placeholders } from "@app/db";
import * as accounts from "../accounts/index.ts";
import type { Ctx } from "../context.ts";
import * as graph from "../graph/index.ts";

/** Accounts notified per post; further mentions are left as plain text */
const MAX_MENTIONS = 10;
// "@name" after the start, whitespace or punctuation; not inside an email address or a word.
const MENTION = /(?:^|[^\p{L}\p{N}_@.])@([a-z][a-z0-9_]{3,31})(?![a-z0-9_])/giu;

/** Distinct usernames mentioned in a text, lowercased, first ones first */
export function extractMentions(text: string): string[] {
  const seen = new Set<string>();
  for (const m of text.normalize("NFKC").matchAll(MENTION)) {
    const name = m[1]!.toLowerCase();
    if (!USERNAME_RE.test(name)) continue;
    seen.add(name);
    if (seen.size === MAX_MENTIONS) break;
  }
  return [...seen];
}

/**
 * Notify the accounts a newly published post mentions, but only those who can see it: the author has not blocked
 * them, and they are in the post's audience (followers of a private author or of a followers-only post; nobody but
 * managers for an only-me post), and who let the author @mention them (mention_policy). Blocks, mutes and the
 * "mentions" preference of the recipient are applied by the notify job. `previousText`: the text before an edit; accounts it already mentioned are not notified again.
 */
export async function notifyMentions(ctx: Ctx, postId: string, authorId: string, previousText?: string): Promise<void> {
  const p = await one<{ text: string; visibility: string; root_author: string | null }>(
    ctx.db.get("content"),
    "SELECT p.text, p.visibility, CASE WHEN p.visibility <> 'public' AND p.root_id IS NOT NULL THEN (SELECT r.author_id FROM posts r WHERE r.id = p.root_id) END AS root_author FROM posts p WHERE p.id = ?",
    postId,
  );
  const before = new Set(previousText === undefined ? [] : extractMentions(previousText));
  const names = p ? extractMentions(p.text).filter((n) => !before.has(n)) : [];
  if (!p || !names.length) return;
  const found = await many<{ id: string }>(
    ctx.db.get("core"),
    `SELECT id FROM accounts WHERE username IN (${placeholders(names.length)}) AND status = 'active'`,
    ...names,
  );
  const owner = p.root_author ?? authorId;
  const recipients: string[] = [];
  for (const { id } of found) {
    if (id === authorId) continue;
    const vis = await graph.visibility(ctx, [authorId, owner], id);
    if (vis.hidden.has(authorId) || vis.hidden.has(owner)) continue;
    const audience = p.visibility === "public" || vis.managed.has(owner) || (p.visibility === "followers" && vis.followed.has(owner));
    if (audience) recipients.push(id);
  }
  const allowed = [...(await accounts.mentionable(ctx, authorId, recipients))];
  if (allowed.length) await ctx.jobs.dispatchMany(allowed.map((accountId) => ({ type: "notify" as const, accountId, kind: "mention", actorId: authorId, subjectId: postId })));
}
