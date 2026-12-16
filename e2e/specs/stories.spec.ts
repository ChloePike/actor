import { expect, test } from "../support/fixtures.ts";
import { exact, t } from "../support/i18n.ts";
import { clearStories, ensureTier, libraryImage, story } from "../support/seed.ts";
import { sheet } from "../support/ui.ts";

const CENTER = { x: 0.5, y: 0.5, scale: 1, rotation: 0 };

test.describe("Stories", () => {
  test("composer: album pick, text and Q&A stickers, share", async ({ as, user, uniq }) => {
    const teller = await user("teller");
    // The free plan allows one Story a day; the sandbox plan raises it so reruns work
    await ensureTier(teller, 1);
    await libraryImage(teller);
    await clearStories(teller);

    const page = await as(teller);
    await page.goto("/compose/story");
    // The album grid (selected source) starts with the device picker, then the account's own recent media
    await expect(page.getByRole("button", { name: exact("stories.tabs.album") })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: exact("stories.pick") })).toBeVisible();
    await page.getByRole("button", { name: t("stories.libraryImage") }).first().click();

    const caption = uniq("caption");
    await page.getByRole("button", { name: t("stories.overlay.text") }).click();
    let tool = sheet(page, t("stories.overlay.text"));
    const add = tool.getByRole("button", { name: exact("stories.overlay.add") });
    await expect(add).toBeDisabled();
    await tool.getByLabel(t("stories.overlay.textLabel")).fill(caption);
    await add.click();
    await expect(page.getByText(caption)).toBeVisible();

    const prompt = `Ask me ${uniq("q")}`;
    await page.getByRole("button", { name: t("stories.overlay.question") }).click();
    tool = sheet(page, t("stories.overlay.question"));
    await tool.getByLabel(t("stories.overlay.questionLabel")).fill(prompt);
    await tool.getByRole("button", { name: exact("stories.overlay.add") }).click();
    await expect(page.getByText(prompt)).toBeVisible();
    // Only one Q&A sticker per Story
    await expect(page.getByRole("button", { name: t("stories.overlay.question") })).toHaveCount(0);

    await page.getByRole("button", { name: t("stories.share") }).click();
    await expect(page).toHaveURL(new RegExp(`/stories/${teller.username}$`));
    const viewer = page.getByRole("dialog", { name: t("stories.title") });
    await expect(viewer.getByRole("group", { name: prompt })).toBeVisible();
    await expect(viewer.getByText(t("stories.views", { n: 0 }))).toBeVisible();
  });

  test("viewer: tap navigation, like, reaction, Q&A answer and reply", async ({ as, user, uniq }) => {
    const teller = await user("teller");
    const fan = await user("storyfan");
    await ensureTier(teller, 1);
    const key = await libraryImage(teller);
    await clearStories(teller);
    const prompt = `What now ${uniq("q")}`;
    const second = `second ${uniq("s")}`;
    // Created in this order, shown in this order
    const asked = await story(teller, key, [{ type: "question", prompt, ...CENTER }]);
    await story(teller, key, [{ type: "text", text: second, ...CENTER }]);

    const page = await as(fan);
    await page.goto(`/stories/${teller.username}`);
    const viewer = page.getByRole("dialog", { name: t("stories.title") });
    const question = viewer.getByRole("group", { name: prompt });
    await expect(question).toBeVisible();

    // Keyboard and taps: right third forward, left third back
    await page.keyboard.press("ArrowRight");
    await expect(viewer.getByText(second)).toBeVisible();
    await page.keyboard.press("ArrowLeft");
    await expect(question).toBeVisible();
    const tap = viewer.locator(".story__tap");
    const box = (await tap.boundingBox())!;
    await tap.click({ position: { x: box.width * 0.9, y: box.height / 2 } });
    await expect(viewer.getByText(second)).toBeVisible();
    await tap.click({ position: { x: box.width * 0.1, y: box.height / 2 } });
    await expect(question).toBeVisible();
    // Like at once, before the 5 s timer moves on to the next Story
    await viewer.getByRole("button", { name: exact("stories.like") }).click();
    await expect(viewer.getByRole("button", { name: exact("stories.unlike") })).toHaveAttribute("aria-pressed", "true");

    // Quick reaction: focusing the reply field shows the row (and pauses)
    const reply = viewer.getByRole("textbox", { name: t("stories.replyTo", { name: teller.username }) });
    await reply.focus();
    const reactions = viewer.getByRole("group", { name: t("stories.react") });
    await reactions.getByRole("button").first().click();
    await expect(viewer.getByRole("status").filter({ hasText: t("stories.reactionSent") })).toBeVisible();

    // Q&A: answering pauses the Story
    const answer = `my answer ${uniq("a")}`;
    await question.getByRole("button", { name: t("stories.question.placeholder") }).click();
    const answerSheet = sheet(page, t("stories.question.answer"));
    await answerSheet.getByLabel(t("stories.question.answer")).fill(answer);
    await answerSheet.getByRole("button", { name: exact("common.send") }).click();
    await expect(question.getByText(t("stories.question.sent"))).toBeVisible();

    await reply.fill(`nice ${uniq("r")}`);
    await reply.press("Enter");
    await expect(viewer.getByRole("status").filter({ hasText: t("stories.replySent") })).toBeVisible();

    // The author opens the question Story itself each time (the reel moves on after 5 s; sheets pause it)
    const own = await as(teller);
    const ownViewer = own.getByRole("dialog", { name: t("stories.title") });
    await own.goto(`/stories/${teller.username}?story=${asked.id}`);
    await ownViewer.getByRole("button", { name: new RegExp(t("stories.views", { n: 1 })) }).click();
    // A reply outranks the like in the row's status
    const row = sheet(own, t("stories.viewers")).getByRole("link").filter({ hasText: fan.username });
    await expect(row).toContainText(t("stories.viewerReplied"));
    await expect(row.getByRole("img", { name: /^Reacted / })).toBeVisible();

    await own.goto(`/stories/${teller.username}?story=${asked.id}`);
    await ownViewer.getByRole("button", { name: t("stories.answers", { n: 1 }) }).click();
    await expect(own.getByRole("dialog").filter({ hasText: answer })).toBeVisible();
  });

  test("owner deletes a Story from the manage menu", async ({ as, user }) => {
    const teller = await user("teller");
    await ensureTier(teller, 1);
    const key = await libraryImage(teller);
    await clearStories(teller);
    await story(teller, key);
    const page = await as(teller);
    await page.goto(`/stories/${teller.username}`);
    await page.getByRole("button", { name: t("stories.manage") }).click();
    await sheet(page, t("stories.manage")).getByRole("button", { name: exact("stories.delete") }).click();
    await page.getByRole("alertdialog", { name: t("stories.deleteConfirm") }).getByRole("button", { name: exact("stories.delete") }).click();
    await expect(page.getByRole("dialog", { name: t("stories.title") })).toBeHidden();
    expect((await teller.api<{ items: unknown[] }>("GET", `/stories/u/${teller.username}`)).items).toHaveLength(0);
  });
});
