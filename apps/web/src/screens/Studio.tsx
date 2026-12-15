import type { AgencyInvite, CharacterSlots, StudioCharacter } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Dialog, Points, Skeleton } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { Empty, QueryView } from "../components/States.tsx";
import { StudioLink, StudioRow } from "../components/Studio.tsx";
import { api, ApiError } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";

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

/** Full slots: membership or one more slot (board StudioSlotLimit) */
function SlotLimit({ slots, onClose }: { slots: CharacterSlots; onClose: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const buy = useMutation({
    mutationFn: () => api("/me/character-slots", { method: "POST" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["me", "character-slots"] });
      void qc.invalidateQueries({ queryKey: ["points"] });
      navigate("/studio/new");
    },
  });
  const [before, after] = t("studio.slotLimit.buy").split("{points}");
  return (
    <Dialog title={t("studio.slotLimit.title")} text={t("studio.slotLimit.text", { n: slots.included + slots.extra.length })} onClose={onClose}>
      <Button onClick={() => navigate("/membership")}>{t("studio.slotLimit.membership")}</Button>
      <Button variant="secondary" disabled={buy.isPending} onClick={() => buy.mutate()}>{before}<Points value={slots.pricePoints} />{after}</Button>
      {buy.error instanceof ApiError ? (
        <span role="alert" style={{ color: "var(--unread)", fontSize: 14 }}>
          {t(buy.error.messageKey)} {buy.error.code === "payment_required" ? <Link to="/points">{t("chat.paid.topUp")}</Link> : null}
        </span>
      ) : null}
    </Dialog>
  );
}

/** /studio: the Characters the viewer owns or runs (boards Studio, StudioEmpty, StudioLoading, StudioSlotLimit). */
export default function Studio() {
  const t = useT();
  const navigate = useNavigate();
  const q = useApi<{ items: StudioCharacter[] }>(["me", "characters"], "/me/characters");
  const slots = useApi<CharacterSlots>(["me", "character-slots"], "/me/character-slots");
  const [limit, setLimit] = useState(false);
  const s = slots.data;
  const total = s ? s.included + s.extra.length : 0;
  const full = !!s && s.used >= total;
  const create = () => (full ? setLimit(true) : navigate("/studio/new"));
  return (
    <>
      <header className="studio-head">
        <h1>{t("studio.title")}</h1>
        {s && q.data?.items.length ? <span className="studio-head__used">{t("slots.used", { used: s.used, total })}</span> : null}
        <Button size="sm" onClick={create}>{t("studio.new")}</Button>
      </header>
      <Invites />
      <QueryView
        query={q}
        skeleton={<StudioSkeleton />}
        empty={(d) => (d.items.length ? null : (
          <Empty title="studio.empty.title" text="studio.empty.text">
            <Button onClick={create}>{t("studio.newCharacter")}</Button>
          </Empty>
        ))}
      >
        {(d) => (
          <>
            {d.items.map((c) => <StudioRow key={c.account.id} item={c} />)}
            {s ? (
              <StudioLink icon="add" to="/studio/slots" title={t("studio.extraSlots")} text={t("studio.extraSlotsText", { n: total })}
                value={<><Points value={s.pricePoints} size={14} />{t("studio.perMonth")}</>} />
            ) : null}
            <StudioLink icon="calendar" to="/studio/queue" title={t("studio.queue")} text={t("studio.queueText")} />
            <StudioLink icon="shorts" to="/studio/drama" title={t("studio.drama.title")} text={t("studio.dramaText")} />
            <StudioLink icon="people" to="/studio/members" title={t("studio.members.title")} text={t("studio.membersText")} />
          </>
        )}
      </QueryView>
      {limit && s ? <SlotLimit slots={s} onClose={() => setLimit(false)} /> : null}
    </>
  );
}

/** Loading list (board StudioLoading) */
function StudioSkeleton() {
  const t = useT();
  return (
    <div role="status" aria-label={t("common.loading")}>
      {[0, 1, 2].map((i) => (
        <div key={i} className="studio-row" aria-hidden>
          <Skeleton circle height={52} />
          <span className="grow stack" style={{ gap: 10, paddingTop: 6 }}>
            <Skeleton width="40%" height={12} />
            <Skeleton width="60%" height={10} />
            <Skeleton width="50%" height={10} />
          </span>
        </div>
      ))}
    </div>
  );
}
