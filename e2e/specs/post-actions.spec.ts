import { expect, test } from "../support/fixtures.ts";
import { exact, t } from "../support/i18n.ts";
import { ensurePoints, libraryImage, publish } from "../support/seed.ts";
import { sheet } from "../support/ui.ts";

test.describe("post actions", () => {
  test("like, bookmark and repost stick after a reload", async ({ as, user, uniq }) => {
    const me = await user("reader");
    const author = await user("author");
    const text = `act on me ${uniq("p")}`;
    const { id } = await publish(author, { text });
    const page = await as(me);
    await page.goto(`/p/${id}`);
    const post = page.locator("article.post").filter({ hasText: text }).first();

    await post.getByRole("button", { name: exact("post.like") }).click();
    await expect(post.getByRole("button", { name: exact("post.unlike") })).toHaveAttribute("aria-pressed", "true");
    await expect(post.getByRole("button", { name: exact("post.unlike") })).toContainText("1");

    await post.getByRole("button", { name: exact("post.bookmark") }).click();
    await expect(post.getByRole("button", { name: exact("post.bookmark") })).toHaveAttribute("aria-pressed", "true");

    await post.getByRole("button", { name: exact("post.repost") }).click();
    await sheet(page, t("post.repostMenu")).getByRole("button", { name: exact("post.repost") }).click();
    await expect(post.getByRole("button", { name: exact("post.undoRepost") })).toHaveAttribute("aria-pressed", "true");

    await page.reload();
    await expect(post.getByRole("button", { name: exact("post.unlike") })).toHaveAttribute("aria-pressed", "true");
    await expect(post.getByRole("button", { name: exact("post.bookmark") })).toHaveAttribute("aria-pressed", "true");
    await expect(post.getByRole("button", { name: exact("post.undoRepost") })).toHaveAttribute("aria-pressed", "true");

    // The repost shows on the reader's profile, the bookmark under the Bookmarks tab
    await page.goto(`/u/${me.username}`);
    await expect(page.locator("article.post").filter({ hasText: text })).toBeVisible();
    await page.getByRole("tab", { name: t("profile.tabs.bookmarks") }).click();
    await expect(page.locator("article.post").filter({ hasText: text })).toBeVisible();

    // Undo all three from the post menu and the buttons
    await page.goto(`/p/${id}`);
    await post.getByRole("button", { name: exact("post.unlike") }).click();
    await expect(post.getByRole("button", { name: exact("post.like") })).toHaveAttribute("aria-pressed", "false");
    await page.getByRole("main").getByRole("button", { name: exact("common.more") }).first().click();
    await sheet(page, t("post.menu")).getByRole("button", { name: t("post.unbookmark") }).click();
    await expect(post.getByRole("button", { name: exact("post.bookmark") })).toHaveAttribute("aria-pressed", "false");
    await post.getByRole("button", { name: exact("post.undoRepost") }).click();
    await sheet(page, t("post.repostMenu")).getByRole("button", { name: exact("post.undoRepost") }).click();
    await expect(post.getByRole("button", { name: exact("post.repost") })).toHaveAttribute("aria-pressed", "false");
  });

  test("menu on someone else's post: report, not interested, mute and block", async ({ as, user, uniq }) => {
    const me = await user("reader");
    // A new author each run: the four posts would otherwise use up a shared account's hourly post limit
    const author = await user(uniq("noisy"));
    const posts = await Promise.all([1, 2, 3, 4].map((i) => publish(author, { text: `menu ${i} ${uniq("m")}` })));
    const page = await as(me);
    try {
      const open = async (id: string) => {
        await page.goto(`/p/${id}`);
        // On a post's page its menu sits in the page header
        await page.getByRole("main").getByRole("button", { name: exact("common.more") }).first().click();
        return sheet(page, t("post.menu"));
      };

      // Report: pick a reason, submit, thanks
      let menu = await open(posts[0]!.id);
      await menu.getByRole("button", { name: t("report.action"), exact: true }).click();
      const report = sheet(page, t("report.title.post"));
      const submit = report.getByRole("button", { name: t("report.submit") });
      await expect(submit).toBeDisabled();
      await report.getByRole("radio", { name: t("report.reason.spam") }).click();
      await expect(report.getByRole("radio", { name: t("report.reason.spam") })).toHaveAttribute("aria-checked", "true");
      await submit.click();
      const thanks = sheet(page, t("report.done"));
      await expect(thanks).toBeVisible();
      await thanks.getByRole("button", { name: t("common.close") }).click();
      await expect(thanks).toBeHidden();

      menu = await open(posts[1]!.id);
      await menu.getByRole("button", { name: t("post.notInterested") }).click();
      await expect(page.getByText(t("post.gone.notInterested"))).toBeVisible();

      menu = await open(posts[2]!.id);
      await menu.getByRole("button", { name: t("post.muteAuthor", { username: author.username }) }).click();
      await expect(page.getByText(t("post.gone.muted", { username: author.username }))).toBeVisible();

      menu = await open(posts[3]!.id);
      await menu.getByRole("button", { name: t("post.blockAuthor", { username: author.username }) }).click();
      const confirm = page.getByRole("alertdialog", { name: t("post.blockAuthor", { username: author.username }) });
      await confirm.getByRole("button", { name: t("common.cancel") }).click();
      await expect(confirm).toBeHidden();
      menu = await open(posts[3]!.id);
      await menu.getByRole("button", { name: t("post.blockAuthor", { username: author.username }) }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: exact("profile.block") }).click();
      await expect(page.getByText(t("post.gone.blocked", { username: author.username }))).toBeVisible();

      // A blocked author's profile says so
      await page.goto(`/u/${author.username}`);
      await expect(page.getByText(t("profile.blocking.title", { username: author.username }))).toBeVisible();
    } finally {
      await me.api("DELETE", `/accounts/${author.id}/block`);
      await me.api("DELETE", `/accounts/${author.id}/mute`);
    }
  });

  test("own post: pin, change audience and delete", async ({ as, user, uniq }) => {
    const me = await user("reader");
    const text = `mine ${uniq("o")}`;
    const { id } = await publish(me, { text });
    const page = await as(me);
    await page.goto(`/p/${id}`);
    const post = page.locator("article.post").filter({ hasText: text }).first();

    const more = page.getByRole("main").getByRole("button", { name: exact("common.more") }).first();
    await more.click();
    // Leaving the page at once would cancel the request
    const pinSaved = () => page.waitForResponse((r) => r.url().includes("/pin"));
    await Promise.all([pinSaved(), sheet(page, t("post.menu")).getByRole("button", { name: t("post.pin") }).click()]);
    // The profile marks the pinned post and puts it first
    await page.goto(`/u/${me.username}`);
    const card = page.locator("article.post").filter({ hasText: text });
    await expect(card.getByText(t("post.pinned"))).toBeVisible();
    await expect(page.locator("article.post").first()).toContainText(text);
    await card.getByText(text).click();
    await expect(page).toHaveURL(/\/p\//);
    await more.click();
    await Promise.all([pinSaved(), sheet(page, t("post.menu")).getByRole("button", { name: t("post.unpin") }).click()]);
    await page.goto(`/u/${me.username}`);
    await expect(card).toBeVisible();
    await expect(card.getByText(t("post.pinned"))).toHaveCount(0);

    await page.goto(`/p/${id}`);
    await more.click();
    await sheet(page, t("post.menu")).getByRole("button", { name: t("post.changeVisibility") }).click();
    await sheet(page, t("compose.visibility")).getByRole("button", { name: t("compose.visibility.private") }).click();
    await expect(post.getByRole("img", { name: t("compose.visibility.private") })).toBeVisible();

    await more.click();
    await sheet(page, t("post.menu")).getByRole("button", { name: exact("post.delete") }).click();
    const dialog = page.getByRole("alertdialog", { name: t("post.deleteTitle") });
    await dialog.getByRole("button", { name: exact("post.delete") }).click();
    await expect(page.getByText(t("post.gone.deleted"))).toBeVisible();
  });

  test("a tap on a picture opens the viewer, a double-tap likes the post", async ({ as, user, uniq }) => {
    const me = await user("reader");
    const author = await user("pictured");
    await ensurePoints(author, 10);
    const text = `picture ${uniq("p")}`;
    const { id } = await publish(author, { text, media: [{ key: await libraryImage(author), kind: "image", width: 1, height: 1 }] });
    const page = await as(me);
    await page.goto(`/p/${id}`);
    const post = page.locator("article.post").filter({ hasText: text }).first();
    const picture = post.locator(".post__media img").first();

    await picture.click();
    const viewer = page.getByRole("dialog", { name: t("post.imageViewer") });
    await expect(viewer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(viewer).toBeHidden();

    await picture.dblclick();
    await expect(post.getByRole("button", { name: exact("post.unlike") })).toHaveAttribute("aria-pressed", "true");
    await expect(viewer).toBeHidden();
    await post.getByRole("button", { name: exact("post.unlike") }).click();
    await expect(post.getByRole("button", { name: exact("post.like") })).toHaveAttribute("aria-pressed", "false");
  });
});
