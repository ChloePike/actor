import { emailOf } from "../support/auth.ts";
import { RUN } from "../support/env.ts";
import { expect, test } from "../support/fixtures.ts";
import { exact, t } from "../support/i18n.ts";
import { uiSignIn } from "../support/ui.ts";

test("sign up with birthday and username rules, then pick interests and follows", async ({ page, user }) => {
  // An existing account, so its username is taken
  const taken = await user("peer");
  const email = emailOf(`signup${RUN}`);
  const username = `e2e_su${RUN}`;

  await uiSignIn(page, email);
  await expect(page).toHaveURL(/\/signup$/);
  await expect(page.getByRole("heading", { name: t("signup.title") })).toBeVisible();

  const done = page.getByRole("button", { name: t("signup.submit") });
  const usernameField = page.getByLabel(t("signup.username"));
  await page.getByLabel(t("signup.displayName"), { exact: true }).fill("E2E Newcomer");

  // Username rules: must start with a letter, 4-32 characters; typing is lower-cased
  await usernameField.fill("1ab");
  await expect(page.getByText(t("username.invalid"))).toBeVisible();
  await expect(done).toBeDisabled();
  await usernameField.fill("ABC");
  await expect(usernameField).toHaveValue("abc");
  await expect(page.getByText(t("username.invalid"))).toBeVisible();

  // Under the minimum age (13 by default)
  const young = new Date();
  young.setFullYear(young.getFullYear() - 8);
  await page.getByLabel(t("signup.birthday")).fill(young.toISOString().slice(0, 10));
  await usernameField.fill(username);
  await expect(page.getByText(t("username.invalid"))).toBeHidden();
  await done.click();
  await expect(page.getByText(t("error.age_restricted"))).toBeVisible();

  // A taken username comes back as a conflict
  await page.getByLabel(t("signup.birthday")).fill("1996-04-12");
  await usernameField.fill(taken.username);
  await done.click();
  await expect(page.getByText(t("error.conflict"))).toBeVisible();

  await usernameField.fill(username);
  await done.click();

  // Onboarding: interests (at least 3, or all when fewer exist)
  await expect(page).toHaveURL(/\/welcome\/interests$/);
  await expect(page.getByRole("heading", { name: t("onboarding.interests.title") })).toBeVisible();
  const next = page.getByRole("button", { name: t("onboarding.next") });
  const chips = page.locator("button.sui-chip");
  // Wait for the topics (or the empty state) to load before counting
  await expect(chips.first().or(page.getByText(t("onboarding.interests.empty")))).toBeVisible();
  const n = await chips.count();
  if (n >= 3) await expect(next).toBeDisabled();
  for (let i = 0; i < Math.min(3, n); i++) {
    await chips.nth(i).click();
    await expect(chips.nth(i)).toHaveAttribute("aria-pressed", "true");
  }
  await expect(next).toBeEnabled();
  await next.click();

  // Follows: suggestions with a follow button each
  await expect(page).toHaveURL(/\/welcome\/follow$/);
  await expect(page.getByRole("heading", { name: t("onboarding.follows.title") })).toBeVisible();
  const follow = page.getByRole("button", { name: exact("common.follow") }).first();
  if (await follow.isVisible()) {
    const before = await page.getByRole("button", { name: exact("common.follow") }).count();
    await follow.click();
    await expect(page.getByRole("button", { name: exact("common.follow") })).toHaveCount(before - 1);
  }
  await page.getByRole("button", { name: t("onboarding.done") }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText(`@${username}`).first()).toBeVisible();

  // The picked interests were saved: Settings shows them selected
  await page.goto("/settings/interests");
  await expect(page.locator("button.sui-chip[aria-pressed=true]")).toHaveCount(Math.min(3, n));
});

test("sign-in screen validates the code step", async ({ page }) => {
  await page.goto("/login");
  const send = page.getByRole("button", { name: t("login.sendCode") });
  await expect(send).toBeDisabled();
  await page.getByLabel(t("login.email")).fill(emailOf("peer"));
  await expect(send).toBeEnabled();
});
