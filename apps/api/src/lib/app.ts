import type { Ctx } from "@app/domain/context";
import { Hono } from "hono";

export interface Vars {
  ctx: Ctx;
  sessionId: string | null;
  /** The bearer token is a suspended account's, and this route is not one it keeps: viewerOf answers account_suspended */
  suspended: boolean;
}

export type AppEnv = { Bindings: Env; Variables: Vars };

export function router() {
  return new Hono<AppEnv>();
}
