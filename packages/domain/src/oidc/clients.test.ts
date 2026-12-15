import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { sha256Hex, type DbSessions } from "@app/core";
import { MIGRATION_DIRS } from "@app/db";
import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../context.ts";
import { assertClientActive, createClient, listClients, rotateSecret, setDisabled, validateAuthorize } from "./index.ts";

let core: DatabaseSync;

function ctx(): Ctx {
  const db = {
    prepare: (sql: string) => {
      let params: SQLInputValue[] = [];
      const s = {
        bind: (...p: unknown[]) => ((params = p as SQLInputValue[]), s),
        first: async () => (core.prepare(sql).get(...params) as unknown) ?? null,
        all: async () => ({ results: core.prepare(sql).all(...params) }),
        run: async () => ({ meta: { changes: Number(core.prepare(sql).run(...params).changes) } }),
      };
      return s;
    },
  };
  return { db: { get: () => db, primary: () => db } as unknown as DbSessions, now: 1_800_000_000_000 } as Ctx;
}

const authorize = (clientId: string) => ({ clientId, redirectUri: "https://studio.test/cb", scope: "openid drama:write", codeChallenge: "x".repeat(43), codeChallengeMethod: "S256" });

beforeEach(() => {
  core = new DatabaseSync(":memory:");
  const dir = new URL("../../../db/", import.meta.url).pathname + MIGRATION_DIRS.core;
  for (const f of readdirSync(dir).sort()) core.exec(readFileSync(`${dir}/${f}`, "utf8"));
});

describe("OIDC client registry", () => {
  it("creates a confidential client whose secret is stored only as a hash, and rotates it", async () => {
    const { clientId, clientSecret } = await createClient(ctx(), { name: "Studio", redirectUris: ["https://studio.test/cb"], scopes: ["openid", "drama:write"], confidential: true, firstParty: false });
    const hash = () => (core.prepare("SELECT secret_hash FROM oidc_clients").get() as { secret_hash: string }).secret_hash;
    expect(hash()).toBe(await sha256Hex(clientSecret!));
    const rotated = await rotateSecret(ctx(), clientId);
    expect(rotated.clientSecret).not.toBe(clientSecret);
    expect(hash()).toBe(await sha256Hex(rotated.clientSecret!));
    expect(await listClients(ctx())).toMatchObject([{ clientId, name: "Studio", scopes: ["openid", "drama:write"], confidential: true, disabledAt: null }]);
  });

  it("has nothing to rotate on a public client", async () => {
    const { clientId, clientSecret } = await createClient(ctx(), { name: "Public", redirectUris: ["https://studio.test/cb"], scopes: ["openid"], confidential: false, firstParty: false });
    expect(clientSecret).toBeNull();
    await expect(rotateSecret(ctx(), clientId)).rejects.toMatchObject({ code: "not_found" });
  });

  it("refuses a disabled client everywhere until it is re-enabled", async () => {
    const { clientId } = await createClient(ctx(), { name: "Studio", redirectUris: ["https://studio.test/cb"], scopes: ["openid", "drama:write"], confidential: true, firstParty: false });
    await setDisabled(ctx(), clientId, true);
    await expect(validateAuthorize(ctx(), authorize(clientId))).rejects.toMatchObject({ code: "bad_request" });
    await expect(assertClientActive(ctx(), clientId)).rejects.toMatchObject({ code: "unauthorized" });
    await setDisabled(ctx(), clientId, false);
    await expect(validateAuthorize(ctx(), authorize(clientId))).resolves.toMatchObject({ clientName: "Studio" });
  });
});
