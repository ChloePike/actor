import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../context.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { following } from "./index.ts";

let env: TestEnv;
let clock = 1_800_000_000_000;
const ctx = (): Ctx => testCtx(env, { id: "viewer", tier: 0 }, ++clock);

function post(id: string, authorId: string, createdAt: number, kind = "post"): void {
  env.content
    .prepare("INSERT INTO posts (id, author_id, kind, text, reply_to, created_at, updated_at) VALUES (?, ?, ?, 'hi', ?, ?, ?)")
    .run(id, authorId, kind, kind === "reply" ? "x" : null, createdAt, createdAt);
}

/** The fanned-out part of the home timeline, as the UserHub would return it */
let hub: Array<{ postId: string; createdAt: number }>;
const timeline = async (before: { createdAt: number; postId: string } | null, n: number) =>
  hub
    .filter((e) => !before || e.createdAt < before.createdAt || (e.createdAt === before.createdAt && e.postId < before.postId))
    .sort((a, b) => b.createdAt - a.createdAt || (a.postId < b.postId ? 1 : -1))
    .slice(0, n);

async function pages(limit: number): Promise<string[]> {
  const out: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await following(ctx(), "viewer", timeline, cursor, limit);
    out.push(...page.items.map((p) => p.id));
    cursor = page.next ?? undefined;
  } while (cursor);
  return out;
}

beforeEach(() => {
  env = testEnv({ "feed.fan_in_followers": 100 });
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, followers, status, created_at, updated_at) VALUES (?, 'human', ?, ?, ?, 'active', 0, 0)");
  add.run("viewer", "viewer", "viewer", 0);
  add.run("small", "small", "small", 3);
  add.run("big", "big", "big", 5000);
  add.run("unfollowed", "unfollowed", "unfollowed", 5000);
  const follow = env.core.prepare("INSERT INTO follows (follower_id, followee_id, created_at) VALUES ('viewer', ?, 0)");
  follow.run("small");
  follow.run("big");
  hub = [];
});

describe("Following feed fan-in", () => {
  it("merges the fanned-out timeline with large followed accounts in time order across pages", async () => {
    for (let i = 1; i <= 5; i++) {
      post(`s${i}`, "small", i * 10);
      hub.push({ postId: `s${i}`, createdAt: i * 10 });
      post(`b${i}`, "big", i * 10 + 5);
    }
    post("br", "big", 100, "reply");
    post("u1", "unfollowed", 70);
    expect(await pages(3)).toEqual(["b5", "s5", "b4", "s4", "b3", "s3", "b2", "s2", "b1", "s1"]);
  });

  it("drops duplicates of posts fanned out before the author grew", async () => {
    post("b1", "big", 10);
    post("b2", "big", 20);
    hub.push({ postId: "b1", createdAt: 10 });
    expect(await pages(10)).toEqual(["b2", "b1"]);
  });
});
