import { expect, test } from "../support/fixtures.ts";
import { exact, t } from "../support/i18n.ts";
import { publish } from "../support/seed.ts";

test("a pushed page starts at the top, and back returns to where the list was", async ({ as, user, uniq }) => {
  const me = await user("scroller");
  const tag = uniq("s");
  for (let i = 0; i < 6; i++) await publish(me, { text: `${tag} ${i}` });
  const page = await as(me, { viewport: { width: 440, height: 500 } });
  await page.goto(`/u/${me.username}`);
  const target = page.getByText(`${tag} 1`);
  await target.scrollIntoViewIfNeeded();
  const scrolled = () => page.evaluate(() => Math.round(scrollY));
  const before = await scrolled();
  expect(before).toBeGreaterThan(100);
  await target.click();
  await expect(page).toHaveURL(/\/p\//);
  await expect.poll(scrolled).toBe(0);
  await page.getByRole("main").getByRole("button", { name: exact("common.back") }).first().click();
  await expect(page).toHaveURL(new RegExp(`/u/${me.username}$`));
  await expect.poll(scrolled).toBe(before);
});

test("the home feed is asked for once, before the app's code has loaded, as the signed-in person", async ({ as, user, uniq }) => {
  const page = await as(await user("scroller"));
  // The first visit refreshes the token; the reload starts from the stored one
  await Promise.all([page.waitForResponse((r) => r.url().endsWith("/feed/for-you")), page.goto("/")]);
  await publish(await user("peer"), { text: uniq("feed") });
  const feeds: Array<string | undefined> = [];
  const order: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/feed/for-you")) feeds.push(r.headers().authorization);
    if (r.url().endsWith("/feed/for-you") || r.url().includes("/src/lib/api.ts")) order.push(new URL(r.url()).pathname);
  });
  await page.reload();
  await expect(page.locator("article.post").first()).toBeVisible();
  expect(feeds).toEqual([expect.stringMatching(/^Bearer /)]);
  expect(order[0]).toBe("/api/v1/feed/for-you");
});
