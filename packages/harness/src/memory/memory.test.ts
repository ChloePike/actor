import { ScriptedProvider } from "@app/model";
import { describe, expect, it } from "vitest";
import { mem } from "../test/fixtures";
import { config } from "../config";
import { parseExtraction, planMemoryChanges } from "./extract";
import { candidateLine, recallPool } from "./pool";
import { mentioning, parseScrub } from "./scrub";
import { coreNotes, recall } from "./select";
import { LocalVectorStore, within } from "./vectors";

describe("extraction", () => {
  const existing = [mem("m1", "c_caelan", "Takes tea without sugar."), mem("g1", "global", "Lives in London.")];
  it("parses ops and ignores garbage", () => {
    expect(parseExtraction("not json")).toEqual([]);
    expect(parseExtraction("null")).toEqual([]);
    expect(parseExtraction('```json\n{"ops":[{"op":"add","text":"Has a cat.","about":"real_life"}]}\n```')).toHaveLength(1);
    expect(parseExtraction('{"ops":[{"op":"delete","id":"m1"}]}')).toEqual([{ op: "delete", id: "m1" }]);
    expect(parseExtraction('{"ops":[{"op":"rename","id":"m1"},{"op":"add","text":"Has a cat.","about":"nope"},{"op":"add","text":"Has a cat.","about":"between_us"}]}')).toHaveLength(1);
    const many = JSON.stringify({ ops: Array.from({ length: 9 }, (_, i) => ({ op: "add", text: `Fact ${i}.`, about: "story" })) });
    expect(parseExtraction(many)).toHaveLength(config.memory.maxOpsPerExchange);
  });
  it("keeps relationship and story facts with the Character, forgets on request, and never stores long numbers", () => {
    const plan = planMemoryChanges(
      [
        { op: "add", text: "Calls him Cael.", about: "between_us", importance: 2 },
        { op: "add", text: "Card number is 4111 1111 1111 1111.", about: "real_life", importance: 2 },
        { op: "update", id: "g1", text: "Phone: 07700-900-123." },
        { op: "delete", id: "m1" },
        { op: "delete", id: "nope" },
        { op: "forget", text: "Her ex Tom texted her." },
      ],
      existing,
      "c_caelan",
    );
    expect(plan.inserts.map((i) => [i.scope, i.text])).toEqual([["c_caelan", "Calls him Cael."]]);
    expect(plan.updates).toEqual([]);
    expect(plan.deletes).toEqual(["m1"]);
    expect(plan.forgets).toEqual(["Her ex Tom texted her."]);
  });
  it("drops an add that repeats a note already kept", () => {
    const plan = planMemoryChanges([{ op: "add", text: "takes tea without sugar", about: "between_us", importance: 2 }], existing, "c_caelan");
    expect(plan.inserts).toEqual([]);
  });
});

describe("selection", () => {
  const note = (id: string, text: string, extra = {}) => mem(id, "c_caelan", text, extra);
  it("keeps every note while there are few, and past the cap the ones that must stay, then importance, then recency", () => {
    const few = [note("a", "One."), note("b", "Two.")];
    expect(coreNotes(few, 5)).toBe(few);
    const notes = [
      note("old", "Old detail.", { importance: 1, createdAt: "2026-01-01T00:00:00Z" }),
      note("own", "Landlady is Mrs Pellow.", { subject: "character", createdAt: "2026-01-04T00:00:00Z" }),
      note("fact", "Has a cat named Miso.", { createdAt: "2026-01-05T00:00:00Z" }),
      note("new", "New detail.", { importance: 1, createdAt: "2026-01-06T00:00:00Z" }),
      note("boundary", "Never call her sweetheart.", { importance: 3, createdAt: "2026-01-07T00:00:00Z" }),
    ];
    expect(coreNotes(notes, 4).map((m) => m.id)).toEqual(["own", "fact", "new", "boundary"]);
    expect(coreNotes(notes, 3).map((m) => m.id)).toEqual(["own", "fact", "boundary"]);
  });
  it("brings back older notes that share words with the message", () => {
    const notes = [note("a", "Driving test on 2026-09-11."), note("b", "Favourite food is pho.")];
    expect(recall(notes, "ugh my driving instructor cancelled", 5).map((m) => m.id)).toEqual(["a"]);
    expect(recall(notes, "the and you", 5)).toEqual([]);
    expect(recall([note("m", "Her mum, Helen, is a nurse in Leeds.")], "what do you know about my family?", 5).map((m) => m.id)).toEqual(["m"]);
  });
});

describe("recall pool", () => {
  const n = (id: string, extra = {}) => mem(id, "c_caelan", `Note ${id}.`, extra);
  const notes = [n("a"), n("b", { quiet: 1 }), n("c", { faded: 1 }), n("d", { faded: 1 }), n("e")];
  const hits = [
    { id: "d", score: 0.8 },
    { id: "a", score: 0.7 },
    { id: "b", score: 0.6 },
    { id: "gone", score: 0.55 },
    { id: "c", score: 0.5 },
    { id: "e", score: 0.4 },
  ];
  it("keeps the similarity order, drops unknown ids, and lets a faded note back only on a strong cue", () => {
    expect(recallPool(hits, notes, { fadedMinScore: 0.65 }).map((m) => m.id)).toEqual(["d", "a", "b", "e"]);
    expect(recallPool(hits, notes, { cap: 2, fadedMinScore: 0.65 }).map((m) => m.id)).toEqual(["d", "a"]);
  });
  it("states id, text with its date, age, times brought up, weight and feeling", () => {
    const now = new Date("2026-11-22T12:00:00Z");
    expect(candidateLine(n("m1", { text: "Driving test.", eventAt: "2026-11-10", importance: 3, feeling: "worried", recalledCount: 2 }), "2026-11-22", now)).toBe(
      "- [m1] Driving test. (Tue 2026-11-10, 12 days ago, already past) (noted 3 weeks ago, brought up 2 times, weight 3, worried)",
    );
  });
});

describe("vectors", () => {
  it("ranks by meaning within one user's scopes only", async () => {
    const model = new ScriptedProvider();
    const store = new LocalVectorStore();
    const texts = ["Driving test next Friday.", "Her sister lives in Leeds.", "Driving lessons with her dad."];
    const [a, b, c] = await model.embed(texts);
    await store.upsert([
      { id: "a", values: a!, user: "u1", scope: "c1" },
      { id: "b", values: b!, user: "u1", scope: "c1" },
      { id: "c", values: c!, user: "u2", scope: "c1" },
    ]);
    const [q] = await model.embed(["how did the driving test go"]);
    const hits = await store.query(q!, { user: "u1", scopes: ["c1", "global"] }, 5);
    expect(hits[0]!.id).toBe("a");
    expect(hits.map((h) => h.id)).not.toContain("c");
    await store.delete(["a"]);
    expect((await store.query(q!, { user: "u1", scopes: ["c1"] }, 5)).map((h) => h.id)).not.toContain("a");
  });
  it("gives up on a slow lookup", async () => {
    expect(await within(new Promise((r) => setTimeout(() => r(1), 50)), 5)).toBeNull();
    expect(await within(Promise.resolve(2), 5)).toBe(2);
  });
});

describe("scrub", () => {
  it("sends only the texts that mention what was forgotten, and keeps the ones it was sent", () => {
    const texts = { s: "They met in Leeds. Her ex Tom texted her.", r: "Rivals." };
    expect(Object.keys(mentioning(texts, ["Her ex Tom texted her."]))).toEqual(["s"]);
    expect(parseScrub(JSON.stringify({ s: "They met in Leeds." }), { s: texts.s })).toEqual({ s: "They met in Leeds." });
    expect(parseScrub("nonsense", { s: texts.s })).toBeNull();
  });
});

describe("relationship summary", () => {
  it("asks with the previous summary, the notes, the chat and what to forget, and reads the answer", async () => {
    const { buildSummaryPrompt, parseSummary } = await import("./summary");
    const msgs = buildSummaryPrompt({ characterName: "Caelan", userName: "Mia", card: "Spymaster.", previous: "Rivals.", notes: [mem("a", "c1", "Lives in Leeds.")], lines: ["Them: hi"], forgotten: ["Her ex Tom."] });
    expect(msgs[0]!.content).toMatch(/under 120 words/);
    expect(msgs[1]!.content).toContain("Previous relationship summary: Rivals.");
    expect(msgs[1]!.content).toContain("- Lives in Leeds.");
    expect(msgs[1]!.content).toContain("Mia asked to forget:\n- Her ex Tom.");
    expect(parseSummary('```json\n{"relationshipSummary":" Rivals who trade tea. "}\n```')).toBe("Rivals who trade tea.");
    expect(parseSummary('{"relationshipSummary":""}')).toBeNull();
    expect(parseSummary("nope")).toBeNull();
  });
});
