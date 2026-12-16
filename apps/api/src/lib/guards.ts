import { AppError } from "@app/core";
import type { Context } from "hono";
import type { AppEnv } from "./app.ts";

export function viewerOf(c: Context<AppEnv>) {
  const v = c.get("ctx").viewer;
  if (!v) throw new AppError(c.get("suspended") ? "account_suspended" : "unauthorized");
  return v;
}

/** The client holds posts the viewer just published through the queue: reads add them from the viewer's hub (posts.mergePending) */
export function wantsPending(c: Context<AppEnv>): boolean {
  return c.req.header("x-pending-posts") === "1";
}

/** The signed-in staff member. Admin routes check the role's areas in staffGate (lib/staff.ts) before this runs. */
export function staffOf(c: Context<AppEnv>) {
  const v = viewerOf(c);
  if (!v.role) throw new AppError("forbidden");
  return { ...v, role: v.role };
}

/** Rate limit by account (or IP for anonymous calls). The binding is local to each colo and costs no subrequest. */
export async function limit(c: Context<AppEnv>, binding: RateLimit): Promise<void> {
  const key = c.get("ctx").viewer?.id ?? c.req.header("cf-connecting-ip") ?? "anon";
  const { success } = await binding.limit({ key });
  if (!success) throw new AppError("rate_limited");
}
