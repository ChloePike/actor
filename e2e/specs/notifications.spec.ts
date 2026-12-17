import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";
import { until, publish } from "../support/seed.ts";

interface Notice {
  kind: string;
  subjectId: string;
  read: boolean;
}

test("notifications: like, follow and mention arrive, tabs filter them, a row opens its post", async ({ as, user, uniq }) => {
  const me = await user("noticer");
  const fan = await user("liker");
  const { id: postId } = await publish(me, { text: `like me ${uniq("n")}` });
  await fan.api("PUT", `/posts/${postId}/like`);
  await fan.api("DELETE", `/accounts/${me.id}/follow`);
  await fan.api("PUT", `/accounts/${me.id}/follow`);
  const { id: mentionId } = await publish(fan, { text: `hey @${me.username} ${uniq("m")}` });

  // Notices go through the jobs Worker
  await until("notifications", async () => {
    const { items } = await me.api<{ items: Notice[] }>("GET", "/me/notifications");
    return items.some((i) => i.kind === "like" && i.subjectId === postId) && items.some((i) => i.kind === "mention" && i.subjectId === mentionId);
  });

  const page = await as(me);
  await page.goto("/notifications");
  const row = (kind: "like" | "follow" | "mention") => page.getByRole("main").getByRole("link", { name: t(`notifications.kind.${kind}`, { name: fan.username }) });
  const liked = row("like");
  const followed = row("follow");
  const mentioned = row("mention");
  await expect(liked.first()).toBeVisible();
  await expect(followed.first()).toBeVisible();
  await expect(mentioned.first()).toBeVisible();

  await page.getByRole("tab", { name: t("notifications.tabs.mentions") }).click();
  await expect(mentioned.first()).toBeVisible();
  await expect(liked).toHaveCount(0);
  await expect(followed).toHaveCount(0);

  await page.getByRole("tab", { name: t("notifications.tabs.follows") }).click();
  await expect(followed.first()).toBeVisible();
  await expect(mentioned).toHaveCount(0);

  // Opening the page marks everything read
  await until("read", async () => (await me.api<{ items: Notice[] }>("GET", "/me/notifications")).items.every((i) => i.read));

  await page.getByRole("tab", { name: t("notifications.tabs.all") }).click();
  await liked.first().click();
  await expect(page).toHaveURL(new RegExp(`/p/${postId}$`));

  // The name leads to the account, not to the post
  await page.goBack();
  await page.getByRole("main").getByRole("link", { name: fan.username, exact: true }).last().click();
  await expect(page).toHaveURL(new RegExp(`/u/${fan.username}$`));
});
