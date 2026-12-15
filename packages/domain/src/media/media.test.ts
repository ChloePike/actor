import type { Ctx } from "../context.ts";
import { describe, expect, it } from "vitest";
import { requestEpisodeSourceUpload, requestUpload } from "./index.ts";

function ctx(presigned: unknown[]): Ctx {
  const db = { prepare: () => ({ bind: () => ({ run: async () => ({ meta: { changes: 1 } }) }) }) };
  return {
    db: { get: () => db },
    media: { presignPut: async (input: unknown) => (presigned.push(input), { url: "https://r2.test/put", headers: {} }) },
    now: 1_800_000_000_000,
  } as unknown as Ctx;
}

describe("uploads", () => {
  it("puts studio sources in the private episodes bucket under src/<account>/", async () => {
    const presigned: Array<{ key: string; bucket: string }> = [];
    const { key } = await requestEpisodeSourceUpload(ctx(presigned), "acct", "video/mp4", 1000);
    expect(key).toMatch(/^src\/acct\/[0-9a-z]+\.mp4$/);
    expect(presigned[0]).toMatchObject({ key, bucket: "episodes" });
  });

  it("keeps user uploads in the public media bucket", async () => {
    const presigned: Array<{ key: string; bucket: string }> = [];
    const { key } = await requestUpload(ctx(presigned), "acct", "image", "image/png", 1000);
    expect(key).toMatch(/^u\/acct\//);
    expect(presigned[0]).toMatchObject({ bucket: "media" });
  });
});
