import { NOTIFICATION_PREF_KEYS, type NotificationPrefKey, type NotificationPrefs } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Switch } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "../lib/api.ts";

const HINTS: Partial<Record<NotificationPrefKey, MessageKey>> = { messages: "settings.notify.messagesHint" };

/** One switch per category; each change is saved at once and the cached prefs are replaced by the server's answer. */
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
      {NOTIFICATION_PREF_KEYS.map((k) => {
        const label = t(`settings.notify.${k}`);
        const hint = HINTS[k];
        return (
          <div key={k} className="list-row">
            <div className="grow stack" style={{ gap: 2 }}>
              <span>{label}</span>
              {hint ? <span className="muted" style={{ fontSize: 13 }}>{t(hint)}</span> : null}
            </div>
            <Switch label={label} checked={pending?.[k] ?? prefs[k]} disabled={save.isPending} onChange={(on) => save.mutate({ [k]: on })} />
          </div>
        );
      })}
      {save.error ? <div role="alert" className="page-section" style={{ color: "var(--unread)" }}>{t(save.error instanceof ApiError ? save.error.messageKey : "common.error.title")}</div> : null}
      <p className="page-section muted" style={{ fontSize: 13 }}>{t("settings.notify.always")}</p>
    </>
  );
}
