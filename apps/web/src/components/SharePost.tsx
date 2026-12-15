import type { ConversationList, ConversationSummary } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Icon, MenuRow, NameLine, Sheet } from "@app/ui";
import { useState } from "react";
import { useApi } from "../lib/hooks.ts";
import { realtime } from "../lib/realtime.ts";
import { ListSkeleton } from "./States.tsx";

/** Share a post: send it into one of the newest chats as a card, or share or copy its link. */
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
  return (
    <Sheet title={t("post.share")} onClose={onClose}>
      <MenuRow
        onClick={() => {
          if (navigator.share) void navigator.share({ url });
          else void navigator.clipboard.writeText(url);
          onClose();
        }}
      >
        <span className="row"><Icon name="link" size={20} />{t("share.link")}</span>
      </MenuRow>
      <div className="section-head"><h2>{t("share.toChat")}</h2></div>
      {chats.isPending ? <ListSkeleton rows={3} /> : null}
      {chats.data?.items.length === 0 ? <p className="page-section muted">{t("messages.empty.title")}</p> : null}
      {chats.data?.items.map((c) => {
        const name = c.kind === "group" ? c.title : (c.peer?.displayName ?? "");
        const done = sent.has(c.conversationId);
        return (
          <MenuRow key={c.conversationId} onClick={done ? undefined : () => void send(c)} trailing={done ? <span className="muted">{t("share.sent")}</span> : <Icon name="send" size={18} />}>
            <span className="row">
              <Avatar src={c.kind === "group" ? c.avatar : c.peer?.avatar} size={32} alt={name} />
              {c.kind === "group" ? <b>{name}</b> : <NameLine name={name} verified={c.peer?.verified} ai={c.peer?.kind === "character"} />}
            </span>
          </MenuRow>
        );
      })}
      {failed ? <p role="alert" className="page-section" style={{ color: "var(--unread)" }}>{t("chat.sendFailed")}</p> : null}
    </Sheet>
  );
}
