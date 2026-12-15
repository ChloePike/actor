import { describe, expect, it } from "vitest";
import { testCtx, testEnv } from "../testing/index.ts";
import { notificationAllowed, notificationPrefs, prefsFromMask, updateNotificationPrefs } from "./index.ts";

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
    expect(notificationAllowed(0xff, "tip")).toBe(true);
    expect(notificationAllowed(0xff, "export_ready")).toBe(true);
    await expect(updateNotificationPrefs(ctx, "nobody", { likes: false })).rejects.toMatchObject({ code: "not_found" });
  });
});
