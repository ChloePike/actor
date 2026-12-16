import { beforeEach, describe, expect, it } from "vitest";
import { groupRemoved, report, takeDownMedia } from "../moderation/index.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import {
  addAsset,
  addGeneratedAsset,
  admit,
  assertForwardableMedia,
  assetScore,
  assets,
  blockedBetween,
  claimAssetGeneration,
  hintTags,
  pickAsset,
  privacy,
  receiptsOff,
  recordAssetSend,
  setAssetVideo,
  setPrivacy,
  settleAssetGeneration,
  startAssetGeneration,
  visibleReads,
} from "./index.ts";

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
    expect(env.jobs).toEqual([]);
    expect(env.content.prepare("SELECT key FROM image_scan_queue").all()).toEqual([{ key: "u/mira/a.jpg" }]);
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
    expect(env.jobs).toContainEqual({ type: "media.hold", blockId: expect.any(String) });
  });
});

describe("a new photo when nothing fits", () => {
  const balance = (id: string, points: number) =>
    env.commerce.prepare("INSERT INTO points_balance (account_id, balance, updated_at) VALUES (?, ?, 0) ON CONFLICT(account_id) DO UPDATE SET balance = excluded.balance").run(id, points);
  const pointsOf = (id: string) => env.commerce.prepare("SELECT balance, earnings FROM points_balance WHERE account_id = ?").get(id) as { balance: number; earnings: number } | undefined;
  const request = { userId: "alice", characterId: "mira", conversationId: "dm-x", kind: "image" as const, hint: "rainy pier, selfie", price: 3 };
  const look = (refs: string[], appearance = "") =>
    env.core.prepare("INSERT INTO characters (account_id, review_status, ref_images, appearance, created_at, updated_at) VALUES ('mira', 'approved', ?, ?, 0, 0)").run(JSON.stringify(refs), appearance);
  const generated = (key: string) => {
    env.content.prepare("INSERT INTO media (key, owner_id, kind, status, moderation, width, height, created_at) VALUES (?, 'mira', 'image', 'ready', 'ok', 8, 10, 0)").run(key);
    return { key, width: 8, height: 10 };
  };

  beforeEach(() => {
    env.config["character.generation_points"] = { image: 10 };
    balance("carol", 10);
    balance("alice", 5);
  });

  it("queues a generation only with a look, generation on and the owner able to pay", async () => {
    expect(await startAssetGeneration(ctx(), request)).toBeNull();
    look([], "short silver hair");
    env.config["chat.asset_generate"] = false;
    expect(await startAssetGeneration(ctx(), request)).toBeNull();
    env.config["chat.asset_generate"] = true;
    balance("carol", 9);
    expect(await startAssetGeneration(ctx(), request)).toBeNull();
    balance("carol", 10);
    const id = await startAssetGeneration(ctx(), request);
    expect(id).toBeTruthy();
    expect(env.jobs).toEqual([{ type: "chat.asset_generate", id }]);
    // Asking again while it runs returns the same request; nothing is charged yet.
    expect(await startAssetGeneration(ctx(), request)).toBe(id);
    expect(pointsOf("alice")?.balance).toBe(5);
  });

  it("refuses a fan who cannot pay the price", async () => {
    look(["u/mira/ref.jpg"]);
    balance("alice", 2);
    await expect(startAssetGeneration(ctx(), request)).rejects.toMatchObject({ code: "payment_required" });
    expect(await startAssetGeneration(ctx(), { ...request, price: 0 })).toBeTruthy();
  });

  it("charges the fan only once the photo is sent, and adds it to the library", async () => {
    look(["u/mira/ref.jpg"]);
    const id = (await startAssetGeneration(ctx(), request))!;
    const g = await claimAssetGeneration(ctx(), id);
    expect(g?.status).toBe("running");
    expect(await claimAssetGeneration(ctx(), id)).toBeNull();
    expect(pointsOf("alice")?.balance).toBe(5);
    const asset = await addGeneratedAsset(ctx(), "mira", generated("u/mira/gen-1.jpg"), request.hint);
    expect(env.content.prepare("SELECT ref FROM media WHERE key = 'u/mira/gen-1.jpg'").get()).toEqual({ ref: "asset:mira" });
    expect(await settleAssetGeneration(ctx(), id, { assetId: asset.id })).toEqual({ charged: 3 });
    expect(pointsOf("alice")?.balance).toBe(2);
    expect(pointsOf("mira")?.earnings).toBe(3);
    // Settling twice charges once; the fan never gets that asset again, another fan asking the same does.
    expect(await settleAssetGeneration(ctx(), id, { assetId: asset.id })).toEqual({ charged: 0 });
    expect(pointsOf("alice")?.balance).toBe(2);
    expect(await pickAsset(ctx(), "mira", "alice", "image", "pier")).toBeNull();
    expect((await pickAsset(ctx(), "mira", "bob", "image", "a selfie on the pier"))?.id).toBe(asset.id);
    expect(env.core.prepare("SELECT status, charged FROM chat_asset_generations WHERE id = ?").get(id)).toEqual({ status: "sent", charged: 3 });
  });

  it("charges nothing when the photo could not be made or sent, and tells the fan", async () => {
    look(["u/mira/ref.jpg"]);
    const id = (await startAssetGeneration(ctx(), request))!;
    await claimAssetGeneration(ctx(), id);
    expect(await settleAssetGeneration(ctx(), id, null)).toEqual({ charged: 0 });
    expect(pointsOf("alice")?.balance).toBe(5);
    expect(pointsOf("mira")).toBeUndefined();
    expect(env.jobs).toContainEqual({ type: "notify", accountId: "alice", kind: "asset_request_failed", actorId: "mira", subjectId: "dm-x" });
    // The request is closed: a new one can start.
    expect(await startAssetGeneration(ctx(), request)).not.toBe(id);
  });

  it("keeps the photo sent when the fan spent the points meanwhile", async () => {
    look(["u/mira/ref.jpg"]);
    const id = (await startAssetGeneration(ctx(), request))!;
    await claimAssetGeneration(ctx(), id);
    balance("alice", 1);
    const asset = await addGeneratedAsset(ctx(), "mira", generated("u/mira/gen-2.jpg"), "");
    expect(await settleAssetGeneration(ctx(), id, { assetId: asset.id })).toEqual({ charged: 0 });
    expect(pointsOf("alice")?.balance).toBe(1);
    expect(env.core.prepare("SELECT status FROM chat_asset_generations WHERE id = ?").get(id)).toEqual({ status: "sent" });
  });

  it("tags the photo with the words asked for", () => {
    expect(hintTags("Rainy pier, selfie at night")).toEqual(["rainy", "pier", "selfie", "at", "night"]);
    expect(hintTags("\u60f3\u770b\u6d77\u8fb9\u7684\u7167\u7247")).toEqual(["\u60f3\u770b\u6d77\u8fb9\u7684\u7167\u7247"]);
  });
});

describe("a new video when nothing fits", () => {
  const balance = (id: string, points: number) =>
    env.commerce.prepare("INSERT INTO points_balance (account_id, balance, updated_at) VALUES (?, ?, 0) ON CONFLICT(account_id) DO UPDATE SET balance = excluded.balance").run(id, points);
  const pointsOf = (id: string) => env.commerce.prepare("SELECT balance, earnings FROM points_balance WHERE account_id = ?").get(id) as { balance: number; earnings: number } | undefined;
  const request = { userId: "alice", characterId: "mira", conversationId: "dm-x", kind: "video" as const, hint: "dancing in the rain", price: 60 };

  beforeEach(() => {
    env.core.prepare("INSERT INTO characters (account_id, review_status, ref_images, appearance, created_at, updated_at) VALUES ('mira', 'approved', '[\"u/mira/ref.jpg\"]', '', 0, 0)").run();
    env.config["character.generation_points"] = { image: 10, video: 150 };
    balance("alice", 100);
  });

  it("needs the owner to afford a video, not just a photo", async () => {
    balance("carol", 149);
    expect(await startAssetGeneration(ctx(), request)).toBeNull();
    balance("carol", 150);
    const id = await startAssetGeneration(ctx(), request);
    expect(env.core.prepare("SELECT kind, price FROM chat_asset_generations WHERE id = ?").get(id)).toEqual({ kind: "video", price: 60 });
  });

  it("is left to its polling job once rendering, then sent into the library and charged", async () => {
    balance("carol", 150);
    const id = (await startAssetGeneration(ctx(), request))!;
    await claimAssetGeneration(ctx(), id);
    await setAssetVideo(ctx(), id, "vid-1");
    // Long after the stale window the request is still not claimed again: the video job owns it.
    expect(await claimAssetGeneration(ctx(NOW + 3_600_000), id)).toBeNull();
    env.content.prepare("INSERT INTO media (key, owner_id, kind, status, moderation, width, height, duration_ms, created_at) VALUES ('u/mira/gen-v.mp4', 'mira', 'video', 'ready', 'ok', 720, 1280, 5000, 0)").run();
    const asset = await addGeneratedAsset(ctx(), "mira", { key: "u/mira/gen-v.mp4", kind: "video", width: 720, height: 1280, durationMs: 5000 }, request.hint);
    expect(asset).toMatchObject({ kind: "video", durationMs: 5000 });
    expect(await settleAssetGeneration(ctx(), id, { assetId: asset.id })).toEqual({ charged: 60 });
    expect(pointsOf("alice")?.balance).toBe(40);
    expect((await pickAsset(ctx(), "mira", "bob", "video", "rain"))?.id).toBe(asset.id);
  });
});

describe("read receipts", () => {
  it("is reciprocal", async () => {
    expect((await privacy(ctx(), "alice")).readReceipts).toBe(true);
    await setPrivacy(ctx(), "bob", "bob", { readReceipts: false });
    const off = await receiptsOff(ctx(), ["alice", "bob", "carol"]);
    expect([...off]).toEqual(["bob"]);
    const reads = { alice: 5, bob: 7, carol: 3 };
    // Others do not see bob's reads; bob sees only his own.
    expect(visibleReads(reads, "alice", off)).toEqual({ alice: 5, carol: 3 });
    expect(visibleReads(reads, "bob", off)).toEqual({ bob: 7 });
  });
});

describe("forwarding", () => {
  const media = (key: string, kind: string, ref: string | null, moderation: string | null, status = "ready") =>
    env.content.prepare("INSERT INTO media (key, owner_id, kind, status, moderation, ref, created_at) VALUES (?, 'alice', ?, ?, ?, ?, 0)").run(key, kind, status, moderation, ref);

  it("takes images and videos that are not blocked, never voice or library assets", async () => {
    media("u/alice/a.jpg", "image", "message:dm-x:m1", "ok");
    media("u/alice/b.mp4", "video", "message:dm-x:m2", "ok");
    media("u/alice/c.webm", "audio", "message:dm-x:m3", null);
    media("u/mira/d.jpg", "image", "asset:mira", "ok");
    media("u/alice/e.jpg", "image", "message:dm-x:m4", null);
    media("u/alice/f.jpg", "image", "message:dm-x:m5", "blocked");
    await expect(assertForwardableMedia(ctx(), ["u/alice/a.jpg", "u/alice/b.mp4", "u/alice/e.jpg"])).resolves.toBeUndefined();
    for (const key of ["u/alice/c.webm", "u/mira/d.jpg", "u/alice/f.jpg", "missing.jpg"]) {
      await expect(assertForwardableMedia(ctx(), ["u/alice/a.jpg", key])).rejects.toMatchObject({ code: "not_forwardable" });
    }
  });

  it("sees blocks either way", async () => {
    expect(await blockedBetween(ctx(), "alice", "bob")).toBe(false);
    env.core.prepare("INSERT INTO blocks (account_id, target_id, kind, created_at) VALUES ('bob', 'alice', 'block', 0)").run();
    expect(await blockedBetween(ctx(), "alice", "bob")).toBe(true);
    expect(await blockedBetween(ctx(), "bob", "alice")).toBe(true);
  });
});

describe("a reported group", () => {
  it("closes its reports, tells the reporters and counts on the owner when taken down", async () => {
    await report(ctx(), "bob", "group", "grp-1", "harassment");
    await report(ctx(), "carol", "group", "grp-2", "spam");
    await groupRemoved(ctx(), "grp-1", "alice", true);
    expect(env.content.prepare("SELECT subject_id, status FROM reports ORDER BY subject_id").all()).toEqual([
      { subject_id: "grp-1", status: "actioned" },
      { subject_id: "grp-2", status: "open" },
    ]);
    expect(env.jobs).toContainEqual(expect.objectContaining({ type: "notify", accountId: "bob", kind: "report_actioned" }));
    expect(env.core.prepare("SELECT account_id, kind, reason, subject, subject_id FROM account_penalties").all()).toEqual([
      { account_id: "alice", kind: "takedown", reason: "harassment", subject: "group", subject_id: "grp-1" },
    ]);
  });
});
