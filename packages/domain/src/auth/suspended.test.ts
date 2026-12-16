import { verifyToken } from "@app/core";
import { beforeEach, describe, expect, it } from "vitest";
import { testCtx, testEnv, type TestEnv } from "../testing/index.ts";
import { issueSession, refreshSession } from "./index.ts";

const NOW = 1_800_000_000_000;
const SECRET = "test-secret";
let env: TestEnv;
const ctx = () => testCtx(env, null, NOW);
const claims = (token: string) => verifyToken(token, SECRET, "access", NOW / 1000);

beforeEach(() => {
  env = testEnv();
  env.core.prepare("INSERT INTO accounts (id, kind, status, created_at, updated_at) VALUES ('ann', 'human', 'suspended', 0, 0), ('bo', 'human', 'active', 0, 0), ('cy', 'human', 'deleted', 0, 0)").run();
});

describe("suspended sessions", () => {
  it("gives a suspended account a token limited to its standing and appeals, also on refresh", async () => {
    const s = await issueSession(ctx(), "ann", SECRET, {});
    expect(await claims(s.accessToken)).toMatchObject({ sub: "ann", sus: true });
    const r = await refreshSession(ctx(), s.refreshToken, SECRET);
    expect(await claims(r.accessToken)).toMatchObject({ sub: "ann", sus: true });

    const active = await issueSession(ctx(), "bo", SECRET, {});
    expect((await claims(active.accessToken))?.sus).toBeUndefined();
  });

  it("still refuses a deleted account", async () => {
    const s = await issueSession(ctx(), "cy", SECRET, {});
    await expect(refreshSession(ctx(), s.refreshToken, SECRET)).rejects.toMatchObject({ code: "unauthorized" });
  });
});
