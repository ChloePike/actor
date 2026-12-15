import { expect, test } from "../support/fixtures.ts";
import { exact, t } from "../support/i18n.ts";
import { ensureCharacter, ensureCreator } from "../support/seed.ts";
import { backFromCheckout } from "../support/ui.ts";

test.describe("commerce and creator tools", () => {
  test("points top-up through the sandbox checkout", async ({ as, user }) => {
    const me = await user("shopper");
    const { balance } = await me.api<{ balance: number }>("GET", "/me/points");
    const page = await as(me);
    await page.goto("/points");
    const packs = page.getByRole("radiogroup", { name: t("points.topup") }).getByRole("radio");
    // The middle pack is preselected; pick the first one (500 points)
    await expect(packs.nth(1)).toHaveAttribute("aria-checked", "true");
    await packs.first().click();
    await expect(packs.first()).toHaveAttribute("aria-checked", "true");
    await page.getByRole("button", { name: t("points.topupFor", { price: "$4.99" }) }).click();

    // The sandbox settles at once and sends the browser back with ?order=
    await backFromCheckout(page, /\/points\?order=/);
    await expect(page.getByRole("status").filter({ hasText: t("order.pointsDone", { n: 500 }) })).toBeVisible();
    await expect.poll(async () => (await me.api<{ balance: number }>("GET", "/me/points")).balance).toBe(balance + 500);
    await expect(page.getByRole("status")).toContainText(t("order.pointsBalance", { n: (balance + 500).toLocaleString("en-US") }));
  });

  test("membership checkout for the Basic plan", async ({ as, user }) => {
    const me = await user("shopper");
    const before = (await me.api<{ items: unknown[] }>("GET", "/me/subscriptions")).items.length;
    const page = await as(me);
    await page.goto("/membership");
    const basic = page.getByRole("radiogroup").getByRole("radio", { name: new RegExp(`^${t("membership.tier1")}`) });
    await page.getByRole("button", { name: new RegExp(`^${t("membership.yearly")}`) }).click();
    await expect(basic).toContainText("$29.99");
    await page.getByRole("button", { name: t("membership.monthly"), exact: true }).click();
    await expect(basic).toContainText("$2.99");
    await basic.click();
    await page.getByRole("button", { name: t("membership.subscribeTier", { tier: t("membership.tier1"), price: "$2.99" }) }).click();

    await backFromCheckout(page, /\/membership\?order=/);
    await expect(page.getByRole("status")).toContainText(t("order.tierDone", { tier: t("membership.tier1") }));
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
    const character = await ensureCharacter(maker, "free", "Chatty");
    // A follower each, so the dashboards have numbers instead of their empty state
    await outsider.api("PUT", `/accounts/${maker.id}/follow`);
    await outsider.api("PUT", `/accounts/${character.id}/follow`);
    page = await as(maker);
    await page.goto("/creator");
    await expect(page.getByText(t("creator.joined.month"))).toBeVisible();
    await page.getByRole("button", { name: t("analytics.title") }).click();
    await expect(page).toHaveURL(/\/analytics$/);
    for (const key of ["analytics.followers", "analytics.interactions", "analytics.revenue", "analytics.spent"] as const) {
      await expect(page.locator(".stat__label").filter({ hasText: exact(key) })).toBeVisible();
    }
    await page.getByRole("button", { name: t("analytics.days", { n: 30 }), exact: true }).click();
    await expect(page.getByText(t("analytics.daily"))).toBeVisible();

    // A Character's dashboard adds its chats
    await page.goto(`/studio/${character.id}/analytics`);
    await expect(page.locator(".stat__label").filter({ hasText: exact("analytics.chats") })).toBeVisible();
  });

  test("wallet: income and withdrawal tabs, withdraw on its own screen", async ({ as, user, staff }) => {
    const maker = await user("maker");
    await ensureCreator(maker, await staff());
    const page = await as(maker);
    await page.goto("/wallet");
    const tabs = page.getByRole("tablist");
    await expect(tabs.getByRole("tab", { name: t("wallet.tab.income") })).toHaveAttribute("aria-selected", "true");
    await tabs.getByRole("tab", { name: t("wallet.tab.records") }).click();
    await expect(page).toHaveURL(/\/wallet\?tab=records$/);
    await page.reload();
    await expect(page.getByRole("tablist").getByRole("tab", { name: t("wallet.tab.records") })).toHaveAttribute("aria-selected", "true");
    await page.goto("/wallet/withdraw");
    await expect(page.getByRole("main").getByText(t("wallet.withdraw"), { exact: true }).first()).toBeVisible();
  });
});
