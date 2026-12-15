import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { INBOX_MIGRATIONS, INBOX_SCHEMA, INBOX_VERSION, inboxEntry, inboxPeerRead, inboxUpdate, type ConversationUpdate } from "./inbox.ts";
import type { Sql } from "./reply-queue.ts";

function setup(version: number) {
  const db = new DatabaseSync(":memory:");
  const sql: Sql = {
    exec: (q, ...b) => {
      const rows = db.prepare(q).all(...(b as never[])) as Record<string, unknown>[];
      return { toArray: () => rows };
    },
  };
  for (const q of INBOX_SCHEMA) sql.exec(q);
  const migrate = (from: number, to: number) => {
    for (let v = from + 1; v <= to; v++) for (const q of INBOX_MIGRATIONS[v]!) sql.exec(q);
  };
  migrate(1, version);
  const rows = () => sql.exec("SELECT * FROM conversations ORDER BY conversation_id").toArray();
  return { sql, migrate, rows };
}

const update = (over: Partial<ConversationUpdate> = {}): ConversationUpdate => ({
  conversationId: "dm-1",
  lastSeq: 1,
  preview: "ping",
  updatedAt: 1000,
  fromSelf: true,
  kind: "dm",
  peerId: "b",
  peerKind: "human",
  title: "",
  avatar: "",
  lastSenderId: "a",
  request: false,
  ...over,
});

describe("inbox rows", () => {
  it("refuses a row without a conversation id", () => {
    const { sql, rows } = setup(INBOX_VERSION);
    expect(() => inboxUpdate(sql, update({ conversationId: "" }))).toThrow();
    expect(rows()).toHaveLength(0);
  });

  it("drops rows written without an id when the hub moves to version 3", () => {
    const { sql, migrate, rows } = setup(2);
    // What a Conversation whose first init stored an empty id used to fan out
    sql.exec("INSERT INTO conversations (conversation_id, last_seq, preview, peer_id, updated_at) VALUES ('', 6, 'ping4', 'b', 1000)");
    sql.exec("INSERT INTO conversations (conversation_id, last_seq, preview, peer_id, updated_at) VALUES ('dm-1', 6, 'ping4', 'b', 1000)");
    migrate(2, 3);
    expect(rows().map((r) => r.conversation_id)).toEqual(["dm-1"]);
  });

  it("keeps how far the other member of a DM read, shown only while the hub's own receipts are on", () => {
    const { sql, rows } = setup(INBOX_VERSION);
    inboxUpdate(sql, update({ lastSeq: 3 }));
    inboxUpdate(sql, update({ conversationId: "grp-1", kind: "group", lastSeq: 3 }));
    inboxPeerRead(sql, "dm-1", 3);
    inboxPeerRead(sql, "dm-1", 2);
    inboxPeerRead(sql, "grp-1", 3);
    const [dm, grp] = [rows().find((r) => r.conversation_id === "dm-1")!, rows().find((r) => r.conversation_id === "grp-1")!];
    expect(inboxEntry(dm, true).peerReadSeq).toBe(3);
    expect(inboxEntry(dm, false).peerReadSeq).toBe(0);
    expect(inboxEntry(grp, true).peerReadSeq).toBe(0);
  });
});
