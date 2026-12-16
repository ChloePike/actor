import { DatabaseSync } from "node:sqlite";
import type { PostView } from "@app/contracts";
import { describe, expect, it } from "vitest";
import { listPending, PENDING_MAX_AGE_MS, PENDING_POSTS_MAX, PENDING_POSTS_SCHEMA, putPending, SETTLED_KEEP_MS, settlePending } from "./pending-posts.ts";
import type { Sql } from "./reply-queue.ts";

function setup(): Sql {
  const db = new DatabaseSync(":memory:");
  const sql: Sql = {
    exec: (q, ...b) => {
      const rows = db.prepare(q).all(...(b as never[])) as Record<string, unknown>[];
      return { toArray: () => rows };
    },
  };
  sql.exec(PENDING_POSTS_SCHEMA);
  return sql;
}
const entry = (id: string, createdAt = 1000) => ({ id, authorId: "a", replyTo: null, rootId: null, view: { id } as PostView, createdAt });

describe("pending posts", () => {
  it("keeps newest first and refuses past the open limit", () => {
    const sql = setup();
    for (let n = 0; n < PENDING_POSTS_MAX; n++) expect(putPending(sql, entry(`p${n}`, 1000 + n), 2000)).toBe(true);
    expect(putPending(sql, entry("extra", 1500), 2000)).toBe(false);
    const list = listPending(sql, 2000);
    expect(list).toHaveLength(PENDING_POSTS_MAX);
    expect(list[0]!.id).toBe(`p${PENDING_POSTS_MAX - 1}`);
    settlePending(sql, "p0", null, 2000);
    expect(putPending(sql, entry("extra", 1500), 2000)).toBe(true);
  });

  it("records the error, keeps settled entries for a minute, drops stale ones", () => {
    const sql = setup();
    putPending(sql, entry("a"), 1000);
    putPending(sql, entry("b"), 1000);
    settlePending(sql, "a", "media_in_use", 5000);
    expect(listPending(sql, 5000).find((e) => e.id === "a")).toMatchObject({ doneAt: 5000, error: "media_in_use" });
    expect(listPending(sql, 5000 + SETTLED_KEEP_MS + 1).map((e) => e.id)).toEqual(["b"]);
    expect(listPending(sql, 1000 + PENDING_MAX_AGE_MS + 1)).toEqual([]);
  });
});
