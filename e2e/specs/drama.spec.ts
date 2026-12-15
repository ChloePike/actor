import { expect, test } from "../support/fixtures.ts";
import { exact, t } from "../support/i18n.ts";
import { ensureCharacter, ensureCreator, ensurePoints } from "../support/seed.ts";

test.describe("drama", () => {
  test("studio: create a series, price it within the bounds; a viewer follows and unlocks it", async ({ as, user, staff, uniq }) => {
    const maker = await user("maker");
    // Paid pricing is creator-gated
    await ensureCreator(maker, await staff());
    await ensureCharacter(maker, "free", "Chatty");
    const page = await as(maker);
    await page.goto("/studio/drama/new");
    const title = `Series ${uniq("s")}`;
    const publish = page.getByRole("button", { name: exact("studio.drama.form.publish") });
    await expect(publish).toBeDisabled();
    await page.getByRole("textbox", { name: t("studio.drama.form.title") }).fill(title);
    await page.getByLabel(t("studio.drama.form.synopsis")).fill("A test series made by the end-to-end suite.");
    await page.getByRole("button", { name: t("drama.genre.suspense"), exact: true }).click();
    await publish.click();
    await expect(page).toHaveURL(/\/studio\/drama\/(?!new$)[^/]+$/);
    const seriesId = page.url().split("/").pop()!;
    await expect(page.getByRole("main").getByText(t("drama.status.ongoing")).first()).toBeVisible();

    // Pricing: whole series only; the price must be inside the admin bounds
    await page.getByRole("button", { name: new RegExp(t("studio.drama.settings")) }).click();
    await page.getByRole("button", { name: new RegExp(t("studio.drama.mode.series_only")) }).click();
    const price = page.getByLabel(t("studio.drama.seriesPrice"));
    const save = page.getByRole("button", { name: exact("common.save") });
    await price.fill("5");
    await expect(page.getByText(t("studio.drama.outOfRange"))).toBeVisible();
    await expect(save).toBeDisabled();
    await price.fill("150");
    await expect(page.getByText(t("studio.drama.outOfRange"))).toBeHidden();
    await save.click();
    await expect(page.getByText(t("drama.pricing.seriesOnly", { price: 150 })).first()).toBeVisible();

    // A viewer: follow the series and buy the whole series
    const viewer = await user("binger");
    const balance = await ensurePoints(viewer, 200);
    const watch = await as(viewer);
    await watch.goto(`/s/${seriesId}`);
    await expect(watch.getByRole("heading", { name: title })).toBeVisible();
    await watch.getByRole("main").getByRole("button", { name: exact("drama.follow") }).click();
    await expect(watch.getByRole("main").getByRole("button", { name: exact("drama.unfollow") })).toBeVisible();
    await watch.getByRole("button", { name: new RegExp(`^${t("drama.unlockSeries")}`) }).click();
    await expect(watch.getByRole("button", { name: new RegExp(`^${t("drama.unlockSeries")}`) })).toHaveCount(0);
    await expect.poll(async () => (await viewer.api<{ balance: number }>("GET", "/me/points")).balance).toBe(balance - 150);

    // Following tab of the drama screen lists it
    await watch.goto("/drama");
    await watch.getByRole("tab", { name: t("drama.tabs.following") }).click();
    await expect(watch.getByText(title).first()).toBeVisible();
    await watch.getByRole("tab", { name: t("drama.tabs.shelf") }).click();
    await expect(watch.getByRole("tab", { name: t("drama.tabs.shelf") })).toHaveAttribute("aria-selected", "true");
  });

  // Episodes arrive only from the partner studio as uploads to R2 and are transcoded by the ffmpeg container.
  test.skip("watch and unlock a single episode", () => {
    // Needs real R2 (presigned uploads) and the transcoder container (Docker); neither runs in the local stack.
  });
});
