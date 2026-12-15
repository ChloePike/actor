import type { SessionView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Dialog, Icon } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { PagedList } from "../components/PagedList.tsx";
import { ListSkeleton } from "../components/States.tsx";
import { api } from "../lib/api.ts";
import { deviceName, relativeTime } from "../lib/format.ts";
import { PageHeader } from "../layout/AppShell.tsx";

/** Signed-in devices: sign out one, or every device except this one. */
export default function Sessions() {
  const t = useT();
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const done = () => qc.invalidateQueries({ queryKey: ["sessions"] });
  const signOut = useMutation({ mutationFn: (id: string) => api(`/me/sessions/${id}`, { method: "DELETE" }), onSuccess: done });
  const signOutOthers = useMutation({
    mutationFn: () => api("/me/sessions/revoke-others", { method: "POST" }),
    onSuccess: () => {
      setConfirm(false);
      return done();
    },
  });
  return (
    <>
      <PageHeader back title={t("settings.sessions")} />
      <PagedList<SessionView> queryKey={["sessions"]} path="/me/sessions" skeleton={<ListSkeleton lines={2} avatar={24} />} empty={null}>
        {(s) => (
          <div key={s.id} className="list-row">
            <Icon name="phone" size={24} />
            <div className="grow stack" style={{ gap: 2 }}>
              <b>{deviceName(s.userAgent) ?? t("settings.session.unknownDevice")}</b>
              <span className="muted" style={{ fontSize: 13 }}>
                {s.current ? t("settings.session.current") : t("settings.session.lastUsed", { time: relativeTime(s.lastUsedAt) })}
                {" · "}
                {t("settings.session.signedIn", { time: relativeTime(s.createdAt) })}
                {s.country ? ` · ${s.country}` : ""}
              </span>
            </div>
            {s.current ? null : (
              <Button size="sm" variant="secondary" disabled={signOut.isPending} onClick={() => signOut.mutate(s.id)}>{t("settings.session.signOut")}</Button>
            )}
          </div>
        )}
      </PagedList>
      <div className="page-section">
        <Button variant="secondary" onClick={() => setConfirm(true)}>{t("settings.session.signOutOthers")}</Button>
      </div>
      {confirm ? (
        <Dialog title={t("settings.session.signOutOthers")} text={t("settings.session.signOutOthersConfirm")} onClose={() => setConfirm(false)}>
          <Button disabled={signOutOthers.isPending} onClick={() => signOutOthers.mutate()}>{t("settings.session.signOut")}</Button>
          <Button variant="secondary" onClick={() => setConfirm(false)}>{t("common.cancel")}</Button>
        </Dialog>
      ) : null}
    </>
  );
}
