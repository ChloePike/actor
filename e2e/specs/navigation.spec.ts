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

test("content seen before shows without the network; resting on a link fetches it; signing out forgets it", async ({ as, user, uniq }) => {
  const me = await user("reader");
  const text = uniq("kept");
  const { id } = await publish(me, { text });
  const page = await as(me);
  const asked: string[] = [];
  page.on("request", (r) => asked.push(new URL(r.url()).pathname));
  await page.goto(`/u/${me.username}`);
  const entries = () =>
    page.evaluate(async () => (await indexedDB.databases()).length === 0 ? [] : new Promise<string[]>((resolve) => {
      const r = indexedDB.open("content", 1);
      r.onsuccess = () => {
        const all = r.result.transaction("entries").objectStore("entries").getAllKeys();
        all.onsuccess = () => (r.result.close(), resolve(all.result as string[]));
      };
    }));
  await page.getByRole("main").locator(`a[href="/p/${id}"]`).first().hover();
  await expect.poll(() => asked.includes(`/api/v1/posts/${id}`)).toBe(true);
  await page.getByText(text).click();
  await expect(page).toHaveURL(new RegExp(`/p/${id}$`));
  await expect.poll(entries).toContain(JSON.stringify(["post", id]));

  await page.route(`**/api/v1/posts/${id}*`, (r) => r.abort());
  await page.reload();
  await expect(page.getByRole("main").getByText(text)).toBeVisible();

  await page.goto("/settings");
  await page.getByText(exact("settings.logout")).first().click();
  await page.getByRole("button", { name: exact("settings.logoutConfirm") }).last().click();
  await expect.poll(entries).not.toContain(JSON.stringify(["post", id]));
});
