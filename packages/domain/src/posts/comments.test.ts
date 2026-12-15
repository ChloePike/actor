import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../context.ts";
import { queue, setRemoved } from "../moderation/index.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import * as posts from "./index.ts";

const NOW = 1_800_000_000_000;
let env: TestEnv;
const as = (id: string | null, now = NOW): Ctx => testCtx(env, id ? { id, tier: 0 } : null, now);
const notices = () => env.jobs.flatMap((j) => (j.type === "notify" ? [`${j.accountId}:${j.kind}:${j.actorId}:${j.subjectId}`] : []));

beforeEach(() => {
  env = testEnv();
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0)");
  add.run("ann", "human", "ann", "Ann", null);
  add.run("bo", "human", "bo", "Bo", null);
  add.run("op", "human", "op", "Operator", null);
  add.run("mira", "character", "mira", "Mira", "op");
});

describe("replies (post comments)", () => {
  it("notifies a reply, and a like on a reply as a comment like", async () => {
    const root = await posts.create(as("ann"), "ann", { authorId: "ann", text: "root", media: [], nsfw: false });
    const reply = await posts.create(as("bo"), "bo", { authorId: "bo", text: "a comment", media: [], nsfw: false, replyTo: root });
    env.jobs.length = 0;
    await posts.like(as("ann"), "ann", reply, true);
    await posts.like(as("bo"), "bo", root, true);
    expect(notices()).toEqual([`bo:comment_like:ann:${reply}`, `ann:like:bo:${root}`]);
    const [view] = await posts.hydrate(as("ann"), [reply]);
    expect(view!.viewer.liked).toBe(true);
  });

  it("takes a blocked reply down, tells its author (a Character's owner), and staff can restore it", async () => {
    const root = await posts.create(as("ann"), "ann", { authorId: "ann", text: "root", media: [], nsfw: false });
    const reply = await posts.create(as("op"), "op", { authorId: "mira", text: "rude", media: [], nsfw: false, replyTo: root });
    env.jobs.length = 0;
    expect(await posts.applyScan(as(null), reply, ["harassment"])).toBe("removed");
    const decision = env.core.prepare("SELECT id, account_id, reason FROM account_penalties").get() as { id: string; account_id: string; reason: string };
    expect(decision).toMatchObject({ account_id: "mira", reason: "harassment" });
    expect(notices()).toEqual([`op:content_removed::${decision.id}`]);
    expect(await posts.hydrate(as("ann"), [reply])).toEqual([]);
    const q = await queue(as(null), undefined, 10);
    expect(q.items[0]).toMatchObject({ subject: "post", reporterId: null, target: { id: reply, removed: true } });

    await setRemoved(as(null), "post", reply, false);
    expect((await posts.replies(as("ann"), root, undefined, 10)).items.map((p) => p.id)).toEqual([reply]);
  });

  it("keeps the parent's reply count right when a reply is taken down, restored or deleted", async () => {
    const root = await posts.create(as("ann"), "ann", { authorId: "ann", text: "root", media: [], nsfw: false });
    const staff = await posts.create(as("bo"), "bo", { authorId: "bo", text: "one", media: [], nsfw: false, replyTo: root });
    const scanned = await posts.create(as("bo"), "bo", { authorId: "bo", text: "two", media: [], nsfw: false, replyTo: root });
    expect(env.bumps).toEqual([[root, "replies", 1], [root, "replies", 1]]);
    env.bumps.length = 0;

    // Staff (API Worker): deltas through CounterShard, only when the status changes.
    await setRemoved(as(null), "post", staff, true);
    await setRemoved(as(null), "post", staff, true);
    await setRemoved(as(null), "post", staff, false);
    expect(env.bumps).toEqual([[root, "replies", -1], [root, "replies", 1]]);

    // The AI check (jobs Worker, no CounterShard): corrected in D1, once.
    env.content.prepare("UPDATE posts SET replies = 2 WHERE id = ?").run(root);
    await posts.applyScan(as(null), scanned, ["spam"]);
    await posts.applyScan(as(null), scanned, ["spam"]);
    expect(env.content.prepare("SELECT replies FROM posts WHERE id = ?").get(root)).toEqual({ replies: 1 });

    // The author deleting a reply; deleting it again or deleting one already taken down changes nothing.
    env.bumps.length = 0;
    await posts.remove(as("bo"), "bo", staff);
    await posts.remove(as("bo"), "bo", staff);
    await posts.remove(as("bo"), "bo", scanned);
    expect(env.bumps).toEqual([[root, "replies", -1]]);
  });
});
