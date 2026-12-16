import { QUEUE_TABS, type AiLookInfo, type AiSourceView, type QueueItem, type QueueTab, type StudioCharacter } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Chip, Dialog, Icon, Points, Sheet, Skeleton, Tabs, TextField } from "@app/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { ScheduleSheet } from "../components/ComposeExtras.tsx";
import { PagedList } from "../components/PagedList.tsx";
import { Empty, ErrorView } from "../components/States.tsx";
import { QueueCard, QueueLine, QueueThumb, SaveError, ToggleRow } from "../components/Studio.tsx";
import { api, ApiError } from "../lib/api.ts";
import { queueDay } from "../lib/format.ts";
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
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const character = params.get("c");
  const [tab, setTab] = useState<QueueTab>("pending");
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
      ) : chars.isPending ? (
        // Board SkQueue: the chip row holds its place while the Characters load
        <div className="queue-chips" aria-hidden>{[44, 72, 64].map((w) => <Skeleton key={w} width={w} height={32} />)}</div>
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
            <QueueLine key={item.id} item={item} showAuthor={!character} onOpen={() => navigate(`/studio/queue/${item.id}/edit`)} />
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
                <Button size="sm" variant="secondary" onClick={() => navigate(`/studio/queue/${item.id}/edit`)}>{t("studio.queue.edit")}</Button>
                <Button size="sm" variant="secondary" onClick={() => setDiscarding(item)}>{t("studio.queue.discard")}</Button>
              </>
            ) : null}
          </QueueCard>
          )
        }
      </PagedList>
      {discarding ? (
        <Dialog title={t("studio.queue.discardConfirm")} onClose={() => setDiscarding(null)}>
          <Button disabled={act.isPending} onClick={() => act.mutate({ id: discarding.id, action: "discard" })}>{t("studio.queue.discard")}</Button>
          <Button variant="secondary" onClick={() => setDiscarding(null)}>{t("common.cancel")}</Button>
        </Dialog>
      ) : null}
    </>
  );
}

const POLL_MS = 3000;

/**
 * /studio/queue/:postId/edit (board QueueEdit): text, a Character's picture (swap for one of its unused pictures, or
 * regenerate from the text, paid by the owner like any picture of the Character), planned time and NSFW flag.
 */
export function QueueEdit() {
  const t = useT();
  const { postId = "" } = useParams();
  const q = useQuery({
    queryKey: ["queue", "item", postId],
    queryFn: ({ signal }) => api<QueueItem>(`/characters/queue/${postId}`, { signal }),
    refetchInterval: (x) => (x.state.data?.picture === "generating" ? POLL_MS : false),
  });
  if (q.isPending) return <QueueEditSkeleton />;
  if (!q.data) return <><PageHeader back title={t("studio.queue.edit")} /><ErrorView error={q.error} onRetry={() => void q.refetch()} /></>;
  return <QueueEditForm key={q.data.id} item={q.data} />;
}

function QueueEditSkeleton() {
  return (
    <div className="wizard" aria-hidden>
      <header className="wizard-top"><Skeleton width={40} height={12} /><Skeleton width={60} height={14} /><span /></header>
      <div className="wizard-field"><Skeleton height={96} /></div>
      <div className="wizard-label"><Skeleton width={40} height={10} /></div>
      <div style={{ padding: "0 16px" }}><Skeleton width={120} height={120} /></div>
    </div>
  );
}

function QueueEditForm({ item }: { item: QueueItem }) {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [text, setText] = useState(item.text);
  const [when, setWhen] = useState<number | null>(item.publishAt ? Date.parse(item.publishAt) : null);
  const [nsfw, setNsfw] = useState(item.nsfw);
  const [swap, setSwap] = useState<AiSourceView | null>(null);
  const [sheet, setSheet] = useState<"schedule" | "library" | null>(null);
  const character = item.author.kind === "character";
  const price = useApi<AiLookInfo>(["ai", "looks", item.author.id, "info"], `/ai/looks/${item.author.id}/info`, character);
  const done = () => {
    void qc.invalidateQueries({ queryKey: ["queue"] });
    navigate(-1);
  };
  const save = useMutation({
    mutationFn: () => api(`/characters/queue/${item.id}`, { method: "PATCH", body: { text, nsfw, publishAt: when ? new Date(when).toISOString() : null, ...(swap ? { pictureKey: swap.key } : {}) } }),
    onSuccess: done,
  });
  const regenerate = useMutation({
    mutationFn: () => api(`/characters/queue/${item.id}/picture`, { method: "POST" }),
    onSuccess: () => {
      setSwap(null);
      void qc.invalidateQueries({ queryKey: ["queue", "item", item.id] });
    },
  });
  const generating = item.picture === "generating" || regenerate.isPending;
  const hasMedia = !!item.media.length || !!swap;
  const at = when ? queueDay(when, t).join(" ") : t("studio.queue.noTime");
  return (
    <form className="wizard" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <header className="wizard-top">
        <button type="button" className="wizard-top__side" onClick={() => navigate(-1)}>{t("common.cancel")}</button>
        <h1>{t("studio.queue.edit")}</h1>
        <span style={{ display: "flex", justifyContent: "flex-end" }}>
          <Button type="submit" size="sm" disabled={save.isPending || generating || (!text.trim() && !hasMedia)}>{t("common.save")}</Button>
        </span>
      </header>
      <div className="wizard-field"><TextField label={t("studio.queue.text")} hint={`${text.length} / 2000`} value={text} onChange={(v) => setText(v.slice(0, 2000))} multiline /></div>
      {character ? (
        <>
          <div className="wizard-label">{t("studio.queue.image")}</div>
          <div className="queue-edit__picture">
            {swap ? (
              <span className="queue-thumb" style={{ width: 120, height: 120, borderRadius: 16 }}><img src={swap.url} alt="" /></span>
            ) : item.media[0]?.kind === "image" ? (
              <QueueThumb item={item} size={120} />
            ) : (
              <span className="queue-thumb" role="img" aria-label={t("studio.queue.noImage")} style={{ width: 120, height: 120, borderRadius: 16 }} />
            )}
          </div>
          {generating ? <div className="wizard-hint" role="status">{t("studio.queue.generating")}</div> : item.picture === "failed" ? <div className="wizard-hint" role="status">{t("studio.queue.generateFailed")}</div> : null}
          <div className="queue-edit__actions">
            <Button variant="secondary" disabled={generating} onClick={() => setSheet("library")}>{t("studio.queue.swap")}</Button>
            <Button variant="secondary" disabled={generating || !text.trim()} onClick={() => regenerate.mutate()}>
              {t("studio.queue.regenerate")} · {price.data ? <Points value={price.data.pointsPerImage} size={14} /> : null}
            </Button>
          </div>
          <SaveError error={regenerate.error} />
        </>
      ) : null}
      <button type="button" className="set-row queue-edit__when" onClick={() => setSheet("schedule")}>
        <span className="set-row__icon"><Icon name="calendar" size={18} /></span>
        <span className="set-row__label">{t("studio.queue.publishAt")}</span>
        <span className="set-row__value">{at}</span>
        <Icon name="back" size={18} className="flip set-row__chev" />
      </button>
      <ToggleRow icon="eye-off" label={t("compose.nsfw")} hint={t("studio.queue.nsfwHint")} checked={nsfw} onChange={setNsfw} />
      {save.error instanceof ApiError ? <div className="wizard-error" role="alert">{t(save.error.messageKey)}</div> : null}
      {sheet === "schedule" ? <ScheduleSheet value={when} onChange={setWhen} onClose={() => setSheet(null)} /> : null}
      {sheet === "library" ? <PictureLibrary characterId={item.author.id} onPick={(p) => { setSwap(p); setSheet(null); }} onClose={() => setSheet(null)} /> : null}
    </form>
  );
}

/** The Character's unused pictures that passed the scan, to swap a queued post's picture for */
function PictureLibrary({ characterId, onPick, onClose }: { characterId: string; onPick: (p: AiSourceView) => void; onClose: () => void }) {
  const t = useT();
  return (
    <Sheet title={t("studio.queue.library")} onClose={onClose}>
      <div className="ai-library" style={{ padding: "0 16px 16px" }}>
        <PagedList<AiSourceView>
          queryKey={["character", characterId, "pictures"]}
          path={`/characters/${characterId}/pictures`}
          skeleton={[0, 1, 2].map((i) => <span key={`s${i}`} className="ai-library__item"><Skeleton height={120} /></span>)}
          empty={<Empty icon="images" title="studio.queue.libraryEmpty" />}
        >
          {(p) => (
            <button key={p.key} type="button" className="ai-library__item" onClick={() => onPick(p)}>
              <img src={p.url} alt="" loading="lazy" />
            </button>
          )}
        </PagedList>
      </div>
    </Sheet>
  );
}
