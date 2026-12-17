import { deflateSync } from "node:zlib";
import { expect, type Page } from "@playwright/test";
import { otpFor } from "./auth.ts";
import { JOBS_LOG, WEB } from "./env.ts";
import { t } from "./i18n.ts";
import { statSync, existsSync } from "node:fs";

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf: Buffer) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** A solid-colour RGB PNG with a horizontal gradient, for file pickers. */
export function png(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.writeUInt8(8, 8);
  ihdr.writeUInt8(2, 9);
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const o = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) {
      rows[o + 1 + x * 3] = Math.round((x / width) * 255);
      rows[o + 2 + x * 3] = 120;
      rows[o + 3 + x * 3] = 200;
    }
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

/** Sign in through the app's or the console's login screen with an emailed code (retries while the shared auth rate limit is hit). */
export async function uiSignIn(page: Page, email: string, loginUrl = "/login") {
  const app = loginUrl === "/login";
  await page.goto(loginUrl);
  await page.getByLabel(t("login.email")).fill(email);
  const send = page.getByRole("button", { name: t(app ? "login.next" : "login.sendCode"), exact: true });
  await expect(send).toBeEnabled();
  // The app's code step is six boxes over one input that verifies on the sixth digit; the console has a plain field
  const code = app ? page.getByRole("textbox", { name: t("login.codeLabel") }) : page.getByLabel(t("login.code"));
  let from = 0;
  for (let i = 0; ; i++) {
    // The step may have moved on after an attempt that also showed the rate-limit alert; then that attempt's mail counts
    if (!(await code.isVisible())) {
      from = existsSync(JOBS_LOG) ? statSync(JOBS_LOG).size : 0;
      await send.click();
    }
    const outcome = await Promise.race([
      code.waitFor().then(() => "sent" as const),
      page.getByRole("alert").filter({ hasText: t("error.rate_limited") }).waitFor().then(() => "limited" as const),
    ]);
    if (outcome === "sent" || (await code.isVisible())) {
      await code.fill(await otpFor(email, from));
      if (!app) await page.getByRole("button", { name: t("login.verify"), exact: true }).click();
      return;
    }
    if (i > 10) throw new Error("auth rate limit did not clear");
    await page.waitForTimeout(10_000);
  }
}

/** The open bottom sheet, dialog or (a menu on wide screens) popover with this accessible name. */
export const sheet = (page: Page, name: string) => page.getByRole("dialog", { name }).or(page.getByRole("menu", { name }));

/** Checkout returns to the site origin the API is configured with; carry on at the origin under test if it differs. */
export async function backFromCheckout(page: Page, url: RegExp) {
  await expect(page).toHaveURL(url);
  const at = new URL(page.url());
  if (at.origin !== new URL(WEB).origin) await page.goto(at.pathname + at.search);
}
