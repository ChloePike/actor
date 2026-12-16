/** Test-only harness: the real migrations on node:sqlite behind a minimal D1 surface, and a Ctx around them. */
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { manualStablecoinPayouts, type ConfigCache, type DbSessions, type Job, type JobBus, type Logger, type MediaStore, type PaymentProvider } from "@app/core";
import { MIGRATION_DIRS } from "@app/db";
import type { Ctx, RealtimePort } from "../context.ts";
import { RecommendState, type RecommendStore } from "../recommend/index.ts";

const migrations = new URL("../../../db/", import.meta.url).pathname;

/** batch() runs in one transaction on one connection, like D1, so changes() carries across its statements */
export function d1(db: DatabaseSync) {
  const prepare = (sql: string) => {
    let params: SQLInputValue[] = [];
    const s = {
      bind: (...p: unknown[]) => ((params = p as SQLInputValue[]), s),
      first: async () => (db.prepare(sql).get(...params) as unknown) ?? null,
      all: async () => ({ results: db.prepare(sql).all(...params) }),
      // D1 batch() returns the rows of a SELECT, or of a write's RETURNING clause, through run(); writes report their
      // change count.
      run: async () => {
        if (/^\s*(SELECT|WITH)\b/i.test(sql)) return { results: db.prepare(sql).all(...params), meta: { changes: 0 } };
        if (/\bRETURNING\b/i.test(sql)) {
          const rows = db.prepare(sql).all(...params);
          return { results: rows, meta: { changes: rows.length } };
        }
        return { results: [], meta: { changes: Number(db.prepare(sql).run(...params).changes) } };
      },
    };
    return s;
  };
  return {
    prepare,
    batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => {
      db.exec("BEGIN");
      const out = [];
      try {
        for (const st of stmts) out.push(await st.run());
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
      db.exec("COMMIT");
      return out;
    },
  };
}

export function openDb(name: keyof typeof MIGRATION_DIRS): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  const dir = migrations + MIGRATION_DIRS[name];
  for (const f of readdirSync(dir).sort()) db.exec(readFileSync(`${dir}/${f}`, "utf8"));
  return db;
}

export interface TestEnv {
  core: DatabaseSync;
  content: DatabaseSync;
  commerce: DatabaseSync;
  /** Every job dispatched through any ctx built from this env */
  jobs: Job[];
  /** Every CounterShard delta, as [key, field, delta] */
  bumps: Array<[string, string, number]>;
  config: Record<string, unknown>;
}

export function testEnv(config: Record<string, unknown> = {}): TestEnv {
  return { core: openDb("core"), content: openDb("content"), commerce: openDb("commerce"), jobs: [], bumps: [], config };
}

export function testCtx(env: TestEnv, viewer: Ctx["viewer"], now: number): Ctx {
  const dbs = { core: d1(env.core), content: d1(env.content), commerce: d1(env.commerce) };
  const jobs: JobBus = {
    dispatch: async (j) => void env.jobs.push(j),
    dispatchMany: async (js) => void env.jobs.push(...js),
  };
  return {
    db: { get: (n: keyof typeof dbs) => dbs[n], primary: (n: keyof typeof dbs) => dbs[n] } as unknown as DbSessions,
    config: { get: async (k: string, fb: unknown) => env.config[k] ?? fb } as unknown as ConfigCache,
    media: {
      publicUrl: (k: string) => `https://m.test/${k}`,
      episodePosterUrl: async (id: string) => `https://m.test/poster/${id}`,
      episodePlaybackUrl: async (id: string) => `https://m.test/play/${id}`,
      quarantineUrl: async (k: string) => `https://m.test/q/${k}`,
    } as MediaStore,
    jobs,
    realtime: { bumpCounter: async (key, field, delta) => void env.bumps.push([key, field, delta]) } as RealtimePort,
    payments: {} as PaymentProvider,
    stablecoins: manualStablecoinPayouts,
    log: quiet,
    now,
    viewer,
  };
}

const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {}, child: () => quiet };

/**
 * The UserHub's recommendation state, one in-memory SQLite per account, as the API reaches it. `timelines` stands in
 * for the UserHub's follow timeline (posts of followed accounts).
 */
export function testRecommendStore(timelines: Map<string, Array<{ id: string; authorId: string; createdAt: number }>> = new Map()): RecommendStore & { state(accountId: string): RecommendState } {
  const states = new Map<string, RecommendState>();
  const state = (id: string) => {
    let s = states.get(id);
    if (!s) {
      const db = new DatabaseSync(":memory:");
      s = new RecommendState((sql, ...p) => db.prepare(sql).all(...p) as Array<Record<string, unknown>>);
      states.set(id, s);
    }
    return s;
  };
  return {
    state,
    async read(accountId, feed, req) {
      const r = state(accountId).read(feed, req);
      if ("miss" in r && feed === "post") r.miss.followed = (timelines.get(accountId) ?? []).filter((t) => t.createdAt >= req.since).map(({ id, authorId }) => ({ id, authorId }));
      return r;
    },
    async write(accountId, feed, list) {
      state(accountId).write(feed, list);
    },
    async signal(accountId, input) {
      state(accountId).signal(input);
    },
  };
}
