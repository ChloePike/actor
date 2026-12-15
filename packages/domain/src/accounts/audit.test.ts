import { describe, expect, it } from "vitest";
import { testCtx, testEnv } from "../testing/index.ts";
import { auditCsv, auditLog } from "./index.ts";

const ADMIN = "0000000000admin00001";
const MOD = "0000000000moder00001";

describe("auditLog", () => {
  const env = testEnv();
  env.core.exec(`INSERT INTO accounts (id, kind, username, display_name, created_at, updated_at) VALUES ('${ADMIN}', 'human', 'boss', 'Boss', 0, 0), ('${MOD}', 'human', 'mod', 'Mod', 0, 0)`);
  const log = (id: string, actor: string, action: string) =>
    env.core.prepare("INSERT INTO audit_log (id, actor_id, action, target, detail, created_at) VALUES (?, ?, ?, 't', NULL, 0)").run(id, actor, action);
  log("a1", ADMIN, "config.set");
  log("a2", MOD, "report.dismissed");
  log("a3", ADMIN, "config.delete");
  log("a4", ADMIN, "configx.set");
  log("a5", MOD, "post.remove");
  const ctx = testCtx(env, null, 0);
  const ids = (p: { items: Array<{ id: string }> }) => p.items.map((e) => e.id);

  it("pages newest first with a cursor", async () => {
    const first = await auditLog(ctx, {}, undefined, 2);
    expect(ids(first)).toEqual(["a5", "a4"]);
    expect(first.items[0]!.actorUsername).toBe("mod");
    const second = await auditLog(ctx, {}, first.next ?? undefined, 10);
    expect(ids(second)).toEqual(["a3", "a2", "a1"]);
    expect(second.next).toBeNull();
  });

  it("filters by actor (id or @username) and by exact action or area", async () => {
    expect(ids(await auditLog(ctx, { actor: "@BOSS" }, undefined, 10))).toEqual(["a4", "a3", "a1"]);
    expect(ids(await auditLog(ctx, { actor: MOD }, undefined, 10))).toEqual(["a5", "a2"]);
    expect(ids(await auditLog(ctx, { action: "config" }, undefined, 10))).toEqual(["a3", "a1"]);
    expect(ids(await auditLog(ctx, { action: "config.set", actor: "boss" }, undefined, 10))).toEqual(["a1"]);
    expect(ids(await auditLog(ctx, { actor: "nobody" }, undefined, 10))).toEqual([]);
  });

  it("filters by category and target, and exports CSV", async () => {
    env.core.prepare("INSERT INTO audit_log (id, actor_id, action, target, detail, created_at) VALUES ('a6', ?, 'account.tier', 'acc1', '{\"from\":0,\"to\":2}', 0)").run(ADMIN);
    expect(ids(await auditLog(ctx, { category: "content" }, undefined, 10))).toEqual(["a5", "a2"]);
    expect(ids(await auditLog(ctx, { category: "config" }, undefined, 10))).toEqual(["a3", "a1"]);
    expect(ids(await auditLog(ctx, { target: "acc1" }, undefined, 10))).toEqual(["a6"]);
    let csv = "";
    for await (const chunk of auditCsv(ctx, { target: "acc1" }, 10)) csv += chunk;
    expect(csv.split("\n")[1]).toBe(`1970-01-01T00:00:00.000Z,${ADMIN},boss,account.tier,acc1,"{""from"":0,""to"":2}"`);
  });
});
