import { newId } from "@app/core";
import { run } from "@app/db";

/** Every staff change is written to audit_log (core) with what changed. */
export async function audit(db: D1DatabaseSession, actorId: string, action: string, target: string, detail: unknown) {
  await run(db, "INSERT INTO audit_log (id, actor_id, action, target, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)", newId(), actorId, action, target, detail == null ? null : JSON.stringify(detail), Date.now());
}
