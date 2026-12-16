import type { PendingPostEntry } from "@app/contracts";
import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../context.ts";
import { assertClaimable } from "../media/index.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import * as posts from "./index.ts";

const NOW = 1_800_000_000_000;
let env: TestEnv;
let held: Map<string, PendingPostEntry>;
let settled: Array<[string, string | null]>;

const as = (id: string | null, hub = true): Ctx => {
  const ctx = testCtx(env, id ? { id, tier: 0 } : null, NOW);
  if (hub) {
    ctx.realtime.pendingPosts = {
      put: async (_a, e) => void held.set(e.id, { ...e, doneAt: null, error: null }),
      list: async () => [...held.values()],
      settle: async (_a, id, error) => void settled.push([id, error]),
    };
  }
  return ctx;
};
const count = () => (env.content.prepare("SELECT COUNT(*) AS n FROM posts").get() as { n: number }).n;
const upload = (key: string, owner = "ann", extra = "") => env.content.prepare(`INSERT INTO media (key, owner_id, kind, status, moderation, width, height, created_at) VALUES (?, ?, 'image', 'ready', ${extra || "'ok'"}, 4, 5, 0)`).run(key, owner);
const input = (over: Partial<posts.CreatePostInput> = {}): posts.CreatePostInput => ({ authorId: "ann", text: "hello", media: [], nsfw: false, ...over });

beforeEach(() => {
  env = testEnv();
  held = new Map();
  settled = [];
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0)");
  add.run("ann", "human", "ann", "Ann", null);
  add.run("bo", "human", "bo", "Bo", null);
});

describe("prepare and write", () => {
  it("prepare checks everything and writes nothing", async () => {
    upload("u/ann/1.jpg");
    const p = await posts.prepare(as("ann"), "ann", input({ media: [{ key: "u/ann/1.jpg", kind: "image", width: 4, height: 5 }] }));
    expect(p).toMatchObject({ authorId: "ann", status: "published", createdAt: NOW });
    expect(count()).toBe(0);
    expect(env.jobs).toEqual([]);
    expect(env.content.prepare("SELECT ref FROM media").get()).toEqual({ ref: null });
    await expect(posts.prepare(as("bo"), "bo", input())).rejects.toMatchObject({ code: "forbidden" });
  });

  it("write inserts once; a redelivery does nothing", async () => {
    const p = await posts.prepare(as("ann"), "ann", input());
    await posts.write(as(null), p, { redelivered: true });
    const jobs = env.jobs.length;
    await posts.write(as(null), p, { redelivered: true });
    expect(count()).toBe(1);
    expect(env.jobs.length).toBe(jobs);
    expect((env.core.prepare("SELECT posts FROM accounts WHERE id = 'ann'").get() as { posts: number }).posts).toBe(1);
  });
});

describe("assertClaimable", () => {
  const item = [{ key: "u/ann/1.jpg", kind: "image" as const }];

  it("accepts a free upload and refuses claimed, blocked and foreign ones with media_in_use", async () => {
    upload("u/ann/1.jpg");
    await assertClaimable(as("ann"), "ann", item);
    env.content.prepare("UPDATE media SET ref = 'post:x'").run();
    await expect(assertClaimable(as("ann"), "ann", item)).rejects.toMatchObject({ code: "media_in_use" });
    env.content.prepare("UPDATE media SET ref = NULL, moderation = 'blocked'").run();
    await expect(assertClaimable(as("ann"), "ann", item)).rejects.toMatchObject({ code: "media_in_use" });
    env.content.prepare("UPDATE media SET moderation = 'ok'").run();
    await expect(assertClaimable(as("bo"), "bo", item)).rejects.toMatchObject({ code: "media_in_use" });
  });
});

describe("publishAsync", () => {
  it("shows the post through the hub and queues the write", async () => {
    const r = await posts.publishAsync(as("ann"), "ann", input());
    expect(count()).toBe(0);
    expect(r.post).toMatchObject({ id: r.id, pending: true, text: "hello", counts: { likes: 0, replies: 0, reposts: 0, views: 0 }, author: { id: "ann" } });
    expect(held.get(r.id)?.view).toEqual(r.post);
    const job = env.jobs.find((j) => j.type === "posts.write");
    expect(job).toMatchObject({ type: "posts.write", actorId: "ann", post: { id: r.id } });
  });

  it("falls back to create without the hub, for drafts and for scheduled posts", async () => {
    const plain = await posts.publishAsync(as("ann", false), "ann", input());
    expect(plain.post).toBeUndefined();
    const draft = await posts.publishAsync(as("ann"), "ann", input({ draft: true }));
    const later = await posts.publishAsync(as("ann"), "ann", input({ scheduledAt: NOW + 60_000 }));
    expect(draft.post).toBeUndefined();
    expect(later.post).toBeUndefined();
    expect(count()).toBe(3);
    expect(held.size).toBe(0);
  });

  it("answers a refusal before anything is queued", async () => {
    await expect(posts.publishAsync(as("ann"), "ann", input({ replyTo: "nope" }))).rejects.toMatchObject({ code: "not_found" });
    expect(held.size).toBe(0);
    expect(env.jobs).toEqual([]);
  });
});

describe("mergePending", () => {
  it("puts the viewer's pending posts in front of the first page, deduped, never failed ones", async () => {
    const a = await posts.publishAsync(as("ann"), "ann", input({ text: "one" }));
    const b = await posts.publishAsync(as("ann"), "ann", input({ text: "two" }));
    held.get(b.id)!.error = "media_in_use";
    const empty = { items: [], next: null };
    const merged = await posts.mergePending(as("ann"), empty, undefined, (e) => !e.replyTo);
    expect(merged.items.map((p) => p.id)).toEqual([a.id]);
    expect((await posts.mergePending(as("ann"), merged, undefined, () => true)).items).toHaveLength(1);
    expect(await posts.mergePending(as("ann"), empty, "cursor", () => true)).toBe(empty);
    expect((await posts.pendingDetail(as("ann"), a.id))?.pending).toBe(true);
    expect(await posts.pendingDetail(as("ann"), b.id)).toBeNull();
  });
});
