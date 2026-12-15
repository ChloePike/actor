import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";
import { until } from "../support/seed.ts";

interface Notice {
  kind: string;
  subjectId: string;
  read: boolean;
}

test("notifications: like, follow and mention arrive, tabs filter them, a row opens its post", async ({ as, user, uniq }) => {
  const me = await user("noticer");
  const fan = await user("liker");
  const { id: postId } = await me.api<{ id: string }>("POST", "/posts", { text: `like me ${uniq("n")}` });
  await fan.api("PUT", `/posts/${postId}/like`);
  await fan.api("DELETE", `/accounts/${me.id}/follow`);
  await fan.api("PUT", `/accounts/${me.id}/follow`);
  const { id: mentionId } = await fan.api<{ id: string }>("POST", "/posts", { text: `hey @${me.username} ${uniq("m")}` });

  // Notices go through the jobs Worker
  await until("notifications", async () => {
    const { items } = await me.api<{ items: Notice[] }>("GET", "/me/notifications");
    return items.some((i) => i.kind === "like" && i.subjectId === postId) && items.some((i) => i.kind === "mention" && i.subjectId === mentionId);
  });

  const page = await as(me);
  await page.goto("/notifications");
  const rows = page.getByRole("main").locator(".list-row");
  const liked = rows.filter({ hasText: t("notifications.kind.like", { name: fan.username }) });
  const followed = rows.filter({ hasText: t("notifications.kind.follow", { name: fan.username }) });
  const mentioned = rows.filter({ hasText: t("notifications.kind.mention", { name: fan.username }) });
  await expect(liked.first()).toBeVisible();
  await expect(followed.first()).toBeVisible();
  await expect(mentioned.first()).toBeVisible();

  await page.getByRole("tab", { name: t("notifications.tabs.mentions") }).or(page.getByRole("button", { name: t("notifications.tabs.mentions"), exact: true })).click();
  await expect(mentioned.first()).toBeVisible();
  await expect(liked).toHaveCount(0);
  await expect(followed).toHaveCount(0);

  await page.getByRole("tab", { name: t("notifications.tabs.follows") }).or(page.getByRole("button", { name: t("notifications.tabs.follows"), exact: true })).click();
  await expect(followed.first()).toBeVisible();
  await expect(mentioned).toHaveCount(0);

  // Opening the page marks everything read
  await until("read", async () => (await me.api<{ items: Notice[] }>("GET", "/me/notifications")).items.every((i) => i.read));

  await page.getByRole("tab", { name: t("notifications.tabs.all") }).or(page.getByRole("button", { name: t("notifications.tabs.all"), exact: true })).click();
  await liked.first().click();
  await expect(page).toHaveURL(new RegExp(`/p/${postId}$`));
});
