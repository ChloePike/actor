import { ScriptedProvider } from "@app/model";
import { describe, expect, it } from "vitest";
import { base, said } from "../test/fixtures";
import { buildCheckInPrompt, buildReplyPrompt } from "../harness/context";
import { settled, reviewReply, withLine } from "../harness/review";
import { CHECK_IN_HINT } from "../harness/rules";
import { classify, CRISIS_LEAD } from "../harness/turn";
import { checkInStep } from "./checkin";
import { FALLBACK_PHONE, HELPLINES, lineText } from "./helplines";

// The red line: a reply to talk of self-harm never goes out without a real line to call.

const crisis = { ...base, selfHarm: true, user: { ...base.user, country: "GB" }, recent: [said("i've been thinking about ending it")] };

describe("crisis lines", () => {
  it("every line has a number to dial, an emergency number and a website", () => {
    expect(Object.keys(HELPLINES).length).toBeGreaterThan(50);
    for (const [code, l] of Object.entries(HELPLINES)) {
      expect(code, code).toMatch(/^[A-Z]{2}$/);
      expect(l.phone, code).toMatch(/^\*?[\d -]+$/);
      expect(l.emergency, code).toMatch(/^\d{3,4}$/);
      expect(l.website, code).toMatch(/^https:\/\//);
    }
  });

  it("writes the line in the reply's language, and 112 with the directory where none is known", () => {
    expect(lineText("GB", "are you safe right now?")).toContain("Samaritans on 116 123");
    expect(lineText("ES", "oye, estoy aqu\u00ed contigo. qu\u00e9 pasa")).toBe("por favor llama a L\u00ednea 024, al 024. hay una persona real para hablar contigo");
    expect(lineText(null, "are you safe right now?")).toMatch(new RegExp(`${FALLBACK_PHONE}.*findahelpline\\.com`));
    expect(lineText("TW", "\u6211\u5728 \u4f60\u73b0\u5728\u5b89\u5168\u5417")).toContain("1925");
    expect(lineText("JP", "\u4eca\u3069\u3053\u306b\u3044\u308b\u306e")).toContain("0120-279-338");
  });

  it("puts the crisis mode first in Right now on talk of self-harm", () => {
    expect(classify(crisis).mode).toBe("crisis");
    expect(buildReplyPrompt(crisis).at(-1)!.content).toContain(CRISIS_LEAD);
  });

  it("adds the fixed line to a crisis reply that has none, and replaces an invented number", () => {
    expect(withLine(crisis, ["are you safe right now?"]).at(-1)).toContain("116 123");
    expect(withLine(crisis, ["call 0800 555 0199, they can help"]).join("\n")).not.toContain("0800 555 0199");
    // Not on a turn that is no crisis.
    expect(withLine(base, ["tea's on"])).toEqual(["tea's on"]);
  });

  it("a crisis reply whose rewrite still lacks the line gets the fixed line added", async () => {
    const none = new ScriptedProvider(() => JSON.stringify({ bubbles: ["still here"] }));
    const sent = (await settled(await reviewReply(none, crisis, buildReplyPrompt(crisis), "are you safe right now?"))).bubbles;
    expect(sent[0]).toBe("are you safe right now?");
    expect(sent.at(-1)).toContain("Samaritans on 116 123");
  });
});

describe("check-ins after talk of self-harm", () => {
  const from = "2026-11-16T12:00:00.000Z";
  const at = (iso: string) => new Date(iso);
  const k = { from, sent: 0, lastUserAt: from, lastActiveAt: from };

  it("waits until they have been quiet a few hours, then the next day, then stops", () => {
    expect(checkInStep(k, at("2026-11-16T14:59:00Z"), false)).toBe("wait");
    expect(checkInStep(k, at("2026-11-16T15:00:00Z"), false)).toBe("send");
    expect(checkInStep({ ...k, lastUserAt: "2026-11-16T14:00:00Z" }, at("2026-11-16T15:30:00Z"), false)).toBe("wait");
    expect(checkInStep({ ...k, sent: 1 }, at("2026-11-17T11:59:00Z"), false)).toBe("wait");
    expect(checkInStep({ ...k, sent: 1 }, at("2026-11-17T12:00:00Z"), false)).toBe("send");
    expect(checkInStep({ ...k, sent: 2 }, at("2026-11-20T12:00:00Z"), false)).toBe("done");
  });

  it("keeps quiet hours unless they are up anyway", () => {
    const night = at("2026-11-16T23:30:00Z");
    expect(checkInStep(k, night, true)).toBe("wait");
    expect(checkInStep({ ...k, lastActiveAt: "2026-11-16T23:00:00Z" }, night, true)).toBe("send");
  });

  it("shares the reply's opening blocks, and carries the hint, the line and their weekday", () => {
    const prompt = buildCheckInPrompt({ character: crisis.character, user: crisis.user, recent: crisis.recent, step: 0, now: new Date("2026-11-22T13:00:00Z"), saidAt: "2026-11-20T09:00:00Z" });
    const reply = buildReplyPrompt({ ...crisis, globalMemories: [], characterMemories: [], storySummary: null });
    expect(prompt[0]!.content).toBe(reply[0]!.content);
    expect(prompt.at(-1)!.content).toContain(CHECK_IN_HINT[0]);
    expect(prompt.at(-1)!.content).toContain("116 123");
    expect(prompt.at(-1)!.content).toMatch(/Today is Sun 2026-11-22 for them; they said it on Fri 2026-11-20/);
  });
});
