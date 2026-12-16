import { expect, test } from "../support/fixtures.ts";
import { exact, t } from "../support/i18n.ts";
import { ensureCharacter, ensurePoints } from "../support/seed.ts";

test.describe("Shorts", () => {
  test("an operator generates a Short as a Character and posts it; a viewer likes and comments in the feed", async ({ as, user, uniq }) => {
    const owner = await user("shorts");
    const character = await ensureCharacter(owner, "shorty", "Shorty");
    const { pointsPerVideo } = await owner.api<{ pointsPerVideo: number; balance: number }>("GET", "/ai/images/info");
    await ensurePoints(owner, pointsPerVideo * 2);
    const { balance } = await owner.api<{ balance: number }>("GET", "/ai/images/info");

    // People post Shorts as themselves too: past the author check, an unknown video is simply not found
    await expect(owner.api("POST", "/shorts", { videoKey: `u/${owner.id}/none.mp4`, text: "", audio: "original" })).rejects.toThrow(/404/);

    const page = await as(owner);
    await page.goto(`/shorts/make?as=${character.id}`);
    await expect(page.getByText(character.displayName).first()).toBeVisible();
    const generate = page.getByRole("button", { name: exact("ai.generate") });
    await expect(generate).toBeDisabled();
    // Ten seconds cost twice the five-second price
    await page.getByRole("button", { name: t("shorts.make.seconds", { n: 10 }), exact: true }).click();
    const footer = page.locator(".ai-footer");
    await expect(footer).toContainText(String(pointsPerVideo * 2));
    await page.getByRole("button", { name: t("shorts.make.seconds", { n: 5 }), exact: true }).click();
    await expect(footer).toContainText(t("ai.balance", { n: balance }));
    await page.getByLabel(t("shorts.make.prompt")).fill(`raising a camera on the pier ${uniq("v")}`);
    await generate.click();

    // Locally the scripted provider answers after the first poll; the video is posted before it is transcoded
    await expect(page).toHaveURL(/\/shorts\/make\/[^/]+$/);
    await expect(page.getByRole("heading", { name: t("shorts.publish.title") })).toBeVisible({ timeout: 150_000 });
    await expect.poll(async () => (await owner.api<{ balance: number }>("GET", "/ai/images/info")).balance).toBe(balance - pointsPerVideo);
    const caption = `after the rain ${uniq("c")}`;
    await page.getByLabel(t("shorts.publish.caption")).fill(caption);
    await expect(page.getByText(`${caption.length} / 150`)).toBeVisible();
    await page.getByRole("main").getByRole("button", { name: exact("shorts.publish.submit") }).click();
    await expect(page).toHaveURL(/\/shorts\/[^/]+$/);
    const shortId = page.url().split("/").pop()!;
    await expect(page.getByText(caption)).toBeVisible();

    // The profile's Shorts tab opens it in the feed
    await page.goto(`/u/${character.username}`);
    await page.getByRole("tab", { name: t("profile.tabs.shorts") }).click();
    await expect(page.locator(`a[href="/shorts/${shortId}"]`)).toBeVisible();

    // A viewer likes it and comments from the panel over the video
    const viewer = await as(await user("shortsfan"));
    await viewer.goto(`/shorts/${shortId}`);
    const card = viewer.locator(".scard").first();
    await expect(card.getByText(caption)).toBeVisible();
    await card.getByRole("button", { name: t("post.like"), exact: true }).click();
    await expect(card.getByRole("button", { name: t("post.unlike"), exact: true })).toHaveAttribute("aria-pressed", "true");
    await card.getByRole("button", { name: t("shorts.comments.label"), exact: true }).click();
    const panel = viewer.getByRole("dialog", { name: t("shorts.comments.label") });
    await expect(panel.getByText(t("shorts.comments.empty"))).toBeVisible();
    const comment = `love the color ${uniq("r")}`;
    await panel.getByPlaceholder(t("shorts.comments.placeholder")).fill(comment);
    await panel.getByRole("button", { name: exact("common.send") }).click();
    await expect(panel.getByText(comment)).toBeVisible();
    await expect(panel.getByText(t("shorts.comments.title", { n: 1 }))).toBeVisible();
    await expect.poll(async () => (await owner.api<{ counts: { likes: number; replies: number } }>("GET", `/posts/${shortId}`)).counts).toMatchObject({ likes: 1, replies: 1 });
  });
});
