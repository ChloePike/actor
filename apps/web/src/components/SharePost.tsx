import type { ConversationList, ConversationSummary } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Icon, MenuRow, Sheet } from "@app/ui";
import { useState } from "react";
import { useApi } from "../lib/hooks.ts";
import { realtime } from "../lib/realtime.ts";
import { ListSkeleton } from "./States.tsx";

/** Board Share: send the post into one of the newest chats as a card, copy its link, or hand it to the system share. */
export function SharePost({ postId, onClose }: { postId: string; onClose: () => void }) {
  const t = useT();
  const chats = useApi<ConversationList>(["conversations", "share"], "/chat/conversations?limit=20");
  const [sent, setSent] = useState<Set<string>>(new Set());
  const [failed, setFailed] = useState(false);
  const url = `${location.origin}/p/${postId}`;
  const send = async (c: ConversationSummary) => {
    setFailed(false);
    try {
      const f = await realtime.request({ case: "sendMessage", value: { conversationId: c.conversationId, clientId: crypto.randomUUID(), content: { text: "", post: { postId }, maxPricePoints: 0 } } });
      if (f.body.case !== "messageAccepted") throw new Error("refused");
      setSent((s) => new Set(s).add(c.conversationId));
    } catch {
      setFailed(true);
    }
  };
  const [copied, setCopied] = useState(false);
  return (
    <Sheet title={t("share.title")} onClose={onClose}>
      {chats.isPending ? <ListSkeleton rows={1} /> : null}
      {chats.data?.items.length ? (
        <div className="share-chats">
          {chats.data.items.map((c) => {
            const name = c.kind === "group" ? c.title : (c.peer?.displayName ?? "");
            const done = sent.has(c.conversationId);
            return (
              <button key={c.conversationId} type="button" className="share-chat" disabled={done} aria-label={done ? `${name} · ${t("share.sent")}` : name} onClick={() => void send(c)}>
                <span className="share-chat__avatar">
                  <Avatar src={c.kind === "group" ? c.avatar : c.peer?.avatar} size={52} alt="" />
                  {done ? <span className="share-chat__check" aria-hidden><Icon name="sent" size={12} strong /></span> : null}
                </span>
                <span className={done ? "share-chat__name muted" : "share-chat__name"}>{done ? t("share.sent") : name}</span>
              </button>
            );
          })}
        </div>
      ) : null}
      {failed ? <p role="alert" className="page-section" style={{ margin: 0, color: "var(--unread)" }}>{t("chat.sendFailed")}</p> : null}
      <div className="share-sep" />
      <MenuRow onClick={() => void navigator.clipboard.writeText(url).then(() => setCopied(true))} trailing={copied ? <span className="muted">{t("share.copied")}</span> : null}>{t("post.copyLink")}</MenuRow>
      {"share" in navigator ? (
        <MenuRow onClick={() => void navigator.share({ url }).then(onClose, () => {})}>{t("share.more")}</MenuRow>
      ) : null}
    </Sheet>
  );
}
