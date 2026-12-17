import type { ConversationList, ConversationSummary } from "@app/contracts";
import type { ChatMessage } from "@app/contracts/realtime";
import type { InfiniteData } from "@tanstack/react-query";
import { queryClient } from "./query.ts";
import { realtime } from "./realtime.ts";

// Keeps the cached chat lists (["conversations", filter]) in step with the WebSocket. A text in a known DM changes its
// row in place, without a request; anything a frame does not carry (a chat not listed yet, names, media, groups) refetches.

type Lists = InfiniteData<ConversationList>;
const KEY = ["conversations"];
const REFETCH_AFTER_MS = 300;

const isLists = (d: unknown): d is Lists => !!d && typeof d === "object" && "pages" in d;

function rowOf(lists: Lists, id: string): ConversationSummary | undefined {
  for (const p of lists.pages) for (const c of p.items) if (c.conversationId === id) return c;
}

/** The lists with one row changed; `top` moves it above the other unpinned ones */
export function withRow(lists: Lists, row: ConversationSummary, top: boolean): Lists {
  const move = top && !row.pinned;
  return {
    ...lists,
    pages: lists.pages.map((p, i) => {
      if (!move) return { ...p, items: p.items.map((c) => (c.conversationId === row.conversationId ? row : c)) };
      const rest = p.items.filter((c) => c.conversationId !== row.conversationId);
      if (i) return { ...p, items: rest };
      const pinned = rest.filter((c) => c.pinned).length;
      return { ...p, items: [...rest.slice(0, pinned), row, ...rest.slice(pinned)] };
    }),
  };
}

/** The row after a new message, or null when the frame does not say enough and the list has to be read again */
export function rowAfter(row: ConversationSummary | undefined, m: ChatMessage, selfId: string): ConversationSummary | null {
  const text = m.content?.text;
  if (!row || row.kind !== "dm" || !text || m.content?.system) return null;
  const seq = Number(m.seq);
  if (seq <= row.lastSeq) return row;
  const mine = m.senderId === selfId;
  return {
    ...row,
    lastSeq: seq,
    lastReadSeq: mine ? seq : row.lastReadSeq,
    preview: text.slice(0, 120),
    updatedAt: Number(m.createdAtMs),
    unread: !mine,
    request: row.request && !mine,
    receipt: mine ? "sent" : null,
  };
}

const cached = () => queryClient.getQueriesData<unknown>({ queryKey: KEY }).filter((e): e is [typeof e[0], Lists] => isLists(e[1]));

let timer: ReturnType<typeof setTimeout> | undefined;
function refetch(): void {
  clearTimeout(timer);
  timer = setTimeout(() => void queryClient.invalidateQueries({ queryKey: KEY }), REFETCH_AFTER_MS);
}

function change(id: string, next: (row: ConversationSummary) => ConversationSummary, top = false): void {
  for (const [key, lists] of cached()) {
    const row = rowOf(lists, id);
    if (row) queryClient.setQueryData(key, withRow(lists, next(row), top));
  }
}

/** The viewer has the chat open and read it */
export function inboxRead(id: string): void {
  change(id, (row) => (row.unread ? { ...row, unread: false, lastReadSeq: row.lastSeq } : row));
}

/** Follows the socket for the signed-in account; returns the stop function. */
export function followInbox(selfId: string): () => void {
  let connected = false;
  return realtime.on(({ body: b }) => {
    if (b.case === "chatMessage") {
      const m = b.value;
      const known = cached().map(([, lists]) => rowOf(lists, m.conversationId)).find(Boolean);
      if (rowAfter(known, m, selfId)) change(m.conversationId, (row) => rowAfter(row, m, selfId) ?? row, true);
      else refetch();
    } else if (b.case === "readReceipt" && b.value.readerId !== selfId) {
      const upTo = Number(b.value.upToSeq);
      change(b.value.conversationId, (row) => (row.receipt === "sent" && upTo >= row.lastSeq ? { ...row, receipt: "read" } : row));
    } else if (b.case === "messageUnsent" || b.case === "conversationChanged") refetch();
    else if (b.case === "hello") {
      // After a reconnect: messages may have come while the socket was down
      if (connected) refetch();
      connected = true;
    }
  });
}
