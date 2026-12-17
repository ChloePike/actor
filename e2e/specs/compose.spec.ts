import { publish, until } from "../support/seed.ts";
import { expect, test } from "../support/fixtures.ts";
import { exact, t } from "../support/i18n.ts";
import { png, sheet } from "../support/ui.ts";

test.describe("composer", () => {
  test("image editor crops to 1:1 and applies a filter before upload", async ({ as, user }) => {
    const me = await user("writer");
    const page = await as(me);
    await page.goto("/compose");
    await page.locator("input[type=file]").setInputFiles({ name: "wide.png", mimeType: "image/png", buffer: png(320, 180) });
    const preview = page.locator('img[src^="blob:"]').first();
    await expect(page.getByRole("button", { name: t("compose.removeImage") })).toBeVisible();
    await page.getByRole("button", { name: t("editor.open") }).click();

    const editor = sheet(page, t("editor.title"));
    await expect(editor.locator("canvas")).toBeVisible();
    await editor.getByRole("button", { name: "1:1", exact: true }).click();
    await expect(editor.getByRole("button", { name: "1:1", exact: true })).toHaveAttribute("aria-pressed", "true");
    await editor.getByRole("button", { name: t("editor.filter.mono"), exact: true }).click();
    await expect(editor.getByRole("button", { name: t("editor.filter.mono"), exact: true })).toHaveAttribute("aria-pressed", "true");
    // The zoom slider changes the crop too
    await editor.getByRole("slider").fill("1.5");
    await editor.getByRole("button", { name: t("editor.done"), exact: true }).click();
    await expect(editor).toBeHidden();

    // The picked image was replaced by the edited, square one
    await expect.poll(async () => preview.evaluate((img: HTMLImageElement) => (img.complete && img.naturalWidth ? img.naturalWidth / img.naturalHeight : 0))).toBeCloseTo(1, 2);

    // Esc on a reopened editor cancels without changes
    await page.getByRole("button", { name: t("editor.open") }).click();
    await sheet(page, t("editor.title")).getByRole("button", { name: t("common.cancel"), exact: true }).click();
    await expect(sheet(page, t("editor.title"))).toBeHidden();

    // Uploading needs real R2; take the image out again
    await page.getByRole("button", { name: t("compose.removeImage") }).click();
    await expect(page.getByRole("button", { name: t("editor.open") })).toHaveCount(0);
  });

  test("a published post is on the author's profile right away, before and after the queue writes it", async ({ as, user, uniq }) => {
    const me = await user("writer");
    const page = await as(me);
    await page.goto("/compose");
    const text = `queued ${uniq("async")}`;
    await page.getByPlaceholder(t("compose.placeholder")).fill(text);
    await page.getByRole("main").getByRole("button", { name: exact("compose.submit") }).click();
    await expect(page).toHaveURL(/\/$/);

    await page.goto(`/u/${me.username}`);
    // The list shows it before the queue has written it
    await page.getByRole("main").getByText(text).click();
    await expect(page).toHaveURL(/\/p\//);
    // Once the job has written it, a reload shows it without the label
    const card = page.locator("article.post").filter({ hasText: text });
    await expect(async () => {
      await page.reload();
      await expect(card).toHaveCount(1);
      await expect(card.getByText(t("post.pending"))).toBeHidden();
    }).toPass({ timeout: 30_000 });
  });

  test("mention picker, audience and publishing", async ({ as, user, uniq }) => {
    const me = await user("writer");
    const peer = await user("peer");
    const page = await as(me);
    await page.goto("/compose");
    const box = page.getByPlaceholder(t("compose.placeholder"));
    const text = `hello ${uniq("mention")}`;
    await box.fill(`${text} `);
    await page.getByRole("button", { name: t("compose.mention") }).click();
    // The composer puts the caret after the "@" on the next frame
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await box.pressSequentially(peer.username.slice(0, 6));
    const suggestions = page.getByRole("listbox", { name: t("compose.suggestions") });
    await suggestions.getByRole("button").filter({ hasText: `@${peer.username}` }).click();
    await expect(box).toHaveValue(`${text} @${peer.username} `);
    await expect(suggestions).toBeHidden();

    // Audience: followers only
    await page.getByRole("button", { name: new RegExp(t("compose.visibility")) }).click();
    const audience = sheet(page, t("compose.visibility"));
    await audience.getByRole("button", { name: t("compose.visibility.followers") }).click();
    await expect(audience).toBeHidden();
    await expect(page.getByRole("button", { name: new RegExp(t("compose.visibility")) })).toContainText(t("compose.visibility.followers"));

    await page.getByRole("main").getByRole("button", { name: exact("compose.submit") }).click();
    await expect(page).toHaveURL(/\/$/);

    // The profile lists it; its page shows the mention and the audience
    await page.goto(`/u/${me.username}`);
    // The list shows it before the queue has written it
    await page.getByRole("main").getByText(text).click();
    await expect(page).toHaveURL(/\/p\//);
    const post = page.locator("article.post").filter({ hasText: text }).first();
    await expect(post).toBeVisible();
    await expect(post.getByRole("link", { name: `@${peer.username}` }).or(post.getByText(`@${peer.username}`))).toBeVisible();
    await expect(post.getByRole("img", { name: t("compose.visibility.followers") })).toBeVisible();
  });

  test("leaving the composer saves a draft or discards; resume the draft and publish it", async ({ as, user, uniq }) => {
    const me = await user("writer");
    const page = await as(me);
    // Leaving with unsaved text asks first; Save keeps it as a draft
    await page.goto("/compose");
    const box = page.getByPlaceholder(t("compose.placeholder"));
    const text = `draft ${uniq("d")}`;
    await box.fill(text);
    await page.getByRole("navigation").getByRole("link", { name: t("nav.home") }).first().click();
    await page.getByRole("alertdialog", { name: t("compose.leaveTitle") }).getByRole("button", { name: t("compose.leaveSave") }).click();
    // Saved, then on to where the user was going
    await expect(page).toHaveURL(/\/$/);
    await page.goto("/compose/drafts");
    // The card: the nearest element around the draft's text that holds its buttons
    const card = page.getByText(text, { exact: true }).locator("xpath=ancestor::*[.//button][1]");
    await expect(card).toBeVisible();

    // Discard leaves without saving
    await page.goto("/compose");
    await page.getByPlaceholder(t("compose.placeholder")).fill("never saved");
    await page.getByRole("navigation").getByRole("link", { name: t("nav.home") }).first().click();
    const leave = page.getByRole("alertdialog", { name: t("compose.leaveTitle") });
    await expect(leave).toBeVisible();
    await leave.getByRole("button", { name: t("compose.leaveDiscard") }).click();
    await expect(page).toHaveURL(/\/$/);

    // Resume the saved draft and publish it
    await page.goto("/compose/drafts");
    await card.getByRole("button", { name: exact("post.edit") }).click();
    await expect(page).toHaveURL(/\/compose\?draft=/);
    const resumed = page.getByPlaceholder(t("compose.placeholder"));
    await expect(resumed).toHaveValue(text);
    await resumed.fill(`${text} published`);
    await page.getByRole("main").getByRole("button", { name: exact("compose.submit") }).click();
    await expect(page).toHaveURL(/\/$/);
    await page.goto("/compose/drafts");
    await expect(page.getByText(text, { exact: true })).toHaveCount(0);
    await page.goto(`/u/${me.username}`);
    await expect(page.getByText(`${text} published`)).toBeVisible();
  });

  test("quote a post from the repost menu", async ({ as, user, uniq }) => {
    const me = await user("writer");
    const peer = await user("peer");
    const original = `quote me ${uniq("q")}`;
    const { id } = await publish(peer, { text: original });
    const page = await as(me);
    await page.goto(`/p/${id}`);
    const article = page.locator("article.post").filter({ hasText: original }).first();
    await article.getByRole("button", { name: exact("post.repost") }).click();
    const menu = sheet(page, t("post.repostMenu"));
    await menu.getByRole("button", { name: t("post.quote") }).click();
    await expect(page).toHaveURL(new RegExp(`/compose\\?quote=${id}`));
    await expect(page.getByRole("link", { name: t("post.quoteLabel", { name: peer.username }) })).toBeVisible();
    const comment = `my take ${uniq("c")}`;
    await page.getByPlaceholder(t("compose.quotePlaceholder")).fill(comment);
    await page.getByRole("main").getByRole("button", { name: exact("compose.submit") }).click();
    await expect(page).toHaveURL(/\/$/);

    await page.goto(`/u/${me.username}`);
    await page.getByRole("main").getByText(comment).click();
    await expect(page).toHaveURL(/\/p\//);
    const quote = page.locator("article.post").filter({ hasText: comment }).first();
    await expect(quote.getByRole("link", { name: t("post.quoteLabel", { name: peer.username }) })).toContainText(original);
  });

  test("a reply opens with its thread above it; the reply box grows and @ lists people", async ({ as, user, uniq }) => {
    const me = await user("author");
    const friend = await user("friend");
    await me.api("PUT", `/accounts/${friend.id}/follow`);
    const text = (label: string) => `${uniq(label)} ${"line ".repeat(120)}`;
    const { id: root } = await publish(friend, { text: text("root") });
    const { id: middle } = await publish(me, { text: text("middle"), replyTo: root });
    const { id: leaf } = await publish(friend, { text: uniq("leaf"), replyTo: middle });

    const page = await as(me, { viewport: { width: 1280, height: 700 } });
    await page.goto(`/p/${leaf}`);
    const above = page.locator(".post-parents article");
    await expect(above).toHaveCount(2);
    const top = () => page.locator(".post--detail").evaluate((e) => Math.round(e.getBoundingClientRect().top));
    await expect.poll(top).toBeLessThan(80);
    expect(await top()).toBeGreaterThan(40);
    await expect(above.first()).not.toBeInViewport();

    const box = page.getByPlaceholder(t("compose.replyPlaceholder"));
    const height = () => box.evaluate((e) => e.clientHeight);
    const closed = await height();
    await box.click();
    await expect.poll(height).toBeGreaterThan(closed + 40);
    await page.getByRole("button", { name: t("compose.mention") }).click();
    await page.getByRole("listbox", { name: t("compose.suggestions") }).getByRole("button").filter({ hasText: `@${friend.username}` }).click();
    await expect(box).toHaveValue(`@${friend.username} `);

    await page.mouse.wheel(0, -5000);
    await expect(above.first()).toBeInViewport();
    await above.last().locator(".post__text").click();
    await expect(page).toHaveURL(new RegExp(`/p/${middle}$`));
    await expect(above).toHaveCount(1);
  });

  test("who can reply: only mentioned people get the reply box", async ({ as, user, uniq }) => {
    const me = await user("writer");
    const peer = await user("peer");
    const other = await user("reader");
    const page = await as(me);
    await page.goto("/compose");
    const text = `ask @${peer.username} ${uniq("rp")}`;
    await page.getByPlaceholder(t("compose.placeholder")).fill(text);
    await page.getByRole("button", { name: new RegExp(t("compose.replyPolicy")) }).click();
    await sheet(page, t("compose.replyPolicy")).getByRole("button", { name: t("compose.replyPolicy.mentioned") }).click();
    await expect(page.getByRole("button", { name: new RegExp(t("compose.replyPolicy")) })).toContainText(t("compose.replyPolicy.mentioned"));
    await page.getByRole("main").getByRole("button", { name: exact("compose.submit") }).click();
    await expect(page).toHaveURL(/\/$/);

    // Read without x-pending-posts: the outsider needs the post in D1, which the queue writes a moment later
    const id = await until("post written", async () => (await me.api<{ items: { id: string; text: string }[] }>("GET", `/accounts/u/${me.username}/posts`)).items.find((p) => p.text === text)?.id);
    const outsider = await as(other);
    await outsider.goto(`/p/${id}`);
    await expect(outsider.getByRole("note")).toContainText(t("post.replyPolicy.mentioned", { username: me.username }));
    await expect(outsider.getByPlaceholder(t("compose.replyPlaceholder"))).toHaveCount(0);
    await expect(other.api("POST", "/posts", { text: "hi", replyTo: id })).rejects.toMatchObject({ code: "reply_restricted" });
    await publish(peer, { text: `answer ${uniq("a")}`, replyTo: id });
  });
});
