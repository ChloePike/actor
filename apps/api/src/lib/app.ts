import type { Ctx } from "@app/domain/context";
import { Hono } from "hono";

export interface Vars {
  ctx: Ctx;
  sessionId: string | null;
}

export type AppEnv = { Bindings: Env; Variables: Vars };

export function router() {
  return new Hono<AppEnv>();
}
