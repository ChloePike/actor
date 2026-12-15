import type { SoundView, StorySoundView } from "@app/contracts";
import type { Translate } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Icon } from "@app/ui";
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
