import {
  AI_ASPECTS,
  AI_IMAGE_COUNTS,
  AI_PROMPT_MAX,
  POST_MEDIA_MAX,
  type AiAspect,
  type AiGenerationView,
  type AiImageInfo,
  type AiImageItem,
  type AiSourceView,
  type PublicConfig,
  type StudioCharacter,
} from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Chip, Dialog, Icon, Points, SearchField, Sheet, Skeleton, Switch, Tabs, TextField } from "@app/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { api, ApiError } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { PagedList } from "./PagedList.tsx";
import { Empty, ErrorView } from "./States.tsx";

export type AiTarget = "post" | "story";

/** What the composer gets: the chosen pictures or video (the viewer's own uploads) and whether they were asked as NSFW */
export interface AiPick {
  items: AiImageItem[];
  target: AiTarget;
  nsfw: boolean;
}

/** Route state the composers read after "Use for post" / "Use for Story" on the /ai/images screen */
export interface AiComposeState {
  ai: AiPick;
}

const POLL_MS = 3000;

interface Draft {
  prompt: string;
  characterId: string | null;
  source: AiSourceView | null;
  aspect: AiAspect;
  count: number;
  nsfw: boolean;
}

type Mode = "image" | "video";

const NEW_DRAFT: Draft = { prompt: "", characterId: null, source: null, aspect: "4:5", count: 4, nsfw: false };

const request = (mode: Mode, d: Draft) => {
  const common = { prompt: d.prompt, characterId: d.characterId ?? undefined, sourceKey: d.source?.key, aspect: d.aspect, nsfw: d.nsfw };
  return mode === "video" ? api<AiGenerationView>("/ai/videos", { method: "POST", body: common }) : api<AiGenerationView>("/ai/images", { method: "POST", body: { ...common, count: d.count } });
};

/**
 * AI creation tool (boards AiImage, AiImageEmpty, AiImageLoading, AiImageNoPoints, AiImageResult, AiLibrary): a
 * prompt, whose look (none, or a Character the viewer runs), optionally one of the viewer's own pictures to start
 * from, aspect, count and NSFW, for pictures or one short video; points are charged up front and what fails comes
 * back. Results and earlier generations (Library tab) go to a post or a Story through `onUse`; `targets` lists where
 * they can go, `maxPost` how many pictures a post still takes (a video goes only into an empty post). `openId`
 * shows one generation.
 */
export function AiImageTool({ targets, maxPost, openId, onUse }: { targets: AiTarget[]; maxPost: number; openId?: string; onUse: (pick: AiPick) => void }) {
  const t = useT();
  const [tab, setTab] = useState(0);
  const [genId, setGenId] = useState<string | null>(openId ?? null);
  const [drafts, setDrafts] = useState<Record<Mode, Draft>>({ image: NEW_DRAFT, video: { ...NEW_DRAFT, aspect: "9:16", count: 1 } });
  const qc = useQueryClient();
  const info = useApi<AiImageInfo>(["ai", "info"], "/ai/images/info");
  const start = useMutation({
    mutationFn: ({ mode, draft }: { mode: Mode; draft: Draft }) => request(mode, draft),
    onSuccess: (g) => {
      qc.setQueryData(["ai", "generation", g.id], g);
      setGenId(g.id);
      void qc.invalidateQueries({ queryKey: ["ai", "info"] });
    },
  });
  const mode: Mode = tab === 1 ? "video" : "image";
  const again = (g: AiGenerationView) =>
    start.mutate({ mode: g.kind === "video" ? "video" : "image", draft: { prompt: g.prompt, characterId: g.characterId, source: g.source ? { ...g.source, width: 0, height: 0 } : null, aspect: g.aspect, count: g.count, nsfw: g.nsfw } });
  return (
    <div className="stack" style={{ gap: 0 }}>
      <Tabs items={[t("ai.tabs.generate"), t("ai.tabs.video"), t("ai.tabs.library")]} active={tab} onChange={(i) => (setTab(i), setGenId(null))} />
      {tab === 2 ? (
        <AiLibrary targets={targets} maxPost={maxPost} onUse={onUse} />
      ) : genId ? (
        <GenerationPanel id={genId} targets={targets} maxPost={maxPost} onUse={onUse} onAgain={again} again={start.isPending} onBack={() => setGenId(null)} />
      ) : (
        <GenerateForm
          key={mode}
          mode={mode}
          draft={drafts[mode]}
          onChange={(d) => setDrafts((all) => ({ ...all, [mode]: d }))}
          info={info.data}
          infoPending={info.isPending}
          busy={start.isPending}
          error={start.error}
          onSubmit={() => start.mutate({ mode, draft: drafts[mode] })}
        />
      )}
    </div>
  );
}

function GenerateForm({ mode, draft, onChange, info, infoPending, busy, error, onSubmit }: { mode: Mode; draft: Draft; onChange: (d: Draft) => void; info?: AiImageInfo; infoPending: boolean; busy: boolean; error: Error | null; onSubmit: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const chars = useApi<{ items: StudioCharacter[] }>(["me", "characters"], "/me/characters");
  const nsfwOff = useApi<PublicConfig>(["config"], "/config").data?.features.nsfwGeneration === false;
  const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });
  const video = mode === "video";
  const unit = (video ? info?.pointsPerVideo : info?.pointsPerImage) ?? 0;
  const count = video ? 1 : draft.count;
  const cost = unit * count;
  const short = !!info && cost > info.balance;
  const [noPoints, setNoPoints] = useState(false);
  const fits = info && unit > 0 ? Math.floor(info.balance / unit) : 0;
  const smaller = video ? undefined : [...AI_IMAGE_COUNTS].reverse().find((n) => n < draft.count && n <= fits);
  const look = (id: string | null, name: string, avatar: string | null) => (
    <button key={id ?? "none"} type="button" className="ai-look" aria-pressed={draft.characterId === id} onClick={() => set({ characterId: id })}>
      <span className="ai-look__ring">
        <Avatar src={avatar} size={44} alt="" />
      </span>
      <span className="ai-look__name">{name}</span>
    </button>
  );
  return (
    <div className="stack" style={{ gap: 0 }}>
      <div className="page-section">
        <TextField
          label={t(video ? "ai.video.prompt" : "ai.prompt")}
          placeholder={t(video ? "ai.video.promptPlaceholder" : "ai.promptPlaceholder")}
          value={draft.prompt}
          hint={`${draft.prompt.length} / ${AI_PROMPT_MAX}`}
          multiline
          onChange={(v) => set({ prompt: v.slice(0, AI_PROMPT_MAX) })}
        />
      </div>
      <div className="ai-label">{t("ai.look")}</div>
      <div className="row ai-scroll">
        {look(null, t("ai.lookNone"), null)}
        {chars.isPending ? <Skeleton circle height={50} /> : chars.data?.items.map(({ account: c }) => look(c.id, c.displayName, c.avatar))}
      </div>
      <SourceField value={draft.source} label={video ? "ai.source.frame" : "ai.source.reference"} onChange={(source) => set({ source })} />
      {video && draft.source ? null : (
        <>
          <div className="ai-label">{t("ai.aspect")}</div>
          <div className="row ai-scroll">
            {AI_ASPECTS.map((a) => <Chip key={a} selected={draft.aspect === a} onClick={() => set({ aspect: a })}>{a}</Chip>)}
          </div>
        </>
      )}
      {video ? null : (
        <>
          <div className="ai-label">{t("ai.count")}</div>
          <div className="row ai-scroll">
            {AI_IMAGE_COUNTS.map((n) => <Chip key={n} selected={draft.count === n} onClick={() => set({ count: n })}>{t("ai.countN", { n })}</Chip>)}
          </div>
        </>
      )}
      {nsfwOff ? null : (
        <label className="row" style={{ gap: 12, padding: "14px 16px" }}>
          <span className="grow">
            <span style={{ display: "block", fontWeight: 600 }}>{t("ai.nsfw")}</span>
            <span className="muted" style={{ fontSize: 14 }}>{t("ai.nsfwText")}</span>
          </span>
          <Switch checked={draft.nsfw} onChange={(v) => set({ nsfw: v })} label={t("ai.nsfw")} />
        </label>
      )}
      {error ? <div role="alert" className="page-section" style={{ color: "var(--unread)" }}>{t(error instanceof ApiError ? error.messageKey : "common.error.title")}</div> : null}
      <div className="row ai-footer">
        <span className="grow muted" style={{ fontSize: 13 }}>
          {infoPending ? <Skeleton width={140} height={10} /> : info ? (
            <>
              {t(video ? "ai.video.one" : "ai.countN", { n: count })} · <Points value={cost} size={14} /> · {t("ai.balance", { n: info.balance })}
            </>
          ) : null}
        </span>
        <Button disabled={!draft.prompt.trim() || busy || !info} onClick={() => (short ? setNoPoints(true) : onSubmit())}>{t("ai.generate")}</Button>
      </div>
      {noPoints && info ? (
        <Dialog title={t("ai.noPoints.title")} text={t(video ? "ai.noPoints.video" : "ai.noPoints.text", { n: count, cost, balance: info.balance })} onClose={() => setNoPoints(false)}>
          <Button onClick={() => navigate("/points")}>{t("ai.topUp")}</Button>
          {smaller ? (
            <Button variant="secondary" onClick={() => (set({ count: smaller }), setNoPoints(false))}>
              {t("ai.fewer", { n: smaller })} · <Points value={smaller * unit} size={14} />
            </Button>
          ) : (
            <Button variant="secondary" onClick={() => setNoPoints(false)}>{t("common.cancel")}</Button>
          )}
        </Dialog>
      ) : null}
    </div>
  );
}

/** One of the viewer's own scanned pictures to start from: a reference for pictures, the first frame of a video */
function SourceField({ value, label, onChange }: { value: AiSourceView | null; label: MessageKey; onChange: (v: AiSourceView | null) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="ai-label">{t(label)}</div>
      <div className="row" style={{ gap: 12, padding: "0 16px" }}>
        {value ? <img className="ai-source" src={value.url} alt="" /> : null}
        <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>{t(value ? "ai.source.change" : "ai.source.pick")}</Button>
        {value ? <Button size="sm" variant="secondary" onClick={() => onChange(null)}>{t("ai.source.clear")}</Button> : <span className="muted" style={{ fontSize: 13 }}>{t("ai.source.optional")}</span>}
      </div>
      {open
        ? createPortal(
            <Sheet title={t(label)} onClose={() => setOpen(false)}>
              <p className="muted page-section" style={{ margin: 0, fontSize: 13 }}>{t("ai.source.hint")}</p>
              <div className="ai-library">
                <PagedList<AiSourceView>
                  queryKey={["ai", "sources"]}
                  path="/ai/sources"
                  skeleton={Array.from({ length: 9 }, (_, i) => <span key={`s${i}`} className="ai-library__item" aria-hidden />)}
                  empty={<div style={{ gridColumn: "1 / -1" }}><Empty icon="images" title="ai.source.empty" text="ai.source.emptyText" /></div>}
                >
                  {(s) => (
                    <button key={s.key} type="button" className="ai-library__item" aria-pressed={value?.key === s.key} onClick={() => (onChange(s), setOpen(false))}>
                      <img src={s.url} alt="" loading="lazy" />
                    </button>
                  )}
                </PagedList>
              </div>
            </Sheet>,
            document.body,
          )
        : null}
    </>
  );
}

const running = (g: AiGenerationView) => g.status === "pending" || g.status === "running";
/** A finished video is polled until it is transcoded and can be used */
const settling = (g: AiGenerationView) => running(g) || (g.status === "done" && g.items.some((i) => i.kind === "video" && !i.ready));

/** One generation: progress while it runs (polled), then the results to choose from */
function GenerationPanel({ id, targets, maxPost, onUse, onAgain, again, onBack }: { id: string; targets: AiTarget[]; maxPost: number; onUse: (pick: AiPick) => void; onAgain: (g: AiGenerationView) => void; again: boolean; onBack: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["ai", "generation", id],
    queryFn: ({ signal }) => api<AiGenerationView>(`/ai/images/${id}`, { signal }),
    refetchInterval: (query) => (query.state.data && settling(query.state.data) ? POLL_MS : false),
  });
  const cancel = useMutation({
    mutationFn: () => api(`/ai/images/${id}/cancel`, { method: "POST" }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["ai", "info"] });
      onBack();
    },
  });
  if (q.isPending) return <div className="page-section"><Skeleton height={240} /></div>;
  if (q.error || !q.data) return <ErrorView error={q.error} onRetry={() => void q.refetch()} />;
  const g = q.data;
  const video = g.kind === "video";
  if (running(g)) {
    return (
      <div className="stack" style={{ gap: 0 }}>
        <div role="status" className="ai-progress">
          <div style={{ fontWeight: 700 }}>{video ? t("ai.video.generating") : t("ai.generating", { n: g.count })}</div>
          <div className="ai-progress__text">{t(video ? "ai.video.generatingText" : "ai.generatingText")}</div>
          <div className="ai-progress__bar"><span /></div>
        </div>
        <div className="ai-grid" style={{ paddingBottom: 0 }}>
          {Array.from({ length: video ? 1 : g.count }, (_, i) => (
            <div key={i} className="ai-grid__item" role="img" aria-label={t("ai.generatingTile")} style={{ aspectRatio: g.aspect.replace(":", " / "), cursor: "default" }} />
          ))}
        </div>
        <div className="row ai-footer">
          <span className="grow muted" style={{ fontSize: 13, lineHeight: "18px" }}>
            {t("ai.charged")} <Points value={g.points} size={14} />{t("ai.chargedRefund")}
          </span>
          {/* Once the job has started it cannot be stopped; leaving is still possible and the result is notified. */}
          <Button disabled={cancel.isPending} onClick={() => (g.status === "pending" ? cancel.mutate() : onBack())}>{t("common.cancel")}</Button>
        </div>
      </div>
    );
  }
  if (g.status !== "done") {
    return (
      <Empty icon="failed" title={g.status === "cancelled" ? "ai.cancelled" : video ? "ai.video.failed" : "ai.failed"} text="ai.refunded">
        <Button variant="secondary" onClick={onBack}>{t("ai.newPrompt")}</Button>
      </Empty>
    );
  }
  return (
    <Picker
      items={g.items}
      nsfw={g.nsfw}
      targets={targets}
      maxPost={maxPost}
      onUse={onUse}
      note={(n) => t("ai.selectedSaved", { n, total: g.items.length })}
      extra={
        <>
          {g.refunded ? <span className="muted" style={{ fontSize: 13 }}>{t("ai.partRefund", { n: g.refunded })}</span> : null}
          <Button variant="secondary" block disabled={again} onClick={() => onAgain(g)}>
            {t(video ? "ai.video.again" : "ai.again")} · <Points value={g.points} size={14} />
          </Button>
          <Button variant="secondary" block onClick={onBack}>{t("ai.newPrompt")}</Button>
        </>
      }
    />
  );
}

/**
 * A grid of results to choose from (ones already used elsewhere, and videos still processing, cannot be chosen) and
 * where to use them. A video is chosen alone and goes only into an empty post.
 */
function Picker({ items, nsfw, targets, maxPost, onUse, note, extra }: { items: AiImageItem[]; nsfw: boolean; targets: AiTarget[]; maxPost: number; onUse: (pick: AiPick) => void; note: (n: number) => string; extra?: React.ReactNode }) {
  const t = useT();
  const usable = (i: AiImageItem) => !i.used && i.ready;
  const [chosen, setChosen] = useState<string[]>(() => items.filter(usable).slice(0, 1).map((i) => i.key));
  const kindOf = (key: string) => items.find((i) => i.key === key)?.kind;
  const toggle = (i: AiImageItem) =>
    setChosen((c) => (c.includes(i.key) ? c.filter((k) => k !== i.key) : i.kind === "video" ? [i.key] : [...c.filter((k) => kindOf(k) !== "video"), i.key]));
  const picked = items.filter((i) => chosen.includes(i.key) && usable(i));
  const video = picked.some((i) => i.kind === "video");
  const postRoom = video ? maxPost >= POST_MEDIA_MAX : picked.length <= maxPost;
  return (
    <div className="stack" style={{ gap: 0 }}>
      <div className="ai-grid">
        {items.map((i) => (
          <button key={i.key} type="button" className="ai-grid__item" aria-pressed={chosen.includes(i.key)} disabled={!usable(i)} onClick={() => toggle(i)} style={{ aspectRatio: i.width && i.height ? `${i.width} / ${i.height}` : "4 / 5" }}>
            {i.kind === "video" && i.ready ? <video src={i.url} poster={i.posterUrl ?? undefined} muted loop playsInline autoPlay /> : <img src={i.posterUrl ?? i.url} alt="" loading="lazy" />}
            {i.used ? (
              <span className="ai-grid__used">{t("ai.used")}</span>
            ) : !i.ready ? (
              <span className="ai-grid__used">{t(i.kind === "video" ? "ai.video.processing" : "ai.unavailable")}</span>
            ) : (
              <span className="ai-grid__check" aria-hidden>{chosen.includes(i.key) ? <Icon name="sent" size={16} strong /> : null}</span>
            )}
          </button>
        ))}
      </div>
      <div className="stack ai-footer" style={{ gap: 8 }}>
        <div className="muted" style={{ fontSize: 13 }}>{note(picked.length)}</div>
        <div className="row" style={{ gap: 8 }}>
          {targets.includes("post") ? (
            <Button className="grow" disabled={!picked.length || !postRoom} onClick={() => onUse({ items: picked, target: "post", nsfw })}>{t("ai.usePost")}</Button>
          ) : null}
          {targets.includes("story") ? (
            <Button className="grow" variant={targets.includes("post") ? "secondary" : "primary"} disabled={picked.length !== 1} onClick={() => onUse({ items: picked, target: "story", nsfw })}>{t("ai.useStory")}</Button>
          ) : null}
        </div>
        {!postRoom && targets.includes("post") ? <span className="muted" style={{ fontSize: 13 }}>{video ? t("ai.video.alone") : t("compose.imagesMax", { n: maxPost })}</span> : null}
        {extra}
      </div>
    </div>
  );
}

/** Library tab: earlier generations, by Character ("unassigned" for none) and by words of the prompt; reuse is free */
function AiLibrary({ targets, maxPost, onUse }: { targets: AiTarget[]; maxPost: number; onUse: (pick: AiPick) => void }) {
  const t = useT();
  const chars = useApi<{ items: StudioCharacter[] }>(["me", "characters"], "/me/characters");
  const [character, setCharacter] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<AiGenerationView | null>(null);
  const params = new URLSearchParams();
  if (character) params.set("character", character);
  if (q.trim()) params.set("q", q.trim());
  if (open) {
    return (
      <div className="stack" style={{ gap: 0 }}>
        <div className="page-section muted">{open.prompt}</div>
        <Picker items={open.items} nsfw={open.nsfw} targets={targets} maxPost={maxPost} onUse={onUse} note={(n) => t("ai.selected", { n })} extra={<Button variant="secondary" block onClick={() => setOpen(null)}>{t("common.back")}</Button>} />
      </div>
    );
  }
  return (
    <div className="stack" style={{ gap: 0 }}>
      <div className="page-section" style={{ paddingBottom: 8 }}>
        <SearchField placeholder={t("ai.librarySearch")} value={q} onChange={setQ} />
      </div>
      {chars.isPending ? (
        <div className="row ai-scroll" aria-hidden>{[0, 1, 2, 3, 4].map((i) => <span key={i} className="chip-skel" />)}</div>
      ) : chars.data?.items.length ? (
        <div className="row ai-scroll">
          <Chip selected={!character} onClick={() => setCharacter(null)}>{t("ai.libraryAll")}</Chip>
          {chars.data.items.map(({ account: c }) => <Chip key={c.id} selected={character === c.id} onClick={() => setCharacter(c.id)}>{c.displayName}</Chip>)}
          <Chip selected={character === "none"} onClick={() => setCharacter("none")}>{t("ai.libraryUnassigned")}</Chip>
        </div>
      ) : null}
      <div className="ai-library">
        <PagedList<AiGenerationView>
          queryKey={["ai", "library", character, q.trim()]}
          path={`/ai/library${params.toString() ? `?${params}` : ""}`}
          skeleton={Array.from({ length: 9 }, (_, i) => <span key={`s${i}`} className="ai-library__item" aria-hidden />)}
          empty={<div style={{ gridColumn: "1 / -1" }}><Empty icon="sparkle" title="ai.libraryEmpty" text="ai.libraryEmptyText" /></div>}
        >
          {(g) => (
            <button key={g.id} type="button" className="ai-library__item" aria-label={g.prompt} onClick={() => setOpen(g)}>
              {g.items[0] ? <img src={g.items[0].posterUrl ?? g.items[0].url} alt="" loading="lazy" /> : null}
              {g.kind === "video" ? <span className="ai-grid__used"><Icon name="play" size={12} /></span> : g.items.length > 1 ? <span className="ai-grid__used">{t("ai.countN", { n: g.items.length })}</span> : null}
            </button>
          )}
        </PagedList>
      </div>
      <div className="muted ai-footer" style={{ fontSize: 13 }}>{t("ai.libraryFree")}</div>
    </div>
  );
}
