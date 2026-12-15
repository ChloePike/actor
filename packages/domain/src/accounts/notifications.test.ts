import { describe, expect, it } from "vitest";
import { testCtx, testEnv } from "../testing/index.ts";
import { groupNotifications, notificationAllowed, notificationPrefs, prefsFromMask, updateNotificationPrefs } from "./index.ts";

describe("notification preferences", () => {
  it("stores partial changes and filters kinds by category", async () => {
    const env = testEnv();
    env.core.exec("INSERT INTO accounts (id, kind, username, display_name, created_at, updated_at) VALUES ('a', 'human', 'a', 'A', 0, 0)");
    const ctx = testCtx(env, null, 0);
    expect(Object.values(await notificationPrefs(ctx, "a")).every(Boolean)).toBe(true);

    let mask = await updateNotificationPrefs(ctx, "a", { likes: false, follows: false, messages: false });
    mask = await updateNotificationPrefs(ctx, "a", { follows: true });
    const prefs = await notificationPrefs(ctx, "a");
    expect(prefs).toEqual(prefsFromMask(mask));
    expect(prefs).toMatchObject({ likes: false, follows: true, messages: false, replies: true });

    expect(notificationAllowed(mask, "like")).toBe(false);
    expect(notificationAllowed(mask, "follow_accepted")).toBe(true);
    expect(notificationAllowed(mask, "reply")).toBe(true);
    // Kinds outside the categories always arrive
    expect(notificationAllowed(0xffff, "export_ready")).toBe(true);
    expect(notificationAllowed(await updateNotificationPrefs(ctx, "a", { earnings: false }), "tip")).toBe(false);
    await expect(updateNotificationPrefs(ctx, "nobody", { likes: false })).rejects.toMatchObject({ code: "not_found" });
  });

  it("groups likes of one item and the queued posts of one Character", () => {
    const row = (id: string, kind: string, actor: string, subject: string, read = 1) => ({ id, kind, actor_id: actor, subject_id: subject, created_at: Number(id), read });
    const out = groupNotifications([
      row("9", "like", "lena", "p1", 0),
      row("8", "follow", "kai", "kai"),
      row("7", "like", "kai", "p1"),
      row("6", "like", "lena", "p1"),
      row("5", "like", "ava", "p2"),
      row("4", "queue_pending", "noa", "q1"),
      row("3", "queue_pending", "noa", "q2"),
    ]);
    expect(out.map((g) => [g.id, g.others, g.count, g.read])).toEqual([
      ["9", 1, 3, 0],
      ["8", 0, 1, 1],
      ["5", 0, 1, 1],
      ["4", 0, 2, 1],
    ]);
  });
});
