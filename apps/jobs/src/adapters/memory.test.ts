import { dmConversationId } from "@app/core";
import { d1, openDb } from "@app/domain/testing";
import { ScriptedProvider, type CompletionRequest } from "@app/model";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backfillConversations, nightDue, runNight, takeDueNights } from "./memory.ts";

// The D1 side of the nightly pass on the real migrations (node:sqlite), with scripted model answers.

const NOW = Date.parse("2026-12-15T19:00:00Z"); // 04:00 on Wed 16 Dec in Tokyo
const SAID = Date.parse("2026-12-15T12:00:00Z"); // 21:00 on Tue 15 Dec in Tokyo

function setup() {
  const core = openDb("core");
  const db = d1(core) as unknown as D1Database;
  const account = core.prepare("INSERT INTO accounts (id, kind, username, display_name, locale, time_zone, created_at, updated_at) VALUES (?, ?, ?, ?, 'en', ?, 0, 0)");
  account.run("u1", "human", "mia", "Mia", "Asia/Tokyo");
  account.run("c1", "character", "caelan", "Caelan", null);
  core.prepare("INSERT INTO characters (account_id, persona, review_status, created_at, updated_at) VALUES ('c1', 'Spymaster of the Salt Court.', 'approved', 0, 0)").run();
  const note = core.prepare("INSERT INTO memories (id, user_id, scope, text, importance, created_at, updated_at) VALUES (?, 'u1', 'c1', ?, ?, 0, 0)");
  note.run("lunch", "Had ramen for lunch.", 1);
  note.run("dinner", "Had ramen again for dinner.", 1);
  note.run("exam", "Has her harbor pilot exam on Thursday.", 2);
  core.prepare("INSERT INTO relationships (user_id, character_id, last_user_message_at, conversation_id, night_due, updated_at) VALUES ('u1', 'c1', ?, 'dm-1', ?, 0)").run(SAID, nightDue(SAID, "Asia/Tokyo"));
  core.exec("DELETE FROM vector_outbox");
  return { core, db };
}

const answers = (req: CompletionRequest) => {
  const system = req.messages[0]!.content;
  if (system.startsWith('Write the "previously on"')) return JSON.stringify({ recap: ["You delivered the sealed letter."], storySummary: "Mia delivered the sealed letter." });
  if (system.startsWith("You are the inner life"))
    return JSON.stringify({
      dream: "A letter folding itself into boats.",
      intentions: ["ask how the pilot exam went"],
      firstText: "did the harbor master pay up yet",
      firstTextAt: 9,
      mood: "pleased",
      lately: null,
      open: [],
      merge: [{ ids: ["lunch", "dinner"], text: "Had ramen for lunch and dinner." }],
      fade: [],
      weigh: {},
      bringUp: { id: "exam", why: "her exam is close" },
    });
  if (system.startsWith("You check a few numbered lines")) return '{"drop":[]}';
  return "{}";
};

const chat = async () => [
  { senderId: "u1", text: "I delivered the sealed letter", createdAt: SAID, heavy: false },
  { senderId: "c1", text: "good. he owes us now.", createdAt: SAID + 60_000, heavy: false },
];

describe("nightly pass on D1", () => {
  beforeEach(() => vi.useFakeTimers({ now: NOW, toFake: ["Date"] }));
  afterEach(() => vi.useRealTimers());

  it("books the night at their local night hour and takes it off the schedule once", async () => {
    const { db } = setup();
    expect(new Date(nightDue(SAID, "Asia/Tokyo")).toISOString()).toBe("2026-12-15T19:00:00.000Z");
    expect(await takeDueNights(db, NOW - 1, 10)).toEqual([]);
    expect(await takeDueNights(db, NOW, 10)).toEqual([{ user_id: "u1", character_id: "c1" }]);
    expect(await takeDueNights(db, NOW, 10)).toEqual([]);
  });

  it("writes the recap, dream, feeling, plans and first text, and folds notes out of Vectorize", async () => {
    const { core, db } = setup();
    const out = await runNight(db, new ScriptedProvider(answers), null, { type: "memory.night", userId: "u1", characterId: "c1" }, chat, "UTC");
    // 09:00 in Tokyo, at a minute of the hour.
    expect(out.firstText?.conversationId).toBe("dm-1");
    expect(out.firstText!.at - Date.parse("2026-12-16T00:00:00Z")).toBeLessThan(3_600_000);
    expect(core.prepare("SELECT story, dream, intentions, first_text, feeling FROM relationships").get()).toEqual({
      story: "Mia delivered the sealed letter.",
      dream: "A letter folding itself into boats.",
      intentions: JSON.stringify(["ask how the pilot exam went"]),
      first_text: "did the harbor master pay up yet",
      feeling: JSON.stringify({ day: "2026-12-15", mood: "pleased", lately: null, open: [] }),
    });
    expect(core.prepare("SELECT day, bullets FROM episodes").all()).toEqual([{ day: "2026-12-15", bullets: JSON.stringify(["You delivered the sealed letter."]) }]);
    expect(core.prepare("SELECT recalled_count FROM memories WHERE id = 'exam'").get()).toEqual({ recalled_count: 1 });
    const outbox = core.prepare("SELECT memory_id, op FROM vector_outbox WHERE memory_id IN ('lunch', 'dinner') ORDER BY memory_id").all();
    expect(outbox).toEqual([
      { memory_id: "dinner", op: "delete" },
      { memory_id: "lunch", op: "delete" },
    ]);
    // Once is enough: a second delivery finds nothing new.
    expect(await runNight(db, new ScriptedProvider(answers), null, { type: "memory.night", userId: "u1", characterId: "c1" }, chat, "UTC")).toEqual({ firstText: null });
  });

  it("backfills the chat id from the two account ids, and books the night of a pair active in the last day", async () => {
    const { core, db } = setup();
    core.prepare("INSERT INTO relationships (user_id, character_id, last_user_message_at, updated_at) VALUES ('c1', 'u1', ?, 0)").run(NOW - 3_600_000);
    expect(await backfillConversations(db, ["", ""], 1, "UTC")).toEqual(["c1", "u1"]);
    expect(await backfillConversations(db, ["c1", "u1"], 1, "UTC")).toEqual(["u1", "c1"]);
    expect(await backfillConversations(db, ["u1", "c1"], 1, "UTC")).toBeNull();
    const rows = core.prepare("SELECT user_id, conversation_id, night_due FROM relationships ORDER BY user_id").all() as { user_id: string; conversation_id: string; night_due: number }[];
    expect(rows[0]).toEqual({ user_id: "c1", conversation_id: await dmConversationId("u1", "c1"), night_due: Date.parse("2026-12-16T04:00:00Z") });
    // A chat id already set stays.
    expect(rows[1]!.conversation_id).toBe("dm-1");
  });
});
