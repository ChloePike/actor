import { describe, expect, it } from "vitest";
import { testCtx, testEnv } from "../testing/index.ts";
import { addSlot, curate, hiddenIds, liveIds, pinnedIds, removeSlot, setHidden, setPinned } from "./index.ts";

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

  it("pins chart entries to the top of the first page only, and leaves hidden ones out", async () => {
    const ctx = testCtx(testEnv(), null, NOW);
    await setPinned(ctx, "staff", "characters", "c3", true);
    await setPinned(ctx, "staff", "characters", "c9", true);
    await setPinned(ctx, "staff", "characters", "c3", true);
    expect(await pinnedIds(ctx, "characters")).toEqual(["c3", "c9"]);
    await setHidden(ctx, "staff", "characters", "c2", true);
    const page = { items: [{ id: "c1" }, { id: "c2" }, { id: "c3" }], next: "x" };
    const hydrate = async (ids: string[]) => ids.filter((id) => id !== "c9").map((id) => ({ id }));
    expect((await curate(ctx, "characters", page, true, hydrate)).items.map((i) => i.id)).toEqual(["c3", "c1"]);
    expect((await curate(ctx, "characters", page, false, hydrate)).items.map((i) => i.id)).toEqual(["c1"]);
    await setPinned(ctx, "staff", "characters", "c3", false);
    expect(await pinnedIds(ctx, "characters")).toEqual(["c9"]);
  });
});
