import { describe, expect, it } from "vitest";
import { config } from "../config";
import { bubbleTimes, isLive, pacer, plan } from "./pacing";

describe("pacing", () => {
  const half = () => 0.5;
  it("reads, thinks and types at human speed, and never waits past the cap", () => {
    const pace = pacer(false, half);
    const p = plan(pace, 0, false);
    expect(p.readAt).toBeGreaterThan(0);
    expect(p.typingAt).toBeGreaterThan(p.readAt);
    expect(plan(pace, 0, false, true).readAt).toBeLessThan(p.readAt);
    const slow = pacer(false, () => 0.999);
    expect(plan(slow, 0, true).typingAt).toBeLessThanOrEqual(config.pacing.maxWaitSeconds * 1000);
    expect(pace.typing("ok")).toBe(config.pacing.minTypingSeconds * 1000);
    expect(pace.typing("x".repeat(5000))).toBe(config.pacing.maxTypingSeconds * 1000);
    expect(pace.delay(10_000)).toBe(config.pacing.pauseMaxSeconds * 1000);
  });
  it("answers someone's first texts, and an ongoing exchange, at the live pace", () => {
    const { liveFirstTexts, liveSeconds } = config.pacing;
    expect(isLive(1, null)).toBe(true);
    expect(isLive(liveFirstTexts, null)).toBe(true);
    expect(isLive(liveFirstTexts + 1, null)).toBe(false);
    expect(isLive(liveFirstTexts + 1, (liveSeconds - 1) * 1000)).toBe(true);
    expect(isLive(liveFirstTexts + 1, (liveSeconds + 1) * 1000)).toBe(false);
  });
  it("lands bubbles in order, none before typing starts", () => {
    const pace = pacer(false, half);
    const times = bubbleTimes(pace, ["hey", "you're late", "tea's cold now"], 10_000, 2_000);
    expect(times[0]).toBeGreaterThanOrEqual(10_000);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    expect(new Set(times).size).toBe(3);
    expect(bubbleTimes(pacer(true, half), ["a", "b"], 5)).toEqual([5, 6]);
  });
});
