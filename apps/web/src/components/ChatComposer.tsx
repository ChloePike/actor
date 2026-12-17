import type { AccountSummary, AssetPrices, AssetRequestResult, PlaceRef, SoundView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Chip, Composer, Icon, IconButton, Menu, Points, Sheet, TextField, type IconName } from "@app/ui";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { api, ApiError } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { AccountPicker } from "./AccountPicker.tsx";
import { formatDuration } from "../lib/format.ts";
import { LocationSheet } from "./ComposeExtras.tsx";
import { SoundPicker } from "./SoundPicker.tsx";
import { TipSheet } from "./TipSheet.tsx";

/** Longest voice message */
const MAX_VOICE_MS = 5 * 60_000;
/** Types the upload accepts for audio; the recorder uses the first one the browser can record */
const VOICE_TYPES = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"];

/**
 * The chat composer: text, the attach sheet (photos and videos, a contact card, a place, music, asking a Character
 * for a photo or video) and voice messages recorded in the browser. Sending is the screen's: it gets the text, the
 * picked files, the recording, the account, the place or the sound. `replying` shows the quoted message above the box.
 */
export function ChatComposer({
  placeholder,
  disabled,
  onText,
  onFiles,
  onVoice,
  onContact,
  onPlace,
  onSound,
  onType,
  replying,
  onCancelReply,
  ask,
  tipTo,
}: {
  placeholder?: string;
  /** Shown but not usable yet (the chat is loading) */
  disabled?: boolean;
  onText: (text: string) => void;
  onFiles: (files: File[]) => void;
  onVoice: (file: File, durationMs: number) => void;
  onContact: (account: AccountSummary) => void;
  onPlace: (label: string, place: PlaceRef | null) => void;
  onSound: (sound: SoundView) => void;
  onType?: () => void;
  replying?: { name: string; text: string } | null;
  onCancelReply?: () => void;
  /** Characters in the chat that can be asked for a photo or video from their asset library */
  ask?: { conversationId: string; characters: AccountSummary[] };
  /** The other member of a DM, who can be tipped from the attach sheet */
  tipTo?: AccountSummary;
}) {
  const t = useT();
  const photos = useRef<HTMLInputElement>(null);
  const videos = useRef<HTMLInputElement>(null);
  const [attach, setAttach] = useState(false);
  const [tipping, setTipping] = useState(false);
  const [asking, setAsking] = useState(false);
  const [contact, setContact] = useState(false);
  const [locating, setLocating] = useState(false);
  const [music, setMusic] = useState(false);
  const [recording, setRecording] = useState(false);
  const canRecord = typeof MediaRecorder !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
  const pick = (input: HTMLInputElement) => {
    const files = [...(input.files ?? [])];
    input.value = "";
    if (files.length) onFiles(files);
  };
  const tile = (icon: IconName, label: string, onClick: () => void) => (
    <button type="button" onClick={() => { setAttach(false); onClick(); }}>
      <span className="chat-attach__tile"><Icon name={icon} size={24} /></span>
      {label}
    </button>
  );
  return (
    <>
      <input ref={photos} type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/avif" multiple hidden onChange={(e) => pick(e.currentTarget)} />
      <input ref={videos} type="file" accept="video/mp4,video/quicktime,video/webm" hidden onChange={(e) => pick(e.currentTarget)} />
      {replying ? (
        <div className="chat-replying" role="status">
          <span>
            <b>{t("chat.replying", { name: replying.name })}</b>
            <span dir="auto">{replying.text}</span>
          </span>
          <IconButton variant="plain" icon="close" label={t("chat.replyCancel")} onClick={onCancelReply} />
        </div>
      ) : null}
      {recording ? (
        <VoiceRecorder onDone={(r) => { setRecording(false); if (r) onVoice(r.file, r.durationMs); }} />
      ) : (
        <Composer placeholder={placeholder} disabled={disabled} onSend={onText} onAdd={() => setAttach(true)} onMic={canRecord ? () => setRecording(true) : undefined} onType={onType} />
      )}
      {attach ? (
        <Menu align="start" label={t("chat.attach")} onClose={() => setAttach(false)}>
          <div className="chat-attach">
            {tile("images", t("chat.attach.photos"), () => photos.current?.click())}
            {tile("shorts", t("chat.attach.video"), () => videos.current?.click())}
            {canRecord ? tile("mic", t("chat.attach.voice"), () => setRecording(true)) : null}
            {tipTo ? tile("gift", t("chat.attach.tip"), () => setTipping(true)) : null}
            {ask?.characters.length ? tile("character", t("chat.attach.ask"), () => setAsking(true)) : null}
            {tile("profile", t("chat.attach.contact"), () => setContact(true))}
            {tile("pin", t("chat.attach.location"), () => setLocating(true))}
            {tile("music", t("chat.attach.music"), () => setMusic(true))}
          </div>
          {ask?.characters.length ? <AskPrices /> : null}
        </Menu>
      ) : null}
      {tipping && tipTo ? <TipSheet to={tipTo} path={`/accounts/${tipTo.id}/tips`} onClose={() => setTipping(false)} /> : null}
      {asking && ask ? <AskSheet conversationId={ask.conversationId} characters={ask.characters} onClose={() => setAsking(false)} /> : null}
      {contact ? (
        <Sheet title={t("chat.contact.title")} onClose={() => setContact(false)}>
          <AccountPicker selected={[]} onToggle={(a) => { setContact(false); onContact(a); }} />
        </Sheet>
      ) : null}
      {music ? (
        <Sheet title={t("chat.attach.music")} onClose={() => setMusic(false)}>
          <SoundPicker onPick={(s) => { setMusic(false); onSound(s); }} />
        </Sheet>
      ) : null}
      {locating ? <LocationSheet value="" submitLabel={t("common.send")} onChange={(label, place) => { if (label) onPlace(label, place); }} onClose={() => setLocating(false)} /> : null}
    </>
  );
}

/** What asking a Character for a photo or video costs (board ChatAttach) */
function AskPrices() {
  const t = useT();
  const prices = useApi<AssetPrices>(["chat", "asset-prices"], "/chat/asset-prices");
  if (!prices.data || (!prices.data.image && !prices.data.video)) return null;
  const [before, mid = "", after = ""] = t("chat.attach.prices").split(/\{image\}|\{video\}/);
  return (
    <div className="chat-attach__note">
      {before}<Points value={prices.data.image} size={12} />{mid}<Points value={prices.data.video} size={12} />{after}
    </div>
  );
}

/** Records one voice message; onDone(null) when cancelled or the microphone is refused. */
function VoiceRecorder({ onDone }: { onDone: (r: { file: File; durationMs: number } | null) => void }) {
  const t = useT();
  const [elapsed, setElapsed] = useState(0);
  const [denied, setDenied] = useState(false);
  const rec = useRef<{ recorder: MediaRecorder; stream: MediaStream; started: number; send: boolean } | null>(null);
  const done = useRef(onDone);
  done.current = onDone;

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    navigator.mediaDevices.getUserMedia({ audio: true }).then(
      (stream) => {
        if (cancelled) return stream.getTracks().forEach((tr) => tr.stop());
        const mimeType = VOICE_TYPES.find((m) => MediaRecorder.isTypeSupported(m));
        const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
        const chunks: Blob[] = [];
        const state = { recorder, stream, started: Date.now(), send: false };
        rec.current = state;
        recorder.ondataavailable = (e) => chunks.push(e.data);
        recorder.onstop = () => {
          stream.getTracks().forEach((tr) => tr.stop());
          const durationMs = Date.now() - state.started;
          if (!state.send || !chunks.length) return done.current(null);
          const type = (recorder.mimeType || mimeType || "audio/webm").split(";")[0]!;
          done.current({ file: new File(chunks, `voice.${type.split("/")[1]}`, { type }), durationMs });
        };
        recorder.start();
        timer = setInterval(() => {
          const ms = Date.now() - state.started;
          setElapsed(ms);
          if (ms >= MAX_VOICE_MS) stop(true);
        }, 250);
      },
      () => setDenied(true),
    );
    return () => {
      cancelled = true;
      clearInterval(timer);
      const r = rec.current;
      if (r && r.recorder.state !== "inactive") r.recorder.stop();
    };
  }, []);

  const stop = (send: boolean) => {
    const r = rec.current;
    if (!r) return done.current(null);
    r.send = send;
    if (r.recorder.state !== "inactive") r.recorder.stop();
  };

  return (
    <div className="chat-voice" role="group" aria-label={t("chat.voice")}>
      <Button variant="secondary" size="sm" onClick={() => stop(false)}>{t("common.cancel")}</Button>
      <span className="grow row" style={{ gap: 8 }} aria-live="polite">
        {denied ? t("chat.voiceDenied") : <><span className="chat-voice__dot" />{formatDuration(elapsed)}</>}
      </span>
      <Button size="sm" disabled={denied} onClick={() => stop(true)}>{t("common.send")}</Button>
    </div>
  );
}

/**
 * Ask a Character for a photo or video: it comes from the Character's asset library, matched to what is asked,
 * never one the person already got. Charged like a paid message when the platform sets a price. When nothing fits,
 * the Character may have a new one made for the `generate` price: charged at once, it arrives in the chat later, and
 * the points come back if it cannot be sent.
 */
function AskSheet({ conversationId, characters, onClose }: { conversationId: string; characters: AccountSummary[]; onClose: () => void }) {
  const t = useT();
  const prices = useApi<AssetPrices>(["chat", "asset-prices"], "/chat/asset-prices");
  const [characterId, setCharacterId] = useState(characters[0]!.id);
  const [kind, setKind] = useState<"image" | "video">("image");
  const [hint, setHint] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [generating, setGenerating] = useState(false);
  const price = prices.data?.[kind] ?? 0;
  const generate = prices.data?.generate?.[kind] ?? null;
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<AssetRequestResult>(`/chat/conversations/${conversationId}/asset-requests`, { method: "POST", body: { characterId, kind, hint, maxPricePoints: generate ?? price } });
      if (r.generating) setGenerating(true);
      else onClose();
    } catch (e) {
      if (e instanceof ApiError) setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet title={t("chat.ask.title")} onClose={onClose}>
      <div className="page-section stack">
        {characters.length > 1 ? (
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            {characters.map((c) => <Chip key={c.id} selected={c.id === characterId} onClick={() => setCharacterId(c.id)}>{c.displayName}</Chip>)}
          </div>
        ) : null}
        <div className="row" style={{ gap: 8 }}>
          <Chip selected={kind === "image"} onClick={() => setKind("image")}>{t("chat.ask.photo")}</Chip>
          <Chip selected={kind === "video"} onClick={() => setKind("video")}>{t("chat.video")}</Chip>
        </div>
        <TextField label={t("chat.ask.what")} placeholder={t("chat.ask.placeholder")} value={hint} onChange={setHint} />
        <span className="muted">
          {generate !== null ? t(price ? "chat.ask.priceGenerate" : "chat.ask.freeGenerate", { n: price, m: generate }) : price ? t("chat.ask.price", { n: price }) : t("chat.ask.free")}
        </span>
        {error ? (
          <div role="alert" className="stack" style={{ gap: 4 }}>
            <span style={{ color: "var(--unread)" }}>{t(error.code === "asset_none" ? "chat.ask.none" : error.messageKey)}</span>
            {error.code === "payment_required" ? <Link to="/points">{t("chat.paid.topUp")}</Link> : null}
          </div>
        ) : null}
        {generating ? (
          <>
            <div role="status" className="muted">{t(kind === "video" ? "chat.ask.generatingVideo" : "chat.ask.generating", { name: characters.find((c) => c.id === characterId)?.displayName ?? "" })}</div>
            <Button onClick={onClose}>{t("common.close")}</Button>
          </>
        ) : (
          <Button onClick={() => void send()} disabled={busy || prices.isPending}>{t("chat.ask.send")}</Button>
        )}
      </div>
    </Sheet>
  );
}
