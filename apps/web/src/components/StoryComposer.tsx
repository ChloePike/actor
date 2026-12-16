import type { LibraryItemView, PublicConfig, SoundView, StoryQuotaView, StudioCharacter } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Chip, Dialog, Icon, type IconName, Sheet, Skeleton } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { api, ApiError } from "../lib/api.ts";
import { useActing } from "../lib/acting.ts";
import { useApi } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";
import { completeUpload, mediaKind, probe, upload } from "../lib/upload.ts";
import { type AiPick, AiImageTool } from "./AiImage.tsx";
import { ImageEditor } from "./ImageEditor.tsx";
import { PagedList } from "./PagedList.tsx";
import { Empty } from "./States.tsx";
import { StoryCamera } from "./StoryCamera.tsx";
import { type PickedSound, SoundSheet, soundInput, soundTitle } from "./StorySound.tsx";
import { type ComposerOverlay, OverlayEditor, OverlayForm, type OverlayKind, overlayInput } from "./StoryOverlays.tsx";

const MAX_VIDEO_S = 60;
/** How long the viewer shows an image Story (StoryViewer IMAGE_MS), so the length of an image Story's sound clip */
const IMAGE_MS = 5000;
const MAX_OVERLAYS = 10;

/** An answer to one of the author's Q&A stickers, shared to a new Story by that author */
export interface SharedAnswer {
  authorId: string;
  storyId: string;
  responderId: string;
  prompt: string;
  text: string;
}

type Picked =
  | { source: "file"; file: File; url: string; meta: { width: number; height: number; durationMs?: number } }
  | { source: "library"; item: LibraryItemView };

const TOOLS: Array<{ kind: OverlayKind; icon: IconName; label: MessageKey }> = [
  { kind: "text", icon: "type", label: "stories.overlay.text" },
  { kind: "emoji", icon: "smile", label: "stories.overlay.emoji" },
  { kind: "mention", icon: "at-sign", label: "stories.overlay.mention" },
  { kind: "link", icon: "link", label: "stories.overlay.link" },
  { kind: "poll", icon: "poll", label: "stories.overlay.poll" },
  { kind: "question", icon: "help", label: "stories.overlay.question" },
];

/**
 * Story composer: take the media from the device (album), from earlier uploads (library), the camera or a generated
 * picture or video (AI tab, or `ai` from the /ai/images screen; the viewer's own upload, so it goes as a library pick),
 * crop and filter a picked image, add overlays, publish as yourself or a managed Character.
 * Upload order: presign -> PUT to R2 -> create the story -> complete (queues transcode/scan for that story). Library
 * picks are already processed and skip the upload.
 * The daily cap is checked before uploading so a capped user never uploads a file that cannot be posted.
 * Sharing a Q&A answer starts with its sticker placed and the author fixed to the account that was asked.
 * A sound (an audio upload, or `sound` from "use this sound") is uploaded on share, before the Story is created.
 */
const aiItem = (pick: AiPick): Picked => {
  const i = pick.items[0]!;
  return { source: "library", item: { key: i.key, kind: i.kind, thumb: i.posterUrl ?? i.url, width: i.width, height: i.height, durationMs: i.durationMs, createdAt: "" } };
};

export function StoryComposer({ answer, sound: reused, ai, onDone, onClose }: { answer?: SharedAnswer; sound?: SoundView; ai?: AiPick; onDone: (username: string) => void; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { me } = useSession();
  const chars = useApi<{ items: StudioCharacter[] }>(["me", "characters"], "/me/characters");
  const { acting } = useActing();
  const [asId, setAsId] = useState<string | null>(answer ? (answer.authorId !== me?.id ? answer.authorId : null) : acting?.account.id ?? null);
  const quota = useApi<StoryQuotaView>(["stories", "quota", asId], `/stories/quota${asId ? `?as=${encodeURIComponent(asId)}` : ""}`);
  const tiers = useApi<PublicConfig>(["config"], "/config").data?.tiers;
  const [picked, setPicked] = useState<Picked | null>(() => (ai?.items.length ? aiItem(ai) : null));
  const [editing, setEditing] = useState(false);
  const [tab, setTab] = useState(0);
  const [initial] = useState<ComposerOverlay[]>(() =>
    answer ? [{ type: "answer", storyId: answer.storyId, responderId: answer.responderId, prompt: answer.prompt, text: answer.text, x: 0.5, y: 0.45, scale: 1, rotation: 0 }] : [],
  );
  const [overlays, setOverlays] = useState(initial);
  const [tool, setTool] = useState<OverlayKind | null>(null);
  const [nsfw, setNsfw] = useState(!!ai?.nsfw);
  const [sound, setSound] = useState<PickedSound | null>(reused ? { source: "existing", sound: reused, startMs: 0 } : null);
  const [soundOpen, setSoundOpen] = useState(false);
  const [problem, setProblem] = useState<MessageKey | null>(null);
  // "start": the day's Stories were already used on opening (board StoryLimit), so "Got it" leaves the composer
  const [limitOpen, setLimitOpen] = useState<false | "start" | "share">(false);
  const input = useRef<HTMLInputElement>(null);
  const author = asId ? chars.data?.items.find((c) => c.account.id === asId)?.account : null;
  const name = author?.displayName ?? me?.displayName ?? "";
  const username = author?.username ?? me?.username ?? "";
  const capped = !!quota.data && quota.data.used >= quota.data.limit;

  useEffect(() => () => void (picked?.source === "file" && URL.revokeObjectURL(picked.url)), [picked]);
  const warned = useRef(false);
  useEffect(() => {
    if (capped && !warned.current && !answer) {
      warned.current = true;
      setLimitOpen("start");
    }
  }, [capped, answer]);

  const choose = async (file: File | undefined) => {
    setProblem(null);
    if (!file) return;
    const kind = mediaKind(file);
    if (kind !== "image" && kind !== "video") return setProblem("error.bad_request");
    try {
      const meta = await probe(file);
      if (meta.durationMs && meta.durationMs > MAX_VIDEO_S * 1000) return setProblem("stories.videoTooLong");
      setPicked({ source: "file", file, url: URL.createObjectURL(file), meta });
    } catch (e) {
      setProblem(e instanceof ApiError ? e.messageKey : "error.bad_request");
    }
  };

  const publish = useMutation({
    mutationFn: async (p: Picked) => {
      const common = { overlays: overlays.map(overlayInput), nsfw, asAccountId: asId ?? undefined, sound: sound ? await soundInput(sound, asId ?? undefined) : undefined };
      if (p.source === "library") return void (await api("/stories", { method: "POST", body: { library: p.item.key, ...common } }));
      const media = await upload(p.file, p.meta);
      const { id } = await api<{ id: string }>("/stories", { method: "POST", body: { media, ...common } });
      await completeUpload(media, { type: "story", id });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["stories"] });
      onDone(username);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === "story_limit") {
        void quota.refetch();
        setLimitOpen("share");
      } else setProblem(e instanceof ApiError ? e.messageKey : "common.error.title");
    },
  });

  const share = () => {
    if (!picked) return;
    if (capped) return setLimitOpen("share");
    setProblem(null);
    publish.mutate(picked);
  };

  const quotaLine = quota.data ? (
    capped ? t("stories.quotaUsed", { n: quota.data.limit }) : t("stories.quotaLeft", { n: quota.data.limit - quota.data.used, h: quota.data.ttlHours })
  ) : quota.isPending ? <Skeleton width={140} height={10} /> : null;

  const fileInput = <input ref={input} type="file" accept="image/*,video/*" hidden onChange={(e) => void choose(e.target.files?.[0])} />;
  const alert = problem ? <div role="alert" style={{ color: "var(--unread)", padding: "0 16px" }}>{t(problem, { s: MAX_VIDEO_S })}</div> : null;
  // Board StoryLimit: the daily count of every tier, from the tier config
  const limitText = tiers
    ? Object.entries(tiers)
        .sort(([a], [b]) => Number(a) - Number(b))
        .map(([tier, e]) => t("stories.limitTier", { tier: t(`membership.tier${Math.min(Number(tier), 2)}` as MessageKey), n: e.storiesPerDay }))
        .join(" ")
    : t("stories.limitText", { n: quota.data?.limit ?? 1 });
  const limitDialog = limitOpen ? (
    <Dialog title={t("error.story_limit")} text={limitText} onClose={() => setLimitOpen(false)}>
      <Button onClick={() => navigate("/membership")}>{t("stories.seeMembership")}</Button>
      <Button variant="secondary" onClick={() => (limitOpen === "start" ? onClose() : setLimitOpen(false))}>{t("stories.gotIt")}</Button>
    </Dialog>
  ) : null;

  if (!picked) {
    // Board StoryPick: source chips in this order
    const tabs: MessageKey[] = ["stories.tabs.album", "stories.tabs.library", "stories.tabs.ai", "stories.tabs.camera"];
    return (
      <>
      <div className="edit-head composer__head">
        <button type="button" className="edit-head__cancel" onClick={onClose}>{t("common.close")}</button>
        <h1 className="edit-head__title">{t("stories.new")}</h1>
        <span className="edit-head__cancel" aria-hidden />
      </div>
      <div className="stack" style={{ paddingTop: 12 }}>
        {chars.data?.items.length && !answer ? (
          <div className="row" style={{ flexWrap: "wrap", gap: 8, padding: "0 16px" }}>
            <span className="muted">{t("compose.postAs")}</span>
            <Chip selected={!asId} onClick={() => setAsId(null)}>@{me?.username}</Chip>
            {chars.data.items.map(({ account: c }) => (
              <Chip key={c.id} selected={asId === c.id} onClick={() => setAsId(c.id)}>@{c.username}</Chip>
            ))}
          </div>
        ) : null}
        <div className="story-sources">
          {tabs.map((k, i) => <Chip key={k} selected={tab === i} onClick={() => setTab(i)}>{t(k)}</Chip>)}
        </div>
        {tab === 0 ? (
          <>
            {quotaLine ? <p className="story-album__hint">{quotaLine}</p> : null}
            <StoryAlbum onDevice={() => input.current?.click()} onPick={(item) => (setProblem(null), setPicked({ source: "library", item }))} />
          </>
        ) : null}
        {tab === 1 ? <StoryLibrary onPick={(item) => (setProblem(null), setPicked({ source: "library", item }))} /> : null}
        {tab === 3 ? <StoryCamera maxSeconds={MAX_VIDEO_S} onCapture={(f) => void choose(f)} /> : null}
        {tab === 2 ? <AiImageTool targets={["story"]} maxPost={0} onUse={(pick) => (setProblem(null), setNsfw(pick.nsfw), setPicked(aiItem(pick)))} /> : null}
        {alert}
        {fileInput}
        {limitDialog}
      </div>
      </>
    );
  }

  const video = picked.source === "file" ? mediaKind(picked.file) === "video" : picked.item.kind === "video";
  const clipMs = video ? Math.min((picked.source === "file" ? picked.meta.durationMs : picked.item.durationMs) ?? MAX_VIDEO_S * 1000, MAX_VIDEO_S * 1000) : IMAGE_MS;
  return (
    <>
      <div className="story-compose">
        {picked.source === "library" ? (
          <img className="story__media" src={picked.item.thumb ?? undefined} alt="" />
        ) : video && picked.source === "file" ? (
          <video className="story__media" src={picked.url} autoPlay muted loop playsInline />
        ) : (
          <img className="story__media" src={picked.url} alt="" />
        )}
        <OverlayEditor overlays={overlays} onChange={setOverlays} />
        <div className="story-compose__top">
          <button type="button" className="story-compose__btn" aria-label={t("common.close")} onClick={() => (setPicked(null), setOverlays(initial))} disabled={publish.isPending}>
            <Icon name="close" size={20} />
          </button>
          <span className="grow" />
          {picked.source === "file" && !video && picked.file.type !== "image/gif" ? (
            <button type="button" className="story-compose__btn" aria-label={t("editor.open")} disabled={publish.isPending} onClick={() => setEditing(true)}>
              <Icon name="edit" size={20} />
            </button>
          ) : null}
          {TOOLS.filter((x) => (x.kind !== "poll" && x.kind !== "question") || !overlays.some((o) => o.type === x.kind)).map((x) => (
            <button key={x.kind} type="button" className="story-compose__btn" aria-label={t(x.label)} disabled={overlays.length >= MAX_OVERLAYS || publish.isPending} onClick={() => setTool(x.kind)}>
              {x.kind === "text" ? <span className="story-compose__aa">Aa</span> : <Icon name={x.icon} size={20} />}
            </button>
          ))}
          <button type="button" className="story-compose__btn" aria-label={t("stories.sound.add")} aria-pressed={!!sound} disabled={publish.isPending} onClick={() => setSoundOpen(true)}>
            <Icon name="music" size={20} />
          </button>
          <button type="button" className="story-compose__btn" aria-label={t("compose.nsfw")} aria-pressed={nsfw} onClick={() => setNsfw(!nsfw)}>
            <Icon name="eye-off" size={20} />
          </button>
        </div>
        {sound ? (
          <button type="button" className="story__sound" style={{ background: "none", border: 0, padding: 0, cursor: "pointer", top: 64, left: 16 }} onClick={() => setSoundOpen(true)}>
            <Icon name="music" size={16} />
            {soundTitle(sound)}
          </button>
        ) : null}
        <div className="story-compose__bottom">
          <span className="story-compose__who">
            <span style={{ display: "flex", borderRadius: "50%", boxShadow: "0 0 0 2px #fff" }}>
              <Avatar src={author?.avatar} size={36} alt={name} />
            </span>
            <span style={{ minWidth: 0 }}>
              <b>{name}</b>
              <small>{quotaLine}</small>
            </span>
          </span>
          <Button onClick={share} disabled={publish.isPending}>{t(publish.isPending ? "stories.uploading" : "stories.share")}</Button>
        </div>
      </div>
      {tool
        ? createPortal(
            <Sheet title={t(TOOLS.find((x) => x.kind === tool)!.label)} onClose={() => setTool(null)}>
              <OverlayForm
                kind={tool}
                onAdd={(o) => {
                  setOverlays([...overlays, o]);
                  setTool(null);
                }}
              />
            </Sheet>,
            document.body,
          )
        : null}
      {editing && picked.source === "file" ? (
        <ImageEditor
          file={picked.file}
          onClose={() => setEditing(false)}
          onDone={(file, meta) => {
            setPicked({ source: "file", file, url: URL.createObjectURL(file), meta });
            setEditing(false);
          }}
        />
      ) : null}
      {soundOpen ? <SoundSheet value={sound} clipMs={clipMs} as={asId ?? undefined} onChange={setSound} onClose={() => setSoundOpen(false)} /> : null}
      {alert}
      {limitDialog}
    </>
  );
}

/**
 * Album tab (board StoryPick). A web app cannot list the phone's album, so the grid holds the viewer's own recent
 * media (scanned uploads and generated pictures and videos, the library's list) after a first tile that opens the
 * device picker; on phones that picker also offers the camera.
 */
function StoryAlbum({ onDevice, onPick }: { onDevice: () => void; onPick: (item: LibraryItemView) => void }) {
  const t = useT();
  return (
    <div className="story-album">
      <button type="button" className="story-album__tile story-album__device" onClick={onDevice}>
        <Icon name="images" size={24} />
        {t("stories.pick")}
      </button>
      <PagedList<LibraryItemView>
        queryKey={["stories", "library"]}
        path="/stories/library"
        skeleton={[0, 1, 2, 3, 4].map((i) => <span key={`s${i}`} className="story-album__tile" aria-hidden />)}
        empty={<p className="story-album__empty">{t("stories.pickText", { s: MAX_VIDEO_S })}</p>}
      >
        {(item) => (
          <button key={item.key} type="button" className="story-album__tile story-library__item" aria-label={t(item.kind === "video" ? "stories.libraryVideo" : "stories.libraryImage")} onClick={() => onPick(item)}>
            {item.thumb ? <img src={item.thumb} alt="" loading="lazy" /> : null}
            {item.kind === "video" ? <Icon name="play" size={18} /> : null}
          </button>
        )}
      </PagedList>
    </div>
  );
}

/** Library tab: the viewer's earlier uploads, newest first, paged */
function StoryLibrary({ onPick }: { onPick: (item: LibraryItemView) => void }) {
  const t = useT();
  return (
    <div className="story-library">
      <PagedList<LibraryItemView>
        queryKey={["stories", "library"]}
        path="/stories/library"
        skeleton={[0, 1, 2, 3, 4, 5].map((i) => <span key={`s${i}`} className="story-library__skel"><Skeleton height={12} width="60%" /></span>)}
        empty={<div style={{ gridColumn: "1 / -1" }}><Empty icon="images" title="stories.libraryEmpty" text="stories.libraryEmptyText" /></div>}
      >
        {(item) => (
          <button key={item.key} type="button" className="story-library__item" aria-label={t(item.kind === "video" ? "stories.libraryVideo" : "stories.libraryImage")} onClick={() => onPick(item)}>
            {item.thumb ? <img src={item.thumb} alt="" loading="lazy" /> : null}
            {item.kind === "video" ? <Icon name="play" size={18} /> : null}
          </button>
        )}
      </PagedList>
    </div>
  );
}
