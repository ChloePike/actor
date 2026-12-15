import { expect, test } from "../support/fixtures.ts";
import { exact, t } from "../support/i18n.ts";
import { sheet } from "../support/ui.ts";

test.describe("post actions", () => {
  test("like, bookmark and repost stick after a reload", async ({ as, user, uniq }) => {
    const me = await user("reader");
    const author = await user("author");
    const text = `act on me ${uniq("p")}`;
    const { id } = await author.api<{ id: string }>("POST", "/posts", { text });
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
    await expect(page.getByText(t("post.reposted", { name: me.username })).first()).toBeVisible();
    await page.getByRole("tab", { name: t("profile.tabs.bookmarks") }).or(page.getByRole("button", { name: t("profile.tabs.bookmarks") })).click();
    await expect(page.locator("article.post").filter({ hasText: text })).toBeVisible();

    // Undo all three from the post menu and the buttons
    await page.goto(`/p/${id}`);
    await post.getByRole("button", { name: exact("post.unlike") }).click();
    await expect(post.getByRole("button", { name: exact("post.like") })).toHaveAttribute("aria-pressed", "false");
    await post.getByRole("button", { name: exact("common.more") }).click();
    await sheet(page, t("post.menu")).getByRole("button", { name: t("post.unbookmark") }).click();
    await expect(post.getByRole("button", { name: exact("post.bookmark") })).toHaveAttribute("aria-pressed", "false");
    await post.getByRole("button", { name: exact("post.undoRepost") }).click();
    await sheet(page, t("post.repostMenu")).getByRole("button", { name: exact("post.undoRepost") }).click();
    await expect(post.getByRole("button", { name: exact("post.repost") })).toHaveAttribute("aria-pressed", "false");
  });

  test("menu on someone else's post: report, not interested, mute and block", async ({ as, user, uniq }) => {
    const me = await user("reader");
    const author = await user("noisy");
    const posts = await Promise.all([1, 2, 3, 4].map((i) => author.api<{ id: string }>("POST", "/posts", { text: `menu ${i} ${uniq("m")}` })));
    const page = await as(me);
    try {
      const open = async (id: string) => {
        await page.goto(`/p/${id}`);
        await page.locator("article.post").first().getByRole("button", { name: exact("common.more") }).click();
        return sheet(page, t("post.menu"));
      };

      // Report: pick a reason, submit, thanks
      let menu = await open(posts[0]!.id);
      await menu.getByRole("button", { name: t("report.action"), exact: true }).click();
      const report = sheet(page, t("report.title"));
      const submit = report.getByRole("button", { name: t("report.submit") });
      await expect(submit).toBeDisabled();
      await report.getByRole("button", { name: t("report.reason.spam") }).click();
      await expect(report.getByRole("img", { name: t("report.selected") })).toBeVisible();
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
      await expect(page.getByText(t("profile.blocking.title"))).toBeVisible();
    } finally {
      await me.api("DELETE", `/accounts/${author.id}/block`);
      await me.api("DELETE", `/accounts/${author.id}/mute`);
    }
  });

  test("own post: pin, change audience and delete", async ({ as, user, uniq }) => {
    const me = await user("reader");
    const text = `mine ${uniq("o")}`;
    const { id } = await me.api<{ id: string }>("POST", "/posts", { text });
    const page = await as(me);
    await page.goto(`/p/${id}`);
    const post = page.locator("article.post").filter({ hasText: text }).first();

    await post.getByRole("button", { name: exact("common.more") }).click();
    await sheet(page, t("post.menu")).getByRole("button", { name: t("post.pin") }).click();
    await page.goto(`/u/${me.username}`);
    const pinned = page.locator("article.post").filter({ hasText: t("post.pinned") }).first();
    await expect(pinned).toContainText(text);
    await pinned.getByRole("button", { name: exact("common.more") }).click();
    await sheet(page, t("post.menu")).getByRole("button", { name: t("post.unpin") }).click();
    await expect(page.locator("article.post").filter({ hasText: t("post.pinned") })).toHaveCount(0);

    await page.goto(`/p/${id}`);
    await post.getByRole("button", { name: exact("common.more") }).click();
    await sheet(page, t("post.menu")).getByRole("button", { name: t("post.changeVisibility") }).click();
    await sheet(page, t("compose.visibility")).getByRole("button", { name: t("compose.visibility.private") }).click();
    await expect(post.getByRole("img", { name: t("compose.visibility.private") })).toBeVisible();

    await post.getByRole("button", { name: exact("common.more") }).click();
    await sheet(page, t("post.menu")).getByRole("button", { name: exact("post.delete") }).click();
    const dialog = page.getByRole("alertdialog", { name: t("post.deleteTitle") });
    await dialog.getByRole("button", { name: exact("post.delete") }).click();
    await expect(page.getByText(t("post.gone.deleted"))).toBeVisible();
  });
});
