import { expect, test } from "../support/fixtures.ts";
import { escape, localeName, t, tZh } from "../support/i18n.ts";
import { sheet } from "../support/ui.ts";

interface MessagingPrivacy {
  dmPolicy: string;
  showOnline: boolean;
  readReceipts: boolean;
}

test.describe("settings", () => {
  test("theme: dark, light and back to system, kept after a reload", async ({ as, user }) => {
    const page = await as(await user("settler"));
    await page.goto("/settings/display");
    const html = page.locator("html");
    const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

    await page.getByRole("button", { name: t("settings.theme.dark"), exact: true }).click();
    await expect(html).toHaveAttribute("data-theme", "dark");
    const dark = await bg();
    await page.reload();
    await expect(html).toHaveAttribute("data-theme", "dark");
    await expect(page.getByRole("button", { name: t("settings.theme.dark"), exact: true })).toHaveAttribute("aria-pressed", "true");

    await page.getByRole("button", { name: t("settings.theme.light"), exact: true }).click();
    await expect(html).toHaveAttribute("data-theme", "light");
    expect(await bg()).not.toBe(dark);

    await page.getByRole("button", { name: t("settings.theme.system"), exact: true }).click();
    await expect(html).not.toHaveAttribute("data-theme", /.+/);
  });

  test("language switch to zh-CN and back to English", async ({ as, user }) => {
    const page = await as(await user("settler"));
    await page.goto("/settings/language");
    await page.getByRole("button", { name: new RegExp(escape(localeName("zh-CN"))) }).click();
    await expect(page.getByText(tZh("settings.language")).first()).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await page.reload();
    await expect(page.getByRole("navigation").getByRole("link", { name: tZh("nav.home"), exact: true })).toBeVisible();

    await page.getByRole("button", { name: new RegExp(escape(localeName("en"))) }).click();
    await expect(page.getByText(t("settings.language")).first()).toBeVisible();
    await expect(page.getByRole("navigation").getByRole("link", { name: t("nav.home"), exact: true })).toBeVisible();
  });

  test("messaging privacy: who can message me, online status and read receipts", async ({ as, user }) => {
    const me = await user("settler");
    await me.api("PUT", "/me/messaging-privacy", { dmPolicy: "everyone", showOnline: true, readReceipts: true });
    const page = await as(me);
    await page.goto("/settings/privacy");

    const receipts = page.getByRole("switch", { name: t("privacy.receipts.title") });
    await expect(receipts).toHaveAttribute("aria-checked", "true");
    await receipts.click();
    await expect(receipts).toHaveAttribute("aria-checked", "false");
    const online = page.getByRole("switch", { name: t("privacy.online.title") });
    await online.click();
    await expect(online).toHaveAttribute("aria-checked", "false");

    await page.getByRole("button", { name: new RegExp(t("privacy.dm.title")) }).click();
    await sheet(page, t("privacy.dm.title")).getByRole("button", { name: new RegExp(`^${t("privacy.dm.nobody")}`) }).click();
    await expect(page.getByRole("button", { name: new RegExp(t("privacy.dm.title")) })).toContainText(t("privacy.dm.nobody"));

    await expect.poll(() => me.api<MessagingPrivacy>("GET", "/me/messaging-privacy")).toEqual(expect.objectContaining({ dmPolicy: "nobody", showOnline: false, readReceipts: false }));
    await page.reload();
    await expect(receipts).toHaveAttribute("aria-checked", "false");

    await me.api("PUT", "/me/messaging-privacy", { dmPolicy: "everyone", showOnline: true, readReceipts: true });
  });

  test("blocked and muted accounts list: unmute from settings", async ({ as, user }) => {
    const me = await user("settler");
    const other = await user("noisy");
    await me.api("PUT", `/accounts/${other.id}/mute`);
    const page = await as(me);
    await page.goto("/settings/blocked");
    await page.getByRole("tab", { name: t("settings.muted") }).or(page.getByRole("button", { name: t("settings.muted"), exact: true })).click();
    const row = page.locator(".account-row").filter({ hasText: `@${other.username}` });
    await row.getByRole("button").last().click();
    await expect(row).toHaveCount(0);
  });
});
