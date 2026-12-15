import { ScriptedProvider, type CompletionRequest } from "@app/model";
import { afterEach, describe, expect, it } from "vitest";
import { applyConfig } from "../config";
import { buildReplyPrompt } from "../harness/context";
import { base, caelan, mem, said } from "../test/fixtures";
import { feelingOn, nextFeeling } from "./feeling";
import { consolidate, firstTextAt, gistOf, nightPass, parseDream, type NightInput, type Proposals } from "./night";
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
  const none: Proposals = { merge: [], fade: [], weigh: {}, bringUp: null };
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
        bringUp: null,
      },
      notes,
    );
    expect(c.merges.map((g) => [g.ids, g.text])).toEqual([[["lunch", "dinner"], "Had ramen for lunch and dinner."]]);
    // Weight 2 never fades; guarded, quiet, already faded and unknown notes are left alone.
    expect(c.fades).toEqual(["bike"]);
    // Weights only rise, never to 3, and not on a note the night already changed.
    expect(c.weighs).toEqual([]);
    expect(consolidate({ ...none, weigh: { g: 2 } }, notes).weighs).toEqual([["g", 2]]);
  });
  it("brings a note up only on a light day, never what hurt or what they keep quiet, and never pressing", () => {
    expect(consolidate({ ...none, bringUp: { id: "bike2", why: "the blue bike" } }, notes)).toMatchObject({ bringUp: { id: "bike2" }, refused: false });
    expect(consolidate({ ...none, bringUp: { id: "bike2", why: "" } }, notes, true)).toMatchObject({ bringUp: null, refused: true });
    expect(consolidate({ ...none, bringUp: { id: "hurt", why: "" } }, notes)).toMatchObject({ bringUp: null, refused: true });
    expect(consolidate({ ...none, bringUp: { id: "quiet", why: "" } }, notes)).toMatchObject({ bringUp: null, refused: true });
    expect(consolidate({ ...none, bringUp: { id: "bike2", why: "" } }, notes, false, true)).toMatchObject({ bringUp: null, refused: true });
    expect(consolidate(none, notes)).toMatchObject({ bringUp: null, refused: false });
  });
  it("passes a gist's originals on when it is folded again", () => {
    const gist = gistOf([n("x", "A.", { mergedFrom: ["a", "b"], importance: 1, recalledCount: 1, createdAt: "2026-10-01T00:00:00Z" }), n("c", "C.", { importance: 2, recalledCount: 2, eventAt: "2026-12-01" })]);
    expect(gist).toEqual({ mergedFrom: ["a", "b", "c"], importance: 2, recalledCount: 3, eventAt: "2026-12-01", createdAt: "2026-10-01T00:00:00Z" });
  });
  it("reads nothing from an unreadable answer", () => {
    expect(parseDream("not json")).toBeNull();
    const d = parseDream('{"merge":[{"ids":"x","text":1}],"fade":[1,"a"],"weigh":{"a":"2","b":2},"firstText":"**hey**","firstTextAt":25,"open":["a","b","c"],"bringUp":{"id":3}}')!;
    expect(d).toMatchObject({ merge: [], fade: ["a"], weigh: { b: 2 }, firstText: "hey", firstTextAt: null, open: ["a", "b"], bringUp: null, intentions: [], dream: null });
  });
});

describe("night pass", () => {
  const input: NightInput = {
    character: caelan,
    userName: "Mia",
    previousStory: "Mia is a courier in the Salt Court.",
    notes: [n("lunch", "Had ramen for lunch.", { importance: 1 }), n("boundary", "Never call her sweetheart.", { importance: 3 }), n("exam", "Has her harbor pilot exam on Thursday.")],
    lines: [
      said("I delivered the sealed letter to the harbor master", "2026-12-14T20:00:00Z"),
      said("good. he owes us now.", "2026-12-14T20:01:00Z", false),
      said("my ex Tom texted me again", "2026-12-14T20:02:00Z"),
    ],
    forgotten: ["Her ex Tom texted her."],
    now: new Date("2026-12-15T04:00:00Z"),
    timeZone: "Europe/London",
    appLanguage: "English",
  };
  const script = (answers: Partial<Record<string, string>>) => (req: CompletionRequest) => {
    const system = req.messages[0]!.content;
    if (system.startsWith("Write the \"previously on\"")) return answers.recap ?? "{}";
    if (system.startsWith("You are the inner life")) return answers.dream ?? "{}";
    if (system.startsWith("You check a few numbered lines")) return answers.check ?? '{"drop":[]}';
    return answers.scrub ?? "{}";
  };
  const dream = {
    reflection: "Easy with her.",
    dream: "A letter that kept folding itself into boats.",
    intentions: ["ask how the pilot exam went"],
    firstText: "did the harbor master pay up yet",
    firstTextAt: 9,
    mood: "pleased the letter landed",
    lately: "she left so fast, still stings",
    open: ["she called my tea tragic, owe her a comeback"],
    merge: [],
    fade: ["lunch", "boundary"],
    weigh: {},
    bringUp: { id: "exam", why: "her exam is close" },
  };

  it("writes the recap, then dreams against the new story, without the lines of a deleted note", async () => {
    const model = new ScriptedProvider(
      script({
        recap: JSON.stringify({ recap: ["You delivered the sealed letter to the harbor master."], storySummary: "Mia delivered the sealed letter; the harbor master owes them." }),
        dream: JSON.stringify(dream),
        check: '{"drop":[1]}',
      }),
    );
    const out = await nightPass(model, input);
    expect(out.recap).toEqual({ bullets: ["You delivered the sealed letter to the harbor master."], story: "Mia delivered the sealed letter; the harbor master owes them." });
    expect(out.sorted.fades).toEqual(["lunch"]);
    expect(out.sorted.bringUp?.id).toBe("exam");
    // The grievance about how she left is dropped from the feeling; the rest is kept with the chat's day.
    expect(out.dream).toEqual({
      text: "A letter that kept folding itself into boats.",
      intentions: ["ask how the pilot exam went"],
      firstText: "did the harbor master pay up yet",
      firstTextAt: 9,
      feeling: { day: "2026-12-14", mood: "pleased the letter landed", lately: null, open: [{ text: "she called my tea tragic, owe her a comeback", day: "2026-12-14" }] },
    });
    expect(model.calls.map((c) => c.purpose)).toEqual(["night", "night", "night"]);
    const [recap, dreamt] = model.calls.map((c) => c.messages[1]!.content);
    expect(recap).toContain("Previous story: Mia is a courier in the Salt Court.");
    expect(recap).toContain("sealed letter");
    expect(recap).not.toContain("my ex Tom");
    expect(recap).toContain("- Her ex Tom texted her.");
    expect(recap).toContain("Write the recap bullets in English");
    expect(dreamt).toContain("The story so far: Mia delivered the sealed letter");
    expect(dreamt).toContain("[lunch] Had ramen for lunch.");
    expect(dreamt).toContain("Mia reads the first text on Tue 2026-12-15");
    // Its first text and why it brings a note up were read before they were kept.
    expect(model.ownChecks).toHaveLength(1);
  });

  it("keeps no first text that pressures, nor one about a note it may not bring up", async () => {
    const pressing = new ScriptedProvider(script({ recap: "{}", dream: JSON.stringify(dream) }));
    pressing.own = () => '{"pressure":[0]}';
    expect((await nightPass(pressing, input)).dream?.firstText).toBeNull();
    const heavy = new ScriptedProvider(script({ recap: "{}", dream: JSON.stringify(dream) }));
    const out = await nightPass(heavy, { ...input, heavyDay: true });
    expect(out.sorted).toMatchObject({ bringUp: null, refused: true });
    expect(out.dream?.firstText).toBeNull();
    expect(heavy.calls[1]!.messages[0]!.content).not.toContain("bringUp");
  });

  it("drops the whole feeling when the check can't be read", async () => {
    const model = new ScriptedProvider(script({ recap: "{}", dream: JSON.stringify(dream), check: "nope" }));
    expect((await nightPass(model, input)).dream?.feeling).toBeNull();
  });

  it("rewrites a story that still says a deleted note, and keeps the previous one when that fails", async () => {
    const leaky = JSON.stringify({ recap: ["You told him Tom texted again."], storySummary: "Mia's ex Tom texted her; she delivered the letter." });
    const scrubbed = new ScriptedProvider(script({ recap: leaky, scrub: JSON.stringify({ story: "She delivered the letter.", recap: "You delivered the letter." }) }));
    expect((await nightPass(scrubbed, input)).recap).toEqual({ bullets: ["You delivered the letter."], story: "She delivered the letter." });
    expect(scrubbed.calls.map((c) => c.purpose)).toEqual(["night", "night", "memory"]);
    const failed = new ScriptedProvider(script({ recap: leaky, scrub: "nope" }));
    expect((await nightPass(failed, input)).recap).toEqual({ bullets: [], story: null });
  });

  it("asks nothing when they did not write", async () => {
    const quiet = new ScriptedProvider(script({}));
    const out = await nightPass(quiet, { ...input, lines: [said("you there?", "2026-12-14T20:00:00Z", false)] });
    expect(out).toMatchObject({ recap: null, dream: null, sorted: { merges: [], bringUp: null } });
    expect(quiet.calls).toEqual([]);
  });
});

describe("feeling", () => {
  it("keeps an open thing's first day, lets it go after openDays, and the mood after one day", () => {
    const f = nextFeeling({ mood: "tired", lately: "easy with her", open: ["owe her a comeback"] }, "2026-12-14", null)!;
    const again = nextFeeling({ mood: null, lately: null, open: ["owe her a comeback", "new"] }, "2026-12-17", f)!;
    expect(again.open).toEqual([{ text: "new", day: "2026-12-17" }]);
    expect(feelingOn(f, "2026-12-15")).toEqual({ mood: "tired", lately: "easy with her", open: ["owe her a comeback"] });
    expect(feelingOn(f, "2026-12-16")).toEqual({ mood: null, lately: "easy with her", open: ["owe her a comeback"] });
    expect(feelingOn(f, "2026-12-18")).toBeUndefined();
  });

  it("goes into the reply prompt with the plans and recent days, on a normal turn", () => {
    const messages = buildReplyPrompt({
      ...base,
      intentions: ["ask how the pilot exam went"],
      episodes: [{ day: "2026-11-15", bullets: ["You delivered the letter."] }],
      feeling: { mood: "tired", lately: null, open: [] },
    });
    const system = messages[0]!.content;
    expect(system).toContain("## Things you planned to do or say next\n- ask how the pilot exam went");
    expect(system).toContain("## Recent days (what happened, by date)\n- 2026-11-15: You delivered the letter.");
    expect(messages.at(-1)!.content).toContain("How you feel today: tired.");
  });
});

describe("first text time", () => {
  afterEach(() => applyConfig({}));
  it("goes at the dream's hour of their day, out of quiet hours", () => {
    const now = new Date("2026-12-15T04:00:00Z");
    expect(firstTextAt(now, "Asia/Tokyo", 9).toISOString()).toBe("2026-12-16T00:00:00.000Z");
    expect(firstTextAt(now, "Europe/London", null, 7).toISOString()).toBe("2026-12-15T10:07:00.000Z");
    // 2 AM is in quiet hours (23 to 8): moved to when they end; 23 to the hour before they start.
    expect(firstTextAt(now, "Europe/London", 2).toISOString()).toBe("2026-12-15T08:00:00.000Z");
    expect(firstTextAt(now, "Europe/London", 23).toISOString()).toBe("2026-12-15T22:00:00.000Z");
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
