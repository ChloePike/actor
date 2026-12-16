import { AdminTopicQuery, SetTopicBlocked, SetTopicCuration } from "@app/contracts";
import * as topics from "@app/domain/topics";
import { router } from "../lib/app.ts";
import { audit } from "../lib/audit.ts";
import { staffOf } from "../lib/guards.ts";
import { body, limitOf, query } from "../lib/validate.ts";
import { tagOf } from "./explore.ts";

/** Topic blocking: a blocked topic leaves the trending list and its page is not served. */
export const adminTopicRoutes = router()
  .get("/topics", async (c) => {
    staffOf(c);
    const { filter, q, cursor } = query(c, AdminTopicQuery);
    return c.json(await topics.adminList(c.get("ctx"), filter, q, cursor, limitOf(c, 50, 100)));
  })
  .put("/topics/:tag/blocked", async (c) => {
    const me = staffOf(c);
    const { blocked } = await body(c, SetTopicBlocked);
    const ctx = c.get("ctx");
    const tag = tagOf(c);
    const view = await topics.setBlocked(ctx, tag, blocked);
    await audit(ctx.db.primary("core"), me.id, "topic.blocked", tag, blocked);
    await ctx.jobs.dispatch({ type: "public.lists", scope: "topics", tag });
    return c.json(view);
  })
  .put("/topics/:tag/curation", async (c) => {
    const me = staffOf(c);
    const input = await body(c, SetTopicCuration);
    const ctx = c.get("ctx");
    const tag = tagOf(c);
    const view = await topics.setCuration(ctx, tag, input);
    await audit(ctx.db.primary("core"), me.id, "topic.curation", tag, input);
    await ctx.jobs.dispatch({ type: "public.lists", scope: "topics", tag });
    return c.json(view);
  });
