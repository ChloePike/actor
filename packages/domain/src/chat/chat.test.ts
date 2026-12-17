import { beforeEach, describe, expect, it } from "vitest";
import { groupRemoved, report, takeDownMedia } from "../moderation/index.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import {
  addAsset,
  addGeneratedAsset,
  admit,
  assertForwardableMedia,
  assetPrices,
  assetScore,
  assets,
  blockedBetween,
  claimAssetGeneration,
  hintTags,
  payForAsset,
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
  const ledgerOf = (id: string) => env.commerce.prepare("SELECT delta, reason, idem_key FROM points_ledger WHERE account_id = ? ORDER BY idem_key").all(id);
  // The fan pays the generation (10) plus the price (3)
  const request = { userId: "alice", characterId: "mira", conversationId: "dm-x", kind: "image" as const, hint: "rainy pier, selfie", maxPricePoints: 13 };
  const look = (refs: string[], appearance = "") =>
    env.core.prepare("INSERT INTO characters (account_id, review_status, ref_images, appearance, created_at, updated_at) VALUES ('mira', 'approved', ?, ?, 0, 0)").run(JSON.stringify(refs), appearance);
  const approve = (id: string) => env.core.prepare("INSERT INTO creator_program (account_id, status, applied_at) VALUES (?, 'approved', 0)").run(id);
  const generated = (key: string) => {
    env.content.prepare("INSERT INTO media (key, owner_id, kind, status, moderation, width, height, created_at) VALUES (?, 'mira', 'image', 'ready', 'ok', 8, 10, 0)").run(key);
    return { key, width: 8, height: 10 };
  };

  beforeEach(() => {
    env.config["character.generation_points"] = { image: 10, video: 150 };
    env.config["chat.asset_points"] = { image: 3, video: 60 };
    balance("alice", 20);
  });

  it("prices a new one as the generation plus the price, none when generation is off", async () => {
    expect(await assetPrices(ctx())).toEqual({ image: 3, video: 60, generate: { image: 13, video: 210 } });
    env.config["chat.asset_generate"] = false;
    expect((await assetPrices(ctx())).generate).toBeNull();
  });

  it("queues a generation only with a look and generation on, and charges the fan at once, never the owner", async () => {
    expect(await startAssetGeneration(ctx(), request)).toBeNull();
    look([], "short silver hair");
    env.config["chat.asset_generate"] = false;
    expect(await startAssetGeneration(ctx(), request)).toBeNull();
    env.config["chat.asset_generate"] = true;
    const id = await startAssetGeneration(ctx(), request);
    expect(id).toBeTruthy();
    expect(env.jobs).toEqual([{ type: "chat.asset_generate", id }]);
    expect(pointsOf("alice")?.balance).toBe(7);
    expect(ledgerOf("alice")).toEqual([
      { delta: -10, reason: "generation", idem_key: `asset:gen:${id}:fee` },
      { delta: -3, reason: "message_sent", idem_key: `asset:gen:${id}:pay` },
    ]);
    expect(pointsOf("carol")).toBeUndefined();
    // Asking again while it runs returns the same request and charges nothing more.
    expect(await startAssetGeneration(ctx(), request)).toBe(id);
    expect(pointsOf("alice")?.balance).toBe(7);
  });

  it("refuses a fan who did not agree to the price or cannot pay it, and leaves no request behind", async () => {
    look(["u/mira/ref.jpg"]);
    await expect(startAssetGeneration(ctx(), { ...request, maxPricePoints: 3 })).rejects.toMatchObject({ code: "payment_required", details: { price: 13 } });
    balance("alice", 12);
    await expect(startAssetGeneration(ctx(), request)).rejects.toMatchObject({ code: "payment_required" });
    expect(env.core.prepare("SELECT COUNT(*) AS n FROM chat_asset_generations").get()).toEqual({ n: 0 });
    expect(pointsOf("alice")?.balance).toBe(12);
  });

  it("pays the Character its share once sent when the owner is a creator, and adds the photo to the library", async () => {
    look(["u/mira/ref.jpg"]);
    approve("carol");
    const id = (await startAssetGeneration(ctx(), request))!;
    const g = await claimAssetGeneration(ctx(), id);
    expect(g?.status).toBe("running");
    expect(await claimAssetGeneration(ctx(), id)).toBeNull();
    const asset = await addGeneratedAsset(ctx(), "mira", generated("u/mira/gen-1.jpg"), request.hint);
    expect(env.content.prepare("SELECT ref FROM media WHERE key = 'u/mira/gen-1.jpg'").get()).toEqual({ ref: "asset:mira" });
    expect(await settleAssetGeneration(ctx(), id, { assetId: asset.id })).toEqual({ charged: 13 });
    expect(pointsOf("alice")?.balance).toBe(7);
    // 3 points minus the 20% cut, floored
    expect(pointsOf("mira")?.earnings).toBe(3);
    expect(ledgerOf("mira")).toEqual([{ delta: 3, reason: "message_received", idem_key: `asset:gen:${id}:earn` }]);
    // Settling twice pays once; the fan never gets that asset again, another fan asking the same does.
    expect(await settleAssetGeneration(ctx(), id, { assetId: asset.id })).toEqual({ charged: 0 });
    expect(pointsOf("mira")?.earnings).toBe(3);
    expect(await pickAsset(ctx(), "mira", "alice", "image", "pier")).toBeNull();
    expect((await pickAsset(ctx(), "mira", "bob", "image", "a selfie on the pier"))?.id).toBe(asset.id);
    expect(env.core.prepare("SELECT status, charged FROM chat_asset_generations WHERE id = ?").get(id)).toEqual({ status: "sent", charged: 13 });
  });

  it("keeps the price for the platform when the owner is not a creator", async () => {
    look(["u/mira/ref.jpg"]);
    const id = (await startAssetGeneration(ctx(), request))!;
    await claimAssetGeneration(ctx(), id);
    const asset = await addGeneratedAsset(ctx(), "mira", generated("u/mira/gen-2.jpg"), "");
    expect(await settleAssetGeneration(ctx(), id, { assetId: asset.id })).toEqual({ charged: 13 });
    expect(pointsOf("alice")?.balance).toBe(7);
    expect(pointsOf("mira")).toBeUndefined();
  });

  it("gives everything back when the photo could not be made or sent, and tells the fan", async () => {
    look(["u/mira/ref.jpg"]);
    approve("carol");
    const id = (await startAssetGeneration(ctx(), request))!;
    await claimAssetGeneration(ctx(), id);
    expect(await settleAssetGeneration(ctx(), id, null)).toEqual({ charged: 0 });
    expect(pointsOf("alice")?.balance).toBe(20);
    // The price comes back as a reversal of the paid-message debit, so it is no platform fee
    expect(env.commerce.prepare("SELECT SUM(delta) AS n FROM points_ledger WHERE account_id = 'alice' AND reason = 'message_sent'").get()).toEqual({ n: 0 });
    expect(pointsOf("mira")).toBeUndefined();
    expect(env.jobs).toContainEqual({ type: "notify", accountId: "alice", kind: "asset_request_failed", actorId: "mira", subjectId: "dm-x" });
    // Settling again refunds nothing more; the request is closed, a new one can start.
    expect(await settleAssetGeneration(ctx(), id, null)).toEqual({ charged: 0 });
    expect(pointsOf("alice")?.balance).toBe(20);
    expect(await startAssetGeneration(ctx(), request)).not.toBe(id);
  });

  it("sends a request from before fans paid ahead free, and refunds nothing for it", async () => {
    env.core.prepare("INSERT INTO chat_asset_generations (id, user_id, character_id, conversation_id, kind, price, status, created_at) VALUES ('old', 'alice', 'mira', 'dm-x', 'image', 3, 'running', 0)").run();
    expect(await settleAssetGeneration(ctx(), "old", null)).toEqual({ charged: 0 });
    expect(pointsOf("alice")?.balance).toBe(20);
  });

  it("pays a library photo to the Character only when its owner is a creator", async () => {
    const pay = (n: number) => payForAsset(ctx(), { userId: "alice", characterId: "mira", points: 3, ref: { type: "asset", id: `dm-x:a${n}` }, idemKey: `asset:dm-x:alice:a${n}` });
    await pay(1);
    expect(pointsOf("alice")?.balance).toBe(17);
    expect(pointsOf("mira")).toBeUndefined();
    approve("carol");
    await pay(2);
    expect(pointsOf("alice")?.balance).toBe(14);
    expect(pointsOf("mira")?.earnings).toBe(3);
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
  const request = { userId: "alice", characterId: "mira", conversationId: "dm-x", kind: "video" as const, hint: "dancing in the rain", maxPricePoints: 210 };

  beforeEach(() => {
    env.core.prepare("INSERT INTO characters (account_id, review_status, ref_images, appearance, created_at, updated_at) VALUES ('mira', 'approved', '[\"u/mira/ref.jpg\"]', '', 0, 0)").run();
    env.core.prepare("INSERT INTO creator_program (account_id, status, applied_at) VALUES ('carol', 'approved', 0)").run();
    env.config["character.generation_points"] = { image: 10, video: 150 };
    env.config["chat.asset_points"] = { image: 3, video: 60 };
    balance("alice", 250);
  });

  it("charges the fan the video's generation plus its price", async () => {
    const id = await startAssetGeneration(ctx(), request);
    expect(env.core.prepare("SELECT kind, price, charged FROM chat_asset_generations WHERE id = ?").get(id)).toEqual({ kind: "video", price: 60, charged: 210 });
    expect(pointsOf("alice")?.balance).toBe(40);
  });

  it("is left to its polling job once rendering, then sent into the library and paid to the Character", async () => {
    const id = (await startAssetGeneration(ctx(), request))!;
    await claimAssetGeneration(ctx(), id);
    await setAssetVideo(ctx(), id, "vid-1");
    // Long after the stale window the request is still not claimed again: the video job owns it.
    expect(await claimAssetGeneration(ctx(NOW + 3_600_000), id)).toBeNull();
    env.content.prepare("INSERT INTO media (key, owner_id, kind, status, moderation, width, height, duration_ms, created_at) VALUES ('u/mira/gen-v.mp4', 'mira', 'video', 'ready', 'ok', 720, 1280, 5000, 0)").run();
    const asset = await addGeneratedAsset(ctx(), "mira", { key: "u/mira/gen-v.mp4", kind: "video", width: 720, height: 1280, durationMs: 5000 }, request.hint);
    expect(asset).toMatchObject({ kind: "video", durationMs: 5000 });
    expect(await settleAssetGeneration(ctx(), id, { assetId: asset.id })).toEqual({ charged: 210 });
    expect(pointsOf("alice")?.balance).toBe(40);
    expect(pointsOf("mira")?.earnings).toBe(48);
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
