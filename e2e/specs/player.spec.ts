import { readFileSync } from "node:fs";
import { expect, test } from "../support/fixtures.ts";
import { exact, t } from "../support/i18n.ts";
import { publish } from "../support/seed.ts";

const CLIP = readFileSync(new URL("../fixtures/clip.webm", import.meta.url));

test("a post's video plays with the app's own controls", async ({ as, user, uniq }) => {
  const me = await user("peer");
  const { id } = await publish(me, { text: `clip ${uniq("v")}` });
  const page = await as(me, { viewport: { width: 440, height: 900 } });
  // A local stack has no transcoder, so the post is given its video on the way to the page
  const requested: string[] = [];
  await page.route("**/clip.webm", (r) => {
    requested.push(r.request().url());
    // Seeking needs a server that answers ranges
    const from = Number(/bytes=(\d+)/.exec(r.request().headers().range ?? "")?.[1] ?? 0);
    return r.fulfill({ status: 206, contentType: "video/webm", headers: { "accept-ranges": "bytes", "content-range": `bytes ${from}-${CLIP.length - 1}/${CLIP.length}` }, body: CLIP.subarray(from) });
  });
  await page.route(`**/api/v1/posts/${id}`, async (r) => {
    const res = await r.fetch();
    const post = await res.json();
    await r.fulfill({ response: res, json: { ...post, media: [{ kind: "video", url: "/clip.webm", width: 180, height: 224 }] } });
  });
  await page.goto(`/p/${id}`);
  const video = page.locator(".player video");
  const state = () => video.evaluate((v: HTMLVideoElement) => ({ paused: v.paused, at: v.currentTime, native: v.controls }));
  await expect(page.getByRole("button", { name: exact("drama.play") })).toBeVisible();
  expect(requested).toHaveLength(0);

  await page.getByRole("button", { name: exact("drama.play") }).click();
  await expect.poll(async () => (await state()).at).toBeGreaterThan(0.2);
  expect((await state()).native).toBe(false);

  // Left alone the controls fade, the progress line stays
  await expect(page.locator(".player__ui")).toHaveAttribute("data-idle", "true");
  const seek = page.getByRole("slider", { name: t("drama.feed.progress") });
  await expect(seek).toBeVisible();

  await page.getByRole("button", { name: exact("drama.pause") }).click();
  await expect(page.getByRole("button", { name: exact("drama.play") })).toBeVisible();
  expect((await state()).paused).toBe(true);
  const box = (await seek.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect.poll(async () => Math.round((await state()).at)).toBe(3);
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await state()).at).toBeGreaterThan(5);
  await page.getByRole("button", { name: exact("shorts.mute") }).click();
  expect(await video.evaluate((v: HTMLVideoElement) => v.muted)).toBe(true);
});
