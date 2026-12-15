import type { PublicConfig, SoundView } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Button, Sheet, TextField } from "@app/ui";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, ApiError } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { upload } from "../lib/upload.ts";
import { SoundPicker } from "./SoundPicker.tsx";

const AUDIO_TYPES = "audio/mpeg,audio/mp4,audio/webm,audio/ogg";

/** A sound for a new Story: a local audio file to upload on share, or an existing sound ("use this sound") */
export type PickedSound =
  | { source: "file"; file: File; url: string; title: string; durationMs: number; startMs: number; createdId?: string }
  | { source: "existing"; sound: SoundView; startMs: number };

export const soundTitle = (s: PickedSound) => (s.source === "file" ? s.title : s.sound.title);
const soundUrl = (s: PickedSound) => (s.source === "file" ? s.url : s.sound.url);
const soundDuration = (s: PickedSound) => (s.source === "file" ? s.durationMs : s.sound.durationMs);

function probeAudio(file: File): Promise<number> {
  const url = URL.createObjectURL(file);
  return new Promise((resolve, reject) => {
    const a = document.createElement("audio");
    a.preload = "metadata";
    a.onloadedmetadata = () => (URL.revokeObjectURL(url), Number.isFinite(a.duration) ? resolve(Math.round(a.duration * 1000)) : reject(new ApiError(400, "bad_request", "unknown duration")));
    a.onerror = () => (URL.revokeObjectURL(url), reject(new ApiError(400, "bad_request", "unreadable audio")));
    a.src = url;
  });
}

/**
 * Uploads a picked file as a sound owned by the Story's author, once: the id is kept on the pick so a retried share
 * does not upload again. Returns what the Story create call takes.
 */
export async function soundInput(s: PickedSound, asAccountId: string | undefined): Promise<{ id: string; startMs: number }> {
  if (s.source === "existing") return { id: s.sound.id, startMs: s.startMs };
  if (!s.createdId) {
    const media = await upload(s.file, { width: 0, height: 0, durationMs: s.durationMs });
    s.createdId = (await api<{ id: string }>("/sounds", { method: "POST", body: { key: media.key, title: s.title, durationMs: s.durationMs, asAccountId } })).id;
  }
  return { id: s.createdId, startMs: s.startMs };
}

/**
 * Add music (board StoryCompose, music button): pick a sound (official ones first, the author's own, or a search),
 * upload an audio file, or keep the sound picked from another Story, then choose where the clip starts. The clip
 * plays for clipMs (the Story's length), so a Story never carries more audio than its own 60 s cap. `as`: the
 * Character the Story is posted as.
 */
export function SoundSheet({ value, clipMs, as, onChange, onClose }: { value: PickedSound | null; clipMs: number; as?: string; onChange: (s: PickedSound | null) => void; onClose: () => void }) {
  const t = useT();
  const cfg = useApi<PublicConfig>(["config"], "/config");
  const limits = cfg.data?.soundLimits;
  const [draft, setDraft] = useState(value);
  const [problem, setProblem] = useState<MessageKey | null>(null);
  const [playing, setPlaying] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const player = useRef<HTMLAudioElement>(null);
  const stopAt = useRef(0);

  useEffect(() => () => player.current?.pause(), []);

  const choose = async (file: File | undefined) => {
    setProblem(null);
    if (!file || !limits) return;
    try {
      const durationMs = await probeAudio(file);
      if (file.size > limits.maxBytes || durationMs > limits.maxSeconds * 1000) return setProblem("error.sound_too_large");
      setDraft({ source: "file", file, url: URL.createObjectURL(file), title: file.name.replace(/\.[^.]+$/, "").slice(0, 60) || file.name.slice(0, 60), durationMs, startMs: 0 });
    } catch (e) {
      setProblem(e instanceof ApiError ? e.messageKey : "error.bad_request");
    }
  };

  const preview = () => {
    const a = player.current;
    if (!a || !draft) return;
    if (playing) return a.pause();
    a.currentTime = draft.startMs / 1000;
    stopAt.current = (draft.startMs + clipMs) / 1000;
    void a.play().catch(() => setPlaying(false));
  };

  const maxStart = draft ? Math.max(0, soundDuration(draft) - clipMs) : 0;
  return createPortal(
    <Sheet title={t("stories.sound.add")} onClose={onClose}>
      <div className="compose-sound">
        {draft ? (
          <>
            {draft.source === "file" ? (
              <TextField label={t("stories.sound.name")} value={draft.title} onChange={(v) => setDraft({ ...draft, title: v.slice(0, 60) })} />
            ) : (
              <b>{draft.sound.title}</b>
            )}
            <label className="stack" style={{ gap: 4 }}>
              <span>{t("stories.sound.start", { s: Math.round(draft.startMs / 100) / 10 })}</span>
              <input
                type="range"
                min={0}
                max={maxStart}
                step={500}
                value={Math.min(draft.startMs, maxStart)}
                disabled={!maxStart}
                onChange={(e) => (player.current?.pause(), setDraft({ ...draft, startMs: Number(e.target.value) }))}
              />
            </label>
            <span className="muted">{t("stories.sound.clip", { s: Math.round(Math.min(clipMs, soundDuration(draft)) / 1000) })}</span>
            <audio
              ref={player}
              src={soundUrl(draft)}
              preload="metadata"
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onTimeUpdate={(e) => {
                if (e.currentTarget.currentTime >= stopAt.current) e.currentTarget.pause();
              }}
            />
            <Button variant="secondary" onClick={preview}>{t(playing ? "stories.sound.stop" : "stories.sound.preview")}</Button>
            <Button disabled={draft.source === "file" && !draft.title.trim()} onClick={() => (onChange({ ...draft, startMs: Math.min(draft.startMs, maxStart) }), onClose())}>
              {t("stories.sound.done")}
            </Button>
            <Button variant="secondary" onClick={() => (onChange(null), onClose())}>{t("stories.sound.remove")}</Button>
          </>
        ) : (
          <>
            <SoundPicker as={as} onPick={(sound) => setDraft({ source: "existing", sound, startMs: 0 })} />
            <span className="muted">{t("stories.sound.uploadText", { mb: limits ? Math.floor(limits.maxBytes / 1048576) : 0, s: limits?.maxSeconds ?? 0 })}</span>
            <Button variant="secondary" disabled={!limits} onClick={() => input.current?.click()}>{t("stories.sound.upload")}</Button>
          </>
        )}
        {problem ? <div role="alert" style={{ color: "var(--unread)" }}>{t(problem)}</div> : null}
        <input ref={input} type="file" accept={AUDIO_TYPES} hidden onChange={(e) => (void choose(e.target.files?.[0]), (e.target.value = ""))} />
      </div>
    </Sheet>,
    document.body,
  );
}
