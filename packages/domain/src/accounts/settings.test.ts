import { beforeEach, describe, expect, it } from "vitest";
import * as auth from "../auth/index.ts";
import type { Ctx } from "../context.ts";
import * as graph from "../graph/index.ts";
import * as posts from "../posts/index.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import * as accounts from "./index.ts";

const DAY = 86_400_000;
const NOW = 1_800_000_000_000;
let env: TestEnv;

const ctx = (viewer: string | null, now = NOW): Ctx => ({ ...testCtx(env, viewer ? { id: viewer, tier: 0 } : null, now), realtime: { bumpCounter: async () => {} } as unknown as Ctx["realtime"] });

function account(id: string, opts: { kind?: "human" | "character"; owner?: string; birthday?: string | null; followers?: number; status?: string } = {}) {
  env.core
    .prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, birthday, followers, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0)")
    .run(id, opts.kind ?? "human", id, id, opts.owner ?? null, opts.birthday === undefined ? "1990-01-01" : opts.birthday, opts.followers ?? 0, opts.status ?? "active");
  if (opts.kind === "character") env.core.prepare("INSERT INTO characters (account_id, review_status, created_at, updated_at) VALUES (?, 'approved', 0, 0)").run(id);
}

let seq = 0;
function post(authorId: string, opts: { text?: string; nsfw?: boolean; video?: boolean; replyTo?: string } = {}): string {
  const id = `p${String(++seq).padStart(4, "0")}`;
  const media = opts.video ? [{ key: "v.mp4", kind: "video", width: 1, height: 1 }] : [];
  env.content
    .prepare("INSERT INTO posts (id, author_id, kind, text, media, nsfw, reply_to, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0)")
    .run(id, authorId, opts.replyTo ? "reply" : "post", opts.text ?? "hello", JSON.stringify(media), opts.nsfw ? 1 : 0, opts.replyTo ?? null);
  return id;
}

const ids = (items: Array<{ id: string }>) => items.map((p) => p.id);

beforeEach(() => {
  env = testEnv();
  seq = 0;
  account("viewer");
  account("teen", { birthday: "2015-01-01" });
  account("pub");
  account("mira", { kind: "character", owner: "pub" });
});

describe("content filter", () => {
  it("drops muted words, hidden kinds and NSFW from lists, but not the viewer's own posts", async () => {
    const root = post("viewer");
    const plain = post("pub", { replyTo: root, text: "a calm reply" });
    const spoiler = post("pub", { replyTo: root, text: "Big SPOILER inside" });
    const ai = post("mira", { replyTo: root });
    const video = post("pub", { replyTo: root, video: true });
    const nsfw = post("pub", { replyTo: root, nsfw: true });
    const own = post("viewer", { replyTo: root, text: "my spoiler" });
    await accounts.updateContentPrefs(ctx("viewer"), "viewer", { mutedWords: ["  Spoiler ", "spoiler"], hiddenKinds: ["ai", "video"], nsfwDisplay: "hide" });
    expect(await accounts.contentPrefs(ctx("viewer"), "viewer")).toMatchObject({ mutedWords: ["spoiler"], hiddenKinds: ["ai", "video"], nsfwDisplay: "hide" });
    expect(ids((await posts.replies(ctx("viewer"), root, undefined, 20)).items)).toEqual([plain, own]);
    // Opened directly, a muted post still shows; NSFW stays behind the viewer's choice.
    expect(ids(await posts.hydrate(ctx("viewer"), [spoiler, nsfw], { direct: true }))).toEqual([spoiler]);
    await accounts.updateContentPrefs(ctx("viewer"), "viewer", { nsfwDisplay: "blur" });
    expect(ids(await posts.hydrate(ctx("viewer"), [nsfw], { direct: true }))).toEqual([nsfw]);
    expect(ids((await posts.replies(ctx("pub"), root, undefined, 20)).items)).toEqual([plain, spoiler, ai, video, nsfw, own]);
  });

  it("never shows NSFW to minors, shows it to signed-out viewers, and refuses the setting under age", async () => {
    const nsfw = post("pub", { nsfw: true });
    await expect(accounts.updateContentPrefs(ctx("teen"), "teen", { nsfwDisplay: "show" })).rejects.toMatchObject({ code: "age_restricted" });
    env.core.prepare("UPDATE accounts SET nsfw_display = 'show' WHERE id = 'teen'").run();
    expect((await accounts.contentPrefs(ctx("teen"), "teen")).nsfwDisplay).toBe("hide");
    expect(await posts.hydrate(ctx("teen"), [nsfw], { direct: true })).toEqual([]);
    expect(ids(await posts.hydrate(ctx(null), [nsfw], { direct: true }))).toEqual([nsfw]);
    expect(ids(await posts.hydrate(ctx("viewer"), [nsfw]))).toEqual([nsfw]);
  });

  it("filters reply notifications by the recipient's muted words", async () => {
    const root = post("viewer");
    const reply = post("pub", { replyTo: root, text: "about the Finale" });
    expect(await posts.notificationFiltered(ctx(null), "viewer", "reply", "pub", reply)).toBe(false);
    await accounts.updateContentPrefs(ctx("viewer"), "viewer", { mutedWords: ["finale"] });
    expect(await posts.notificationFiltered(ctx(null), "viewer", "reply", "pub", reply)).toBe(true);
    expect(await posts.notificationFiltered(ctx(null), "viewer", "like", "pub", root)).toBe(false);
  });
});

describe("username changes", () => {
  it("allows one change per interval and refuses taken names", async () => {
    await accounts.changeUsername(ctx("viewer"), "viewer", "viewer", "viewer_two");
    await expect(accounts.changeUsername(ctx("viewer", NOW + DAY), "viewer", "viewer", "viewer_three")).rejects.toMatchObject({ code: "username_change_too_soon" });
    await expect(accounts.changeUsername(ctx("viewer", NOW + 31 * DAY), "viewer", "viewer", "pub")).rejects.toMatchObject({ code: "conflict" });
    await accounts.changeUsername(ctx("viewer", NOW + 31 * DAY), "viewer", "viewer", "viewer_three");
    expect((await accounts.byId(ctx(null), "viewer"))?.username).toBe("viewer_three");
    // Only whoever configures the account may rename it.
    await expect(accounts.changeUsername(ctx("viewer"), "viewer", "pub", "pubby")).rejects.toMatchObject({ code: "forbidden" });
  });
});

describe("account deletion", () => {
  it("waits out the undo period, which signing in again cancels", async () => {
    const at = await accounts.scheduleDeletion(ctx("viewer"), "viewer");
    expect(at).toBe(NOW + 30 * DAY);
    expect(await accounts.byUsername(ctx(null), "viewer")).toBeNull();
    expect(await accounts.dueDeletions(ctx(null, at - 1), 10)).toEqual([]);
    expect(await accounts.dueDeletions(ctx(null, at), 10)).toEqual(["viewer"]);
    expect(await accounts.cancelDeletion(ctx("viewer", NOW + DAY), "viewer")).toBe(true);
    expect((await accounts.byId(ctx(null), "viewer"))?.status).toBe("active");
    expect(await accounts.cancelDeletion(ctx("viewer"), "viewer")).toBe(false);
  });

  it("uses the configured undo period", async () => {
    env.config["account.delete_undo_days"] = 7;
    expect(await accounts.scheduleDeletion(ctx("viewer"), "viewer")).toBe(NOW + 7 * DAY);
    // Too late to undo once the period is over.
    expect(await accounts.cancelDeletion(ctx("viewer", NOW + 8 * DAY), "viewer")).toBe(false);
  });
});

describe("interests", () => {
  it("stores the topics and signals only the newly picked ones", async () => {
    expect(await accounts.setInterests(ctx("viewer"), "viewer", ["#Film", "film", "music"])).toEqual(["Film", "music"]);
    await accounts.setInterests(ctx("viewer"), "viewer", ["music", "travel"]);
    expect(await accounts.interests(ctx("viewer"), "viewer")).toEqual(["music", "travel"]);
    const signals = env.jobs.filter((j) => j.type === "recommend.signal").map((j) => (j as { id: string }).id);
    expect(signals).toEqual(["Film", "music", "travel"]);
  });
});

describe("suggested follows", () => {
  it("puts accounts followed by the viewer's follows first and leaves out followed, blocked and private ones", async () => {
    for (const id of ["a", "b", "c", "d", "star", "shy"]) account(id);
    account("big", { followers: 100 });
    env.core.prepare("UPDATE accounts SET is_private = 1 WHERE id = 'shy'").run();
    for (const [f, t] of [["viewer", "a"], ["viewer", "b"], ["a", "c"], ["b", "c"], ["a", "d"], ["a", "shy"]]) await graph.follow(ctx(f!), f!, t!);
    await graph.block(ctx("viewer"), "viewer", "d", "block");
    const got = ids(await accounts.suggestions(ctx("viewer"), ["star"], 4));
    expect(got).toEqual(["c", "star", "big", "mira"]);
    expect(ids(await accounts.suggestions(ctx(null), [], 2))).toEqual(["big", "mira"]);
    // Staff-featured accounts lead; followed ones still drop out
    expect(ids(await accounts.suggestions(ctx("viewer"), ["star"], 3, ["mira", "a"]))).toEqual(["mira", "c", "star"]);
  });

  it("finds similar Characters through the Character's followers, then the most followed ones", async () => {
    for (const id of ["x", "c1", "c2", "c3"]) account(id, { kind: "character" });
    for (const id of ["f1", "f2", "h"]) account(id);
    for (const [f, t] of [["f1", "x"], ["f1", "c1"], ["f1", "c2"], ["f2", "x"], ["f2", "c2"], ["f2", "h"]]) await graph.follow(ctx(f!), f!, t!);
    const got = ids(await accounts.similarCharacters(ctx("viewer"), "x", 10));
    expect(got.slice(0, 2)).toEqual(["c2", "c1"]);
    expect(got).toContain("c3");
    expect(got).not.toContain("x");
    expect(got).not.toContain("h");
  });

  it("counts followers the viewer knows", async () => {
    for (const id of ["a", "b", "c"]) account(id);
    for (const [f, t] of [["viewer", "a"], ["viewer", "b"], ["viewer", "c"], ["a", "pub"], ["b", "pub"], ["pub", "viewer"]]) await graph.follow(ctx(f!), f!, t!);
    expect(await graph.knownFollowers(ctx("viewer"), "viewer", "pub", 1)).toEqual({ ids: [expect.any(String)], total: 2 });
    expect((await graph.relationship(ctx("viewer"), "pub")).followsYou).toBe(true);
  });
});

describe("profile", () => {
  it("pins one top-level post and keeps likes private from visitors", async () => {
    const first = post("pub");
    const second = post("pub");
    const reply = post("pub", { replyTo: first });
    await expect(posts.pin(ctx("viewer"), "viewer", first, true)).rejects.toMatchObject({ code: "forbidden" });
    await expect(posts.pin(ctx("pub"), "pub", reply, true)).rejects.toMatchObject({ code: "not_found" });
    await posts.pin(ctx("pub"), "pub", first, true);
    await posts.pin(ctx("pub"), "pub", second, true);
    expect((await accounts.byId(ctx(null), "pub"))?.pinned_post_id).toBe(second);
    await posts.pin(ctx("pub"), "pub", first, false);
    expect((await accounts.byId(ctx(null), "pub"))?.pinned_post_id).toBe(second);
    // The owner of a Character pins for it.
    const m = post("mira");
    await posts.pin(ctx("pub"), "pub", m, true);
    expect((await accounts.byId(ctx(null), "mira"))?.pinned_post_id).toBe(m);

    await posts.like(ctx("pub"), "pub", first, true);
    await accounts.updateProfile(ctx("pub"), "pub", "pub", { likesPrivate: true });
    await expect(posts.likedBy(ctx("viewer"), "pub", undefined, 10)).rejects.toMatchObject({ code: "likes_private" });
    expect(ids((await posts.likedBy(ctx("pub"), "pub", undefined, 10)).items)).toEqual([first]);
  });

  it("lists bookmarks newest first", async () => {
    const a = post("pub");
    const b = post("pub");
    await posts.bookmark(ctx("viewer", NOW), "viewer", b, true);
    await posts.bookmark(ctx("viewer", NOW + 1), "viewer", a, true);
    expect(ids((await posts.bookmarks(ctx("viewer"), "viewer", undefined, 10)).items)).toEqual([a, b]);
  });
});

describe("sign-in methods", () => {
  it("keeps at least one and refuses an identity linked elsewhere", async () => {
    env.core.prepare("INSERT INTO identities (provider, subject, account_id, email, created_at) VALUES ('email', 'v@x.test', 'viewer', 'v@x.test', 0)").run();
    await expect(auth.unlinkIdentity(ctx("viewer"), "viewer", "email")).rejects.toMatchObject({ code: "last_sign_in_method" });
    await auth.addIdentity(ctx("viewer"), "viewer", "google", "g-1", "v@x.test");
    await expect(auth.addIdentity(ctx("pub"), "pub", "google", "g-1", null)).rejects.toMatchObject({ code: "identity_in_use" });
    await auth.unlinkIdentity(ctx("viewer"), "viewer", "email");
    expect((await auth.identities(ctx("viewer"), "viewer")).map((i) => i.provider)).toEqual(["google"]);
    await expect(auth.unlinkIdentity(ctx("viewer"), "viewer", "google")).rejects.toMatchObject({ code: "last_sign_in_method" });
  });
});
