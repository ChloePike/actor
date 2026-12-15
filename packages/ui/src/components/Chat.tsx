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
      {time}
      {status ? <Icon name={status} size={status === "sent" || status === "read" ? 16 : 14} strong label={t(`chat.status.${status}`)} /> : null}
    </span>
  );
}

/**
 * Compact composer (iMessage style): shows Send when there is text, otherwise the mic.
 * `onType` fires on every edit (the caller throttles typing indicators).
 */
export function Composer({ placeholder, onSend, onAdd, onMic, onType }: { placeholder?: string; onSend?: (text: string) => void; onAdd?: () => void; onMic?: () => void; onType?: () => void }) {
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
      <button type="button" className="sui-composer__add" aria-label={t("common.more")} onClick={onAdd}><Icon name="add" size={20} /></button>
      <label className="sui-composer__box">
        <input
          value={text}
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
          <button type="button" className="sui-composer__mic" aria-label={t("chat.voice")} onClick={onMic}><Icon name="mic" size={20} /></button>
        )}
      </label>
    </div>
  );
}
