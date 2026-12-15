import { AppError } from "@app/core";
import type { Context } from "hono";
import type { AppEnv } from "./app.ts";

export function viewerOf(c: Context<AppEnv>) {
  const v = c.get("ctx").viewer;
  if (!v) throw new AppError("unauthorized");
  return v;
}

export function adminOf(c: Context<AppEnv>, role: "admin" | "moderator" = "admin") {
  const v = viewerOf(c);
  if (v.role !== "admin" && v.role !== role) throw new AppError("forbidden");
  return v;
}

/** Rate limit by account (or IP for anonymous calls). The binding is local to each colo and costs no subrequest. */
export async function limit(c: Context<AppEnv>, binding: RateLimit): Promise<void> {
  const key = c.get("ctx").viewer?.id ?? c.req.header("cf-connecting-ip") ?? "anon";
  const { success } = await binding.limit({ key });
  if (!success) throw new AppError("rate_limited");
}
