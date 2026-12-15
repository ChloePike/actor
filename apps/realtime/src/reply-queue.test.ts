import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { REPLY_QUEUE_SCHEMA, ReplyQueue, type ReplyStep, type Sql } from "./reply-queue.ts";

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec(REPLY_QUEUE_SCHEMA);
  // Like the Durable Object's exec, the statement runs at once; toArray only hands over the rows.
  const sql: Sql = {
    exec: (q, ...b) => {
      const rows = db.prepare(q).all(...(b as never[])) as Record<string, unknown>[];
      return { toArray: () => rows };
    },
  };
  // The newest message from the person, and the newest one each Character's owner wrote by hand, by seq.
  const chat = { lastHumanSeq: 10, byHand: {} as Record<string, number> };
  const queue = new ReplyQueue(sql, (characterId, seq) => chat.lastHumanSeq > seq || (chat.byHand[characterId] ?? 0) > seq);
  const sent: string[] = [];
  const run = async (characterId: string, step: ReplyStep) => void sent.push(`${characterId}:${step.kind}${step.text ? `:${step.text}` : ""}`);
  return { queue, chat, sent, run };
}

const steps: ReplyStep[] = [
  { at: 100, kind: "typing" },
  { at: 200, kind: "text", text: "hey" },
  { at: 201, kind: "typing" },
  { at: 300, kind: "text", text: "you're late" },
];

describe("reply queue", () => {
  it("sends each step when it is due, in order, and says when the next is", async () => {
    const { queue, sent, run } = setup();
    expect(queue.schedule("c1", 10, steps)).toBe(true);
    expect(queue.nextAt()).toBe(100);
    await queue.runDue(250, run);
    expect(sent).toEqual(["c1:typing", "c1:text:hey", "c1:typing"]);
    expect(queue.nextAt()).toBe(300);
    await queue.runDue(300, run);
    expect(sent.at(-1)).toBe("c1:text:you're late");
    expect(queue.nextAt()).toBeNull();
  });

  it("refuses a reply to a message that is no longer the newest", () => {
    const { queue, chat } = setup();
    chat.lastHumanSeq = 11;
    expect(queue.schedule("c1", 10, steps)).toBe(false);
    expect(queue.nextAt()).toBeNull();
  });

  it("drops what is still waiting when the person writes again", async () => {
    const { queue, chat, sent, run } = setup();
    queue.schedule("c1", 10, steps);
    await queue.runDue(200, async (c, s) => {
      await run(c, s);
      // Their new message lands while the first text goes out.
      if (s.kind === "text") {
        chat.lastHumanSeq = 12;
        queue.clear();
      }
    });
    await queue.runDue(1000, run);
    expect(sent).toEqual(["c1:typing", "c1:text:hey"]);
  });

  it("skips steps that answer an older message even if the queue was not cleared", async () => {
    const { queue, chat, sent, run } = setup();
    queue.schedule("c1", 10, steps);
    chat.lastHumanSeq = 12;
    await queue.runDue(1000, run);
    expect(sent).toEqual([]);
  });

  it("a newer reply from the same Character replaces the waiting one", async () => {
    const { queue, sent, run } = setup();
    queue.schedule("c1", 10, steps);
    queue.schedule("c1", 10, [{ at: 50, kind: "text", text: "again" }]);
    await queue.runDue(1000, run);
    expect(sent).toEqual(["c1:text:again"]);
  });

  it("the owner writing as one Character drops only that Character's waiting reply and refuses later ones", async () => {
    const { queue, chat, sent, run } = setup();
    queue.schedule("c1", 10, steps);
    queue.schedule("c2", 10, [{ at: 150, kind: "text", text: "hi" }]);
    chat.byHand.c1 = 11;
    queue.clear("c1");
    await queue.runDue(1000, run);
    expect(sent).toEqual(["c2:text:hi"]);
    // A reply job that was still writing when the owner stepped in.
    expect(queue.schedule("c1", 10, steps)).toBe(false);
  });
});
