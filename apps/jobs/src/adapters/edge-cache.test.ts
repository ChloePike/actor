import { PURGE_MAX_URLS, type Job, type JobBus } from "@app/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { purge, purgeLater } from "./edge-cache.ts";

const env = (purgeOn: boolean) => ({ CF_PURGE_TOKEN: purgeOn ? "tok" : "", CF_ZONE_ID: purgeOn ? "zone" : "", MEDIA_ORIGIN: "https://media.test", PUBLIC_ORIGIN: "https://app.test" }) as unknown as Env;
function bus() {
  const jobs: Job[] = [];
  return { jobs, bus: { dispatch: async (j: Job) => void jobs.push(j), dispatchMany: async () => {} } as JobBus };
}

afterEach(() => vi.unstubAllGlobals());

describe("edge cache purge", () => {
  it("queues one job per API call, public media and episode objects by their own URL", async () => {
    const b = bus();
    const media = Array.from({ length: PURGE_MAX_URLS }, (_, i) => `u/a/${i}.ts`);
    await purgeLater(env(true), b.bus, { media, episodes: ["e/ep/poster.jpg"] });
    expect(b.jobs).toEqual([
      { type: "cache.purge", media, episodes: [] },
      { type: "cache.purge", media: [], episodes: ["e/ep/poster.jpg"] },
    ]);
    const fetcher = vi.fn(async () => Response.json({ success: true }));
    vi.stubGlobal("fetch", fetcher);
    await purge(env(true), { media: ["u/a/1.jpg"], episodes: ["e/ep/poster.jpg"] });
    expect(JSON.parse((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toEqual({ files: ["https://media.test/u/a/1.jpg", "https://app.test/__episode-cache/e/ep/poster.jpg"] });
  });

  it("skips without a token or zone (local dev)", async () => {
    const b = bus();
    await purgeLater(env(false), b.bus, { media: ["u/a/1.jpg"] });
    expect(b.jobs).toEqual([]);
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    await purge(env(false), { media: ["u/a/1.jpg"], episodes: [] });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
