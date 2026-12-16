import { publish } from "../support/seed.ts";
import { ADMIN } from "../support/env.ts";
import { expect, test } from "../support/fixtures.ts";
import { exact, t } from "../support/i18n.ts";

test.describe("outbound links", () => {
  test("a posted link renders as a short /l/ link and redirects to its target", async ({ as, user, uniq }) => {
    const me = await user("writer");
    const page = await as(me);
    const word = uniq("lk");
    const target = `https://example.org/landing/${word}`;
    await page.goto("/compose");
    await page.getByPlaceholder(t("compose.placeholder")).fill(`read ${target} ${word}`);
    await page.getByRole("main").getByRole("button", { name: exact("compose.submit") }).click();
    await expect(page).toHaveURL(/\/$/);

    await page.goto(`/u/${me.username}`);
    await page.getByRole("main").getByRole("link", { name: new RegExp(word) }).first().click();
    const link = page.locator("article.post").getByRole("link", { name: target });
    await expect(link).toBeVisible();
    // The text keeps the original address; only the href goes through us. The jobs Worker shortens it shortly after publishing.
    await expect(link).toHaveText(target);
    await expect(async () => {
      await page.reload();
      await expect(link).toHaveAttribute("href", /^\/l\/[0-9A-Za-z]{7}$/, { timeout: 2_000 });
    }).toPass({ timeout: 45_000 });

    const href = (await link.getAttribute("href"))!;
    const res = await page.request.get(href, { maxRedirects: 0 });
    expect(res.status()).toBe(302);
    expect(res.headers().location).toBe(target);
  });

  test("an address typed into /l?u= asks before leaving, and a bad code is a 404 page", async ({ page }) => {
    const ask = await page.request.get(`/l?u=${encodeURIComponent("https://example.org/x")}`, { maxRedirects: 0 });
    expect(ask.status()).toBe(200);
    expect(await ask.text()).toContain("example.org");
    expect((await page.request.get(`/l?u=${encodeURIComponent("javascript:alert(1)")}`, { maxRedirects: 0 })).status()).toBe(404);
    expect((await page.request.get("/l/doesNotExist", { maxRedirects: 0 })).status()).toBe(404);
  });

  test("staff block a link in the console and /l/<code> shows the blocked page", async ({ as, user, staff, uniq, request }) => {
    const author = await user("writer");
    const host = `${uniq("blk")}.example.org`;
    const target = `https://${host}/page`;
    const { id } = await publish(author, { text: `see ${target}` });
    let short = "";
    await expect(async () => {
      const post = await author.api<{ links?: Record<string, string> }>("GET", `/posts/${id}`);
      short = post.links?.[target] ?? "";
      expect(short).toMatch(/^\/l\/[0-9A-Za-z]{7}$/);
    }).toPass({ timeout: 45_000 });

    const page = await as(await staff());
    await page.goto(`${ADMIN}/links`);
    // The list reloads once the search settles; a dialog opened before that goes with the old row
    const searched = page.waitForResponse((r) => r.url().includes("/links?") && r.url().includes(encodeURIComponent(host)));
    await page.getByPlaceholder(t("admin.links.search")).fill(host);
    await searched;
    const row = page.getByRole("row").filter({ hasText: host });
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: t("admin.links.block"), exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: t("admin.links.block"), exact: true }).click();
    await expect(row.getByRole("button", { name: t("admin.links.unblock"), exact: true })).toBeVisible();

    const res = await request.get(short, { maxRedirects: 0, headers: { "accept-language": "en" } });
    expect(res.status()).toBe(403);
    expect(await res.text()).toContain(t("links.blocked.title"));
  });
});
