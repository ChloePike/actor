import { beforeEach, describe, expect, it } from "vitest";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { cancelExport, claimExport, currentExport, finishExport, requestExport } from "./index.ts";

const NOW = 1_800_000_000_000;
let env: TestEnv;
const ctx = (now = NOW) => testCtx(env, { id: "alice", tier: 0 }, now);

beforeEach(() => {
  env = testEnv();
  env.core.prepare("INSERT INTO accounts (id, kind, username, display_name, created_at, updated_at) VALUES ('alice', 'human', 'alice', 'Alice', 0, 0)").run();
  env.core.prepare("INSERT INTO identities (provider, subject, account_id, email, created_at) VALUES ('email', 'a@x.test', 'alice', 'a@x.test', 0)").run();
});

describe("data export", () => {
  it("packs the chosen parts once at a time and tells where the link goes", async () => {
    const e = await requestExport(ctx(), "alice", ["content", "money", "content"]);
    expect(e).toEqual({ id: String(NOW), parts: ["content", "money"], status: "pending", createdAt: NOW, email: "a@x.test" });
    expect(env.jobs).toEqual([{ type: "export.account", accountId: "alice", exportId: String(NOW) }]);
    await expect(requestExport(ctx(NOW + 1), "alice", ["messages"])).rejects.toMatchObject({ code: "conflict" });
    expect(await claimExport(ctx(), "alice", e.id)).toEqual(["content", "money"]);
    expect((await currentExport(ctx(), "alice"))?.status).toBe("running");
    expect(await finishExport(ctx(), "alice", e.id)).toBe(true);
    expect(await currentExport(ctx(), "alice")).toBeNull();
  });

  it("cancels: the job then claims nothing, or finds it gone at the end", async () => {
    const a = await requestExport(ctx(), "alice", ["messages"]);
    await cancelExport(ctx(), "alice");
    expect(await claimExport(ctx(), "alice", a.id)).toBeNull();
    await expect(cancelExport(ctx(), "alice")).rejects.toMatchObject({ code: "not_found" });

    const b = await requestExport(ctx(NOW + 5), "alice", ["characters"]);
    await claimExport(ctx(), "alice", b.id);
    await cancelExport(ctx(), "alice");
    expect(await finishExport(ctx(), "alice", b.id)).toBe(false);
  });
});
