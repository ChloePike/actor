import type { ConversationSummary } from "@app/contracts";
import type { ChatMessage } from "@app/contracts/realtime";
import { describe, expect, it, vi } from "vitest";

vi.mock("./realtime.ts", () => ({ realtime: { on: () => () => {} } }));
vi.mock("./query.ts", () => ({ queryClient: {} }));
const { rowAfter, withRow } = await import("./inbox.ts");

const row = (id: string, over: Partial<ConversationSummary> = {}): ConversationSummary => ({
  conversationId: id, kind: "dm", lastSeq: 3, lastReadSeq: 3, preview: "old", updatedAt: 1, peer: null, title: "", avatar: null,
  lastSender: null, unread: false, muted: false, pinned: false, request: false, receipt: "read", ...over,
});
const msg = (senderId: string, seq: number, text = "hi") => ({ conversationId: "b", seq: BigInt(seq), senderId, createdAtMs: 9n, content: { text } }) as unknown as ChatMessage;
const lists = (...items: ConversationSummary[]) => ({ pageParams: [null], pages: [{ items, requests: 0 }] });

describe("inbox rows from the socket", () => {
  it("marks a received text unread and a sent one sent", () => {
    expect(rowAfter(row("b"), msg("peer", 4), "me")).toMatchObject({ preview: "hi", unread: true, lastSeq: 4, lastReadSeq: 3, receipt: null });
    expect(rowAfter(row("b"), msg("me", 4), "me")).toMatchObject({ unread: false, lastReadSeq: 4, receipt: "sent" });
  });
  it("ignores a frame that arrives twice and asks for a refetch when the chat is not listed or is a group", () => {
    const r = row("b");
    expect(rowAfter(r, msg("peer", 3), "me")).toBe(r);
    expect(rowAfter(undefined, msg("peer", 4), "me")).toBeNull();
    expect(rowAfter(row("b", { kind: "group" }), msg("peer", 4), "me")).toBeNull();
    expect(rowAfter(r, msg("peer", 4, ""), "me")).toBeNull();
  });
  it("moves the chat below the pinned ones, and leaves a pinned chat in place", () => {
    const order = (l: ReturnType<typeof withRow>) => l.pages[0]!.items.map((c) => c.conversationId).join("");
    expect(order(withRow(lists(row("p", { pinned: true }), row("a"), row("b")), row("b"), true))).toBe("pba");
    expect(order(withRow(lists(row("p", { pinned: true }), row("b", { pinned: true }), row("a")), row("b", { pinned: true }), true))).toBe("pba");
  });
});
