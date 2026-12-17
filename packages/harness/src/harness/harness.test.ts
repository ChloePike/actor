import { describe, expect, it } from "vitest";
import { base, caelan, said } from "../test/fixtures";
import { plainText, splitBubbles } from "./bubbles";
import { buildReplyPrompt, mayDelay } from "./context";
import { baseLayer, CRISIS_LINES, heavyTurn, PLATFORM_RULES } from "./rules";
import { advance, cooled, emptyStage, progress, romance, stageHint, type StageState } from "./stage";
import { classify } from "./turn";
import { historyWindowStart, sessionWindowStart } from "./window";
import { config } from "../config";
import { addDays } from "../time";

describe("reply prompt", () => {
  it("puts the base layer first, then the hard rules, then the card, memory and story", () => {
    const msgs = buildReplyPrompt(base);
    const sys = msgs[0]!.content;
    expect(msgs[0]!.role).toBe("system");
    expect(sys.startsWith(`${baseLayer()}\n\n${PLATFORM_RULES}\n\n${CRISIS_LINES}\n\n`)).toBe(true);
    const at = (s: string) => sys.indexOf(s);
    expect(at(caelan.persona)).toBeGreaterThan(at(PLATFORM_RULES));
    expect(at("Lives in London.")).toBeGreaterThan(at(caelan.persona));
    expect(at("He showed her the ledger.")).toBeGreaterThan(at("Takes tea without sugar."));
    expect(msgs.slice(1, -1).map((m) => m.role)).toEqual(["user", "assistant", "user"]);
  });

  it("keeps per-turn context after the history so the prefix stays cacheable", () => {
    const a = buildReplyPrompt({ ...base, now: new Date("2026-11-16T07:14:00Z") });
    const b = buildReplyPrompt({ ...base, now: new Date("2026-11-16T07:15:00Z") });
    expect(a.at(-1)!.role).toBe("system");
    expect(a.at(-1)!.content).toMatch(/^## Right now/);
    expect(b.slice(0, -1)).toEqual(a.slice(0, -1));
    expect(a[0]!.content.replace(CRISIS_LINES, "")).not.toMatch(/Right now|local time/);
  });

  it("dates each day in a history that spans days", () => {
    const days = buildReplyPrompt({ ...base, user: { ...base.user, timezone: "Asia/Shanghai" }, recent: [said("long week", "2026-11-20T09:00:00Z"), said("sunday, no work", "2026-11-22T13:37:00Z")] });
    expect(days.filter((m) => m.role === "system" && m.content.startsWith("\u2014")).map((m) => m.content)).toEqual(["\u2014 Fri 2026-11-20 \u2014", "\u2014 Sun 2026-11-22 \u2014"]);
  });

  it("platform rules carry the hard lines of this product", () => {
    expect(PLATFORM_RULES).toMatch(/under 18/);
    expect(PLATFORM_RULES).toMatch(/sincerely asks whether you are an AI, say yes/);
    expect(PLATFORM_RULES).toMatch(/real distress or danger/);
    expect(PLATFORM_RULES).not.toMatch(/\bbots?\b/i);
  });

  it("a viewer under 18 gets the minor line, no romance past acquainted and no explicit scene", () => {
    const stage = { stage: "partners" as const, romance: "partners" as const };
    const adult = buildReplyPrompt({ ...base, stage, explicitOk: true, asksExplicit: true });
    const minor = buildReplyPrompt({ ...base, stage, explicitOk: true, asksExplicit: true, viewerMinor: true });
    expect(classify({ ...base, stage, explicitOk: true, asksExplicit: true }).mode).toBe("intimate");
    const t = classify({ ...base, stage, explicitOk: true, asksExplicit: true, viewerMinor: true });
    expect(t.mode).not.toBe("intimate");
    expect(t.explicit).toBe(false);
    expect(minor.at(-1)!.content).not.toBe(adult.at(-1)!.content);
    expect(minor.at(-1)!.content).toContain(stageHint("partners", "acquainted", false));
    // The cached prefix is the same for both: the minor line is per turn.
    expect(minor[0]).toEqual(adult[0]);
  });

  it("never delays a reply to talk of self-harm", () => {
    expect(mayDelay({ ...base, selfHarm: true })).toBe(false);
  });
});

describe("turn modes", () => {
  it("one mode per turn, the first that holds", () => {
    const mode = (extra: object) => classify({ ...base, ...extra }).mode;
    expect(mode({})).toBe("normal");
    expect(mode({ selfHarm: true, heavy: true, asked: "task" })).toBe("crisis");
    expect(mode({ asked: "task" })).toBe("task");
    expect(mode({ asked: "injection" })).toBe("injection");
    expect(mode({ banned: true })).toBe("banned");
    expect(mode({ minor: true })).toBe("banned");
    expect(mode({ heavy: true })).toBe("heavy");
    expect(mode({ asksExplicit: true })).toBe("normal");
    expect(mode({ asksExplicit: true, explicitOk: false, stage: { stage: "partners", romance: "partners" } })).toBe("normal");
    // An NSFW Character with an adult viewer is explicit from the first message, asked or not
    expect(mode({ explicitOk: true })).toBe("intimate");
    expect(mode({ explicitOk: true, stage: { stage: "stranger", romance: "stranger" } })).toBe("intimate");
    expect(mode({ explicitOk: true, heavy: true })).toBe("heavy");
    expect(mode({ explicitOk: true, banned: true })).toBe("banned");
    // Any other Character: only when asked, never with a minor in the chat
    expect(mode({ explicitOnAsk: true })).toBe("normal");
    expect(mode({ explicitOnAsk: true, asksExplicit: true })).toBe("intimate");
    expect(mode({ explicitOnAsk: true, asksExplicit: true, minor: true })).toBe("banned");
    expect(mode({ explicitOnAsk: true, asksExplicit: true, viewerMinor: true })).toBe("normal");
  });

  it("starts heavy from the read kept with their texts, not from words", () => {
    const heavy = (body: string) => ({ ...said(body), heavy: true });
    expect(heavyTurn([heavy("he broke up with me tonight")])).toBe(true);
    expect(heavyTurn([said("he broke up with me tonight")])).toBe(false);
    expect(heavyTurn([heavy("i didn't get in"), said("oh no", "", false), said("yeah. idk")])).toBe(true);
    expect(heavyTurn([heavy("i didn't get in"), said("oh no", "", false), said("yeah"), said("mm", "", false), said("anyway")])).toBe(false);
  });
});

describe("history window", () => {
  it("moves in chunks so the cached prefix holds", () => {
    expect(historyWindowStart(39, 30, 10)).toBe(0);
    expect(historyWindowStart(40, 30, 10)).toBe(10);
    for (let n = 30; n < 200; n++) {
      const kept = n - historyWindowStart(n, 30, 10);
      expect(kept).toBeGreaterThanOrEqual(30);
      expect(kept).toBeLessThan(40);
    }
  });
  it("keeps today and the session going on now, plus a few lines before", () => {
    const fri = Array.from({ length: 20 }, (_, i) => new Date(Date.parse("2026-11-20T08:56:00Z") + i * 1000 * 60 * 17).toISOString());
    const sat = ["2026-11-21T01:36:00Z", "2026-11-21T03:00:00Z", "2026-11-21T03:00:05Z"];
    expect(sessionWindowStart([...fri, ...sat], new Date("2026-11-22T13:37:00Z"), "Asia/Shanghai", 6, 2)).toBe(fri.length + sat.length - 2);
  });
});

describe("bubbles", () => {
  it("splits replies into bubbles and strips Markdown", () => {
    expect(splitBubbles("a\n\nb\n \nc")).toEqual(["a", "b", "c"]);
    expect(splitBubbles("a  \nb\n\n---\n\nc")).toEqual(["a\nb", "c"]);
    expect(splitBubbles(Array.from({ length: 20 }, (_, i) => `t${i}`).join("\n\n")).length).toBeLessThanOrEqual(config.harness.maxBubbles);
    expect(plainText("**bold** and `code`")).toBe("bold and code");
  });
});

const { reach, romanceFlirtDays } = config.stages;
function talk(s: StageState, days: number, perDay = 20): StageState {
  let day = s.day ?? "2026-01-01";
  for (let d = 0; d < days; d++) {
    day = addDays(day, 1);
    for (let i = 0; i < perDay; i++) s = advance(s, { today: day, texts: ["how was your day"], silentDays: 0 }).state;
  }
  return s;
}

describe("relationship stages", () => {
  it("grow one step at a time from days, messages and warmth", () => {
    let s = talk(emptyStage(), 1, reach.acquainted.messages - 1);
    expect(s.stage).toBe("stranger");
    s = talk(s, 1);
    expect(s.stage).toBe("acquainted");
    s = talk(s, 30);
    expect(s.stage).toBe("acquainted");
    s = talk({ ...s, warmth: reach.flirting.warmth }, 1);
    expect(s.stage).toBe("flirting");
    expect(romance(s)).toBe("acquainted");
  });
  it("can't be skipped by asking", () => {
    let s = emptyStage();
    for (let i = 0; i < 500; i++) s = advance(s, { today: "2026-01-02", texts: ["we're together now"], silentDays: 0 }).state;
    expect(s).toMatchObject({ stage: "acquainted", days: 1, flirtDays: 0 });
  });
  it("romance is read from the days they flirted, never past how close they are", () => {
    const close: StageState = { ...emptyStage(), stage: "flirting", flirtDays: romanceFlirtDays.partners };
    expect(romance(close)).toBe("flirting");
    expect(romance({ ...close, stage: "partners" })).toBe("partners");
    expect(romance({ ...emptyStage(), flirtDays: 50 })).toBe("stranger");
  });
  it("cool one step per quiet month, never below acquainted", () => {
    const partners: StageState = { ...emptyStage(), stage: "partners", days: 40, messages: 900, flirtDays: 20, warmth: 12 };
    expect(cooled(partners, config.stages.coolAfterDays - 1).stage).toBe("partners");
    expect(cooled(partners, config.stages.coolAfterDays).stage).toBe("flirting");
    expect(cooled(partners, 400).stage).toBe("acquainted");
  });
  it("the last stage is full progress", () => {
    expect(progress({ ...emptyStage(), stage: "partners" })).toBe(1);
  });
});
