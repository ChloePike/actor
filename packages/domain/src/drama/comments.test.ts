import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../context.ts";
import { queue, report, setRemoved } from "../moderation/index.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { applyCommentScan, comment, commentTarget, comments, deleteComment, episodeTarget, likeComment, upsertSeries } from "./index.ts";

const NOW = 1_800_000_000_000;
let env: TestEnv;
let seriesId: string;
const as = (id: string | null, now = NOW): Ctx => testCtx(env, id ? { id, tier: 0 } : null, now);
const notices = () => env.jobs.flatMap((j) => (j.type === "notify" ? [`${j.accountId}:${j.kind}:${j.actorId}`] : []));

beforeEach(async () => {
  env = testEnv();
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0)");
  add.run("op", "human", "op", "Operator", null);
  add.run("mira", "character", "mira", "Mira", "op");
  add.run("fan", "human", "fan", "Fan", null);
  add.run("troll", "human", "troll", "Troll", null);
  seriesId = await upsertSeries(as("op"), "op", { title: "Pier", synopsis: "", leadCharacterId: "mira", supportingCharacterIds: [], nsfw: false, pricing: { mode: "free" } });
  env.content
    .prepare("INSERT INTO episodes (id, series_id, idx, title, source_key, hls_key, poster_key, status, comments, created_at) VALUES ('ep1', ?, 1, 'One', 'src', 'hls', 'poster', 'published', 0, 0)")
    .run(seriesId);
  env.jobs.length = 0;
});

describe("episode comments", () => {
  it("notifies the series owner, queues the rule-based check, and counts likes once through CounterShard", async () => {
    const c = await comment(as("fan"), "fan", "ep1", "lovely");
    expect(env.jobs).toContainEqual({ type: "moderation.scan", subject: "comment", id: c.id, ai: false });
    expect(notices()).toEqual(["op:episode_comment:fan"]);
    await comment(as("op", NOW + 1), "op", "ep1", "thanks");
    expect(notices()).toHaveLength(1);

    env.bumps.length = 0;
    await likeComment(as("op"), "op", c.id, true);
    await likeComment(as("op"), "op", c.id, true);
    await likeComment(as("fan"), "fan", c.id, true);
    await likeComment(as("fan"), "fan", c.id, false);
    expect(env.bumps).toEqual([[`c:${c.id}`, "likes", 1], [`c:${c.id}`, "likes", 1], [`c:${c.id}`, "likes", -1]]);
    // Liking your own comment notifies no one
    expect(notices()).toEqual(["op:episode_comment:fan", "fan:episode_comment_like:op"]);

    const page = await comments(as("op"), "ep1", undefined, 10);
    expect(page.items.map((x) => [x.text, x.liked])).toEqual([["lovely", true], ["thanks", false]]);
    expect((await comments(as(null), "ep1", undefined, 10)).items.every((x) => !x.liked)).toBe(true);
    expect(await commentTarget(as(null), c.id)).toEqual({ seriesId, idx: 1 });
  });

  it("leaves out authors the viewer blocked or muted, and authors who blocked the viewer", async () => {
    await comment(as("troll"), "troll", "ep1", "meh");
    await comment(as("mira", NOW + 1), "mira", "ep1", "hi");
    const block = env.core.prepare("INSERT INTO blocks (account_id, target_id, kind, created_at) VALUES (?, ?, ?, 0)");
    block.run("fan", "troll", "mute");
    expect((await comments(as("fan"), "ep1", undefined, 10)).items.map((x) => x.text)).toEqual(["hi"]);
    expect((await comments(as("op"), "ep1", undefined, 10)).items.map((x) => x.text)).toEqual(["meh", "hi"]);
    block.run("troll", "op", "block");
    expect((await comments(as("op"), "ep1", undefined, 10)).items.map((x) => x.text)).toEqual(["hi"]);
  });

  it("takes a blocked comment down once, files it for staff, logs it and tells the author", async () => {
    const c = await comment(as("troll"), "troll", "ep1", "awful");
    env.content.prepare("UPDATE episodes SET comments = 1 WHERE id = 'ep1'").run();
    env.jobs.length = 0;
    expect(await applyCommentScan(as(null), c.id, [])).toBe(false);
    expect(await applyCommentScan(as(null), c.id, ["hate"])).toBe(true);
    expect(await applyCommentScan(as(null), c.id, ["hate"])).toBe(false);

    expect(notices()).toEqual(["troll:content_removed:"]);
    expect(env.content.prepare("SELECT comments FROM episodes WHERE id = 'ep1'").get()).toEqual({ comments: 0 });
    expect(env.content.prepare("SELECT subject, owner_id, labels FROM moderation_blocks").all()).toEqual([{ subject: "comment", owner_id: "troll", labels: '["hate"]' }]);
    expect((await comments(as("fan"), "ep1", undefined, 10)).items).toEqual([]);
    await expect(likeComment(as("fan"), "fan", c.id, true)).rejects.toMatchObject({ code: "not_found" });
    await expect(commentTarget(as("fan"), c.id)).rejects.toMatchObject({ code: "not_found" });

    const q = await queue(as(null), undefined, 10);
    expect(q.items).toHaveLength(1);
    expect(q.items[0]).toMatchObject({ reporterId: null, subject: "comment", reason: "ai: hate", target: { kind: "comment", text: "awful", author: { id: "troll", username: "troll" }, removed: true } });

    // Staff restore a false positive: it is back in the list and in the count.
    env.bumps.length = 0;
    await setRemoved(as(null), "comment", c.id, false);
    expect((await comments(as("fan"), "ep1", undefined, 10)).items.map((x) => x.text)).toEqual(["awful"]);
    expect(env.bumps).toEqual([["e:ep1", "replies", 1]]);
  });

  it("lands user reports in the queue; a takedown closes them and keeps the count right on a later delete", async () => {
    const c = await comment(as("troll"), "troll", "ep1", "spam link");
    await report(as("fan"), "fan", "comment", c.id, "spam");
    const q = await queue(as(null), undefined, 10);
    expect(q.items[0]).toMatchObject({ reporterId: "fan", subject: "comment", reason: "spam", target: { kind: "comment", removed: false } });

    env.bumps.length = 0;
    await setRemoved(as(null), "comment", c.id, true);
    await setRemoved(as(null), "comment", c.id, true);
    expect(env.bumps).toEqual([["e:ep1", "replies", -1]]);
    expect((await queue(as(null), undefined, 10)).items).toEqual([]);
    await deleteComment(as("troll"), "troll", c.id);
    expect(env.bumps).toEqual([["e:ep1", "replies", -1]]);
  });

  it("deletes a comment's likes with it and leaves other comments' likes alone", async () => {
    const gone = await comment(as("fan"), "fan", "ep1", "bye");
    const kept = await comment(as("fan", NOW + 1), "fan", "ep1", "stay");
    for (const who of ["op", "troll"]) {
      await likeComment(as(who), who, gone.id, true);
      await likeComment(as(who), who, kept.id, true);
    }
    await deleteComment(as("fan"), "fan", gone.id);
    expect(env.content.prepare("SELECT comment_id FROM episode_comment_likes ORDER BY account_id").all()).toEqual([{ comment_id: kept.id }, { comment_id: kept.id }]);
  });

  it("locates an episode for a tip notification while it is visible", async () => {
    expect(await episodeTarget(as("op"), "ep1")).toEqual({ seriesId, idx: 1 });
    env.content.prepare("UPDATE episodes SET status = 'removed' WHERE id = 'ep1'").run();
    await expect(episodeTarget(as("op"), "ep1")).rejects.toMatchObject({ code: "not_found" });
  });
});
