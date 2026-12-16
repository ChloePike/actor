import {
  AI_PROMPT_MAX,
  AI_VIDEO_SECONDS,
  SHORT_AUDIO,
  SHORT_CAPTION_MAX,
  videoPrice,
  type AiGenerationView,
  type AiImageInfo,
  type AiSourceView,
  type CharacterSettings,
  type PostDetailView,
  type PostVisibility,
  type ShortAudio,
  type ShortView,
  type StudioCharacter,
  type Verified,
} from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Chip, Dialog, EmptyState, Icon, MenuRow, NameLine, Points, Sheet, Skeleton, Switch, TextField } from "@app/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { ScheduleSheet, VISIBILITY_ICON, VisibilitySheet } from "../components/ComposeExtras.tsx";
import { PagedList } from "../components/PagedList.tsx";
import { ShortsFailed, ShortsFeed, ShortsFrame, ShortsSkeleton, ShortsTabs, type ShortsFeedKey } from "../components/Shorts.tsx";
import { Empty, ErrorView } from "../components/States.tsx";
import { soundInput, soundTitle, SoundSheet, type PickedSound } from "../components/StorySound.tsx";
import { goBack } from "../layout/AppShell.tsx";
import { useActing } from "../lib/acting.ts";
import { useRequireAccount, useSession } from "../lib/session.tsx";
import { api, ApiError } from "../lib/api.ts";
import { plannedTime } from "../lib/format.ts";
import { useApi, usePaged } from "../lib/hooks.ts";
import { SHORTS_PAGE } from "../lib/queries.ts";

const PAGE = SHORTS_PAGE;
const POLL_MS = 3000;

/** Boards Shorts, ShortsMobile, ShortsPaused, ShortsNsfw, ShortsComments, ShortsEmpty, SkShorts. `/shorts/:id` starts at that Short. */
export default function Shorts() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [feed, setFeed] = useState<ShortsFeedKey>("for-you");
  const needAccount = useRequireAccount();
  const first = useApi<PostDetailView>(["post", id], `/posts/${id}`, !!id);
  const list = usePaged<ShortView>(["shorts", feed], `/shorts?feed=${feed}&limit=${PAGE}`);
  const header = (
    <ShortsTabs
      feed={feed}
      onChange={(f) => {
        if (f === "following" && !needAccount()) return;
        setFeed(f);
        if (id) navigate("/shorts", { replace: true });
      }}
    />
  );
  const opened = id && first.data?.short ? (first.data as ShortView) : null;
  if ((id && first.isPending) || (!opened && list.isPending)) return <ShortsSkeleton header={header} />;
  const items = opened ? [opened, ...list.items.filter((s) => s.id !== opened.id)] : list.items;
  if (!items.length && list.error) return <ShortsFailed onRetry={() => void list.refetch()} />;
  if (!items.length) {
    return (
      <ShortsFrame>
        {header}
        <div className="shorts__empty">
          <Empty icon="video" title={feed === "following" ? "shorts.empty.following" : "shorts.empty.forYou"} />
        </div>
      </ShortsFrame>
    );
  }
  return <ShortsFeed key={`${feed}:${opened?.id ?? ""}`} items={items} header={header} hasMore={!!list.hasNextPage} onLoadMore={() => void (list.isFetchingNextPage || list.fetchNextPage())} />;
}

/** What plays with the Short, chosen before generating and used when publishing (kept per generation for a reload) */
interface AudioChoice {
  audio: ShortAudio;
  sound?: { id: string; startMs: number; title: string };
}
const audioKey = (genId: string) => `short-audio:${genId}`;
const readAudio = (genId: string): AudioChoice => {
  try {
    return (JSON.parse(sessionStorage.getItem(audioKey(genId)) ?? "null") as AudioChoice | null) ?? { audio: "original" };
  } catch {
    return { audio: "original" };
  }
};

/** "Edit and retry" brings the earlier request back into the form */
interface MakeState {
  prompt?: string;
  seconds?: number | null;
  source?: { key: string; url: string } | null;
}

function MakeHeader({ title, close, trailing }: { title: string; close: string; trailing?: React.ReactNode }) {
  const navigate = useNavigate();
  return (
    <header className="wizard-top">
      <button type="button" className="wizard-top__side" onClick={() => goBack(navigate, "/shorts")}>{close}</button>
      <h1>{title}</h1>
      <span style={{ justifySelf: "end", minWidth: 48, display: "flex", justifyContent: "flex-end" }}>{trailing}</span>
    </header>
  );
}

/** Who a Short is posted as: the viewer or a Character they run */
interface Poster {
  id: string;
  username: string;
  displayName: string;
  avatar: string | null;
  verified: Verified;
  character: boolean;
}

const characterPoster = (c: StudioCharacter): Poster => ({ ...c.account, character: true });

function AccountRow({ c, onClick }: { c: Poster; onClick?: () => void }) {
  const t = useT();
  const body = (
    <>
      <Avatar src={c.avatar} size={40} alt={c.displayName} />
      <span className="grow">
        <NameLine name={c.displayName} verified={c.verified} ai={c.character} />
        <span className="smake__sub">{t("shorts.make.as")}</span>
      </span>
    </>
  );
  return onClick ? <button type="button" className="smake__account" aria-haspopup="dialog" onClick={onClick}>{body}</button> : <div className="smake__account" style={{ cursor: "default" }}>{body}</div>;
}

/** The account to post as: `?as=`, else the Character the switcher acts as, else the viewer */
function useMaker(asId: string | null) {
  const { me } = useSession();
  const { characters, acting } = useActing();
  const chars = useApi<{ items: StudioCharacter[] }>(["me", "characters"], "/me/characters");
  const self: Poster | null = me ? { id: me.id, username: me.username ?? "", displayName: me.displayName, avatar: me.avatar, verified: me.verified, character: false } : null;
  const posters = [...(self ? [self] : []), ...characters.map(characterPoster)];
  const chosen = posters.find((p) => p.id === asId) ?? (acting && asId === null ? characterPoster(acting) : null) ?? self;
  return { posters, poster: chosen, pending: chars.isPending, error: chars.error, refetch: chars.refetch };
}

/** Boards ShortsMake, ShortsMakeMobile: a video from a description, its first frame, length and sound */
export function ShortsMake() {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const prior = (useLocation().state as MakeState | null) ?? {};
  const [asId, setAsId] = useState(params.get("as"));
  const maker = useMaker(asId);
  const c = maker.poster;
  const settings = useApi<CharacterSettings>(["character", c?.id], `/characters/${c?.id}`, !!c?.character);
  const info = useApi<AiImageInfo>(["ai", "info"], "/ai/images/info");
  const [prompt, setPrompt] = useState(prior.prompt ?? "");
  // undefined: the Character's first reference picture once loaded; null: none (the job generates a frame)
  const [frame, setFrame] = useState<{ key: string; url: string } | null | undefined>(prior.source === undefined ? undefined : prior.source);
  const [library, setLibrary] = useState<AiSourceView | null>(null);
  const [seconds, setSeconds] = useState<number>(prior.seconds ?? AI_VIDEO_SECONDS[0]);
  const [audio, setAudio] = useState<ShortAudio>("original");
  const [sound, setSound] = useState<PickedSound | null>(null);
  const [sheet, setSheet] = useState<"account" | "library" | "sound" | "points" | null>(null);
  const refs = settings.data?.refImages ?? [];
  const chosen = frame === undefined ? (refs[0] ?? null) : frame;
  const cost = info.data ? videoPrice(info.data.pointsPerVideo, seconds) : 0;

  const start = useMutation({
    mutationFn: async () => {
      if (!c) throw new ApiError(400, "bad_request", "no account");
      const choice: AudioChoice = { audio };
      if (audio === "sound" && sound) choice.sound = { ...(await soundInput(sound, c.id)), title: soundTitle(sound) };
      const g = await api<AiGenerationView>("/ai/videos", { method: "POST", body: { prompt, characterId: c.character ? c.id : undefined, sourceKey: chosen?.key, aspect: "9:16", seconds, nsfw: false } });
      sessionStorage.setItem(audioKey(g.id), JSON.stringify(choice));
      return g;
    },
    onSuccess: (g) => {
      qc.setQueryData(["ai", "generation", g.id], g);
      void qc.invalidateQueries({ queryKey: ["ai", "info"] });
      navigate(`/shorts/make/${g.id}`, { replace: true });
    },
  });

  const header = <MakeHeader title={t("shorts.make.title")} close={t("common.close")} />;
  if (maker.pending) return <div className="smake">{header}<div className="page-section stack"><Skeleton height={40} /><Skeleton height={96} /><Skeleton height={112} /></div></div>;
  if (maker.error) return <div className="smake">{header}<ErrorView error={maker.error} onRetry={() => void maker.refetch()} /></div>;
  if (!c) return <div className="smake">{header}<ErrorView error={null} onRetry={() => void maker.refetch()} /></div>;

  const pickAudio = (a: ShortAudio) => (a === "sound" ? setSheet("sound") : setAudio(a));
  const short = !!info.data && cost > info.data.balance;
  return (
    <div className="smake">
      {header}
      <AccountRow c={c} onClick={maker.posters.length > 1 ? () => setSheet("account") : undefined} />
      <div style={{ padding: "12px 16px 0" }}>
        <TextField label={t("shorts.make.prompt")} placeholder={t("shorts.make.promptPlaceholder")} value={prompt} hint={`${prompt.length} / ${AI_PROMPT_MAX}`} multiline onChange={(v) => setPrompt(v.slice(0, AI_PROMPT_MAX))} />
      </div>
      <div className="ai-label">{t("shorts.make.frame")}</div>
      <div className="smake__frames">
        {[...(library && !refs.some((r) => r.key === library.key) ? [library] : []), ...refs].map((r, i) => (
          <button
            key={r.key}
            type="button"
            className="smake__frame"
            aria-pressed={chosen?.key === r.key}
            aria-label={r.key === library?.key ? t("shorts.make.frameLibrary") : t("shorts.make.frameRef", { n: i + 1 })}
            style={{ backgroundImage: `url("${r.url}")` }}
            onClick={() => setFrame(chosen?.key === r.key ? null : { key: r.key, url: r.url })}
          />
        ))}
        {c.character && settings.isPending ? <Skeleton width={84} height={112} /> : null}
        <button type="button" className="smake__frame smake__frame--add" onClick={() => setSheet("library")}>
          <Icon name="images" size={20} />
          {t("shorts.make.library")}
        </button>
      </div>
      <div className="ai-label">{t("shorts.make.length")}</div>
      <div className="smake__chips">
        {AI_VIDEO_SECONDS.map((n) => <Chip key={n} selected={seconds === n} onClick={() => setSeconds(n)}>{t("shorts.make.seconds", { n })}</Chip>)}
      </div>
      <div className="ai-label">{t("shorts.make.audio")}</div>
      <div className="smake__chips">
        {SHORT_AUDIO.map((a) => <Chip key={a} selected={audio === a} onClick={() => pickAudio(a)}>{t(`shorts.make.audio.${a}`)}</Chip>)}
      </div>
      {audio === "sound" && sound ? (
        <button type="button" className="scard__sound muted" style={{ padding: "8px 16px", border: 0, background: "none", color: "var(--text-muted)", font: "inherit", fontSize: 13, cursor: "pointer" }} onClick={() => setSheet("sound")}>
          <Icon name="music" size={16} />
          <span>{soundTitle(sound)}</span>
        </button>
      ) : null}
      {start.error ? <div role="alert" className="smake__error">{t(start.error instanceof ApiError ? start.error.messageKey : "common.error.title")}</div> : null}
      <div className="smake__fill" />
      <div className="row ai-footer">
        <span className="grow muted" style={{ fontSize: 13, lineHeight: "18px" }}>
          {info.isPending ? <Skeleton width={140} height={10} /> : info.data ? (
            <>
              {t("shorts.make.seconds", { n: seconds })} · <Points value={cost} size={14} /> · {t("ai.balance", { n: info.data.balance })}
            </>
          ) : null}
        </span>
        <Button disabled={!prompt.trim() || start.isPending || !info.data} onClick={() => (short ? setSheet("points") : start.mutate())}>{t("ai.generate")}</Button>
      </div>

      {sheet === "account"
        ? createPortal(
            <Sheet title={t("shorts.make.pickAccount")} onClose={() => setSheet(null)}>
              {maker.posters.map((x) => (
                <MenuRow key={x.id} onClick={() => (setAsId(x.id), setFrame(undefined), setLibrary(null), setSheet(null))}>
                  <span className="row" style={{ gap: 10 }}>
                    <Avatar src={x.avatar} size={32} alt="" />
                    <NameLine name={x.displayName} verified={x.verified} ai={x.character} />
                  </span>
                </MenuRow>
              ))}
            </Sheet>,
            document.body,
          )
        : null}
      {sheet === "library"
        ? createPortal(
            <Sheet title={t("shorts.make.frame")} onClose={() => setSheet(null)}>
              <p className="muted page-section" style={{ margin: 0, fontSize: 13 }}>{t("ai.source.hint")}</p>
              <div className="ai-library">
                <PagedList<AiSourceView>
                  queryKey={["ai", "sources"]}
                  path="/ai/sources"
                  skeleton={[0, 1, 2, 3, 4, 5].map((i) => <span key={`s${i}`} className="ai-library__item"><Skeleton height={120} /></span>)}
                  empty={<div style={{ gridColumn: "1 / -1" }}><Empty icon="images" title="ai.source.empty" text="ai.source.emptyText" /></div>}
                >
                  {(s) => (
                    <button key={s.key} type="button" className="ai-library__item" aria-pressed={chosen?.key === s.key} onClick={() => (setLibrary(s), setFrame({ key: s.key, url: s.url }), setSheet(null))}>
                      <img src={s.url} alt="" loading="lazy" />
                    </button>
                  )}
                </PagedList>
              </div>
            </Sheet>,
            document.body,
          )
        : null}
      {sheet === "sound" ? (
        <SoundSheet
          value={sound}
          clipMs={seconds * 1000}
          as={c.id}
          onChange={(s) => {
            setSound(s);
            setAudio(s ? "sound" : "original");
          }}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheet === "points" && info.data ? (
        <Dialog title={t("ai.noPoints.title")} text={t("ai.noPoints.video", { cost, balance: info.data.balance })} onClose={() => setSheet(null)}>
          <Button onClick={() => navigate("/points")}>{t("ai.topUp")}</Button>
          <Button variant="secondary" onClick={() => setSheet(null)}>{t("common.cancel")}</Button>
        </Dialog>
      ) : null}
    </div>
  );
}

const running = (g: AiGenerationView) => g.status === "pending" || g.status === "running";

/** Boards ShortsMakeLoading, ShortsMakeFailed, ShortsMakePublish: one video generation, then posting it */
export function ShortsMakeJob() {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { me } = useSession();
  const { id = "" } = useParams();
  const q = useQuery({
    queryKey: ["ai", "generation", id],
    queryFn: ({ signal }) => api<AiGenerationView>(`/ai/images/${id}`, { signal }),
    refetchInterval: (query) => (query.state.data && running(query.state.data) ? POLL_MS : false),
  });
  const maker = useMaker(q.data ? (q.data.characterId ?? me?.id ?? null) : null);
  const cancel = useMutation({
    mutationFn: () => api(`/ai/images/${id}/cancel`, { method: "POST" }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["ai"] });
    },
  });
  const close = t("common.close");
  const title = t("shorts.make.title");
  if (q.isPending || maker.pending) return <div className="smake"><MakeHeader title={title} close={close} /><div className="smake__wait"><Skeleton width={180} height={320} /></div></div>;
  if (q.error || !q.data) return <div className="smake"><MakeHeader title={title} close={close} /><ErrorView error={q.error} onRetry={() => void q.refetch()} /></div>;
  const g = q.data;
  const video = g.items.find((i) => i.kind === "video");
  if (running(g)) {
    return (
      <div className="smake">
        <MakeHeader title={title} close={close} />
        <div className="smake__wait">
          <div className="smake__preview" role="img" aria-label={t("ai.generatingTile")} style={{ backgroundImage: g.source ? `url("${g.source.url}")` : undefined }} />
          <div role="status" className="ai-progress">
            <div style={{ fontWeight: 700 }}>{t("shorts.make.generating")}</div>
            <div className="ai-progress__text">{t("shorts.make.generatingText")}</div>
            <div className="ai-progress__bar"><span /></div>
          </div>
        </div>
        <div className="row ai-footer">
          <span className="grow muted" style={{ fontSize: 13, lineHeight: "18px" }}>
            {t("ai.charged")} <Points value={g.points} size={14} />{t("ai.chargedRefund")}
          </span>
          {/* Once the job has started it cannot be stopped; leaving is still possible and the result is notified */}
          <Button disabled={cancel.isPending} onClick={() => (g.status === "pending" ? cancel.mutate() : goBack(navigate, "/shorts"))}>{t("common.cancel")}</Button>
        </div>
      </div>
    );
  }
  const retry = () => navigate(`/shorts/make${g.characterId ? `?as=${g.characterId}` : ""}`, { replace: true, state: { prompt: g.prompt, seconds: g.seconds, source: g.source } satisfies MakeState });
  if (g.status !== "done" || !video) {
    return (
      <div className="smake">
        <MakeHeader title={title} close={close} />
        <div className="smake__center">
          <EmptyState title={t(g.status === "cancelled" ? "ai.cancelled" : "shorts.make.failed")} text={t("shorts.make.refunded", { n: g.refunded || g.points })}>
            <Button onClick={retry}>{t("shorts.make.retry")}</Button>
            <Button variant="secondary" onClick={() => goBack(navigate, "/shorts")}>{t("common.back")}</Button>
          </EmptyState>
        </div>
      </div>
    );
  }
  if (!maker.poster) return <div className="smake"><MakeHeader title={title} close={close} /><ErrorView error={maker.error} onRetry={() => void maker.refetch()} /></div>;
  return <Publish g={g} videoKey={video.key} url={video.url} poster={video.posterUrl} used={video.used} character={maker.poster} />;
}

function Publish({ g, videoKey, url, poster, used, character }: { g: AiGenerationView; videoKey: string; url: string; poster: string | null; used: boolean; character: Poster }) {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [nsfw, setNsfw] = useState(g.nsfw);
  const [visibility, setVisibility] = useState<PostVisibility>("public");
  const [scheduledAt, setScheduledAt] = useState<number | null>(null);
  const [sheet, setSheet] = useState<"visibility" | "schedule" | null>(null);
  const [playing, setPlaying] = useState(false);
  const publish = useMutation({
    mutationFn: () => {
      const choice = readAudio(g.id);
      return api<{ id: string }>("/shorts", {
        method: "POST",
        body: {
          asAccountId: character.id,
          videoKey,
          text: text.trim(),
          nsfw,
          visibility,
          audio: choice.audio === "sound" && !choice.sound ? "original" : choice.audio,
          sound: choice.audio === "sound" && choice.sound ? { id: choice.sound.id, startMs: choice.sound.startMs } : undefined,
          scheduledAt: scheduledAt ? new Date(scheduledAt).toISOString() : undefined,
        },
      });
    },
    onSuccess: ({ id }) => {
      sessionStorage.removeItem(audioKey(g.id));
      void qc.invalidateQueries({ queryKey: ["profile", character.username, "shorts"] });
      void qc.invalidateQueries({ queryKey: ["ai"] });
      navigate(scheduledAt ? `/u/${character.username}` : `/shorts/${id}`, { replace: true });
    },
  });
  const again = useMutation({
    mutationFn: () => api<AiGenerationView>("/ai/videos", { method: "POST", body: { prompt: g.prompt, characterId: g.characterId ?? undefined, sourceKey: g.source?.key, aspect: g.aspect, seconds: g.seconds ?? undefined, nsfw: g.nsfw } }),
    onSuccess: (next) => {
      const choice = sessionStorage.getItem(audioKey(g.id));
      if (choice) sessionStorage.setItem(audioKey(next.id), choice);
      qc.setQueryData(["ai", "generation", next.id], next);
      void qc.invalidateQueries({ queryKey: ["ai", "info"] });
      navigate(`/shorts/make/${next.id}`, { replace: true });
    },
  });
  const error = publish.error ?? again.error;
  return (
    <div className="smake">
      <MakeHeader
        title={t("shorts.publish.title")}
        close={t("common.back")}
        trailing={<Button size="sm" disabled={used || publish.isPending} onClick={() => publish.mutate()}>{t("shorts.publish.submit")}</Button>}
      />
      <AccountRow c={character} />
      <div className="smake__pub">
        <button type="button" className="smake__video" aria-label={t("shorts.publish.preview")} onClick={() => setPlaying((p) => !p)} style={{ border: 0, padding: 0, cursor: "pointer" }}>
          {playing ? <video src={url} poster={poster ?? undefined} autoPlay loop playsInline muted /> : (
            <>
              {poster ? <img src={poster} alt="" onError={(e) => (e.currentTarget.hidden = true)} /> : null}
              <span style={{ position: "relative", display: "flex" }}><Icon name="play" size={28} /></span>
            </>
          )}
        </button>
        <label className="smake__caption">
          <textarea value={text} maxLength={SHORT_CAPTION_MAX} dir="auto" placeholder={t("shorts.publish.caption")} aria-label={t("shorts.publish.caption")} onChange={(e) => setText(e.target.value)} />
          <span className="smake__count">{text.length} / {SHORT_CAPTION_MAX}</span>
        </label>
      </div>
      <div className="smake__rows">
        <div className="toggle-row">
          <span className="toggle-row__icon"><Icon name="eye-off" size={18} /></span>
          <div className="grow">
            <div className="toggle-row__title">{t("compose.nsfw")}</div>
            <div className="toggle-row__text">{t("compose.nsfwHint")}</div>
          </div>
          <Switch checked={nsfw} onChange={setNsfw} label={t("compose.nsfw")} />
        </div>
        <button type="button" className="compose-row" onClick={() => setSheet("visibility")}>
          <span className="toggle-row__icon"><Icon name={VISIBILITY_ICON[visibility]} size={18} /></span>
          <span className="grow">{t("compose.visibility")}</span>
          <span className="compose-row__value">{t(`compose.visibility.${visibility}`)}</span>
        </button>
        <button type="button" className="compose-row" onClick={() => setSheet("schedule")}>
          <span className="toggle-row__icon"><Icon name="calendar" size={18} /></span>
          <span className="grow">{t("compose.schedule")}</span>
          <span className="compose-row__value">{scheduledAt ? plannedTime(scheduledAt) : t("compose.scheduleNow")}</span>
        </button>
      </div>
      <MenuRow description={t("shorts.publish.againCost", { n: g.points })} onClick={() => void (again.isPending || again.mutate())}>{t("shorts.publish.again")}</MenuRow>
      {used ? <div className="smake__error">{t("shorts.publish.used")}</div> : null}
      {error ? <div role="alert" className="smake__error">{t(error instanceof ApiError ? error.messageKey : "common.error.title")}</div> : null}
      <div className="smake__fill" />
      {sheet === "visibility" ? <VisibilitySheet value={visibility} onChange={setVisibility} onClose={() => setSheet(null)} /> : null}
      {sheet === "schedule" ? <ScheduleSheet value={scheduledAt} onChange={setScheduledAt} onClose={() => setSheet(null)} /> : null}
    </div>
  );
}
