import { RUN } from "../support/env.ts";
import { expect, test } from "../support/fixtures.ts";
import { escape, exact, t } from "../support/i18n.ts";
import { ensureCharacter, ensureCreator, openDm } from "../support/seed.ts";
import { sheet } from "../support/ui.ts";

test.describe("chat", () => {
  test("chat with a Character: send, reply, reactions, forward, unsend", async ({ as, user, uniq }) => {
    const maker = await user("maker");
    const character = await ensureCharacter(maker, "free", "Chatty");
    const me = await user("chatter");
    const friend = await user("peer");
    // A second chat to forward into
    const friendChat = await openDm(me, friend.id);
    const id = await openDm(me, character.id);

    const page = await as(me);
    const input = page.getByRole("textbox", { name: t("chat.placeholder") });
    // The forward sheet lists chats from the inbox, where a chat shows after its first message
    await page.goto(`/messages/${friendChat}`);
    await input.fill(`hi ${uniq("h")}`);
    await input.press("Enter");
    await expect(page.locator(".chat__line[data-mine]").first()).toBeVisible();
    await page.goto(`/messages/${id}`);
    const text = `hello there ${uniq("m")}`;
    await input.fill(text);
    await input.press("Enter");
    const mine = page.locator(".chat__line[data-mine]").filter({ hasText: text });
    await expect(mine).toBeVisible();
    await expect(mine.getByRole("img", { name: /^(Delivered|Read)$/ })).toBeVisible();

    // The Character answers (scripted model locally) through the jobs Worker
    await expect(page.locator(".chat__line:not([data-mine])").last()).toBeVisible({ timeout: 60_000 });

    // Message menu: react from the picker, then toggle the chip off
    const bubble = mine.getByRole("button").first();
    const box = (await bubble.boundingBox())!;
    const at = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
    await page.mouse.click(at.x, at.y, { button: "right" });
    let menu = sheet(page, t("chat.menu"));
    // It opens at the pointer and stays inside the window
    await menu.evaluate((e) => Promise.all(e.getAnimations().map((x) => x.finished)));
    const opened = (await menu.boundingBox())!;
    expect(Math.min(Math.abs(opened.x - at.x), Math.abs(opened.x + opened.width - at.x))).toBeLessThan(2);
    const size = page.viewportSize()!;
    expect(opened.x >= 0 && opened.y >= 0 && opened.x + opened.width <= size.width && opened.y + opened.height <= size.height).toBe(true);
    const emoji = (await menu.getByRole("group", { name: t("chat.react") }).getByRole("button").first().innerText()).trim();
    await menu.getByRole("group", { name: t("chat.react") }).getByRole("button").first().click();
    const chip = mine.getByRole("button", { name: t("chat.reaction.count", { emoji, n: 1 }) });
    await expect(chip).toHaveAttribute("aria-pressed", "true");
    await chip.click();
    await expect(chip).toHaveCount(0);

    // Forward to the other chat
    await bubble.click({ button: "right" });
    menu = sheet(page, t("chat.menu"));
    await menu.getByRole("button", { name: exact("chat.forward") }).click();
    const forward = sheet(page, t("chat.forward.title"));
    await forward.getByRole("button").filter({ hasText: friend.username }).first().click();
    await forward.getByRole("button", { name: exact("chat.forward.send") }).click();
    await expect(forward.getByRole("status")).toHaveText(t("chat.forward.done", { n: 1 }));
    await forward.getByRole("button", { name: exact("common.close") }).click();

    // Unsend within the window
    await bubble.click({ button: "right" });
    await sheet(page, t("chat.menu")).getByRole("button", { name: exact("chat.unsendAction") }).click();
    await expect(page.getByText(t("chat.unsentMine")).last()).toBeVisible();

    await page.goto(`/messages/${friendChat}`);
    const forwarded = page.locator(".chat__line[data-mine]").filter({ hasText: text });
    await expect(forwarded.getByText(t("chat.forwarded"))).toBeVisible();
  });

  test("a chat started from a profile shows in the list without a reload, and back returns to the profile", async ({ as, user, uniq }) => {
    const maker = await user("maker");
    const character = await ensureCharacter(maker, "free", "Chatty");
    // A new person each run, so the list starts empty
    const me = await user(`fresh${RUN}`);
    const page = await as(me);
    const listReads: string[] = [];
    page.on("request", (r) => {
      if (/\/chat\/conversations\?/.test(r.url())) listReads.push(r.url());
    });
    await page.goto(`/u/${character.username}`);
    await page.getByRole("button", { name: exact("profile.chat") }).click();
    await expect(page).toHaveURL(/\/messages\/dm-/);
    const row = page.getByRole("region", { name: t("messages.title") }).getByRole("link").filter({ hasText: character.displayName });
    const input = page.getByRole("textbox", { name: t("chat.placeholder") });
    await expect(input).toBeVisible();
    await expect(row).toHaveCount(0);
    const text = `first words ${uniq("f")}`;
    await input.fill(text);
    await input.press("Enter");
    await expect(row).toContainText(text);
    const readsBefore = listReads.length;
    // Typing shows while the reply is written, then the reply lands in the chat and in the list's preview
    await expect(page.locator(".chat__typing")).toBeVisible({ timeout: 10_000 });
    const answer = page.locator(".chat__line:not([data-mine])").last();
    await expect(answer).toBeVisible({ timeout: 60_000 });
    await expect(row).not.toContainText(text);
    // Once the list knows the chat, its messages come over the socket without reading the list again
    expect(listReads.length).toBe(readsBefore);

    // On a phone the chat fills the screen and carries the back button
    await page.setViewportSize({ width: 440, height: 900 });
    await page.getByRole("main").getByRole("button", { name: exact("common.back") }).first().click();
    await expect(page).toHaveURL(new RegExp(`/u/${character.username}$`));
  });

  test("a message written before the connection is up is sent once it is", async ({ as, user }) => {
    const character = await ensureCharacter(await user("maker"), "free", "Chatty");
    const me = await user("early");
    const id = await openDm(me, character.id);
    const page = await as(me);
    // The first connection attempt fails, so the message is written during the reconnect wait
    let tickets = 0;
    await page.route("**/auth/realtime-ticket", (r) => (tickets++ ? r.continue() : r.fulfill({ status: 503, body: "" })));
    await page.goto(`/messages/${id}`);
    const input = page.getByRole("textbox", { name: t("chat.placeholder") });
    const text = `early ${RUN}`;
    await input.fill(text);
    await input.press("Enter");
    await expect(page.locator(".chat__line[data-mine]").filter({ hasText: text }).getByRole("img", { name: /^(Delivered|Read)$/ })).toBeVisible();
  });

  test("paid chat: gate with shortfall, top-up link, pay and start", async ({ as, user, staff }) => {
    const maker = await user("maker");
    await ensureCreator(maker, await staff());
    const character = await ensureCharacter(maker, "paid", "Pricey");
    // A new payer each run: the gate only shows before the first paid message
    const payer = await user(`payer${RUN}`);
    const id = await openDm(payer, character.id);
    const { balance } = await payer.api<{ balance: number }>("GET", "/me/points");

    await maker.api("PUT", "/me/message-pricing", { accountId: character.id, startPrice: balance + 100, perMessage: 2, exemptFollowed: false });
    const page = await as(payer);
    await page.goto(`/messages/${id}`);
    let gate = page.getByRole("region", { name: t("chat.paid.title", { name: character.displayName }) });
    await expect(gate).toBeVisible();
    await expect(gate.getByRole("alert")).toHaveText(t("chat.paid.short", { n: 100 }));
    await expect(page.getByRole("textbox", { name: t("chat.placeholder") })).toHaveCount(0);
    await gate.getByRole("button", { name: t("chat.paid.topUp") }).click();
    await expect(page).toHaveURL(/\/points$/);

    await maker.api("PUT", "/me/message-pricing", { accountId: character.id, startPrice: 5, perMessage: 2, exemptFollowed: false });
    await page.goto(`/messages/${id}`);
    gate = page.getByRole("region", { name: t("chat.paid.title", { name: character.displayName }) });
    // The price sits in the button as a points icon and a number
    const [payBefore, payAfter] = t("chat.paid.payStart", { n: "|" }).split("|");
    await gate.getByRole("button", { name: new RegExp(`^${escape(payBefore!)}.*\\b5${escape(payAfter!)}$`) }).click();
    const input = page.getByRole("textbox", { name: t("chat.placeholder") });
    await input.fill("paid hello");
    await input.press("Enter");
    await expect(page.getByText(t("chat.paidStart", { n: 5 }))).toBeVisible();
    // After the start, each message shows its price above the input
    await expect(page.getByRole("status").filter({ hasText: t("chat.paid.eachMessage") })).toBeVisible();
    await expect.poll(async () => (await payer.api<{ balance: number }>("GET", "/me/points")).balance).toBe(balance - 5);
  });

  test("create a group, then rename it and set an announcement", async ({ as, user, uniq }) => {
    const me = await user("grouper");
    const a = await user("peer");
    const b = await user("star");
    const page = await as(me);
    await page.goto("/messages/new");
    const search = page.getByRole("searchbox", { name: t("chat.pick.search") });
    for (const who of [a, b]) {
      await search.fill(who.username);
      await page.getByRole("checkbox", { name: who.username, exact: true }).check();
    }
    // A new group is named after its members; it is renamed in its settings below
    await page.getByRole("button", { name: t("chat.group.createCount", { n: 2 }), exact: true }).click();
    await expect(page).toHaveURL(/\/messages\/grp-/);
    await expect(page.getByText(t("chat.system.created", { actor: t("chat.you") }))).toBeVisible();
    await expect(page.getByText(t("chat.memberCount", { n: 3 }))).toBeVisible();

    await page.getByRole("main").getByRole("button", { name: exact("common.more") }).click();
    await page.getByRole("button", { name: t("chat.group.settings") }).click();
    const renamed = uniq("crew");
    const note = `Be nice ${uniq("n")}`;
    await page.getByRole("button", { name: t("chat.group.edit") }).click();
    await page.getByLabel(t("chat.group.name")).fill(renamed);
    await page.getByLabel(t("chat.group.announcement")).fill(note);
    await page.getByRole("button", { name: exact("common.save") }).click();
    await expect(page.getByRole("main").getByText(renamed, { exact: true }).first()).toBeVisible();
    const mute = page.getByRole("switch", { name: t("chat.mute") });
    await mute.click();
    await expect(mute).toHaveAttribute("aria-checked", "true");

    await page.goBack();
    await expect(page.getByText(note)).toBeVisible();
    await expect(page.getByText(t("chat.system.renamed", { actor: t("chat.you"), text: renamed }))).toBeVisible();
  });
});
