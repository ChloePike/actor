import { beforeEach, describe, expect, it } from "vitest";
import { takeDownMedia } from "../moderation/index.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { addAsset, admit, assetScore, assets, pickAsset, recordAssetSend, setPrivacy } from "./index.ts";

const NOW = 1_800_000_000_000;
let env: TestEnv;
const ctx = (now = NOW) => testCtx(env, { id: "alice", tier: 0 }, now);

beforeEach(() => {
  env = testEnv();
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0)");
  add.run("alice", "human", "alice", "Alice", null);
  add.run("bob", "human", "bob", "Bob", null);
  add.run("carol", "human", "carol", "Carol", null);
  add.run("mira", "character", "mira", "Mira", "carol");
});

const follow = (follower: string, followee: string) => env.core.prepare("INSERT INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, 0)").run(follower, followee);

describe("admit", () => {
  it("sends strangers to message requests, the followed and Characters to the inbox", async () => {
    follow("bob", "alice");
    expect(await admit(ctx(), "alice", ["bob", "carol", "mira", "alice"])).toEqual(
      expect.arrayContaining([
        { id: "bob", kind: "human", request: false },
        { id: "carol", kind: "human", request: true },
        { id: "mira", kind: "character", request: false },
      ]),
    );
  });

  it("applies who can message me, and blocks", async () => {
    await setPrivacy(ctx(), "bob", "bob", { dmPolicy: "following" });
    await expect(admit(ctx(), "alice", ["bob"])).rejects.toMatchObject({ code: "dm_closed" });
    follow("bob", "alice");
    expect(await admit(ctx(), "alice", ["bob"])).toEqual([{ id: "bob", kind: "human", request: false }]);
    // The owner closes the Character's DMs.
    await setPrivacy(ctx(), "carol", "mira", { dmPolicy: "nobody" });
    await expect(admit(ctx(), "alice", ["mira"])).rejects.toMatchObject({ code: "dm_closed" });
    await expect(setPrivacy(ctx(), "alice", "mira", { dmPolicy: "everyone" })).rejects.toMatchObject({ code: "forbidden" });
    env.core.prepare("INSERT INTO blocks (account_id, target_id, kind, created_at) VALUES ('carol', 'alice', 'block', 0)").run();
    await expect(admit(ctx(), "alice", ["carol"])).rejects.toMatchObject({ code: "forbidden" });
    await expect(admit(ctx(), "alice", ["nobody-here"])).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("asset library", () => {
  const upload = (key: string, kind: "image" | "video" = "image", status = "uploaded") =>
    env.content.prepare("INSERT INTO media (key, owner_id, kind, status, created_at) VALUES (?, 'mira', ?, ?, 0)").run(key, kind, status);
  const add = (key: string, tags: string[], kind: "image" | "video" = "image") => addAsset(ctx(), "carol", "mira", { key, kind, width: 10, height: 10, durationMs: 0, tags });

  it("claims the Character's own uploads for the library; videos only once transcoded", async () => {
    upload("u/mira/a.jpg");
    upload("u/mira/v.mp4", "video", "processing");
    const a = await add("u/mira/a.jpg", ["Beach", "sunset ", "beach"]);
    expect(a.tags).toEqual(["beach", "sunset"]);
    expect(env.content.prepare("SELECT ref FROM media WHERE key = 'u/mira/a.jpg'").get()).toEqual({ ref: "asset:mira" });
    expect(env.jobs).toEqual([{ type: "moderation.scan", subject: "media", id: "u/mira/a.jpg" }]);
    await expect(add("u/mira/a.jpg", [])).rejects.toMatchObject({ code: "media_in_use" });
    await expect(add("u/mira/v.mp4", [], "video")).rejects.toMatchObject({ code: "media_in_use" });
    // Only those who manage the Character see or change its library.
    await expect(addAsset(ctx(), "alice", "mira", { key: "u/mira/x.jpg", kind: "image", width: 1, height: 1, durationMs: 0, tags: [] })).rejects.toMatchObject({ code: "forbidden" });
    await expect(assets(ctx(), "alice", "mira", undefined, 10)).rejects.toMatchObject({ code: "forbidden" });
    expect((await assets(ctx(), "carol", "mira", undefined, 10)).items.map((i) => i.id)).toEqual([a.id]);
  });

  it("sends the best match the person never got, and nothing when a hint matches nothing", async () => {
    for (const k of ["beach", "cafe", "beach2"]) upload(`u/mira/${k}.jpg`);
    const beach = await add("u/mira/beach.jpg", ["beach", "sunset"]);
    await add("u/mira/cafe.jpg", ["cafe"]);
    const beach2 = await add("u/mira/beach2.jpg", ["beach"]);
    const c = ctx();
    expect((await pickAsset(c, "mira", "alice", "image", "a sunset at the beach please", () => 0))?.id).toBe(beach.id);
    expect(await recordAssetSend(c, "alice", beach.id)).toBe(true);
    expect(await recordAssetSend(c, "alice", beach.id)).toBe(false);
    expect((await pickAsset(c, "mira", "alice", "image", "a sunset at the beach please", () => 0))?.id).toBe(beach2.id);
    await recordAssetSend(c, "alice", beach2.id);
    expect(await pickAsset(c, "mira", "alice", "image", "beach", () => 0)).toBeNull();
    // Another person still gets the best one; no hint takes any unseen asset; no video in the library at all.
    expect((await pickAsset(c, "mira", "bob", "image", "beach sunset", () => 0))?.id).toBe(beach.id);
    expect(await pickAsset(c, "mira", "alice", "image", "")).toMatchObject({ key: "u/mira/cafe.jpg" });
    expect(await pickAsset(c, "mira", "alice", "video", "")).toBeNull();
  });

  it("scores tags found in the request, also without spaces between words", () => {
    expect(assetScore(["night-sky", "city"], "night sky over the city")).toBe(2);
    expect(assetScore(["\u6d77\u8fb9"], "\u60f3\u770b\u6d77\u8fb9\u7684\u7167\u7247")).toBe(1);
    expect(assetScore(["cat"], "dog")).toBe(0);
  });

  it("drops a blocked asset from the library", async () => {
    upload("u/mira/bad.jpg");
    await add("u/mira/bad.jpg", ["x"]);
    env.jobs.length = 0;
    await takeDownMedia(ctx(), "u/mira/bad.jpg", ["hate"]);
    expect(env.core.prepare("SELECT COUNT(*) AS n FROM character_assets").get()).toEqual({ n: 0 });
    expect(env.jobs[0]).toEqual({ type: "media.delete", keys: ["u/mira/bad.jpg"], prefixes: [] });
  });
});
