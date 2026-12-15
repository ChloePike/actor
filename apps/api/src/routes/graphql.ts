import { PERSISTED_QUERIES, type PersistedQueryId } from "@app/contracts/graphql";
import schemaSource from "@app/contracts/graphql/schema.graphql?raw";
import { AppError } from "@app/core";
import * as accounts from "@app/domain/accounts";
import type { Ctx } from "@app/domain/context";
import * as graph from "@app/domain/graph";
import * as posts from "@app/domain/posts";
import { many } from "@app/db";
import { buildSchema, execute, parse, type DocumentNode } from "graphql";
import * as v from "valibot";
import { router } from "../lib/app.ts";
import { body } from "../lib/validate.ts";

// Built and parsed once per isolate; requests only execute.
const schema = buildSchema(schemaSource);
const documents = new Map<string, DocumentNode>();
function document(id: PersistedQueryId): DocumentNode {
  let d = documents.get(id);
  if (!d) {
    d = parse(PERSISTED_QUERIES[id]);
    documents.set(id, d);
  }
  return d;
}

const root = {
  async profile({ username }: { username: string }, ctx: Ctx) {
    const a = await accounts.byUsername(ctx, username.toLowerCase());
    if (!a || (await graph.relationship(ctx, a.id)).blockedBy) return null;
    const summary = (await accounts.summaries(ctx, [a.id])).get(a.id)!;
    return {
      ...summary,
      bio: a.bio,
      followers: a.followers,
      following: a.following,
      posts: a.posts,
      viewerFollows: async () => (ctx.viewer ? (await graph.isFollowing(ctx, ctx.viewer.id, [a.id])).has(a.id) : false),
      characters: async () => many(ctx.db.get("core"), "SELECT id, username, display_name AS displayName FROM accounts WHERE owner_id = ? AND status = 'active' ORDER BY id LIMIT 50", a.id),
      recentPosts: async ({ first }: { first: number }) => {
        if (!(await graph.relationship(ctx, a.id)).canView) return [];
        const page = await posts.byAuthor(ctx, a.id, undefined, Math.min(first, 50));
        return page.items.map((p) => ({ ...p, likes: p.counts.likes, replies: p.counts.replies, reposts: p.counts.reposts, liked: p.viewer.liked }));
      },
    };
  },
};

export const graphqlRoutes = router().post("/", async (c) => {
  const input = await body(c, v.object({ id: v.picklist(Object.keys(PERSISTED_QUERIES) as PersistedQueryId[]), variables: v.optional(v.record(v.string(), v.unknown()), {}) }));
  const result = await execute({ schema, document: document(input.id), rootValue: root, contextValue: c.get("ctx"), variableValues: input.variables });
  if (result.errors?.length) {
    const first = result.errors[0]!.originalError;
    if (first instanceof AppError) throw first;
  }
  return c.json(result);
});
