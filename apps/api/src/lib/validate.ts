import { AppError } from "@app/core";
import type { Context } from "hono";
import * as v from "valibot";

export async function body<S extends v.GenericSchema>(c: Context, schema: S): Promise<v.InferOutput<S>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new AppError("bad_request", "invalid JSON");
  }
  const r = v.safeParse(schema, raw);
  if (!r.success) throw new AppError("bad_request", "validation failed", v.flatten(r.issues).nested);
  return r.output;
}

export function query<S extends v.GenericSchema>(c: Context, schema: S): v.InferOutput<S> {
  const r = v.safeParse(schema, c.req.query());
  if (!r.success) throw new AppError("bad_request", "validation failed", v.flatten(r.issues).nested);
  return r.output;
}

export function limitOf(c: Context, def = 20, max = 50): number {
  const n = Number(c.req.query("limit") ?? def);
  return Number.isFinite(n) ? Math.min(Math.max(1, Math.floor(n)), max) : def;
}
