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

  // Step 1, birthday on a wheel (starts 25 years back; arrow keys move a column). Under the minimum age (13 by
  // default) the next step is a dead end with a way back.
  await expect(page.getByRole("heading", { name: t("signup.birthdayTitle") })).toBeVisible();
  const year = page.getByRole("spinbutton", { name: t("signup.wheel.yearLabel") });
  const thisYear = new Date().getFullYear();
  await expect(year).toHaveAttribute("aria-valuetext", t("signup.wheel.year", { n: thisYear - 25 }));
  for (let i = 0; i < 17; i++) await year.press("ArrowDown");
  await expect(year).toHaveAttribute("aria-valuetext", t("signup.wheel.year", { n: thisYear - 8 }));
  const next = page.getByRole("button", { name: t("onboarding.next") });
  await next.click();
  await expect(page.getByText(t("signup.blocked.title"))).toBeVisible();
  await page.getByRole("main").getByRole("button", { name: exact("common.back") }).filter({ hasText: t("common.back") }).click();
  for (let i = 0; i < 17; i++) await year.press("ArrowUp");
  const month = page.getByRole("spinbutton", { name: t("signup.wheel.monthLabel") });
  for (let i = 0; i < 3; i++) await month.press("ArrowDown");
  await expect(month).toHaveAttribute("aria-valuetext", t("signup.wheel.month", { n: 4 }));
  await next.click();

  // Step 2, names. Username rules: a letter first, 4-32 characters; typing is lower-cased.
  await expect(page.getByRole("heading", { name: t("signup.nameTitle") })).toBeVisible();
  const usernameField = page.getByLabel(t("signup.username"));
  await expect(next).toBeDisabled();
  await page.getByLabel(t("signup.displayName")).fill("E2E Newcomer");
  await usernameField.fill("1ab");
  await expect(page.getByText(t("username.invalid"))).toBeVisible();
  await expect(next).toBeDisabled();
  await usernameField.fill("ABC");
  await expect(usernameField).toHaveValue("abc");
  await expect(page.getByText(t("username.invalid"))).toBeVisible();

  // A taken username comes back as a conflict
  await usernameField.fill(taken.username);
  await next.click();
  await expect(page.getByText(t("error.conflict"))).toBeVisible();

  await usernameField.fill(username);
  await expect(page.getByText(`@${username}`)).toBeVisible();
  await next.click();

  // Onboarding: interests (at least 3, or all when fewer exist)
  await expect(page).toHaveURL(/\/welcome\/interests$/);
  await expect(page.getByRole("heading", { name: t("onboarding.interests.title") })).toBeVisible();
  const chips = page.locator(".onb-topics button");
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

test("sign-in screen: sending a code needs an email address", async ({ page }) => {
  await page.goto("/login");
  const send = page.getByRole("button", { name: t("login.next"), exact: true });
  await expect(send).toBeDisabled();
  await page.getByLabel(t("login.email")).fill("not-an-email");
  await expect(send).toBeDisabled();
  await page.getByLabel(t("login.email")).fill(emailOf("peer"));
  await expect(send).toBeEnabled();
});

test("a reload keeps the session, and /login sends a signed-in person on", async ({ as, user }) => {
  const me = await user("peer");
  const page = await as(me);
  const account = page.getByRole("button", { name: t("switch.title") });
  await page.goto("/");
  await expect(account).toBeVisible();
  // Within the access token's life the page starts from the stored token, with no refresh call
  let refreshes = 0;
  page.on("request", (r) => void (r.url().endsWith("/auth/refresh") && refreshes++));
  await page.reload();
  await expect(account).toBeVisible();
  expect(refreshes).toBe(0);
  await page.goto("/login?next=%2Fsettings");
  await expect(page).toHaveURL(/\/settings$/);
});

test("a server error on refresh does not sign the person out", async ({ as, user }) => {
  const me = await user("peer");
  const page = await as(me);
  let failed = 0;
  await page.route("**/api/v1/auth/refresh", (r) => (failed++ < 1 ? r.fulfill({ status: 503, body: "" }) : r.continue()));
  await page.goto("/");
  await expect(page.getByRole("button", { name: t("switch.title") })).toBeVisible();
});
