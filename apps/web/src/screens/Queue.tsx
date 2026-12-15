import { QUEUE_TABS, type QueueItem, type QueueTab, type StudioCharacter } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Chip, Dialog, Skeleton, Tabs } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { PagedList } from "../components/PagedList.tsx";
import { Empty } from "../components/States.tsx";
import { QueueCard, QueueEditor, QueueLine } from "../components/Studio.tsx";
import { api, ApiError } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

function QueueSkeleton() {
  return (
    <div aria-hidden>
      {[0, 1, 2].map((i) => (
        <div key={i} className="queue-card">
          <Skeleton width="35%" height={10} />
          <div className="queue-card__body">
            <div className="grow stack" style={{ gap: 6 }}><Skeleton width="90%" height={12} /><Skeleton width="60%" height={12} /></div>
            <Skeleton width={72} height={72} />
          </div>
          <div className="queue-card__actions">{[56, 52, 52].map((w, j) => <Skeleton key={j} width={w} height={32} />)}</div>
        </div>
      ))}
    </div>
  );
}

/** /studio/queue?c=<id>: pending review, scheduled, published and drafts for one or all managed Characters. */
export default function Queue() {
  const t = useT();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const character = params.get("c");
  const [tab, setTab] = useState<QueueTab>("pending");
  const [editing, setEditing] = useState<QueueItem | null>(null);
  const [discarding, setDiscarding] = useState<QueueItem | null>(null);
  const chars = useApi<{ items: StudioCharacter[] }>(["me", "characters"], "/me/characters");
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["queue"] });
    void qc.invalidateQueries({ queryKey: ["me", "characters"] });
    void qc.invalidateQueries({ queryKey: ["character"] });
  };
  const act = useMutation({
    mutationFn: ({ id, action }: { id: string; action: "approve" | "publish" | "discard" }) =>
      action === "discard" ? api(`/characters/queue/${id}`, { method: "DELETE" }) : api(`/characters/queue/${id}/${action}`, { method: "POST" }),
    onSuccess: () => {
      setDiscarding(null);
      refresh();
    },
  });
  const approveAll = useMutation({
    mutationFn: () => api("/characters/queue/approve-all", { method: "POST", body: { characterId: character ?? undefined } }),
    onSuccess: refresh,
  });
  const path = `/characters/queue?tab=${tab}${character ? `&character=${encodeURIComponent(character)}` : ""}`;
  const error = act.error ?? approveAll.error;
  return (
    <>
      <PageHeader back title={t("studio.queue")} trailing={tab === "pending" ? <Button size="sm" variant="secondary" disabled={approveAll.isPending} onClick={() => approveAll.mutate()}>{t("studio.queue.approveAll")}</Button> : null}>
        <Tabs items={QUEUE_TABS.map((k) => t(`studio.queue.tabs.${k}`))} active={QUEUE_TABS.indexOf(tab)} onChange={(i) => setTab(QUEUE_TABS[i]!)} />
      </PageHeader>
      {chars.data && chars.data.items.length > 1 ? (
        <div className="queue-chips">
          <Chip selected={!character} onClick={() => setParams({})}>{t("studio.queue.all")}</Chip>
          {chars.data.items.map(({ account: a }) => (
            <Chip key={a.id} selected={character === a.id} onClick={() => setParams({ c: a.id })}>{a.displayName}</Chip>
          ))}
        </div>
      ) : null}
      {error instanceof ApiError ? <div role="alert" className="page-section" style={{ color: "var(--unread)" }}>{t(error.messageKey)}</div> : null}
      <PagedList<QueueItem>
        key={path}
        queryKey={["queue", tab, character]}
        path={path}
        skeleton={<QueueSkeleton />}
        empty={<Empty title={`studio.queue.empty.${tab}`} text={tab === "pending" ? "studio.queue.empty.pendingText" : undefined} />}
      >
        {(item) =>
          tab === "scheduled" ? (
            <QueueLine key={item.id} item={item} showAuthor={!character} onOpen={() => setEditing(item)} />
          ) : (
          <QueueCard key={item.id} item={item} showAuthor={!character}>
            {item.status === "draft" && item.ai?.status !== "pending" ? (
              <Button size="sm" disabled={act.isPending} onClick={() => act.mutate({ id: item.id, action: "approve" })}>
                {t(item.review ? "studio.queue.approve" : item.ai ? "studio.queue.recheck" : "studio.queue.post")}
              </Button>
            ) : null}
            {item.status === "scheduled" ? <Button size="sm" disabled={act.isPending} onClick={() => act.mutate({ id: item.id, action: "publish" })}>{t("studio.queue.publishNow")}</Button> : null}
            {item.status !== "published" && item.ai?.status !== "pending" ? (
              <>
                <Button size="sm" variant="secondary" onClick={() => setEditing(item)}>{t("studio.queue.edit")}</Button>
                <Button size="sm" variant="secondary" onClick={() => setDiscarding(item)}>{t("studio.queue.discard")}</Button>
              </>
            ) : null}
          </QueueCard>
          )
        }
      </PagedList>
      {editing ? <QueueEditor item={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); refresh(); }} /> : null}
      {discarding ? (
        <Dialog title={t("studio.queue.discardConfirm")} onClose={() => setDiscarding(null)}>
          <Button disabled={act.isPending} onClick={() => act.mutate({ id: discarding.id, action: "discard" })}>{t("studio.queue.discard")}</Button>
          <Button variant="secondary" onClick={() => setDiscarding(null)}>{t("common.cancel")}</Button>
        </Dialog>
      ) : null}
    </>
  );
}
