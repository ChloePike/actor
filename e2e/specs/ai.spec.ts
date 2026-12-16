import { expect, test } from "../support/fixtures.ts";
import { exact, t } from "../support/i18n.ts";
import { ensurePoints } from "../support/seed.ts";

test.describe("AI creation tools", () => {
  test("picture tool validates the form, generates one picture and puts it in a post", async ({ as, user, uniq }) => {
    const me = await user("artist");
    await ensurePoints(me, 20);
    const { pointsPerImage, balance } = await me.api<{ pointsPerImage: number; balance: number }>("GET", "/ai/images/info");
    const page = await as(me);
    await page.goto("/ai/images");
    const prompt = page.getByLabel(t("ai.prompt"));
    const generate = page.getByRole("button", { name: exact("ai.generate") });
    await expect(generate).toBeDisabled();

    // The prompt stops at 300 characters
    await prompt.fill("x".repeat(320));
    await expect(prompt).toHaveValue("x".repeat(300));
    await expect(page.getByText("300 / 300")).toBeVisible();

    // The footer prices the batch
    await page.getByRole("button", { name: t("ai.countN", { n: 4 }), exact: true }).click();
    const footer = page.locator(".ai-footer").first();
    await expect(footer).toContainText(t("ai.countN", { n: 4 }));
    await expect(footer).toContainText(String(4 * pointsPerImage));
    await expect(footer).toContainText(t("ai.balance", { n: balance }));
    await page.getByRole("button", { name: "9:16", exact: true }).click();
    await expect(page.getByRole("button", { name: "9:16", exact: true })).toHaveAttribute("aria-pressed", "true");

    // One picture only (locally the scripted provider returns a 1x1 pixel)
    await page.getByRole("button", { name: t("ai.countN", { n: 1 }), exact: true }).click();
    await prompt.fill(`a quiet harbor at dawn ${uniq("p")}`);
    await generate.click();
    const pick = page.locator("button.ai-grid__item").first();
    await expect(pick).toBeVisible({ timeout: 120_000 });
    // The first usable picture starts selected; a tap toggles it
    await expect(pick).toHaveAttribute("aria-pressed", "true");
    await pick.click();
    await expect(pick).toHaveAttribute("aria-pressed", "false");
    await pick.click();
    await expect(pick).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: exact("ai.usePost") }).click();

    await expect(page).toHaveURL(/\/compose$/);
    await expect(page.getByRole("button", { name: t("compose.removeImage") })).toBeVisible();
    const text = `made with AI ${uniq("t")}`;
    await page.getByPlaceholder(t("compose.placeholder")).fill(text);
    await page.getByRole("main").getByRole("button", { name: exact("compose.submit") }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect.poll(async () => (await me.api<{ balance: number }>("GET", "/ai/images/info")).balance).toBe(balance - pointsPerImage);

    // The library lists it as used
    await page.goto("/ai/images");
    await page.getByRole("tab", { name: t("ai.tabs.library") }).click();
    await expect(page.locator(".ai-library__item").first()).toBeVisible();
  });

  test("writing help in the composer: a suggestion replaces the draft only when taken", async ({ as, user }) => {
    const page = await as(await user("artist"));
    await page.goto("/compose");
    const box = page.getByPlaceholder(t("compose.placeholder"));
    const help = page.getByRole("button", { name: t("compose.aiCopy") });
    await expect(help).toBeDisabled();
    await box.fill("my morning walk by the sea");
    await help.click();
    const sheet = page.getByRole("dialog", { name: t("compose.ai.title") });
    await expect(sheet.getByText(t("compose.ai.hint"))).toBeVisible();
    await sheet.getByRole("button", { name: t("compose.ai.rewrite"), exact: true }).click();
    const use = sheet.getByRole("button", { name: exact("compose.ai.use") });
    await expect(use.or(sheet.getByText(t("compose.ai.nothing")))).toBeVisible({ timeout: 30_000 });
    // Closing without taking it keeps the draft
    await page.keyboard.press("Escape");
    // Escape plays the sheet's exit motion before it unmounts
    await expect(sheet).toBeHidden();
    await expect(box).toHaveValue("my morning walk by the sea");
    await help.click();
    await sheet.getByRole("button", { name: t("compose.ai.rewrite"), exact: true }).click();
    await expect(use).toBeVisible({ timeout: 30_000 });
    const suggestion = (await sheet.locator("div[dir=auto]").first().innerText()).trim();
    await use.click();
    await expect(box).toHaveValue(suggestion);
  });
});
