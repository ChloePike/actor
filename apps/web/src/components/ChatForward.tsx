import type { ConversationInfo, ConversationList, ConversationSummary, ForwardResult } from "@app/contracts";
import type { MessageContentSchema } from "@app/contracts/realtime";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Icon, MenuRow, NameLine, Sheet } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { createPortal } from "react-dom";
import { api, ApiError } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { realtime } from "../lib/realtime.ts";
import { Empty, ListSkeleton, QueryView } from "./States.tsx";

const MAX_TARGETS = 10;

/** Forward one message into other chats of the viewer's (board ChatMsgMenu, "Forward"). */
export function ForwardSheet({ conversationId, messageId, onClose }: { conversationId: string; messageId: string; onClose: () => void }) {
  return (
    <ChatPickSheet
      onSend={(to, maxPricePoints) => api<ForwardResult>(`/chat/conversations/${conversationId}/messages/${messageId}/forward`, { method: "POST", body: { to, maxPricePoints } })}
      onClose={onClose}
    />
  );
}

/** Send new content (a sound, from its page) into chats of the viewer's, one message per chat over the WebSocket. */
export function ShareToChatSheet({ content, onClose }: { content: MessageInitShape<typeof MessageContentSchema>; onClose: () => void }) {
  const send = async (to: string[], maxPricePoints: number): Promise<ForwardResult> => ({
    items: await Promise.all(
      to.map(async (conversationId) => {
        const f = await realtime.request({ case: "sendMessage", value: { conversationId, clientId: crypto.randomUUID(), content: { ...content, maxPricePoints } } }).catch(() => null);
        const ok = f?.body.case === "messageAccepted" ? f.body.value : null;
        return { conversationId, messageId: ok?.messageId ?? null, charged: ok?.chargedPoints ?? 0, error: ok ? null : "send_failed" };
      }),
    ),
  });
  return <ChatPickSheet onSend={send} onClose={onClose} />;
}

/** Picks up to 10 chats. Paid DMs among the picks are quoted first: the highest price is shown and agreed to before sending. */
function ChatPickSheet({ onSend, onClose }: { onSend: (to: string[], maxPricePoints: number) => Promise<ForwardResult>; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const list = useApi<ConversationList>(["conversations", "forward"], "/chat/conversations?limit=50");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [price, setPrice] = useState<number | null>(null);

  const send = useMutation({
    mutationFn: async () => {
      const items = list.data?.items.filter((c) => picked.has(c.conversationId)) ?? [];
      // A DM may be paid; the forwarder agrees to the highest price among the picks before anything is sent.
      const quotes = await Promise.all(items.filter((c) => c.kind === "dm").map((c) => api<ConversationInfo>(`/chat/conversations/${c.conversationId}`).then((i) => i.price?.price ?? 0)));
      const max = Math.max(0, ...quotes);
      if (max > 0 && price !== max) {
        setPrice(max);
        return null;
      }
      return onSend([...picked], max);
    },
    onSuccess: (r) => {
      if (!r) return;
      void qc.invalidateQueries({ queryKey: ["conversations"] });
      if (r.items.some((x) => x.charged)) void qc.invalidateQueries({ queryKey: ["points"] });
    },
  });

  const toggle = (c: ConversationSummary) =>
    setPicked((s) => {
      const next = new Set(s);
      if (next.has(c.conversationId)) next.delete(c.conversationId);
      else if (next.size < MAX_TARGETS) next.add(c.conversationId);
      return next;
    });

  const result = send.data;
  const failed = result?.items.filter((x) => x.error).length ?? 0;

  return createPortal(
    <Sheet title={t("chat.forward.title")} onClose={onClose}>
      {result ? (
        <div className="stack" style={{ padding: "8px 20px 20px", gap: 8 }}>
          <span role="status">{t("chat.forward.done", { n: result.items.length - failed })}</span>
          {failed ? <span style={{ color: "var(--unread)" }}>{t("chat.forward.failed", { n: failed })}</span> : null}
          <Button block variant="secondary" onClick={onClose}>{t("common.close")}</Button>
        </div>
      ) : (
        <>
          <div className="forward__list">
            <QueryView query={list} skeleton={<ListSkeleton rows={4} />} empty={(d) => (d.items.length ? null : <Empty icon="message" title="chat.forward.empty" />)}>
              {(d) => d.items.map((c) => <ForwardRow key={c.conversationId} item={c} on={picked.has(c.conversationId)} onToggle={() => toggle(c)} />)}
            </QueryView>
          </div>
          <div className="stack" style={{ padding: "8px 20px 20px", gap: 8 }}>
            {price ? <span className="muted">{t("chat.forward.price", { n: price })}</span> : null}
            <Button block disabled={!picked.size || send.isPending} onClick={() => send.mutate()}>{t("chat.forward.send")}</Button>
            {send.error ? <div role="alert" className="muted">{t(send.error instanceof ApiError ? send.error.messageKey : "common.error.title")}</div> : null}
          </div>
        </>
      )}
    </Sheet>,
    document.body,
  );
}

function ForwardRow({ item: c, on, onToggle }: { item: ConversationSummary; on: boolean; onToggle: () => void }) {
  const group = c.kind === "group";
  const name = group ? c.title : (c.peer?.displayName ?? "");
  return (
    <MenuRow onClick={onToggle} trailing={on ? <Icon name="sent" size={20} /> : <span className="radio" />}>
      <span className="row" style={{ gap: 10, minWidth: 0 }}>
        <Avatar src={group ? c.avatar : c.peer?.avatar} size={36} alt={name} />
        {group ? <b>{name}</b> : <NameLine name={name} verified={c.peer?.verified} ai={c.peer?.kind === "character"} />}
      </span>
    </MenuRow>
  );
}
