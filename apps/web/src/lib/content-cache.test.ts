import { expect, it, vi } from "vitest";

vi.mock("./api.ts", () => ({}));
const { kept } = await import("./content-cache.ts");

it("keeps content, never chats, money, drama posters or the viewer's position", () => {
  for (const key of [["post", "p1"], ["replies", "p1"], ["profile", "ann"], ["profile", "ann", "posts"], ["feed", "following"], ["explore", "topics"], ["notifications"]]) expect(kept(key), String(key)).toBe(true);
  for (const key of [["chat", "dm-1"], ["conversations", null], ["points"], ["me"], ["profile", "ann", "series"], ["explore", "drama"], ["explore", "nearby", 1, 2]]) expect(kept(key), String(key)).toBe(false);
});
