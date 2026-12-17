import { useState, type ReactNode } from "react";
import { cx } from "./cx.ts";
import { useT } from "@app/i18n/react";
import { Icon } from "./Icon.tsx";

export function MessageBubble({ mine, lang, children }: { mine?: boolean; lang?: string; children: ReactNode }) {
  return <div className={cx("sui-bubble", mine && "sui-bubble--mine")} lang={lang} dir="auto">{children}</div>;
}

export type MessageStatus = "sending" | "sent" | "read" | "failed";

/** Time + delivery receipt, placed inside the bubble's bottom corner (Telegram style). */
export function MessageMeta({ time, status }: { time: string; status?: MessageStatus }) {
  const t = useT();
  return (
    <span className="sui-msgmeta">
      <time>{time}</time>
      {status ? <Icon name={status} size={status === "sent" || status === "read" ? 16 : 14} strong label={t(`chat.status.${status}`)} /> : null}
    </span>
  );
}

/** The reaction row on top of a message menu (board ChatMsgMenu); `current` is the viewer's own reaction. */
export function ReactionPicker({ emojis, current, onPick }: { emojis: readonly string[]; current?: string; onPick: (emoji: string) => void }) {
  const t = useT();
  return (
    <div className="sui-reactpick" role="group" aria-label={t("chat.react")}>
      {emojis.map((e) => (
        <button key={e} type="button" aria-pressed={e === current} onClick={() => onPick(e)}>{e}</button>
      ))}
    </div>
  );
}

/** Reactions under a bubble, one chip per emoji with its count; the viewer's own is marked and tapping it takes it back. */
export function MessageReactions({ items, onToggle }: { items: Array<{ emoji: string; count: number; mine: boolean }>; onToggle?: (emoji: string, mine: boolean) => void }) {
  const t = useT();
  if (!items.length) return null;
  return (
    <div className="sui-reactions">
      {items.map((r) => (
        <button key={r.emoji} type="button" className={cx("sui-reaction", r.mine && "sui-reaction--mine")} disabled={!onToggle} aria-pressed={r.mine} aria-label={t("chat.reaction.count", { emoji: r.emoji, n: r.count })} onClick={() => onToggle?.(r.emoji, r.mine)}>
          {r.emoji}{r.count > 1 ? <span>{r.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

/**
 * Compact composer (iMessage style): shows Send when there is text, otherwise the mic.
 * `onType` fires on every edit (the caller throttles typing indicators).
 */
export function Composer({ placeholder, disabled, onSend, onAdd, onMic, onType }: { placeholder?: string; disabled?: boolean; onSend?: (text: string) => void; onAdd?: () => void; onMic?: () => void; onType?: () => void }) {
  const t = useT();
  placeholder ??= t("chat.placeholder");
  const [text, setText] = useState("");
  const send = () => {
    const t = text.trim();
    if (!t) return;
    onSend?.(t);
    setText("");
  };
  return (
    <div className="sui-composer">
      <button type="button" className="sui-composer__add" aria-label={t("chat.attach")} disabled={disabled} onClick={onAdd}><Icon name="add" size={20} /></button>
      <label className="sui-composer__box">
        <input
          value={text}
          disabled={disabled}
          placeholder={placeholder}
          aria-label={placeholder}
          dir="auto"
          onChange={(e) => {
            setText(e.target.value);
            onType?.();
          }}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) send(); }}
        />
        {text ? (
          <button type="button" className="sui-composer__send" aria-label={t("common.send")} onClick={send}><Icon name="send" size={18} strong /></button>
        ) : (
          <button type="button" className="sui-composer__mic" aria-label={t("chat.voice")} disabled={disabled} onClick={onMic}><Icon name="mic" size={20} /></button>
        )}
      </label>
    </div>
  );
}
