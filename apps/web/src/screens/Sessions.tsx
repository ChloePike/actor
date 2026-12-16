import type { Page, SessionView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Dialog } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { PagedList } from "../components/PagedList.tsx";
import { SetCaption, SetGroup, SetLink } from "../components/SettingsRows.tsx";
import { ListSkeleton, QueryView } from "../components/States.tsx";
import { api } from "../lib/api.ts";
import { deviceName, relativeTime } from "../lib/format.ts";
import { useApi, useEscape } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

/** Devices the account page lists before "see all" */
const PREVIEW = 5;

/** Signed-in devices (board SetAccount, "devices"): tap one to sign it out, or sign out every device except this one. */
export function SessionsSection({ preview }: { preview?: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState<SessionView | "others" | null>(null);
  useEscape(!!confirm, () => setConfirm(null));
  const done = () => {
    setConfirm(null);
    return qc.invalidateQueries({ queryKey: ["sessions"] });
  };
  const signOut = useMutation({ mutationFn: (id: string) => api(`/me/sessions/${id}`, { method: "DELETE" }), onSuccess: done });
  const signOutOthers = useMutation({ mutationFn: () => api("/me/sessions/revoke-others", { method: "POST" }), onSuccess: done });
  const first = useApi<Page<SessionView>>(["sessions", "preview"], `/me/sessions?limit=${PREVIEW}`, !!preview);
  const row = (s: SessionView) => (
    <SetLink
      key={s.id}
      icon="settings"
      onClick={s.current ? undefined : () => setConfirm(s)}
      title={deviceName(s.userAgent) ?? t("settings.session.unknownDevice")}
      sub={[t("settings.session.signedIn", { time: relativeTime(s.createdAt) }), s.country].filter(Boolean).join(" · ")}
      value={s.current ? t("settings.session.current") : relativeTime(s.lastUsedAt)}
    />
  );
  return (
    <>
      <SetCaption>{t("settings.sessions")}</SetCaption>
      <SetGroup>
        {preview ? (
          <QueryView query={first} skeleton={<ListSkeleton rows={2} lines={1} avatar={36} />}>
            {(page) => (
              <>
                {page.items.map(row)}
                {page.next ? <SetLink to="/settings/sessions" title={t("settings.session.all")} /> : null}
              </>
            )}
          </QueryView>
        ) : (
          <PagedList<SessionView> queryKey={["sessions"]} path="/me/sessions" skeleton={<ListSkeleton rows={2} lines={1} avatar={36} />} empty={null}>
            {row}
          </PagedList>
        )}
      </SetGroup>
      <div className="set-actions">
        <Button variant="secondary" onClick={() => setConfirm("others")}>{t("settings.session.signOutOthers")}</Button>
      </div>
      {confirm === "others" ? (
        <Dialog title={t("settings.session.signOutOthers")} text={t("settings.session.signOutOthersConfirm")} onClose={() => setConfirm(null)}>
          <Button disabled={signOutOthers.isPending} onClick={() => signOutOthers.mutate()}>{t("settings.session.signOut")}</Button>
          <Button variant="secondary" onClick={() => setConfirm(null)}>{t("common.cancel")}</Button>
        </Dialog>
      ) : confirm ? (
        <Dialog title={t("settings.session.signOutTitle", { device: deviceName(confirm.userAgent) ?? t("settings.session.unknownDevice") })} onClose={() => setConfirm(null)}>
          <Button disabled={signOut.isPending} onClick={() => signOut.mutate(confirm.id)}>{t("settings.session.signOut")}</Button>
          <Button variant="secondary" onClick={() => setConfirm(null)}>{t("common.cancel")}</Button>
        </Dialog>
      ) : null}
    </>
  );
}

export default function Sessions() {
  const t = useT();
  return (
    <>
      <PageHeader back title={t("settings.sessions")} />
      <SessionsSection />
    </>
  );
}
