import type { ConversationList, ConversationSummary } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Icon, Menu, MenuRow } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useActing } from "../lib/acting.ts";
import { api, ApiError } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { realtime } from "../lib/realtime.ts";
import { ListSkeleton } from "./States.tsx";

/**
 * Board Share: send the post into one of the newest chats as a card, repost it, put it on the viewer's Story (public
 * posts with a picture), copy its link, or hand it to the system share.
 */
export function SharePost({ postId, onClose, reposted, toStory }: { postId: string; onClose: () => void; reposted?: boolean; toStory?: boolean }) {
  const t = useT();
  const { acting } = useActing();
  const repost = useMutation({ mutationFn: () => api(`/posts/${postId}/repost`, { method: "PUT" }) });
  const story = useMutation({ mutationFn: () => api<{ id: string }>("/stories", { method: "POST", body: { post: postId, asAccountId: acting?.account.id } }) });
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
    <Menu label={t("share.title")} title={t("share.title")} onClose={onClose}>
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
      {reposted !== undefined ? (
        <MenuRow onClick={reposted || repost.isSuccess || repost.isPending ? undefined : () => repost.mutate()} trailing={reposted || repost.isSuccess ? <span className="muted">{t("share.reposted")}</span> : null}>{t("share.repost")}</MenuRow>
      ) : null}
      {toStory ? (
        <MenuRow onClick={story.isSuccess || story.isPending ? undefined : () => story.mutate()} trailing={story.isSuccess ? <span className="muted">{t("share.toStoryDone")}</span> : null}>{t("share.toStory")}</MenuRow>
      ) : null}
      {repost.error || story.error ? <p role="alert" className="page-section" style={{ margin: 0, color: "var(--unread)" }}>{t((repost.error ?? story.error) instanceof ApiError ? ((repost.error ?? story.error) as ApiError).messageKey : "common.error.title")}</p> : null}
      <MenuRow onClick={() => void navigator.clipboard.writeText(url).then(() => setCopied(true))} trailing={copied ? <span className="muted">{t("share.copied")}</span> : null}>{t("post.copyLink")}</MenuRow>
      {"share" in navigator ? (
        <MenuRow onClick={() => void navigator.share({ url }).then(onClose, () => {})}>{t("share.more")}</MenuRow>
      ) : null}
    </Menu>
  );
}
