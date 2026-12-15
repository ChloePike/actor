import { describe, expect, it } from "vitest";
import { testCtx, testEnv } from "../testing/index.ts";
import { addSlot, hiddenIds, liveIds, removeSlot, setHidden } from "./index.ts";

const NOW = 1_800_000_000_000;

describe("featured slots", () => {
  it("serves slots in their window by weight, resolving @username", async () => {
    const env = testEnv();
    env.core.prepare("INSERT INTO accounts (id, kind, username, status, created_at, updated_at) VALUES ('a1', 'human', 'anna', 'active', 0, 0)").run();
    for (const id of ["p1", "p2"]) env.content.prepare("INSERT INTO posts (id, author_id, created_at, updated_at) VALUES (?, 'a1', 0, 0)").run(id);
    const ctx = testCtx(env, null, NOW);
    await addSlot(ctx, "staff", { placement: "explore", subject: "account", ref: "@anna", weight: 10, startsAt: NOW - 1, endsAt: null });
    const later = await addSlot(ctx, "staff", { placement: "explore", subject: "post", ref: "p1", weight: 50, startsAt: NOW - 1, endsAt: NOW + 1000 });
    await addSlot(ctx, "staff", { placement: "explore", subject: "post", ref: "p2", weight: 99, startsAt: NOW + 1000, endsAt: null });
    expect(await liveIds(ctx, "explore")).toEqual([{ subject: "post", id: "p1" }, { subject: "account", id: "a1" }]);
    await removeSlot(ctx, later);
    expect(await liveIds(ctx, "explore")).toEqual([{ subject: "account", id: "a1" }]);
  });

  it("rejects a subject the placement does not show", async () => {
    const ctx = testCtx(testEnv(), null, NOW);
    await expect(addSlot(ctx, "staff", { placement: "drama", subject: "post", ref: "p1", weight: 1, startsAt: NOW, endsAt: null })).rejects.toThrow();
  });

  it("hides chart entries", async () => {
    const ctx = testCtx(testEnv(), null, NOW);
    await setHidden(ctx, "staff", "rising", "c1", true);
    await setHidden(ctx, "staff", "rising", "c1", true);
    expect([...(await hiddenIds(ctx, "rising"))]).toEqual(["c1"]);
    await setHidden(ctx, "staff", "rising", "c1", false);
    expect((await hiddenIds(ctx, "rising")).size).toBe(0);
  });
});
