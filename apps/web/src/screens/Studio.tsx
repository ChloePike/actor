import type { AgencyInvite, CharacterSlots, StudioCharacter } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { Empty, ListSkeleton, QueryView } from "../components/States.tsx";
import { SettingRow, StudioRow } from "../components/Studio.tsx";
import { api } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

function Invites() {
  const t = useT();
  const qc = useQueryClient();
  const q = useApi<{ items: AgencyInvite[] }>(["agency", "invites"], "/me/agency/invites");
  const answer = useMutation({
    mutationFn: ({ agencyId, yes }: { agencyId: string; yes: boolean }) =>
      api(yes ? `/me/agency/invites/${agencyId}/accept` : `/me/agency/invites/${agencyId}`, { method: yes ? "POST" : "DELETE" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["agency", "invites"] });
      void qc.invalidateQueries({ queryKey: ["me", "characters"] });
    },
  });
  if (!q.data?.items.length) return null;
  return (
    <section>
      <div className="section-head"><h2>{t("studio.invites.title")}</h2></div>
      {q.data.items.map((i) => (
        <div key={i.agency.id} className="list-row">
          <Avatar src={i.agency.avatar} size={40} alt={i.agency.displayName} />
          <span className="grow">{t("studio.invites.text", { name: i.agency.displayName, role: t(`studio.role.${i.role}`) })}</span>
          <Button size="sm" disabled={answer.isPending} onClick={() => answer.mutate({ agencyId: i.agency.id, yes: true })}>{t("studio.invites.accept")}</Button>
          <Button size="sm" variant="secondary" disabled={answer.isPending} onClick={() => answer.mutate({ agencyId: i.agency.id, yes: false })}>{t("studio.invites.decline")}</Button>
        </div>
      ))}
    </section>
  );
}

export default function Studio() {
  const t = useT();
  const navigate = useNavigate();
  const q = useApi<{ items: StudioCharacter[] }>(["me", "characters"], "/me/characters");
  const slots = useApi<CharacterSlots>(["me", "character-slots"], "/me/character-slots");
  const pending = q.data?.items.reduce((n, c) => n + c.pending, 0) ?? 0;
  return (
    <>
      <PageHeader title={t("studio.title")} trailing={<Button size="sm" onClick={() => navigate("/studio/new")}>{t("studio.newCharacter")}</Button>} />
      <Invites />
      <QueryView
        query={q}
        skeleton={<ListSkeleton rows={3} avatar={52} />}
        empty={(d) => (d.items.length ? null : (
          <Empty icon="character" title="studio.empty.title" text="studio.empty.text">
            <Button onClick={() => navigate("/studio/new")}>{t("studio.newCharacter")}</Button>
          </Empty>
        ))}
      >
        {(d) => (
          <>
            {d.items.map((c) => <StudioRow key={c.account.id} item={c} />)}
            <SettingRow icon="calendar" label={t("studio.queue")} value={pending ? t("studio.pendingCount", { n: pending }) : undefined} onClick={() => navigate("/studio/queue")} />
          </>
        )}
      </QueryView>
      <SettingRow
        icon="character"
        label={t("slots.title")}
        value={slots.data ? t("slots.used", { used: slots.data.used, total: slots.data.included + slots.data.extra.length }) : undefined}
        onClick={() => navigate("/studio/slots")}
      />
      <SettingRow icon="shorts" label={t("studio.drama.title")} onClick={() => navigate("/studio/drama")} />
      <SettingRow icon="people" label={t("studio.members.title")} onClick={() => navigate("/studio/members")} />
    </>
  );
}
