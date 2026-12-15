import { expect, test } from "../support/fixtures.ts";
import { exact, t } from "../support/i18n.ts";
import { ensureCharacter, ensureCreator } from "../support/seed.ts";

test.describe("commerce and creator tools", () => {
  test("points top-up through the sandbox checkout", async ({ as, user }) => {
    const me = await user("shopper");
    const { balance } = await me.api<{ balance: number }>("GET", "/me/points");
    const page = await as(me);
    await page.goto("/points");
    const packs = page.locator("button.option-card");
    await expect(packs.first()).toBeVisible();
    // The middle pack is preselected; pick the first one (500 points)
    await packs.first().click();
    await expect(packs.first()).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: t("points.topupFor", { price: "$4.99" }) }).click();

    // The sandbox settles at once and sends the browser back with ?order=
    await expect(page).toHaveURL(/\/points\?order=/);
    await expect(page.getByRole("status").filter({ hasText: t("order.paid") })).toBeVisible();
    await expect.poll(async () => (await me.api<{ balance: number }>("GET", "/me/points")).balance).toBe(balance + 500);
    await expect(page.getByText((balance + 500).toLocaleString("en-US")).first()).toBeVisible();
  });

  test("membership checkout for the Basic plan", async ({ as, user }) => {
    const me = await user("shopper");
    const before = (await me.api<{ items: unknown[] }>("GET", "/me/subscriptions")).items.length;
    const page = await as(me);
    await page.goto("/membership");
    await page.getByRole("tab", { name: t("membership.yearly") }).or(page.getByRole("button", { name: t("membership.yearly"), exact: true })).click();
    await expect(page.getByRole("button", { name: t("membership.subscribe", { price: "$29.99" }) })).toBeVisible();
    await page.getByRole("tab", { name: t("membership.monthly") }).or(page.getByRole("button", { name: t("membership.monthly"), exact: true })).click();
    await page.getByRole("button", { name: t("membership.subscribe", { price: "$2.99" }) }).click();

    await expect(page).toHaveURL(/\/membership\?order=/);
    await expect(page.getByRole("status").filter({ hasText: t("order.paid") })).toBeVisible();
    await expect(page.getByText(exact("membership.current"))).toBeVisible();
    expect((await me.api<{ items: unknown[] }>("GET", "/me/subscriptions")).items.length).toBe(before + 1);
    expect((await me.api<{ tier: number }>("GET", "/accounts/me")).tier).toBeGreaterThanOrEqual(1);
  });

  test("creator program page and creator dashboard", async ({ as, user, staff }) => {
    // Not a creator: requirements are listed and Apply is not offered
    const outsider = await user("shopper");
    let page = await as(outsider);
    await page.goto("/creator");
    await expect(page.getByText(t("creator.check.followers"))).toBeVisible();
    await expect(page.getByText(t("creator.notEligibleHint"))).toBeVisible();
    await page.close();

    const maker = await user("maker");
    await ensureCreator(maker, await staff());
    const character = await ensureCharacter(maker, "e2e_chat_free", "Chatty");
    page = await as(maker);
    await page.goto("/creator");
    await expect(page.getByText(t("creator.joined.title"))).toBeVisible();
    await page.getByRole("button", { name: t("analytics.title") }).click();
    await expect(page).toHaveURL(/\/analytics$/);
    for (const key of ["analytics.followers", "analytics.interactions", "analytics.revenue", "analytics.spent"] as const) {
      await expect(page.locator(".stat__label").filter({ hasText: exact(key) })).toBeVisible();
    }
    await page.getByRole("tab", { name: t("analytics.days", { n: 30 }) }).or(page.getByRole("button", { name: t("analytics.days", { n: 30 }), exact: true })).click();
    await expect(page.getByText(t("analytics.daily"))).toBeVisible();

    // A Character's dashboard adds its chats
    await page.goto(`/studio/${character.id}/analytics`);
    await expect(page.locator(".stat__label").filter({ hasText: exact("analytics.chats") })).toBeVisible();
  });
});
