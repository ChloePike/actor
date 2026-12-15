import type { NotificationPrefs } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { NotificationPrefsList } from "../components/NotificationPrefsList.tsx";
import { PushToggle, QuietHoursEditor } from "../components/PushSettings.tsx";
import { SetGroup } from "../components/SettingsRows.tsx";
import { ListSkeleton, QueryView } from "../components/States.tsx";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

export default function NotificationSettings() {
  const t = useT();
  const q = useApi<NotificationPrefs>(["notification-prefs"], "/me/notification-prefs");
  return (
    <>
      <PageHeader back title={t("settings.notifications")} />
      <SetGroup>
        <PushToggle />
        <QuietHoursEditor />
      </SetGroup>
      <QueryView query={q} skeleton={<ListSkeleton rows={8} lines={1} avatar={0} />}>
        {(prefs) => <NotificationPrefsList prefs={prefs} />}
      </QueryView>
      <div style={{ height: 24 }} />
    </>
  );
}
