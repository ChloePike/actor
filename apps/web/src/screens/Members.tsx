import type { AgencyMember, AgencyRole } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Chip, TextField } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { AccountRow } from "../components/AccountRow.tsx";
import { Empty, ListSkeleton, QueryView } from "../components/States.tsx";
import { isValidUsername } from "../components/UsernameField.tsx";
import { api, ApiError } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

const ROLES: AgencyRole[] = ["editor", "manager"];

/** /studio/members: people who help run the viewer's Characters (the viewer acts as the agency). */
export default function Members() {
  const t = useT();
  const qc = useQueryClient();
  const q = useApi<{ items: AgencyMember[] }>(["agency", "members"], "/me/agency/members");
  const [username, setUsername] = useState("");
  const [role, setRole] = useState<AgencyRole>("editor");
  const done = () => void qc.invalidateQueries({ queryKey: ["agency", "members"] });
  const invite = useMutation({
    mutationFn: () => api("/me/agency/members", { method: "POST", body: { username, role } }),
    onSuccess: () => {
      setUsername("");
      done();
    },
  });
  const remove = useMutation({ mutationFn: (id: string) => api(`/me/agency/members/${id}`, { method: "DELETE" }), onSuccess: done });
  const error = invite.error ?? remove.error;
  return (
    <>
      <PageHeader back title={t("studio.members.title")} />
      <form className="page-section stack" onSubmit={(e) => { e.preventDefault(); invite.mutate(); }}>
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t("studio.members.text")}</p>
        <TextField label={t("studio.members.username")} value={username} onChange={(v) => setUsername(v.trim().replace(/^@/, "").toLowerCase())} autoComplete="off" />
        <div className="row" style={{ gap: 8 }}>
          {ROLES.map((r) => <Chip key={r} selected={role === r} onClick={() => setRole(r)}>{t(`studio.role.${r}`)}</Chip>)}
          <span className="grow" />
          <Button type="submit" size="sm" disabled={invite.isPending || !isValidUsername(username)}>{t("studio.members.invite")}</Button>
        </div>
        {error instanceof ApiError ? <div role="alert" style={{ color: "var(--unread)" }}>{t(error.messageKey)}</div> : null}
      </form>
      <QueryView query={q} skeleton={<ListSkeleton rows={3} />} empty={(d) => (d.items.length ? null : <Empty icon="people" title="studio.members.empty" />)}>
        {(d) =>
          d.items.map((m) => (
            <AccountRow
              key={m.account.id}
              account={m.account}
              trailing={
                <>
                  <span className="muted" style={{ fontSize: 13 }}>{m.accepted ? t(`studio.role.${m.role}`) : t("studio.members.invited")}</span>
                  <Button size="sm" variant="secondary" disabled={remove.isPending} onClick={() => remove.mutate(m.account.id)}>{t("studio.members.remove")}</Button>
                </>
              }
            />
          ))
        }
      </QueryView>
    </>
  );
}
