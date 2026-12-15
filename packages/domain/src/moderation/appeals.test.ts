import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../context.ts";
import * as posts from "../posts/index.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { adminAppeals, decideAppeal, decision, decisionSummaries, fileAppeal, penalize, recordSuspension, report, setRemoved, standing, takeDownEpisode } from "./index.ts";

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
let env: TestEnv;
let restricted: Map<string, number | null>;
const as = (id: string | null, now = NOW, role?: "moderator"): Ctx => ({
  ...testCtx(env, id ? { id, tier: 0, role } : null, now),
  rate: { hit: async () => true, restrict: async (account, until) => void restricted.set(account, until) },
});
const staff = (id: string, now = NOW) => as(id, now, "moderator");
const notices = () => env.jobs.flatMap((j) => (j.type === "notify" ? [`${j.accountId}:${j.kind}:${j.subjectId}`] : []));
const decisionIds = () => (env.core.prepare("SELECT id FROM account_penalties ORDER BY created_at, id").all() as Array<{ id: string }>).map((r) => r.id);

beforeEach(() => {
  env = testEnv();
  restricted = new Map();
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0)");
  for (const a of ["ann", "bo", "mod1", "mod2"]) add.run(a, "human", a, a, null);
  add.run("mira", "character", "mira", "Mira", "ann");
});

describe("appeals of takedowns", () => {
  it("states the reasons, takes one appeal per decision, keeps it from its own decider, and restores on reversal", async () => {
    const root = await posts.create(as("bo"), "bo", { authorId: "bo", text: "root", media: [], nsfw: false });
    const reply = await posts.create(as("ann"), "ann", { authorId: "mira", text: "a reply", media: [], nsfw: false, replyTo: root });
    await report(as("bo"), "bo", "post", reply, "harassment");
    env.jobs.length = 0;
    await setRemoved(staff("mod1"), "post", reply, true);
    const [id] = decisionIds();

    // The Character's owner is told, with the reason and that staff decided
    expect(notices()).toContain(`ann:content_removed:${id}`);
    expect((await decisionSummaries(as("ann"), [id!])).get(id!)).toEqual({ reason: "harassment", automated: false, appealable: true });
    const d = await decision(as("ann"), "ann", id!);
    expect(d).toMatchObject({ accountId: "mira", kind: "takedown", subject: "post", subjectId: reply, automated: false, appealUntil: NOW + 180 * DAY, appeal: null });
    await expect(decision(as("bo"), "bo", id!)).rejects.toMatchObject({ code: "not_found" });

    const filed = await fileAppeal(as("ann", NOW + HOUR), "ann", id!, "It was a joke between friends");
    expect(filed.appeal).toMatchObject({ status: "open", text: "It was a joke between friends" });
    await expect(fileAppeal(as("ann", NOW + HOUR), "ann", id!, "again")).rejects.toMatchObject({ code: "appeal_exists" });
    expect((await decisionSummaries(as("ann"), [id!])).get(id!)?.appealable).toBe(false);
    expect(env.core.prepare("SELECT area, kind FROM staff_notices").all()).toEqual([{ area: "moderation", kind: "appeal" }]);

    const open = await adminAppeals(staff("mod2"), { status: "open", accountId: null }, undefined, 10);
    expect(open.items).toMatchObject([{ id: filed.appeal!.id, account: { id: "mira", username: "mira" }, decision: { id, kind: "takedown", reason: "harassment", actorId: "mod1" } }]);
    expect((await adminAppeals(staff("mod2"), { status: "open", accountId: "bo" }, undefined, 10)).items).toEqual([]);

    await expect(decideAppeal(staff("mod1"), "mod1", filed.appeal!.id, "reversed", null)).rejects.toMatchObject({ code: "appeal_own_decision" });
    env.jobs.length = 0;
    env.bumps.length = 0;
    const r = await decideAppeal(staff("mod2", NOW + DAY), "mod2", filed.appeal!.id, "reversed", "Context makes it fine");
    expect(r).toEqual({ accountId: "mira", penaltyId: id, restoreGroup: null, restoreMessage: null });
    await expect(decideAppeal(staff("mod2"), "mod2", filed.appeal!.id, "upheld", null)).rejects.toMatchObject({ code: "conflict" });

    // Restored through the staff path: published again, the parent's count back, the owner told the outcome
    expect(env.content.prepare("SELECT status FROM posts WHERE id = ?").get(reply)).toEqual({ status: "published" });
    expect(env.bumps).toEqual([[root, "replies", 1]]);
    expect(notices()).toContain(`ann:appeal_reversed:${id}`);
    expect(await decision(as("ann"), "ann", id!)).toMatchObject({ reversed: true, appealUntil: null, appeal: { status: "reversed", note: "Context makes it fine", decidedAt: NOW + DAY } });
    expect((await adminAppeals(staff("mod2"), { status: "reversed", accountId: "mira" }, undefined, 10)).items).toMatchObject([{ decidedBy: { id: "mod2" } }]);
  });

  it("lets AI blocks be appealed as automated, upholds without restoring, and closes after the appeal window", async () => {
    env.content.prepare("INSERT INTO series (id, owner_id, lead_id, title, status, created_at, updated_at) VALUES ('s1', 'bo', 'bo', 'S', 'ongoing', 0, 0)").run();
    env.content.prepare("INSERT INTO episodes (id, series_id, idx, title, source_key, status, poster_key, created_at) VALUES ('e1', 's1', 1, 'E', 'src', 'published', 'poster', 0)").run();
    await takeDownEpisode(as(null), "e1", ["violent_crimes"]);
    const [id] = decisionIds();
    expect(await decision(as("bo"), "bo", id!)).toMatchObject({ reason: "violent_crimes", automated: true, subject: "episode", subjectId: "e1" });

    const filed = await fileAppeal(as("bo"), "bo", id!, "It is a stage fight");
    env.jobs.length = 0;
    await decideAppeal(staff("mod1"), "mod1", filed.appeal!.id, "upheld", null);
    expect(env.content.prepare("SELECT status FROM episodes WHERE id = 'e1'").get()).toEqual({ status: "removed" });
    expect(notices()).toEqual([`bo:appeal_upheld:${id}`]);

    await penalize(as(null, NOW + 1), "mod1", "bo", { kind: "warn", reason: "spam" });
    const warn = decisionIds()[1]!;
    await expect(fileAppeal(as("bo", NOW + 181 * DAY), "bo", warn, "late")).rejects.toMatchObject({ code: "appeal_closed" });
  });
});

describe("appeals of penalties", () => {
  it("reversing a rate limit leaves the other running one, and a lift is no decision to appeal", async () => {
    await penalize(as(null), "mod1", "bo", { kind: "restrict", reason: "spam", hours: 24 });
    await penalize(as(null, NOW + 1), "mod1", "bo", { kind: "restrict", reason: "spam", hours: 72 });
    const [short, long] = decisionIds();
    const filed = await fileAppeal(as("bo"), "bo", long!, "Not spam");
    await decideAppeal(staff("mod2"), "mod2", filed.appeal!.id, "reversed", null);
    expect(env.core.prepare("SELECT restricted_until FROM accounts WHERE id = 'bo'").get()).toEqual({ restricted_until: NOW + 24 * HOUR });
    expect(restricted.get("bo")).toBe(NOW + 24 * HOUR);
    expect((await standing(as("bo"), "bo", undefined, 10)).items.map((p) => [p.id, p.reversed])).toEqual([[long, true], [short, false]]);

    await penalize(as(null, NOW + 2), "mod1", "bo", { kind: "lift", reason: "other" });
    await expect(fileAppeal(as("bo"), "bo", decisionIds()[2]!, "?")).rejects.toMatchObject({ code: "appeal_closed" });
  });

  it("reversing a suspension makes the account active again", async () => {
    env.core.prepare("UPDATE accounts SET status = 'suspended' WHERE id = 'bo'").run();
    await recordSuspension(as(null), "mod1", "bo", true, "impersonation", "Pretended to be staff");
    const [id] = decisionIds();
    expect(notices()).toEqual([`bo:penalty_suspend:${id}`]);
    const filed = await fileAppeal(as("bo"), "bo", id!, "I am the real person");
    await decideAppeal(staff("mod2"), "mod2", filed.appeal!.id, "reversed", null);
    expect(env.core.prepare("SELECT status FROM accounts WHERE id = 'bo'").get()).toEqual({ status: "active" });
  });
});
