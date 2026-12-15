import type { HighlightReelView, SoundView, StoryReelView, StoryRingView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { Empty, QueryView } from "../components/States.tsx";
import { ringOrder } from "../components/StoryBar.tsx";
import type { AiPick } from "../components/AiImage.tsx";
import { type SharedAnswer, StoryComposer } from "../components/StoryComposer.tsx";
import { StorySkeleton, StoryStage, StoryViewer } from "../components/StoryViewer.tsx";
import { api } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";
import { PageHeader } from "../layout/AppShell.tsx";

export function StoriesViewer() {
  const { username = "" } = useParams();
  // ?story= starts at that Story (a tip notification opens the Story that was tipped)
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const qc = useQueryClient();
  const { me } = useSession();
  const key = ["stories", "reel", username];
  const reel = useApi<StoryReelView>(key, `/stories/u/${encodeURIComponent(username)}`);
  // Snapshot the bar's order on open: refreshed rings re-sort (unseen first) and would reshuffle "next".
  const [order] = useState(() => ringOrder(qc.getQueryData<{ items: StoryRingView[] }>(["stories", "rings"])?.items ?? [], me?.id).map((r) => r.account.username));
  // Seen state changes while watching: refresh the bar and the profile ring on the way out.
  useEffect(
    () => () => {
      void qc.invalidateQueries({ queryKey: ["stories", "rings"] });
      void qc.invalidateQueries({ queryKey: ["profile"], predicate: (q) => q.queryKey.length === 2 });
    },
    [qc],
  );

  const close = useCallback(() => (location.key === "default" ? navigate("/") : navigate(-1)), [location.key, navigate]);
  const step = (d: 1 | -1) => {
    const next = order[order.indexOf(username) + d];
    if (next && order.includes(username)) navigate(`/stories/${next}`, { replace: true });
    else if (d === 1) close();
  };

  return (
    <StoryStage onClose={close}>
      <QueryView query={reel} skeleton={<StorySkeleton />} empty={(r) => (r.items.length ? null : <Empty icon="images" title="stories.empty" />)}>
        {(r) => (
          <StoryViewer
            key={r.account.id}
            reel={r}
            startId={params.get("story") ?? undefined}
            onSeen={(id) => {
              qc.setQueryData<StoryReelView>(key, (old) => old && { ...old, items: old.items.map((s) => (s.id === id ? { ...s, seen: true } : s)) });
              void api(`/stories/${id}/seen`, { method: "PUT" });
            }}
            onPrev={() => step(-1)}
            onNext={() => step(1)}
            onDelete={(id) =>
              void api(`/stories/${id}`, { method: "DELETE" }).then(() => {
                // Deleting the last Story leaves nothing to watch: close instead of showing an empty reel
                if (r.items.length === 1) close();
                return qc.invalidateQueries({ queryKey: ["stories"] });
              })
            }
          />
        )}
      </QueryView>
    </StoryStage>
  );
}

/** Plays one Highlight from its first Story; closing returns to the profile it was opened from. */
export function HighlightViewer() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const qc = useQueryClient();
  const key = ["stories", "highlight", id];
  const reel = useApi<HighlightReelView>(key, `/stories/highlights/${encodeURIComponent(id)}`);
  const close = useCallback(() => (location.key === "default" ? navigate("/") : navigate(-1)), [location.key, navigate]);
  const refresh = (gone: boolean) => {
    void qc.invalidateQueries({ queryKey: ["profile"] });
    if (gone) close();
    else void reel.refetch();
  };
  return (
    <StoryStage onClose={close}>
      <QueryView query={reel} skeleton={<StorySkeleton />} empty={(r) => (r.items.length ? null : <Empty icon="images" title="stories.empty" />)}>
        {(r) => (
          <StoryViewer
            key={r.items.map((s) => s.id).join()}
            reel={r}
            highlight={{ id: r.highlight.id, title: r.highlight.title }}
            onPrev={() => undefined}
            onNext={close}
            onChanged={refresh}
            onDelete={(storyId) => void api(`/stories/${storyId}`, { method: "DELETE" }).then(() => refresh(r.items.length === 1))}
          />
        )}
      </QueryView>
    </StoryStage>
  );
}

/** location.state.answer: a Q&A answer to share, set by the answers list; location.state.sound: "use this sound" */
export function StoryCompose() {
  const t = useT();
  const navigate = useNavigate();
  const { state } = useLocation();
  const { answer, sound, ai } = (state as { answer?: SharedAnswer; sound?: SoundView; ai?: AiPick } | null) ?? {};
  return (
    <>
      <PageHeader back title={t("stories.new")} />
      <StoryComposer answer={answer} sound={sound} ai={ai} onDone={(u) => navigate(`/stories/${u}`, { replace: true })} />
    </>
  );
}
