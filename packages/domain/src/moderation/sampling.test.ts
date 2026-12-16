import { beforeEach, describe, expect, it } from "vitest";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import * as posts from "../posts/index.ts";
import { checkSource, doneImageScans, enqueueImageScans, imageSpamLabels, queue, queuedImageScans, report, retryImageScan, sampled, saveCheck, MAX_ATTEMPTS } from "./index.ts";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
let env: TestEnv;
const ctx = (now = NOW) => testCtx(env, null, now);

beforeEach(() => {
  env = testEnv();
  env.core.prepare("INSERT INTO accounts (id, kind, username, created_at, updated_at) VALUES ('old', 'human', 'old', ?, 0), ('new', 'human', 'new', ?, 0)").run(NOW - 100 * DAY, NOW - DAY);
});

describe("sampling", () => {
  it("checks nothing by default", async () => {
    for (let i = 0; i < 20; i++) expect(await sampled(ctx(), "old")).toBe(false);
  });
  it("checks everything at rate 1, and uses the higher rate for new accounts only", async () => {
    env.config["moderation.sample_rate"] = 1;
    expect(await sampled(ctx(), "old")).toBe(true);
    env.config = { "moderation.sample_rate_new": 1 };
    expect(await sampled(ctx(), "old")).toBe(false);
    expect(await sampled(ctx(), "new")).toBe(true);
    env.config["moderation.new_account_days"] = 0;
    expect(await sampled(ctx(), "new")).toBe(false);
  });
});

describe("report checks", () => {
  it("starts a check only for the first open report on a checkable item", async () => {
    await report(ctx(), "a", "post", "p1", "spam");
    await report(ctx(), "b", "post", "p1", "spam");
    await report(ctx(), "a", "message", "m1", "spam");
    expect(env.jobs).toEqual([{ type: "moderation.report_check", subject: "post", id: "p1" }]);
  });
  it("can be switched off", async () => {
    env.config["moderation.check_on_report"] = false;
    await report(ctx(), "a", "story", "s1", "spam");
    expect(env.jobs).toEqual([]);
  });
  it("files the verdict beside the report without hiding the item", async () => {
    env.content.prepare("INSERT INTO posts (id, author_id, kind, text, media, status, created_at, updated_at) VALUES ('p1', 'old', 'post', 'hello', '[]', 'published', 0, 0)").run();
    await report(ctx(), "a", "post", "p1", "spam");
    expect(await checkSource(ctx(), "post", "p1")).toEqual({ text: "hello", images: [] });
    await saveCheck(ctx(), "post", "p1", { labels: ["hate"], scores: { hate: 0.9 }, likely: true });
    const [r] = (await queue(ctx(), undefined, 10)).items;
    expect(r!.ai).toEqual({ labels: ["hate"], scores: { hate: 0.9 }, likely: true, source: "report" });
    expect(env.content.prepare("SELECT status FROM posts WHERE id = 'p1'").get()).toEqual({ status: "published" });
  });
});

describe("posts of people", () => {
  it("get the rule-based check only, are embedded at once, and are AI-checked when sampled", async () => {
    await posts.afterPublish(ctx(), "p1", "old", null);
    expect(env.jobs).toContainEqual({ type: "moderation.scan", subject: "post", id: "p1", ai: false });
    expect(env.jobs).toContainEqual({ type: "recommend.index", subject: "post", id: "p1" });
    env.jobs.length = 0;
    env.config["moderation.sample_rate"] = 1;
    await posts.afterPublish(ctx(), "p2", "old", null);
    expect(env.jobs).toContainEqual({ type: "moderation.scan", subject: "post", id: "p2", ai: true });
  });
});

describe("image spam scan", () => {
  it("queues uploads once, skips generated pictures, and drops a picture after repeated misreads", async () => {
    await enqueueImageScans(ctx(), "old", ["u/old/a.jpg", "u/old/a.jpg", "u/old/gen-1.png"]);
    expect((await queuedImageScans(ctx(), 10)).map((q) => q.key)).toEqual(["u/old/a.jpg"]);
    for (let i = 0; i < MAX_ATTEMPTS; i++) await retryImageScan(ctx(), "u/old/a.jpg");
    expect(await queuedImageScans(ctx(), 10)).toEqual([]);
    await enqueueImageScans(ctx(), "old", ["u/old/b.jpg"]);
    await doneImageScans(ctx(), ["u/old/b.jpg"]);
    expect(await queuedImageScans(ctx(), 10)).toEqual([]);
  });
  it("treats a QR code as a link and scores the read text like any text", async () => {
    expect(await imageSpamLabels(ctx(), { text: "", qr: true })).toEqual(["spam"]);
    expect(await imageSpamLabels(ctx(), { text: "WeChat: shop_12345", qr: false })).toEqual(["spam"]);
    expect(await imageSpamLabels(ctx(), { text: "sunset at the pier", qr: false })).toEqual([]);
  });
});
