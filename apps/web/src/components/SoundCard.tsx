import type { SoundView, StorySoundView } from "@app/contracts";
import type { Translate } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Icon, IconButton } from "@app/ui";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { formatDuration } from "../lib/format.ts";
import "./chat.css";

/** Who a sound is by: an official sound's artist line (or "Official"), else the uploader */
export const soundCredit = (s: Pick<SoundView | StorySoundView, "official" | "artist" | "owner">, t: Translate) => (s.official ? s.artist || t("sounds.official") : (s.owner?.displayName ?? ""));

/** A sound's cover (or a music mark), title, credit and length: the chat sound card and the music picker rows */
export function SoundCardBody({ sound }: { sound: SoundView }) {
  const t = useT();
  return (
    <>
      <span className="chat__card-icon">{sound.cover ? <img src={sound.cover} alt="" /> : <Icon name="music" size={20} />}</span>
      <span className="chat__card-text">
        <b dir="auto">{sound.title}</b>
        <span className="chat__muted">{soundCredit(sound, t)} · {formatDuration(sound.durationMs)}</span>
      </span>
    </>
  );
}

/** A post's sound (board Compose "add music"): play or pause in place, the card opens the sound page */
export function PostSound({ sound, onRemove }: { sound: SoundView; onRemove?: () => void }) {
  const t = useT();
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  useEffect(() => () => audio.current?.pause(), []);
  const toggle = () => {
    const a = audio.current;
    if (!a) return;
    if (playing) a.pause();
    else void a.play().catch(() => setPlaying(false));
  };
  return (
    <div className="post-sound row" onClick={(e) => e.stopPropagation()}>
      <IconButton icon={playing ? "volume" : "play"} variant="plain" label={t(playing ? "sounds.pause" : "sounds.play")} onClick={toggle} />
      <Link to={`/sounds/${sound.id}`} className="chat__card grow">
        <SoundCardBody sound={sound} />
      </Link>
      {onRemove ? <IconButton icon="close" variant="plain" label={t("compose.soundRemove")} onClick={onRemove} /> : null}
      <audio ref={audio} src={sound.url} preload="none" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} />
    </div>
  );
}
