import { ScriptedProvider, type CompletionRequest } from "@app/model";
import { afterEach, describe, expect, it } from "vitest";
import { applyConfig } from "../config";
import { mem, said } from "../test/fixtures";
import { consolidate, gistOf, nightPass, parseSort, type NightInput } from "./night";
import { noteRecall } from "./recall";
import { LocalVectorStore } from "./vectors";

const n = (id: string, text: string, extra = {}) => mem(id, "c_caelan", text, extra);

describe("consolidate", () => {
  const notes = [
    n("lunch", "Had ramen for lunch.", { importance: 1 }),
    n("dinner", "Had ramen again for dinner.", { importance: 1 }),
    n("bike", "Bought a used bike.", { importance: 1 }),
    n("bike2", "The bike is blue.", { importance: 2 }),
    n("boundary", "Never call her sweetheart.", { importance: 3 }),
    n("game", "Owes him a kiss per swear word, three so far.", { ours: 1, importance: 1 }),
    n("hurt", "Her dog died last spring.", { feeling: "sad", importance: 1 }),
    n("quiet", "Her ex is called Tom.", { quiet: 1, importance: 1 }),
    n("old", "Was tired on Monday.", { faded: 1, importance: 1 }),
    mem("g", "global", "Lives near the bike shop.", { importance: 1 }),
  ];
  it("applies only what passes the guards", () => {
    const c = consolidate(
      {
        merge: [
          { ids: ["lunch", "dinner"], text: "Had ramen for lunch and dinner." },
          { ids: ["bike", "g"], text: "Across scopes." },
          { ids: ["boundary", "bike2"], text: "Guarded." },
          { ids: ["dinner", "bike2"], text: "Already folded." },
        ],
        fade: ["lunch", "bike", "bike2", "game", "hurt", "quiet", "old", "nope"],
        weigh: { bike: 2, bike2: 1, g: 3, hurt: 2, boundary: 2, missing: 2 },
      },
      notes,
    );
    expect(c.merges.map((g) => [g.ids, g.text])).toEqual([[["lunch", "dinner"], "Had ramen for lunch and dinner."]]);
    // Weight 2 never fades; guarded, quiet, already faded and unknown notes are left alone.
    expect(c.fades).toEqual(["bike"]);
    // Weights only rise, never to 3, and not on a note the night already changed.
    expect(c.weighs).toEqual([]);
    expect(consolidate({ merge: [], fade: [], weigh: { g: 2 } }, notes).weighs).toEqual([["g", 2]]);
  });
  it("passes a gist's originals on when it is folded again", () => {
    const gist = gistOf([n("x", "A.", { mergedFrom: ["a", "b"], importance: 1, recalledCount: 1, createdAt: "2026-10-01T00:00:00Z" }), n("c", "C.", { importance: 2, recalledCount: 2, eventAt: "2026-12-01" })]);
    expect(gist).toEqual({ mergedFrom: ["a", "b", "c"], importance: 2, recalledCount: 3, eventAt: "2026-12-01", createdAt: "2026-10-01T00:00:00Z" });
  });
  it("reads nothing from an unreadable answer", () => {
    expect(parseSort("not json")).toEqual({ merge: [], fade: [], weigh: {} });
    expect(parseSort('{"merge":[{"ids":"x","text":1}],"fade":[1,"a"],"weigh":{"a":"2","b":2}}')).toEqual({ merge: [], fade: ["a"], weigh: { b: 2 } });
  });
});

describe("night pass", () => {
  const input: NightInput = {
    characterName: "Caelan Vire",
    userName: "Mia",
    previousStory: "Mia is a courier in the Salt Court.",
    notes: [n("lunch", "Had ramen for lunch.", { importance: 1 }), n("boundary", "Never call her sweetheart.", { importance: 3 })],
    lines: [
      said("I delivered the sealed letter to the harbor master", "2026-12-14T20:00:00Z"),
      said("good. he owes us now.", "2026-12-14T20:01:00Z", false),
      said("my ex Tom texted me again", "2026-12-14T20:02:00Z"),
    ],
    forgotten: ["Her ex Tom texted her."],
    now: new Date("2026-12-15T04:00:00Z"),
    timeZone: "Europe/London",
  };
  const script = (answers: Partial<Record<string, string>>) => (req: CompletionRequest) => {
    const system = req.messages[0]!.content;
    if (system.startsWith("You keep the running story")) return answers.story ?? "{}";
    if (system.startsWith("You keep the notes")) return answers.sort ?? "{}";
    return answers.scrub ?? "{}";
  };

  it("rewrites the story, then sorts the notes against it, without the lines of a deleted note", async () => {
    const model = new ScriptedProvider(
      script({
        story: JSON.stringify({ storySummary: "Mia delivered the sealed letter; the harbor master owes them." }),
        sort: JSON.stringify({ merge: [], fade: ["lunch", "boundary"], weigh: {} }),
      }),
    );
    const out = await nightPass(model, input);
    expect(out.story).toBe("Mia delivered the sealed letter; the harbor master owes them.");
    expect(out.sorted.fades).toEqual(["lunch"]);
    expect(model.calls.map((c) => c.purpose)).toEqual(["night", "night"]);
    const [story, sort] = model.calls.map((c) => c.messages[1]!.content);
    expect(story).toContain("Previous summary: Mia is a courier in the Salt Court.");
    expect(story).toContain("sealed letter");
    expect(story).not.toContain("my ex Tom");
    expect(story).toContain("- Her ex Tom texted her.");
    expect(sort).toContain("The story so far: Mia delivered the sealed letter");
    expect(sort).toContain("[lunch] Had ramen for lunch.");
  });

  it("rewrites a story that still says a deleted note, and keeps the previous one when that fails", async () => {
    const leaky = JSON.stringify({ storySummary: "Mia's ex Tom texted her; she delivered the letter." });
    const scrubbed = new ScriptedProvider(script({ story: leaky, scrub: JSON.stringify({ story: "She delivered the letter." }) }));
    expect((await nightPass(scrubbed, input)).story).toBe("She delivered the letter.");
    expect(scrubbed.calls.map((c) => c.purpose)).toEqual(["night", "memory", "night"]);
    const failed = new ScriptedProvider(script({ story: leaky, scrub: "nope" }));
    expect((await nightPass(failed, input)).story).toBeNull();
  });

  it("asks nothing when they did not write, and does not sort when no note may be touched", async () => {
    const quiet = new ScriptedProvider(script({}));
    expect(await nightPass(quiet, { ...input, lines: [said("you there?", "2026-12-14T20:00:00Z", false)] })).toEqual({ story: null, sorted: { merges: [], fades: [], weighs: [] } });
    expect(quiet.calls).toEqual([]);
    const guarded = new ScriptedProvider(script({ story: "{}" }));
    const out = await nightPass(guarded, { ...input, notes: [input.notes[1]!] });
    expect(out.story).toBeNull();
    expect(guarded.calls).toHaveLength(1);
  });
});

describe("faded notes in recall", () => {
  afterEach(() => applyConfig({}));
  const notes = [n("core", "Never call her sweetheart.", { importance: 3 }), n("faded", "Had ramen for lunch.", { importance: 1, faded: 1 }), n("bike", "Bought a used bike.")];

  it("leave the core first and come back by meaning only on a strong cue", async () => {
    applyConfig({ memory: { coreNotes: 1 } });
    const model = new ScriptedProvider();
    const store = new LocalVectorStore();
    const values = await model.embed(notes.map((m) => m.text));
    await store.upsert(notes.map((m, i) => ({ id: m.id, values: values[i]!, user: "u1", scope: m.scope })));
    const weak = await noteRecall(model, store, "u1", "what's new")(notes, ["c_caelan"], { words: 0, vectors: 5, faded: 0.6 });
    expect(weak.core.map((m) => m.id)).toEqual(["core"]);
    expect(weak.recalled.map((m) => m.id)).toEqual(["bike"]);
    const strong = await noteRecall(model, store, "u1", "ramen lunch")(notes, ["c_caelan"], { words: 0, vectors: 5, faded: 0.6 });
    expect(strong.recalled.map((m) => m.id)).toContain("faded");
  });

  it("without a vector store, recall goes by shared words", async () => {
    applyConfig({ memory: { coreNotes: 1 } });
    const out = await noteRecall(new ScriptedProvider(), null, "u1", "my bike got a flat")(notes, ["c_caelan"], { words: 5, vectors: 5, faded: 0.6 });
    expect(out.recalled.map((m) => m.id)).toEqual(["bike"]);
  });
});
