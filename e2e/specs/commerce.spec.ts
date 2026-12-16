import { expect, test } from "../support/fixtures.ts";
import { exact, t } from "../support/i18n.ts";
import { ensureCharacter, ensureCreator, stopMembership, subscribe } from "../support/seed.ts";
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

  test("an extra Character slot bought with money is permanent", async ({ as, user }) => {
    const me = await user("slotbuyer");
    const page = await as(me);
    await page.goto("/studio/slots");
    await page.getByRole("button", { name: t("slots.buyMoney", { price: "$9.99" }) }).click();
    await backFromCheckout(page, /\/studio\/slots\?order=/);
    const { extra } = await me.api<{ extra: Array<{ method: string; paidUntil: number | null }> }>("GET", "/me/character-slots");
    expect(extra.some((x) => x.method === "order" && x.paidUntil === null)).toBe(true);
    await expect(page.getByText(t("slots.permanentSlot"), { exact: true }).first()).toBeVisible();
    await expect(page.getByText(t("slots.permanentText")).first()).toBeVisible();
  });

  test("membership checkout for the Basic plan starts an auto-renewing membership", async ({ as, user, staff }) => {
    const me = await user("shopper");
    await stopMembership(me, await staff());
    const page = await as(me);
    await page.goto("/membership");
    const basic = page.getByRole("radiogroup").getByRole("radio", { name: new RegExp(`^${t("membership.tier1")}`) });
    await page.getByRole("button", { name: new RegExp(`^${t("membership.yearly")}`) }).click();
    await expect(basic).toContainText("$29.99");
    await page.getByRole("button", { name: t("membership.monthly"), exact: true }).click();
    await expect(basic).toContainText("$2.99");
    await basic.click();
    await expect(page.getByText(t("membership.autoRenew"))).toBeVisible();
    await page.getByRole("button", { name: t("membership.subscribeTier", { tier: t("membership.tier1"), price: "$2.99" }) }).click();

    await backFromCheckout(page, /\/membership\?order=/);
    await expect(page.getByRole("status")).toContainText(t("order.tierDone", { tier: t("membership.tier1") }));
    const { membership } = await me.api<{ membership: { planId: string; status: string; cancelAtEnd: boolean } | null }>("GET", "/me/subscription");
    expect(membership).toMatchObject({ planId: "basic_month", status: "active", cancelAtEnd: false });
    expect((await me.api<{ tier: number }>("GET", "/accounts/me")).tier).toBeGreaterThanOrEqual(1);
  });

  test("membership: cancel and resume, switch to yearly, renewals and a declined renewal", async ({ as, user, staff }) => {
    const me = await user("member");
    await stopMembership(me, await staff());
    await subscribe(me, "basic_month");
    await me.fresh(true);
    const page = await as(me);
    await page.goto("/membership");
    await expect(page.getByText(t("membership.renews", { date: "" }).trim()).first()).toBeVisible();

    // Board SubscribeCancel: the dialog keeps or cancels; cancelled, the row resumes
    await page.getByRole("button", { name: t("membership.cancel") }).click();
    const dialog = page.getByRole("alertdialog", { name: t("membership.cancelTitle", { tier: t("membership.tier1") }) });
    await dialog.getByRole("button", { name: t("membership.keep") }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole("button", { name: t("membership.cancel") }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: t("membership.confirmCancel") }).click();
    await expect(page.getByRole("button", { name: t("membership.resume") })).toBeVisible();
    expect((await me.api<{ membership: { cancelAtEnd: boolean } }>("GET", "/me/subscription")).membership.cancelAtEnd).toBe(true);
    await page.getByRole("button", { name: t("membership.resume") }).click();
    await expect(page.getByRole("button", { name: t("membership.cancel") })).toBeVisible();

    // A renewal adds a billing record; a declined one shows the notice until a later charge succeeds
    // The newest record, not a count: a reused test account can hold more orders than one page
    const newest = async () => (await me.api<{ items: { id: string }[] }>("GET", "/me/orders?limit=1")).items[0]?.id;
    const before = await newest();
    expect((await me.api<{ result: string }>("POST", "/payments/sandbox/renew", {})).result).toBe("renewed");
    expect(await newest()).not.toBe(before);
    await me.api("POST", "/payments/sandbox/renew", { outcome: "failed" });
    await page.reload();
    await expect(page.getByRole("alert")).toBeVisible();
    await me.api("POST", "/payments/sandbox/renew", {});
    await page.reload();
    await expect(page.getByRole("alert")).toBeHidden();

    // Switching to yearly starts now
    await page.getByRole("button", { name: new RegExp(`^${t("membership.toYearly")}`) }).click();
    await page.getByRole("alertdialog", { name: t("membership.yearlyTitle") }).getByRole("button", { name: t("membership.toYearly") }).click();
    await expect(page.getByRole("alertdialog")).toBeHidden();
    expect((await me.api<{ membership: { planId: string } }>("GET", "/me/subscription")).membership.planId).toBe("basic_year");
    await expect(page.getByRole("button", { name: new RegExp(`^${t("membership.toYearly")}`) })).toBeHidden();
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
