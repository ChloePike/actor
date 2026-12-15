import { type NotificationPrefKey, type NotificationPrefs } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import type { IconName } from "@app/ui";
import { Fragment } from "react";
import { SetCaption, SetGroup, SetSwitch } from "./SettingsRows.tsx";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "../lib/api.ts";

const HINTS: Partial<Record<NotificationPrefKey, MessageKey>> = { messages: "settings.notify.messagesHint", newPosts: "settings.notify.newPostsHint" };
const ICONS: Record<NotificationPrefKey, IconName> = {
  likes: "heart",
  replies: "comment",
  mentions: "at-sign",
  follows: "invite",
  followRequests: "people",
  messages: "message",
  drama: "play",
  system: "bell",
  newPosts: "compose",
  characterQueue: "calendar",
  characterPosts: "character",
  earnings: "gift",
  account: "member",
};
const GROUPS: Array<{ caption: MessageKey; keys: NotificationPrefKey[] }> = [
  { caption: "settings.notify.groupActivity", keys: ["likes", "replies", "mentions", "follows", "followRequests", "messages", "newPosts"] },
  { caption: "settings.notify.groupCharacters", keys: ["characterQueue", "characterPosts", "earnings"] },
  { caption: "settings.notify.groupAccount", keys: ["account"] },
  { caption: "settings.notify.groupOther", keys: ["drama", "system"] },
];

/** One switch per category (board SetNotif); each change is saved at once and the cached prefs are replaced by the server's answer. */
export function NotificationPrefsList({ prefs }: { prefs: NotificationPrefs }) {
  const t = useT();
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (patch: Partial<NotificationPrefs>) => api<NotificationPrefs>("/me/notification-prefs", { method: "PUT", body: patch }),
    onSuccess: (next) => qc.setQueryData(["notification-prefs"], next),
  });
  const pending = save.isPending ? save.variables : undefined;
  return (
    <>
      {GROUPS.map((g) => (
        <Fragment key={g.caption}>
          <SetCaption>{t(g.caption)}</SetCaption>
          <SetGroup>
            {g.keys.map((k) => {
              const hint = HINTS[k];
              return <SetSwitch key={k} icon={ICONS[k]} title={t(`settings.notify.${k}`)} sub={hint ? t(hint) : undefined} checked={pending?.[k] ?? prefs[k]} disabled={save.isPending} onChange={(on) => save.mutate({ [k]: on })} />;
            })}
          </SetGroup>
        </Fragment>
      ))}
      {save.error ? <div role="alert" className="page-section" style={{ color: "var(--unread)" }}>{t(save.error instanceof ApiError ? save.error.messageKey : "common.error.title")}</div> : null}
      <SetCaption>{t("settings.notify.always")}</SetCaption>
    </>
  );
}
