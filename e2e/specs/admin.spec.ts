import { emailOf, staffSession } from "../support/auth.ts";
import { ADMIN, ADMIN_EMAIL } from "../support/env.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";
import { uiSignIn } from "../support/ui.ts";

test.describe("admin console", () => {
  test("moderation queue: take down a reported post and mark the report handled", async ({ as, user, staff, uniq }) => {
    const author = await user("reportee");
    const reporter = await user("reporter");
    const text = `please review ${uniq("m")}`;
    const { id } = await author.api<{ id: string }>("POST", "/posts", { text });
    await reporter.api("POST", "/reports", { subject: "post", id, reason: "spam" });

    const page = await as(await staff());
    await page.goto(`${ADMIN}/moderation`);
    // The queue is oldest first: page through until the new report shows up
    const card = page.locator("article.adm-card").filter({ hasText: text });
    const more = page.getByRole("button", { name: t("admin.loadMore") });
    for (let i = 0; i < 50 && !(await card.isVisible()); i++) {
      await expect(card.or(more).first()).toBeVisible();
      if (await card.isVisible()) break;
      await more.click();
      await expect(more).toBeEnabled();
    }
    await expect(card).toBeVisible();
    await expect(card).toContainText(t("report.reason.spam"));
    await expect(card).toContainText(`@${author.username}`);

    await card.getByRole("button", { name: t("admin.content.remove") }).click();
    await expect(card.getByText(t("admin.report.removed"), { exact: true })).toBeVisible();
    await expect(card.getByRole("button", { name: t("admin.content.restore") })).toBeVisible();
    // Taken down: the post is gone for everyone
    await expect.poll(() => reporter.api("GET", `/posts/${id}`).then(() => "visible", () => "gone")).toBe("gone");

    await card.getByRole("button", { name: t("admin.report.resolve") }).click();
    await expect(card).toHaveCount(0);
  });

  test("a finance staff member sees only the finance sections", async ({ as, user, staff }) => {
    const clerk = await user("ledger");
    const admin = await staff();
    await admin.api("PUT", "/admin/staff", { account: clerk.id, role: "finance" });
    try {
      const page = await as(await staffSession(emailOf("ledger")));
      await page.goto(`${ADMIN}/moderation`);
      // Sections outside the role redirect to the first one it holds
      await expect(page).toHaveURL(/\/dashboard$/);
      const nav = page.getByRole("navigation");
      for (const key of ["dashboard", "orders", "subscriptions", "payouts", "tips", "plans", "accounts"] as const) {
        await expect(nav.getByRole("link", { name: t(`admin.nav.${key}`) })).toBeVisible();
      }
      for (const key of ["moderation", "content", "config", "audit", "creators", "oidc"] as const) {
        await expect(nav.getByRole("link", { name: t(`admin.nav.${key}`) })).toHaveCount(0);
      }
      await expect(page.getByText(t("admin.role.finance"), { exact: true })).toBeVisible();
      await nav.getByRole("link", { name: t("admin.nav.orders") }).click();
      await expect(page).toHaveURL(/\/orders$/);
      await expect(page.getByRole("heading", { name: t("admin.nav.orders") })).toBeVisible();
    } finally {
      await admin.api("PUT", "/admin/staff", { account: clerk.id, role: null });
    }
  });

  // Last, so the resend cooldown of its code does not hold up the API sign-in of the staff session above
  test("staff sign in with an emailed code and sign out", async ({ page }) => {
    await uiSignIn(page, ADMIN_EMAIL, `${ADMIN}/login`);
    const nav = page.getByRole("navigation");
    await expect(nav.getByRole("link", { name: t("admin.nav.moderation") })).toBeVisible();
    await expect(page.getByText(t("admin.role.admin"), { exact: true })).toBeVisible();
    await page.getByRole("button", { name: t("admin.signOut") }).click();
    await expect(page.getByRole("heading", { name: t("admin.login.title") })).toBeVisible();
  });
});
