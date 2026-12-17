import { POST_MEDIA_MAX, type CreatedPost, type ReplyPolicy, type SoundView, type DraftView, type PlaceRef, type PostDetailView, type PostVisibility, type StudioCharacter } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Dialog, Icon, IconButton, NameLine, NsfwMask, Sheet, Switch, type IconName } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useBlocker } from "react-router";
import { api, ApiError, holdPendingPosts } from "../lib/api.ts";
import { useActing } from "../lib/acting.ts";
import { plannedTime } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";
import { probe, upload, type UploadedMedia } from "../lib/upload.ts";
import { type AiPick, AiImageTool } from "./AiImage.tsx";
import { CopyAssist } from "./CopyAssist.tsx";
import { ImageEditor } from "./ImageEditor.tsx";
import { LocationSheet, REPLY_POLICY_ICON, ReplyPolicySheet, ScheduleSheet, TokenSuggestions, tokenAt, VISIBILITY_ICON, VisibilitySheet } from "./ComposeExtras.tsx";
import { PostSound } from "./SoundCard.tsx";
import { SoundPicker } from "./SoundPicker.tsx";
import { QuoteCard } from "./QuoteCard.tsx";
import { AccountSheet } from "./AccountSwitcher.tsx";

const MAX_TEXT = 2000;

/** A composer setting (board Compose): icon in a circle, label, current value */
function ComposeRow({ icon, label, value, onClick }: { icon: IconName; label: string; value: string; onClick: () => void }) {
  return (
    <button type="button" className="composer__row compose-row" onClick={onClick}>
      <span className="toggle-row__icon"><Icon name={icon} size={18} /></span>
      <span className="grow">{label}</span>
      <span className="compose-row__value">{value}</span>
    </button>
  );
}
const IMAGE_TYPES = "image/jpeg,image/png,image/webp,image/gif,image/avif";

/** A picked image: a local file until it is uploaded, or an upload already held by a resumed draft */
interface Picked {
  id: string;
  preview: string;
  file?: File;
  meta?: { width: number; height: number };
  uploaded?: UploadedMedia;
}

type Sheet = "visibility" | "replyPolicy" | "sound" | "location" | "schedule" | "aiImage" | "aiCopy" | null;

/** A GIF would lose its animation on the canvas */
const editable = (im: Picked) => !!im.file && im.file.type !== "image/gif";

const fromAi = (pick: AiPick): Picked[] =>
  pick.items.map((i) => ({ id: i.key, preview: i.posterUrl ?? i.url, uploaded: { key: i.key, kind: i.kind, width: i.width, height: i.height, durationMs: i.durationMs ?? undefined } }));

/** A post holds images, or one generated video alone */
const hasVideo = (xs: Picked[]) => xs.some((x) => x.uploaded?.kind === "video");

/**
 * Post composer (boards Compose, ComposeEmpty): identity (self or a managed Character), text with @mention and #topic
 * suggestions, up to POST_MEDIA_MAX images, NSFW flag, audience, location and publish time, plus Save draft.
 * `draftId` resumes one of the viewer's drafts or scheduled posts; `quoteOf` quotes a post, embedded under the text.
 * The location is a typed label, or a place picked from the suggestions when place search is on. Replies (compact) take text and images only; they
 * inherit the parent's audience.
 * Leaving the full composer with unsaved content asks to save a draft (board ComposeLeave); closing the dialog keeps
 * editing.
 * AI tools: generated pictures or a generated video, which goes alone (AiImageTool, or `ai` from the /ai/images
 * screen), and copywriting help on the full composer; crop, filters, text and stickers for picked images
 * (ImageEditor, in the browser) everywhere.
 */
export function ComposeBox({ replyTo, quoteOf, compact, draftId, ai, autoFocus, onDone, onCancel }: { replyTo?: string; quoteOf?: string; compact?: boolean; draftId?: string; ai?: AiPick; autoFocus?: boolean; onDone?: (saved: "posted" | "draft") => void; onCancel?: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { me } = useSession();
  const chars = useApi<{ items: StudioCharacter[] }>(["me", "characters"], "/me/characters", !compact && !draftId);
  const draft = useApi<DraftView>(["draft", draftId], `/drafts/${draftId}`, !!draftId);
  const { acting } = useActing();
  // Starts on the account picked in the switcher; an account marked NSFW starts with the flag on.
  const [asId, setAsId] = useState<string | null>(compact ? null : acting?.account.id ?? null);
  const [text, setText] = useState("");
  const [nsfw, setNsfw] = useState(!!ai?.nsfw || (!compact && !acting && !!me?.nsfwAccount));
  const [visibility, setVisibility] = useState<PostVisibility>("public");
  const [replyPolicy, setReplyPolicy] = useState<ReplyPolicy>("everyone");
  const [sound, setSound] = useState<SoundView | null>(null);
  const [location, setLocation] = useState("");
  const [place, setPlace] = useState<PlaceRef | null>(null);
  const [quoted, setQuoted] = useState(quoteOf ?? null);
  const quote = useApi<PostDetailView>(["post", quoted], `/posts/${quoted}`, !!quoted);
  const [scheduledAt, setScheduledAt] = useState<number | null>(null);
  const [images, setImages] = useState<Picked[]>(() => (ai ? fromAi(ai).slice(0, POST_MEDIA_MAX) : []));
  const [editing, setEditing] = useState<Picked | null>(null);
  const [caret, setCaret] = useState(0);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [picking, setPicking] = useState(false);
  const [problem, setProblem] = useState<{ key: MessageKey; n?: number } | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const [expanded, setExpanded] = useState(!!autoFocus);
  const files = useRef<HTMLInputElement>(null);
  // Set once a submit succeeded, so the navigation that follows is not held back.
  const finished = useRef(false);
  const snapshot = JSON.stringify([asId, text, nsfw, visibility, replyPolicy, sound?.id, location, place?.id, scheduledAt, images.map((im) => im.id)]);
  const [baseline, setBaseline] = useState(() => JSON.stringify([asId, "", nsfw, visibility, replyPolicy, sound?.id, location, place?.id, scheduledAt, []]));

  const loaded = draft.data;
  useEffect(() => {
    if (!loaded) return;
    setAsId(loaded.author.id === me?.id ? null : loaded.author.id);
    setText(loaded.text);
    setNsfw(loaded.nsfw);
    setVisibility(loaded.visibility);
    setReplyPolicy(loaded.replyPolicy);
    setSound(loaded.sound);
    setLocation(loaded.location ?? "");
    setPlace(loaded.place);
    setQuoted(loaded.quoteOf);
    setScheduledAt(loaded.publishAt ? Date.parse(loaded.publishAt) : null);
    setImages(loaded.media.map((m) => ({ id: m.key, preview: m.poster ?? m.url, uploaded: { key: m.key, kind: m.kind, width: m.width, height: m.height } })));
    const author = loaded.author.id === me?.id ? null : loaded.author.id;
    setBaseline(JSON.stringify([author, loaded.text, loaded.nsfw, loaded.visibility, loaded.replyPolicy, loaded.sound?.id, loaded.location ?? "", loaded.place?.id, loaded.publishAt ? Date.parse(loaded.publishAt) : null, loaded.media.map((m) => m.key)]));
  }, [loaded, me?.id]);

  const unsaved = !compact && !replyTo && (!!text.trim() || images.length > 0) && snapshot !== baseline;
  const blocker = useBlocker(({ currentLocation, nextLocation }) => unsaved && !finished.current && currentLocation.pathname !== nextLocation.pathname);
  const blockerRef = useRef(blocker);
  blockerRef.current = blocker;

  const submit = useMutation({
    mutationFn: async (mode: "posted" | "draft") => {
      const media: UploadedMedia[] = [];
      for (const im of images) {
        const done = im.uploaded ?? (await upload(im.file!, im.meta!));
        // Kept on the item, so a retry after a failed publish does not upload again
        im.uploaded = done;
        media.push(done);
      }
      const when = scheduledAt ? new Date(scheduledAt).toISOString() : null;
      if (draftId) {
        await api(`/drafts/${draftId}`, { method: "PATCH", body: { text, nsfw, media, visibility, replyPolicy, sound: sound?.id ?? null, location: location || null, place: location ? place : null, scheduledAt: when } });
        if (mode === "posted") await api(`/drafts/${draftId}/publish`, { method: "POST" });
        return;
      }
      const created = await api<CreatedPost>("/posts", {
        method: "POST",
        body: {
          text,
          nsfw,
          media,
          replyTo,
          quoteOf: quoted ?? undefined,
          asAccountId: asId ?? undefined,
          draft: mode === "draft",
          visibility,
          ...(replyTo ? {} : { replyPolicy, sound: sound?.id }),
          location: location || undefined,
          place: (location && place) || undefined,
          scheduledAt: when ?? undefined,
        },
      });
      if (created.post) holdPendingPosts();
    },
    onMutate: () => setProblem(null),
    onSuccess: (_r, mode) => {
      finished.current = true;
      setText("");
      setImages([]);
      setLocation("");
      setPlace(null);
      setSound(null);
      setScheduledAt(null);
      setExpanded(false);
      if (compact && area.current) area.current.style.height = "";
      void qc.invalidateQueries({ queryKey: mode === "draft" ? ["drafts"] : replyTo ? ["replies"] : ["feed"] });
      if (draftId) void qc.invalidateQueries({ queryKey: ["drafts"] });
      if (blockerRef.current.state === "blocked") blockerRef.current.proceed();
      else onDone?.(mode);
    },
    onError: (e) => {
      if (blockerRef.current.state === "blocked") blockerRef.current.reset();
      setProblem({ key: e instanceof ApiError ? e.messageKey : "common.error.title" });
    },
  });

  const pick = async (list: FileList | null) => {
    const room = POST_MEDIA_MAX - images.length;
    const chosen = [...(list ?? [])].slice(0, room);
    if (list && list.length > room) setProblem({ key: "compose.imagesMax", n: POST_MEDIA_MAX });
    for (const file of chosen) {
      try {
        const meta = await probe(file);
        setImages((xs) => [...xs, { id: crypto.randomUUID(), preview: URL.createObjectURL(file), file, meta }]);
      } catch (e) {
        setProblem({ key: e instanceof ApiError ? e.messageKey : "error.bad_request" });
      }
    }
  };

  const takeAi = (pick: AiPick) => {
    const picked = fromAi(pick);
    setImages((xs) => (hasVideo(picked) ? picked.slice(0, 1) : [...xs, ...picked.filter((p) => !xs.some((x) => x.id === p.id))].slice(0, POST_MEDIA_MAX)));
    if (pick.nsfw) setNsfw(true);
    setSheet(null);
  };
  const edited = (im: Picked, file: File, meta: { width: number; height: number }) => {
    URL.revokeObjectURL(im.preview);
    setImages((xs) => xs.map((x) => (x === im ? { ...x, file, meta, preview: URL.createObjectURL(file), uploaded: undefined } : x)));
    setEditing(null);
  };
  const addTags = (tags: string[]) => setText((cur) => `${cur.trimEnd()}${cur.trim() ? " " : ""}${tags.map((x) => `#${x}`).join(" ")}`.slice(0, MAX_TEXT));

  const token = tokenAt(text, caret);
  const complete = (value: string) => {
    if (!token) return;
    const next = `${text.slice(0, token.start)}${value} ${text.slice(caret)}`;
    const at = token.start + value.length + 1;
    setText(next);
    setCaret(at);
    requestAnimationFrame(() => area.current?.setSelectionRange(at, at));
  };
  const insert = (trigger: "@" | "#") => {
    const before = text.slice(0, caret);
    const lead = before && !/\s$/.test(before) ? " " : "";
    const next = `${before}${lead}${trigger}${text.slice(caret)}`;
    const at = caret + lead.length + 1;
    setText(next);
    setCaret(at);
    requestAnimationFrame(() => (area.current?.focus(), area.current?.setSelectionRange(at, at)));
  };

  const empty = !text.trim() && !images.length;
  const busy = submit.isPending || (!!draftId && draft.isPending);
  const scheduled = scheduledAt !== null;
  const thumbs = images.length ? (
    <div className="row" style={{ gap: 8, overflowX: "auto" }}>
      {images.map((im) => (
        <div key={im.id} style={{ flex: "none", position: "relative", width: compact ? 96 : 148, height: compact ? 96 : 148, borderRadius: 16, overflow: "hidden", background: "var(--placeholder)" }}>
          <img src={im.preview} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
          {im.uploaded?.kind === "video" ? (
            <span style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: "#fff" }}>
              <Icon name="play" size={28} />
            </span>
          ) : null}
          <span style={{ position: "absolute", top: 6, insetInlineEnd: 6 }}>
            <IconButton icon="close" label={t("compose.removeImage")} variant="plain" onClick={() => setImages((xs) => xs.filter((x) => x !== im))} />
          </span>
          {editable(im) ? (
            <span style={{ position: "absolute", bottom: 6, insetInlineEnd: 6 }}>
              <IconButton icon="edit" label={t("editor.open")} variant="plain" disabled={submit.isPending} onClick={() => setEditing(im)} />
            </span>
          ) : null}
        </div>
      ))}
    </div>
  ) : null;
  const fileInput = <input ref={files} type="file" accept={IMAGE_TYPES} multiple hidden onChange={(e) => (void pick(e.target.files), (e.target.value = ""))} />;
  const status = (
    <>
      {submit.isPending && images.some((im) => !im.uploaded) ? <div className="muted" role="status">{t("compose.uploading")}</div> : null}
      {problem ? <div role="alert" style={{ color: "var(--unread)" }}>{t(problem.key, { n: problem.n ?? 0 })}</div> : null}
      {editing?.file ? <ImageEditor file={editing.file} overlays onDone={(file, meta) => edited(editing, file, meta)} onClose={() => setEditing(null)} /> : null}
    </>
  );

  // The reply bar under a post (board Post): one line until it is used, then taller with the tools in a row below (x.com)
  if (compact) {
    return (
      <div className={expanded || !empty ? "reply-bar reply-bar--open" : "reply-bar"}>
        <Avatar src={me?.avatar} size={36} alt={me?.displayName} />
        <textarea
          ref={area}
          className="reply-bar__input"
          rows={1}
          autoFocus={autoFocus}
          value={text}
          maxLength={MAX_TEXT}
          dir="auto"
          aria-label={t("compose.replyPlaceholder")}
          placeholder={t("compose.replyPlaceholder")}
          onChange={(e) => {
            setText(e.target.value);
            setCaret(e.target.selectionStart);
            e.target.style.height = "auto";
            e.target.style.height = `${e.target.scrollHeight}px`;
          }}
          onFocus={() => setExpanded(true)}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !empty && !busy) submit.mutate("posted");
            if (e.key === "Escape" && onCancel) onCancel();
          }}
        />
        <div className="reply-bar__extra">
          {token ? <TokenSuggestions token={token} onPick={complete} /> : null}
          {thumbs}
          {status}
        </div>
        <div className="reply-bar__tools">
          <IconButton icon="images" variant="plain" label={t("compose.addImages")} disabled={images.length >= POST_MEDIA_MAX || hasVideo(images)} onClick={() => files.current?.click()} />
          {expanded || !empty ? <IconButton icon="at-sign" variant="plain" label={t("compose.mention")} onClick={() => insert("@")} /> : null}
          <span className="grow" />
          {text ? <span className="composer__count">{text.length} / {MAX_TEXT}</span> : null}
          <Button size="sm" disabled={empty || busy} onClick={() => submit.mutate("posted")}>{t("post.reply")}</Button>
        </div>
        {fileInput}
      </div>
    );
  }

  const author = asId ? chars.data?.items.find((c) => c.account.id === asId)?.account : null;
  const who = author ?? (me ? { displayName: me.displayName, avatar: me.avatar, verified: me.verified, kind: "human" as const } : null);
  const canSwitch = !draftId && !!chars.data?.items.length;
  return (
    <div className={submit.isPending ? "composer composer--busy" : "composer"}>
      <div className="edit-head composer__head">
        <button type="button" className="edit-head__cancel" onClick={onCancel}>{t("common.cancel")}</button>
        <h1 className="edit-head__title">{t("compose.title")}</h1>
        <Link to="/compose/drafts" className="composer__drafts">{t("compose.drafts")}</Link>
        <Button size="sm" disabled={empty || busy} onClick={() => submit.mutate("posted")}>{t(scheduled ? "compose.scheduleSubmit" : "compose.submit")}</Button>
      </div>
      <fieldset className="composer__body" disabled={submit.isPending}>
        {who ? (
          <button type="button" className="composer__who" disabled={!canSwitch} onClick={() => setPicking(true)}>
            <Avatar src={who.avatar} size={40} alt="" />
            <span className="grow">
              <NameLine name={who.displayName} verified={who.verified} ai={who.kind === "character"} />
              <span className="composer__who-note">{canSwitch ? `${t("compose.postingAs")} · ${t("compose.switchAccount")}` : t("compose.postingAs")}</span>
            </span>
          </button>
        ) : null}
        <textarea
          ref={area}
          className="composer__text"
          value={text}
          maxLength={MAX_TEXT}
          dir="auto"
          aria-label={t("compose.placeholder")}
          placeholder={t(quoted ? "compose.quotePlaceholder" : "compose.placeholder")}
          onChange={(e) => (setText(e.target.value), setCaret(e.target.selectionStart))}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        />
        {token ? <div className="composer__pad"><TokenSuggestions token={token} onPick={complete} /></div> : null}
        {quote.data ? (
          <div className="composer__pad">
            <QuoteCard quote={{ id: quote.data.id, unavailable: false, author: quote.data.author, text: quote.data.text, media: quote.data.media, nsfw: quote.data.nsfw, createdAt: quote.data.createdAt }} />
          </div>
        ) : quote.error ? (
          <div className="composer__pad"><QuoteCard quote={{ id: quoted!, unavailable: true }} /></div>
        ) : null}
        {images.length ? (
          <div className="composer__media">
            {images.map((im) => (
              <div key={im.id} className="composer__thumb">
                {nsfw ? (
                  <div className="composer__thumb-fill"><NsfwMask revealed={false} label={t("compose.nsfw")}><img src={im.preview} alt="" /></NsfwMask></div>
                ) : (
                  <img src={im.preview} alt="" />
                )}
                {!nsfw && im.uploaded?.kind === "video" ? <span className="composer__thumb-play"><Icon name="play" size={28} /></span> : null}
                <button type="button" className="composer__thumb-btn composer__thumb-btn--top" aria-label={t("compose.removeImage")} onClick={() => setImages((xs) => xs.filter((x) => x !== im))}><Icon name="close" size={16} /></button>
                {editable(im) ? (
                  <button type="button" className="composer__thumb-btn composer__thumb-btn--bottom" aria-label={t("editor.open")} onClick={() => setEditing(im)}><Icon name="edit" size={16} /></button>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
        {sound ? <div className="composer__pad"><PostSound sound={sound} onRemove={() => setSound(null)} /></div> : null}
        <div className="composer__settings">
          <div className="toggle-row composer__row">
            <span className="toggle-row__icon"><Icon name="eye-off" size={18} /></span>
            <div className="grow">
              <div className="toggle-row__title">{t("compose.nsfw")}</div>
              <div className="toggle-row__text">{t("compose.nsfwHint")}</div>
            </div>
            <Switch checked={nsfw} onChange={setNsfw} label={t("compose.nsfw")} />
          </div>
          <ComposeRow icon={VISIBILITY_ICON[visibility]} label={t("compose.visibility")} value={t(`compose.visibility.${visibility}`)} onClick={() => setSheet("visibility")} />
          <ComposeRow icon={REPLY_POLICY_ICON[replyPolicy]} label={t("compose.replyPolicy")} value={t(`compose.replyPolicy.${replyPolicy}`)} onClick={() => setSheet("replyPolicy")} />
          <ComposeRow icon="location" label={t("compose.location")} value={location || t("compose.locationNone")} onClick={() => setSheet("location")} />
          <ComposeRow icon="calendar" label={t("compose.schedule")} value={scheduledAt ? plannedTime(scheduledAt) : t("compose.scheduleNow")} onClick={() => setSheet("schedule")} />
        </div>
        <div className="composer__tools">
          <IconButton icon="images" variant="plain" label={t("compose.addImages")} disabled={images.length >= POST_MEDIA_MAX || hasVideo(images)} onClick={() => files.current?.click()} />
          <IconButton icon="character" variant="plain" label={t("compose.aiImage")} disabled={images.length >= POST_MEDIA_MAX || hasVideo(images)} onClick={() => setSheet("aiImage")} />
          <IconButton icon="sparkle" variant="plain" label={t("compose.aiCopy")} disabled={!text.trim()} onClick={() => setSheet("aiCopy")} />
          <IconButton icon="music" variant="plain" label={t("compose.addSound")} onClick={() => setSheet("sound")} />
          <IconButton icon="calendar" variant="plain" label={t("compose.schedule")} onClick={() => setSheet("schedule")} />
          <IconButton icon="at-sign" variant="plain" label={t("compose.mention")} onClick={() => insert("@")} />
          <IconButton icon="trend" variant="plain" label={t("compose.topic")} onClick={() => insert("#")} />
          {fileInput}
          <span className="grow" />
          <span className="composer__count">{text.length} / {MAX_TEXT}</span>
        </div>
        {submit.isPending && images.some((im) => !im.uploaded) ? <div className="composer__pad muted" role="status">{t("compose.uploading")}</div> : null}
        {problem ? <div className="composer__pad" role="alert" style={{ color: "var(--unread)" }}>{t(problem.key, { n: problem.n ?? 0 })}</div> : null}
      </fieldset>
      {picking ? <AccountSheet title={t("compose.chooseAccount")} current={asId} onPick={(id) => (setAsId(id), setPicking(false))} onClose={() => setPicking(false)} /> : null}
      {sheet === "visibility" ? <VisibilitySheet value={visibility} onChange={setVisibility} onClose={() => setSheet(null)} /> : null}
      {sheet === "replyPolicy" ? <ReplyPolicySheet value={replyPolicy} onChange={setReplyPolicy} onClose={() => setSheet(null)} /> : null}
      {sheet === "sound"
        ? createPortal(
            <Sheet title={t("compose.addSound")} onClose={() => setSheet(null)}>
              <SoundPicker as={asId ?? undefined} onPick={(s) => (setSound(s), setSheet(null))} />
            </Sheet>,
            document.body,
          )
        : null}
      {sheet === "location" ? <LocationSheet value={location} onChange={(label, picked) => (setLocation(label), setPlace(picked))} onClose={() => setSheet(null)} /> : null}
      {sheet === "schedule" ? <ScheduleSheet value={scheduledAt} onChange={setScheduledAt} onClose={() => setSheet(null)} /> : null}
      {sheet === "aiImage"
        ? createPortal(
            <Sheet title={t("ai.title")} onClose={() => setSheet(null)}>
              <AiImageTool targets={["post"]} maxPost={POST_MEDIA_MAX - images.length} onUse={takeAi} />
            </Sheet>,
            document.body,
          )
        : null}
      {sheet === "aiCopy" ? <CopyAssist text={text} onReplace={setText} onAddTags={addTags} onClose={() => setSheet(null)} /> : null}
      {editing?.file ? <ImageEditor file={editing.file} overlays onDone={(file, meta) => edited(editing, file, meta)} onClose={() => setEditing(null)} /> : null}
      {blocker.state === "blocked" ? (
        <Dialog title={t("compose.leaveTitle")} text={t("compose.leaveText")} onClose={() => blocker.reset()}>
          <Button disabled={submit.isPending} onClick={() => submit.mutate("draft")}>{t("compose.leaveSave")}</Button>
          <Button variant="secondary" disabled={submit.isPending} onClick={() => blocker.proceed()}>{t("compose.leaveDiscard")}</Button>
        </Dialog>
      ) : null}
    </div>
  );
}
