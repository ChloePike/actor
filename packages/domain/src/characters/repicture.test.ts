import { beforeEach, describe, expect, it } from "vitest";
import * as posts from "../posts/index.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { pictures, repicture } from "./index.ts";

const NOW = 1_800_000_000_000;
let env: TestEnv;
const ctx = (viewer: string | null = "alice") => testCtx(env, viewer ? { id: viewer, tier: 0 } : null, NOW);

beforeEach(() => {
  env = testEnv({ "character.generation_points": { image: 10 } });
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'active', 0, 0)");
  add.run("alice", "human", "alice", "Alice", null);
  add.run("bob", "human", "bob", "Bob", null);
  add.run("mira", "character", "mira", "Mira", "alice");
  env.core.prepare("INSERT INTO characters (account_id, persona, review_status, appearance, created_at, updated_at) VALUES ('mira', 'p', 'approved', 'silver hair', 0, 0)").run();
  env.commerce.prepare("INSERT INTO points_balance (account_id, balance, updated_at) VALUES ('alice', 10, 0)").run();
});

describe("queued picture regeneration", () => {
  it("queues the job for a Character with a look and the owner's points, once at a time", async () => {
    const id = await posts.createGenerated(ctx(null), "mira", { text: "pier", nsfw: false, review: true });
    await expect(repicture(ctx("bob"), "bob", id)).rejects.toMatchObject({ code: "forbidden" });
    await repicture(ctx(), "alice", id);
    expect(env.jobs.at(-1)).toEqual({ type: "character.repicture", characterId: "mira", postId: id, nonce: String(NOW) });
    await expect(repicture(ctx(), "alice", id)).rejects.toMatchObject({ code: "conflict" });
  });

  it("refuses without a look or with a short balance", async () => {
    const id = await posts.createGenerated(ctx(null), "mira", { text: "pier", nsfw: false, review: true });
    env.commerce.prepare("UPDATE points_balance SET balance = 9").run();
    await expect(repicture(ctx(), "alice", id)).rejects.toMatchObject({ code: "payment_required" });
    env.core.prepare("UPDATE characters SET appearance = ''").run();
    await expect(repicture(ctx(), "alice", id)).rejects.toMatchObject({ code: "character_no_look" });
  });

  it("lists the Character's unused scanned pictures to the people who run it", async () => {
    const media = env.content.prepare("INSERT INTO media (key, owner_id, kind, status, moderation, ref, width, height, created_at) VALUES (?, 'mira', 'image', 'ready', ?, ?, 4, 5, ?)");
    media.run("u/mira/a.jpg", "ok", null, 1);
    media.run("u/mira/b.jpg", "ok", "post:p1", 2);
    media.run("u/mira/c.jpg", "blocked", null, 3);
    expect((await pictures(ctx(), "alice", "mira", undefined, 10)).items.map((p) => p.key)).toEqual(["u/mira/a.jpg"]);
    await expect(pictures(ctx("bob"), "bob", "mira", undefined, 10)).rejects.toMatchObject({ code: "forbidden" });
  });
});
