import { publish } from "../support/seed.ts";
import { expect, test } from "../support/fixtures.ts";
import { exact, t } from "../support/i18n.ts";

test.describe("profiles", () => {
  test("follow and unfollow from a profile", async ({ as, user }) => {
    const fan = await user("fan");
    const star = await user("star");
    await fan.api("DELETE", `/accounts/${star.id}/follow`);
    const page = await as(fan);
    await page.goto(`/u/${star.username}`);
    const followers = page.getByRole("link", { name: new RegExp(t("profile.followers")) });
    const count = async () => Number((await followers.locator("b").innerText()).replace(/\D/g, ""));
    const before = await count();

    await page.getByRole("main").getByRole("button", { name: exact("common.follow") }).click();
    await expect(page.getByRole("main").getByRole("button", { name: exact("common.following") })).toBeVisible();
    await expect.poll(count).toBe(before + 1);
    await page.reload();
    await expect(page.getByRole("main").getByRole("button", { name: exact("common.following") })).toBeVisible();

    // The star sees the follower in their list
    await page.goto(`/u/${star.username}/followers`);
    await expect(page.getByRole("link", { name: new RegExp(`@${fan.username}`) }).first()).toBeVisible();

    await page.goto(`/u/${star.username}`);
    await page.getByRole("main").getByRole("button", { name: exact("common.following") }).click();
    await expect(page.getByRole("main").getByRole("button", { name: exact("common.follow") })).toBeVisible();
    await expect.poll(count).toBe(before);
  });

  test("a private account gets a follow request and approves it", async ({ as, user, uniq }) => {
    const owner = await user("privy");
    const asker = await user("asker");
    await owner.api("PATCH", `/accounts/${owner.id}/profile`, { isPrivate: false });
    await asker.api("DELETE", `/accounts/${owner.id}/follow`);
    const secret = `followers see this ${uniq("s")}`;
    await publish(owner, { text: secret });

    // The owner turns on "Private account" in Settings
    const ownerPage = await as(owner);
    await ownerPage.goto("/settings/privacy");
    const toggle = ownerPage.getByRole("switch", { name: t("settings.private") });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");

    try {
      const page = await as(asker);
      await page.goto(`/u/${owner.username}`);
      await expect(page.getByText(t("profile.private.title"))).toBeVisible();
      await expect(page.getByText(secret)).toHaveCount(0);
      await page.getByRole("main").getByRole("button", { name: exact("common.follow") }).click();
      await expect(page.getByRole("main").getByRole("button", { name: exact("follow.requested") })).toBeVisible();

      await ownerPage.goto("/settings/follow-requests");
      const row = ownerPage.locator(".account-row").filter({ hasText: `@${asker.username}` });
      await row.getByRole("button", { name: t("follow.approve") }).click();
      await expect(row).toHaveCount(0);

      await page.reload();
      await expect(page.getByRole("main").getByRole("button", { name: exact("common.following") })).toBeVisible();
      await expect(page.getByText(secret)).toBeVisible();
    } finally {
      await owner.api("PATCH", `/accounts/${owner.id}/profile`, { isPrivate: false });
      await asker.api("DELETE", `/accounts/${owner.id}/follow`);
    }
  });

  test("one's own follow lists have a Mutual tab with accounts that follow back", async ({ as, user }) => {
    const me = await user("fan");
    const friend = await user("friend");
    const stranger = await user("stranger");
    await me.api("PUT", `/accounts/${friend.id}/follow`);
    await friend.api("PUT", `/accounts/${me.id}/follow`);
    await me.api("PUT", `/accounts/${stranger.id}/follow`);
    const page = await as(me);
    await page.goto(`/u/${me.username}/following`);
    await page.getByRole("tab", { name: t("follows.mutual") }).click();
    await expect(page).toHaveURL(new RegExp(`/u/${me.username}/mutual$`));
    await expect(page.getByRole("main").getByText(`@${friend.username}`)).toBeVisible();
    await expect(page.getByRole("main").getByText(`@${stranger.username}`)).toHaveCount(0);
  });
});
