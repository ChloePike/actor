import { AI_ASPECTS, AI_IMAGE_COUNTS, AI_PROMPT_MAX, type AiAspect, type AiGenerationView, type AiImageInfo, type AiImageItem, type StudioCharacter } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Chip, Icon, Points, SearchField, Skeleton, Switch, Tabs, TextField } from "@app/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { api, ApiError } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { PagedList } from "./PagedList.tsx";
import { Empty, ErrorView } from "./States.tsx";

export type AiTarget = "post" | "story";

/** What the composer gets: the chosen pictures (the viewer's own uploads) and whether they were asked as NSFW */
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
  aspect: AiAspect;
  count: number;
  nsfw: boolean;
}

/**
 * AI picture tool (boards AiImage, AiImageEmpty, AiImageLoading, AiImageNoPoints, AiImageResult, AiLibrary): a prompt,
 * whose look (none, or a Character the viewer runs), aspect, count and NSFW; points are charged up front and failed
 * pictures come back. Results and earlier generations (Library tab) go to a post or a Story through `onUse`;
 * `targets` lists where they can go, `maxPost` how many a post still takes. `openId` shows one generation.
 */
export function AiImageTool({ targets, maxPost, openId, onUse }: { targets: AiTarget[]; maxPost: number; openId?: string; onUse: (pick: AiPick) => void }) {
  const t = useT();
  const [tab, setTab] = useState(0);
  const [genId, setGenId] = useState<string | null>(openId ?? null);
  const [draft, setDraft] = useState<Draft>({ prompt: "", characterId: null, aspect: "4:5", count: 4, nsfw: false });
  const qc = useQueryClient();
  const info = useApi<AiImageInfo>(["ai", "info"], "/ai/images/info");
  const start = useMutation({
    mutationFn: (d: Draft) => api<AiGenerationView>("/ai/images", { method: "POST", body: { prompt: d.prompt, characterId: d.characterId ?? undefined, aspect: d.aspect, count: d.count, nsfw: d.nsfw } }),
    onSuccess: (g) => {
      qc.setQueryData(["ai", "generation", g.id], g);
      setGenId(g.id);
      void qc.invalidateQueries({ queryKey: ["ai", "info"] });
    },
  });
  return (
    <div className="stack" style={{ gap: 0 }}>
      <Tabs items={[t("ai.tabs.generate"), t("ai.tabs.library")]} active={tab} onChange={setTab} />
      {tab === 0 ? (
        genId ? (
          <GenerationPanel
            id={genId}
            targets={targets}
            maxPost={maxPost}
            onUse={onUse}
            onAgain={(g) => start.mutate({ prompt: g.prompt, characterId: g.characterId, aspect: g.aspect, count: g.count, nsfw: g.nsfw })}
            again={start.isPending}
            onBack={() => setGenId(null)}
          />
        ) : (
          <GenerateForm draft={draft} onChange={setDraft} info={info.data} infoPending={info.isPending} busy={start.isPending} error={start.error} onSubmit={() => start.mutate(draft)} />
        )
      ) : (
        <AiLibrary targets={targets} maxPost={maxPost} onUse={onUse} />
      )}
    </div>
  );
}

function GenerateForm({ draft, onChange, info, infoPending, busy, error, onSubmit }: { draft: Draft; onChange: (d: Draft) => void; info?: AiImageInfo; infoPending: boolean; busy: boolean; error: Error | null; onSubmit: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const chars = useApi<{ items: StudioCharacter[] }>(["me", "characters"], "/me/characters");
  const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });
  const cost = (info?.pointsPerImage ?? 0) * draft.count;
  const short = !!info && cost > info.balance;
  const fits = info && info.pointsPerImage > 0 ? Math.floor(info.balance / info.pointsPerImage) : 0;
  const smaller = [...AI_IMAGE_COUNTS].reverse().find((n) => n < draft.count && n <= fits);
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
          label={t("ai.prompt")}
          placeholder={t("ai.promptPlaceholder")}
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
      <div className="ai-label">{t("ai.aspect")}</div>
      <div className="row ai-scroll">
        {AI_ASPECTS.map((a) => <Chip key={a} selected={draft.aspect === a} onClick={() => set({ aspect: a })}>{a}</Chip>)}
      </div>
      <div className="ai-label">{t("ai.count")}</div>
      <div className="row ai-scroll">
        {AI_IMAGE_COUNTS.map((n) => <Chip key={n} selected={draft.count === n} onClick={() => set({ count: n })}>{t("ai.countN", { n })}</Chip>)}
      </div>
      <label className="row" style={{ gap: 12, padding: "14px 16px" }}>
        <span className="grow">
          <span style={{ display: "block", fontWeight: 600 }}>{t("ai.nsfw")}</span>
          <span className="muted" style={{ fontSize: 14 }}>{t("ai.nsfwText")}</span>
        </span>
        <Switch checked={draft.nsfw} onChange={(v) => set({ nsfw: v })} label={t("ai.nsfw")} />
      </label>
      {error ? <div role="alert" className="page-section" style={{ color: "var(--unread)" }}>{t(error instanceof ApiError ? error.messageKey : "common.error.title")}</div> : null}
      <div className="row ai-footer">
        <span className="grow muted" style={{ fontSize: 13 }}>
          {infoPending ? <Skeleton width={140} height={10} /> : info ? (
            <>
              {t("ai.countN", { n: draft.count })} · <Points value={cost} size={14} /> · {t("ai.balance", { n: info.balance })}
            </>
          ) : null}
        </span>
        <Button disabled={!draft.prompt.trim() || busy || !info || short} onClick={onSubmit}>{t("ai.generate")}</Button>
      </div>
      {short ? (
        <div className="row page-section" style={{ gap: 8 }}>
          <Button className="grow" onClick={() => navigate("/points")}>{t("ai.topUp")}</Button>
          {smaller ? (
            <Button variant="secondary" onClick={() => set({ count: smaller })}>
              {t("ai.fewer", { n: smaller })} · <Points value={smaller * info.pointsPerImage} size={14} />
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** One generation: progress while it runs (polled), then the pictures to choose from */
function GenerationPanel({ id, targets, maxPost, onUse, onAgain, again, onBack }: { id: string; targets: AiTarget[]; maxPost: number; onUse: (pick: AiPick) => void; onAgain: (g: AiGenerationView) => void; again: boolean; onBack: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["ai", "generation", id],
    queryFn: ({ signal }) => api<AiGenerationView>(`/ai/images/${id}`, { signal }),
    refetchInterval: (query) => (query.state.data && (query.state.data.status === "pending" || query.state.data.status === "running") ? POLL_MS : false),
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
  if (g.status === "pending" || g.status === "running") {
    return (
      <div className="page-section stack" role="status" style={{ alignItems: "center", textAlign: "center", paddingBlock: 48 }}>
        <div style={{ fontSize: 20, fontWeight: 700 }}>{t("ai.generating", { n: g.count })}</div>
        <div className="muted">{t("ai.generatingText")}</div>
        <div className="muted" style={{ fontSize: 13 }}>
          {t("ai.charged")} <Points value={g.points} size={14} /> {t("ai.chargedRefund")}
        </div>
        {/* Once the job has started it cannot be stopped; leaving is still possible and the result is notified. */}
        <Button variant="secondary" disabled={cancel.isPending} onClick={() => (g.status === "pending" ? cancel.mutate() : onBack())}>{t("common.cancel")}</Button>
      </div>
    );
  }
  if (g.status !== "done") {
    return (
      <Empty icon="failed" title={g.status === "cancelled" ? "ai.cancelled" : "ai.failed"} text="ai.refunded">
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
            {t("ai.again")} · <Points value={g.points} size={14} />
          </Button>
          <Button variant="secondary" block onClick={onBack}>{t("ai.newPrompt")}</Button>
        </>
      }
    />
  );
}

/** A grid of pictures to choose from (pictures already used elsewhere cannot be chosen) and where to use them */
function Picker({ items, nsfw, targets, maxPost, onUse, note, extra }: { items: AiImageItem[]; nsfw: boolean; targets: AiTarget[]; maxPost: number; onUse: (pick: AiPick) => void; note: (n: number) => string; extra?: React.ReactNode }) {
  const t = useT();
  const [chosen, setChosen] = useState<string[]>(() => items.filter((i) => !i.used).slice(0, 1).map((i) => i.key));
  const toggle = (key: string) => setChosen((c) => (c.includes(key) ? c.filter((k) => k !== key) : [...c, key]));
  const picked = items.filter((i) => chosen.includes(i.key));
  return (
    <div className="stack" style={{ gap: 0 }}>
      <div className="ai-grid">
        {items.map((i) => (
          <button key={i.key} type="button" className="ai-grid__item" aria-pressed={chosen.includes(i.key)} disabled={i.used} onClick={() => toggle(i.key)} style={{ aspectRatio: i.width && i.height ? `${i.width} / ${i.height}` : "4 / 5" }}>
            <img src={i.url} alt="" loading="lazy" />
            {i.used ? <span className="ai-grid__used">{t("ai.used")}</span> : <span className="ai-grid__check" aria-hidden>{chosen.includes(i.key) ? <Icon name="sent" size={16} strong /> : null}</span>}
          </button>
        ))}
      </div>
      <div className="stack ai-footer" style={{ gap: 8 }}>
        <div className="muted" style={{ fontSize: 13 }}>{note(picked.length)}</div>
        <div className="row" style={{ gap: 8 }}>
          {targets.includes("post") ? (
            <Button className="grow" disabled={!picked.length || picked.length > maxPost} onClick={() => onUse({ items: picked, target: "post", nsfw })}>{t("ai.usePost")}</Button>
          ) : null}
          {targets.includes("story") ? (
            <Button className="grow" variant={targets.includes("post") ? "secondary" : "primary"} disabled={picked.length !== 1} onClick={() => onUse({ items: picked, target: "story", nsfw })}>{t("ai.useStory")}</Button>
          ) : null}
        </div>
        {picked.length > maxPost && targets.includes("post") ? <span className="muted" style={{ fontSize: 13 }}>{t("compose.imagesMax", { n: maxPost })}</span> : null}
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
      {chars.data?.items.length ? (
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
          skeleton={[0, 1, 2, 3, 4, 5].map((i) => <span key={`s${i}`} className="ai-library__item"><Skeleton height={120} /></span>)}
          empty={<div style={{ gridColumn: "1 / -1" }}><Empty icon="sparkle" title="ai.libraryEmpty" text="ai.libraryEmptyText" /></div>}
        >
          {(g) => (
            <button key={g.id} type="button" className="ai-library__item" aria-label={g.prompt} onClick={() => setOpen(g)}>
              {g.items[0] ? <img src={g.items[0].url} alt="" loading="lazy" /> : null}
              {g.items.length > 1 ? <span className="ai-grid__used">{t("ai.countN", { n: g.items.length })}</span> : null}
            </button>
          )}
        </PagedList>
      </div>
      <div className="muted ai-footer" style={{ fontSize: 13 }}>{t("ai.libraryFree")}</div>
    </div>
  );
}
