import { describe, expect, it } from "vitest";
import { testCtx, testEnv } from "../testing/index.ts";
import { announcementPushPage, saveAnnouncement } from "./index.ts";

const T0 = Date.parse("2026-12-10T12:00:00Z");
const HOUR = 3_600_000;

describe("announcement push", () => {
  it("waits for the start, claims once, and pages the subscribed accounts in the audience", async () => {
    const env = testEnv();
    const add = env.core.prepare("INSERT INTO accounts (id, kind, username, tier, locale, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, 0)");
    add.run("a1", "human", "a1", 1, "en", "active");
    add.run("a2", "human", "a2", 0, "en", "active");
    add.run("a3", "human", "a3", 2, "zh-CN", "active");
    add.run("a4", "human", "a4", 1, "en", "suspended");
    add.run("a5", "human", "a5", 1, "en", "active");
    const sub = env.core.prepare("INSERT INTO push_subscriptions (endpoint, account_id, p256dh, auth, created_at) VALUES (?, ?, 'k', 'a', 0)");
    for (const [e, a] of [["e1", "a1"], ["e1b", "a1"], ["e2", "a2"], ["e3", "a3"], ["e4", "a4"], ["e5", "a5"]] as const) sub.run(e, a);
    const ctx = (now: number) => testCtx(env, { id: "staff", tier: 0 }, now);

    const id = await saveAnnouncement(ctx(T0), "staff", null, { title: "T", body: "B", linkUrl: null, audience: "members", locale: "en", startsAt: T0 + 20 * HOUR, endsAt: null, push: true });
    expect(env.jobs.at(-1)).toEqual({ type: "announcement.push", id });

    // Not due yet: re-queued, nothing claimed
    expect(await announcementPushPage(ctx(T0 + 12 * HOUR), id, undefined)).toBeNull();
    expect(env.jobs.filter((j) => j.type === "announcement.push")).toHaveLength(2);

    const first = await announcementPushPage(ctx(T0 + 20 * HOUR), id, undefined, 2);
    expect(first).toEqual({ announcement: { title: "T", body: "B" }, accounts: ["a1"], next: "a2" });
    expect(await announcementPushPage(ctx(T0 + 20 * HOUR), id, "a2", 2)).toMatchObject({ accounts: [], next: "a4" });
    expect(await announcementPushPage(ctx(T0 + 20 * HOUR), id, "a4", 2)).toMatchObject({ accounts: ["a5"], next: null });
    // A second job for the same announcement sends nothing
    expect(await announcementPushPage(ctx(T0 + 21 * HOUR), id, undefined)).toBeNull();
  });
});
