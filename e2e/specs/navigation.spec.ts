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
