import { describe, expect, it } from "vitest";
import type { Ctx } from "../context.ts";
import { ingestEpisode, priceOf } from "./index.ts";

describe("drama pricing", () => {
  it("free", () => expect(priceOf({ mode: "free" }, 5).locked).toBe(false));
  it("first N free then per episode", () => {
    const p = { mode: "per_episode" as const, freeEpisodes: 3, pricePerEpisode: 30 };
    expect(priceOf(p, 3)).toEqual({ locked: false, price: 0, wholeSeries: false });
    expect(priceOf(p, 4)).toEqual({ locked: true, price: 30, wholeSeries: false });
  });
  it("whole series only", () => expect(priceOf({ mode: "series_only", seriesPrice: 500 }, 1)).toEqual({ locked: true, price: 500, wholeSeries: true }));
});

describe("episode ingest", () => {
  it("only accepts sources the account uploaded to the private bucket", async () => {
    const input = { seriesId: "s", index: 1, title: "", durationMs: 0 };
    // Rejected before any query, so the context is never touched.
    const ctx = {} as Ctx;
    await expect(ingestEpisode(ctx, "studio", "acct", { ...input, sourceKey: "u/acct/1.mp4" })).rejects.toMatchObject({ code: "forbidden" });
    await expect(ingestEpisode(ctx, "studio", "acct", { ...input, sourceKey: "src/other/1.mp4" })).rejects.toMatchObject({ code: "forbidden" });
  });
});
