import { beforeEach, describe, expect, it } from "vitest";
import { notificationAllowed } from "../accounts/index.ts";
import type { Ctx } from "../context.ts";
import * as posts from "../posts/index.ts";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { SYSTEM_REPORTER, report, resolve, setRemoved } from "./index.ts";

const NOW = 1_800_000_000_000;
let env: TestEnv;
const as = (id: string | null, now = NOW): Ctx => testCtx(env, id ? { id, tier: 0 } : null, now);
const notices = () => env.jobs.flatMap((j) => (j.type === "notify" ? [`${j.accountId}:${j.kind}`] : []));
const reportIds = () => (env.content.prepare("SELECT id FROM reports ORDER BY id").all() as Array<{ id: string }>).map((r) => r.id);

beforeEach(() => {
  env = testEnv();
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, created_at, updated_at) VALUES (?, 'human', ?, ?, 0, 0)");
  for (const a of ["ann", "bo", "cy"]) add.run(a, a, a);
});

describe("report outcomes", () => {
  it("tells the reporter when staff dismiss or action a single report, once", async () => {
    await report(as("bo", NOW), "bo", "account", "ann", "spam");
    await report(as("cy", NOW + 1), "cy", "account", "ann", "harassment");
    const [first, second] = reportIds();
    env.jobs.length = 0;
    await resolve(as(null), first!, "dismissed");
    await resolve(as(null), second!, "actioned");
    await expect(resolve(as(null), first!, "actioned")).rejects.toMatchObject({ code: "not_found" });
    expect(notices()).toEqual(["bo:report_dismissed", "cy:report_actioned"]);
    expect(env.jobs.find((j) => j.type === "notify")).toMatchObject({ actorId: "", subjectId: first });
  });

  it("tells every reporter once when staff take the item down, and nobody for the AI scan or a restore", async () => {
    const id = await posts.create(as("ann"), "ann", { authorId: "ann", text: "spam", media: [], nsfw: false });
    await report(as("bo", NOW), "bo", "post", id, "spam");
    await report(as("bo", NOW + 1), "bo", "post", id, "other");
    await report(as("cy", NOW + 2), "cy", "post", id, "spam");
    env.content.prepare("INSERT INTO reports (id, reporter_id, subject, subject_id, reason, created_at) VALUES ('sys', ?, 'post', ?, 'ai: spam', 0)").run(SYSTEM_REPORTER, id);
    env.jobs.length = 0;
    await setRemoved(as(null), "post", id, true);
    await setRemoved(as(null), "post", id, false);
    // The author gets the takedown notice, every reporter one outcome
    expect(notices()).toEqual(["ann:content_removed", "bo:report_actioned", "cy:report_actioned"]);
    expect(env.content.prepare("SELECT COUNT(*) AS n FROM reports WHERE status = 'open'").get()).toEqual({ n: 0 });
    // Its reason: the most common one of the reports it closed
    expect(env.core.prepare("SELECT reason, actor_id FROM account_penalties").all()).toEqual([{ reason: "spam", actor_id: null }]);
  });

  it("files the outcome under system notices, which the reporter can switch off", () => {
    const systemOff = 128;
    expect(notificationAllowed(0, "report_actioned")).toBe(true);
    expect(notificationAllowed(systemOff, "report_actioned")).toBe(false);
    expect(notificationAllowed(systemOff, "report_dismissed")).toBe(false);
  });
});
