import { staffSession, staffTotp } from "../support/auth.ts";
import { ADMIN, ADMIN_EMAIL } from "../support/env.ts";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";
import { ensureCharacter, ensureCreator, stopMembership, subscribe } from "../support/seed.ts";
import { uiSignIn } from "../support/ui.ts";

/** Opens the report on the post with `text` by `username` in the queue and returns its side panel. */
async function openReport(page: Page, username: string, text: string): Promise<Locator> {
  await page.goto(`${ADMIN}/moderation`);
  await expect(page.getByRole("table")).toBeVisible();
  // The queue is oldest first: load every page
  const more = page.getByRole("button", { name: t("admin.loadMore") });
  while (await more.isVisible()) {
    await Promise.all([page.waitForResponse((r) => r.url().includes("/admin/reports")), more.click()]);
  }
  // Rows show the author, not the text: open the author's newest rows until the panel shows this post
  const rows = page.getByRole("row").filter({ hasText: `@${username}` });
  const panel = page.getByRole("complementary", { name: t("admin.report.title") });
  for (let i = (await rows.count()) - 1; i >= 0; i--) {
    await rows.nth(i).click();
    await expect(panel).toBeVisible();
    if ((await panel.textContent())?.includes(text)) break;
  }
  await expect(panel).toContainText(text);
  return panel;
}

test.describe("admin console", () => {
  test("moderation queue: a takedown removes the post and closes its report", async ({ as, user, staff, uniq }) => {
    const author = await user("reportee");
    const reporter = await user("reporter");
    const text = `please review ${uniq("m")}`;
    const { id } = await author.api<{ id: string }>("POST", "/posts", { text });
    await reporter.api("POST", "/reports", { subject: "post", id, reason: "spam" });

    const page = await as(await staff());
    const panel = await openReport(page, author.username, text);
    await expect(panel).toContainText(t("report.reason.spam"));
    await expect(panel).toContainText(t("admin.report.byUser"));

    // A takedown closes the post's reports, so the report leaves the queue with it
    await panel.getByRole("button", { name: t("admin.report.takeDown") }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: t("admin.report.takeDown") }).click();
    await expect(panel).toHaveCount(0);
    await expect.poll(() => reporter.api("GET", `/posts/${id}`).then(() => "visible", () => "gone")).toBe("gone");
  });

  test("moderation queue: dismiss a report and the post stays up", async ({ as, user, staff, uniq }) => {
    const author = await user("reportee");
    const reporter = await user("reporter");
    const text = `harmless ${uniq("m")}`;
    const { id } = await author.api<{ id: string }>("POST", "/posts", { text });
    await reporter.api("POST", "/reports", { subject: "post", id, reason: "spam" });

    const page = await as(await staff());
    const panel = await openReport(page, author.username, text);
    await panel.getByRole("button", { name: t("admin.report.dismiss") }).click();
    await expect(panel).toHaveCount(0);
    await expect(page).toHaveURL(/\/moderation$/);
    await reporter.api("GET", `/posts/${id}`);
  });

  test("refunding a membership charge stops its renewal", async ({ as, user, staff }) => {
    const member = await user("refundee");
    const admin = await staff();
    await stopMembership(member, admin);
    await subscribe(member, "basic_month");
    const { items } = await member.api<{ items: Array<{ id: string; kind: string; status: string }> }>("GET", "/me/orders?limit=50");
    const order = items.find((o) => o.kind === "subscription" && o.status === "paid")!;

    const page = await as(admin);
    await page.goto(`${ADMIN}/orders?account=${member.id}`);
    await page.getByRole("row").filter({ hasText: order.id }).getByRole("button", { name: t("admin.order.refund") }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText(t("admin.order.refundRenewText"));
    await dialog.getByRole("button", { name: t("admin.order.refund") }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(async () => (await member.api<{ membership: unknown }>("GET", "/me/subscription")).membership).toBeNull();
    await expect.poll(async () => (await member.api<{ status: string }>("GET", `/me/orders/${order.id}`)).status).toBe("refunded");
  });

  test("a finance staff member sees only the finance sections", async ({ as, user, staff }) => {
    const clerk = await user("ledger");
    const admin = await staff();
    await admin.api("PUT", "/admin/staff", { account: clerk.id, role: "finance" });
    try {
      const page = await as(await staffSession(clerk.email));
      await page.goto(`${ADMIN}/moderation`);
      // Pages outside the role fall back to the first one it holds
      await expect(page).toHaveURL(/\/dashboard$/);
      const nav = page.getByRole("navigation", { name: t("admin.title") });
      for (const key of ["admin.nav.dashboard", "admin.nav.inbox", "admin.nav.accounts", "admin.group.orders", "admin.group.pricing", "admin.group.payouts", "admin.nav.boosts"] as const) {
        await expect(nav.getByRole("link", { name: t(key), exact: true })).toBeVisible();
      }
      for (const key of ["admin.nav.characters", "admin.nav.content", "admin.nav.moderation", "admin.nav.costs", "admin.nav.system"] as const) {
        await expect(nav.getByRole("link", { name: t(key), exact: true })).toHaveCount(0);
      }
      await expect(nav.getByText(t("admin.role.finance"), { exact: true })).toBeVisible();
      await nav.getByRole("link", { name: t("admin.group.orders"), exact: true }).click();
      await expect(page).toHaveURL(/\/orders$/);
      // The group's chips hold only pages of the role: orders and subscriptions, not plans of another group
      const chips = page.getByRole("navigation", { name: t("admin.group.orders") });
      await expect(chips.getByRole("link")).toHaveText([t("admin.nav.orders"), t("admin.nav.subscriptions")]);
      await chips.getByRole("link", { name: t("admin.nav.subscriptions") }).click();
      await expect(page).toHaveURL(/\/subscriptions$/);
    } finally {
      await admin.api("PUT", "/admin/staff", { account: clerk.id, role: null });
    }
  });

  test("drama list: search by title or @operator, dismiss a series' reports together", async ({ as, user, staff, uniq }) => {
    const maker = await user("maker");
    const fan = await user("reporter");
    await ensureCreator(maker, await staff());
    const character = await ensureCharacter(maker, "free", "Chatty");
    const title = `Harbor ${uniq("s")}`;
    const { id } = await maker.api<{ id: string }>("POST", "/drama/series", { title, synopsis: "", leadCharacterId: character.id, pricing: { mode: "free" }, status: "ongoing" });
    await fan.api("POST", "/reports", { subject: "series", id, reason: "spam" });

    const page = await as(await staff());
    await page.goto(`${ADMIN}/drama`);
    await page.getByRole("searchbox").fill(title);
    await expect(page.getByRole("row").filter({ hasText: title })).toHaveCount(1);
    await page.getByRole("searchbox").fill(`@${maker.username}`);
    await expect(page.getByRole("row").filter({ hasText: title })).toHaveCount(1);

    await page.getByRole("button", { name: t("admin.drama.reported") }).click();
    const row = page.getByRole("row").filter({ hasText: title });
    await row.getByRole("button", { name: t("admin.drama.dismiss") }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: t("admin.drama.dismiss") }).click();
    await expect(row).toHaveCount(0);
  });

  // Last, so the resend cooldown of its code does not hold up the API sign-in of the staff session above
  test("staff sign in with an emailed code and sign out", async ({ page, staff }) => {
    // The API session enrols the authenticator the console then asks for
    await staff();
    await uiSignIn(page, ADMIN_EMAIL, `${ADMIN}/login`);
    await page.getByLabel(t("admin.2fa.code")).fill(await staffTotp(ADMIN_EMAIL));
    await page.getByRole("button", { name: t("login.verify"), exact: true }).click();
    const nav = page.getByRole("navigation", { name: t("admin.title") });
    await expect(nav.getByRole("link", { name: t("admin.nav.moderation"), exact: true })).toBeVisible();
    await expect(nav.getByText(t("admin.role.admin"), { exact: true })).toBeVisible();
    await page.getByRole("button", { name: t("admin.signOut") }).click();
    await expect(page.getByRole("heading", { name: t("admin.login.title") })).toBeVisible();
  });
});
