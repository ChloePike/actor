import { beforeEach, describe, expect, it } from "vitest";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { credit, ledger, spend, tip, transfer } from "./index.ts";

const NOW = 1_800_000_000_000;
let env: TestEnv;
let clock = NOW;
const ctx = () => testCtx(env, { id: "alice", tier: 0 }, ++clock);
const details = async (id: string) => (await ledger(ctx(), id, {}, 20)).items.map((r) => [r.reason, r.detail]);

beforeEach(() => {
  env = testEnv();
  const add = env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0)");
  add.run("alice", "human", "alice", "Alice", null);
  add.run("kai", "human", "kai", "Kai", null);
  add.run("mira", "character", "mira", "Mira Vale", "alice");
  env.content.prepare("INSERT INTO series (id, lead_id, owner_id, title, created_at, updated_at) VALUES ('s1', 'mira', 'alice', 'Harbor', 0, 0)").run();
  env.core.prepare("INSERT INTO ai_generations (id, kind, account_id, prompt, aspect, count, nsfw, points, status, items, created_at) VALUES ('g1', 'image', 'alice', 'p', '1:1', 4, 0, 12, 'done', '[]', 0)").run();
  env.core.prepare("INSERT INTO ai_generations (id, kind, account_id, character_id, prompt, aspect, count, nsfw, points, status, items, created_at) VALUES ('g2', 'image', 'alice', 'mira', 'p', '1:1', 2, 0, 6, 'done', '[]', 0)").run();
  env.commerce.prepare("INSERT INTO points_balance (account_id, balance, updated_at) VALUES ('alice', 1000, 0)").run();
});

describe("ledger details", () => {
  it("names the other side, the series, the Character and the picture count", async () => {
    await tip(ctx(), "alice", "kai", 50, null, null, "t1");
    await transfer(ctx(), { payerId: "alice", payeeId: "mira", points: 5, paidReason: "message_sent", earnedReason: "message_received", ref: { type: "message", id: "dm-x:c1" }, idemKey: "m1" });
    await spend(ctx(), "alice", 12, "generation", { type: "ai_image", id: "g1" }, "gen:ai:g1");
    await spend(ctx(), "alice", 6, "generation", { type: "ai_image", id: "g2" }, "gen:ai:g2");
    await spend(ctx(), "alice", 10, "generation", { type: "character", id: "mira" }, "gen:post:1");
    await credit(ctx(), "alice", 30, "refund", { type: "series", id: "s1" }, "r1");
    await credit(ctx(), "alice", 20, "admin_adjust", { type: "staff", id: "carol" }, "a1");
    expect(await details("alice")).toEqual([
      ["admin_adjust", null],
      ["refund", { code: "refund_unlock", params: { title: "Harbor" } }],
      ["generation", { code: "generation_character", params: { name: "Mira Vale" } }],
      ["generation", { code: "generation_images_by", params: { n: 2, name: "Mira Vale" } }],
      ["generation", { code: "generation_images", params: { n: 4 } }],
      ["message_sent", { code: "message_sent", params: { name: "Mira Vale" } }],
      ["tip_sent", { code: "tip_sent", params: { name: "Kai" } }],
    ]);
    expect(await details("kai")).toEqual([["tip_received", { code: "tip_received", params: { name: "Alice" } }]]);
  });
});
