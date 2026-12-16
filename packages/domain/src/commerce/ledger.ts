import type { LedgerDetail, LedgerEntry, Page } from "@app/contracts";
import { many } from "@app/db";
import * as accounts from "../accounts/index.ts";
import type { Ctx } from "../context.ts";

interface LedgerRow { id: string; delta: number; bucket: LedgerEntry["bucket"]; reason: string; ref_type: string | null; ref_id: string | null; created_at: number }

/** Transfers write a debit and an earning with the same ref; the other row names the other side. */
const TRANSFER_REFS = ["tip", "message", "asset"];

/**
 * The account's points ledger, newest first, each row with what it was for (LedgerDetail): the other side of a tip,
 * paid message or library photo, the series of an unlock or its refund, the Character a generation was for, the size
 * of a picture generation. Bounded reads per page: one for transfer counterparts, one each for names, series and
 * generations.
 */
export async function ledger(ctx: Ctx, accountId: string, opts: { before?: string; direction?: "in" | "out" }, limit: number): Promise<Page<LedgerEntry>> {
  const where = [opts.before ? "AND id < ?" : "", opts.direction === "in" ? "AND delta > 0" : opts.direction === "out" ? "AND delta < 0" : ""].join(" ");
  const rows = await many<LedgerRow>(
    ctx.db.get("commerce"),
    `SELECT id, delta, bucket, reason, ref_type, ref_id, created_at FROM points_ledger WHERE account_id = ? ${where} ORDER BY id DESC LIMIT ?`,
    ...(opts.before ? [accountId, opts.before, limit] : [accountId, limit]),
  );
  const details = await detailsOf(ctx, accountId, rows);
  const items = rows.map((r): LedgerEntry => ({ id: r.id, delta: r.delta, bucket: r.bucket, reason: r.reason, refType: r.ref_type, refId: r.ref_id, detail: details.get(r.id) ?? null, createdAt: r.created_at }));
  return { items, next: rows.length === limit ? rows.at(-1)!.id : null };
}

const refsOf = (rows: LedgerRow[], types: string[]) => [...new Set(rows.filter((r) => r.ref_type && types.includes(r.ref_type)).map((r) => r.ref_id!))];

async function detailsOf(ctx: Ctx, accountId: string, rows: LedgerRow[]): Promise<Map<string, LedgerDetail>> {
  const transfers = rows.filter((r) => r.ref_type && TRANSFER_REFS.includes(r.ref_type));
  const seriesIds = refsOf(rows, ["series"]);
  const genIds = refsOf(rows.filter((r) => r.reason === "generation"), ["ai_image"]);
  const [others, series, gens] = await Promise.all([
    transfers.length
      ? many<{ ref_type: string; ref_id: string; account_id: string }>(
          ctx.db.get("commerce"),
          `SELECT ref_type, ref_id, account_id FROM points_ledger INDEXED BY points_ledger_ref
            WHERE ref_type IN ('tip', 'message', 'asset') AND ref_id IN (SELECT value FROM json_each(?)) AND account_id <> ?`,
          JSON.stringify(transfers.map((r) => r.ref_id)),
          accountId,
        )
      : [],
    seriesIds.length ? many<{ id: string; title: string }>(ctx.db.get("content"), "SELECT id, title FROM series WHERE id IN (SELECT value FROM json_each(?))", JSON.stringify(seriesIds)) : [],
    genIds.length ? many<{ id: string; count: number; character_id: string | null }>(ctx.db.get("core"), "SELECT id, count, character_id FROM ai_generations WHERE id IN (SELECT value FROM json_each(?))", JSON.stringify(genIds)) : [],
  ]);
  const otherOf = new Map(others.map((o) => [`${o.ref_type}:${o.ref_id}`, o.account_id]));
  const nameIds = [
    ...others.map((o) => o.account_id),
    ...refsOf(rows, ["character"]),
    ...gens.flatMap((g) => (g.character_id ? [g.character_id] : [])),
    ...refsOf(rows.filter((r) => r.reason === "invite_reward" && r.ref_id !== accountId), ["referral"]),
  ];
  const people = await accounts.summaries(ctx, [...new Set(nameIds)]);
  const titles = new Map(series.map((s) => [s.id, s.title]));
  const gensById = new Map(gens.map((g) => [g.id, g]));
  const out = new Map<string, LedgerDetail>();
  for (const r of rows) {
    if (!r.ref_type || !r.ref_id) continue;
    const ref = r.ref_id;
    const name = (id: string | undefined) => (id ? people.get(id)?.displayName : undefined);
    const other = name(otherOf.get(`${r.ref_type}:${ref}`));
    const title = titles.get(ref);
    const d = ((): LedgerDetail | null => {
      switch (`${r.reason}:${r.ref_type}`) {
        case "tip_sent:tip": case "tip_received:tip": case "message_sent:message": case "message_received:message":
          return other ? { code: r.reason as LedgerDetail["code"], params: { name: other } } : null;
        case "message_sent:asset": return other ? { code: "asset_bought", params: { name: other } } : null;
        case "message_received:asset": return other ? { code: "asset_sold", params: { name: other } } : null;
        case "unlock_paid:series": case "unlock_earned:series":
          return title ? { code: r.reason as LedgerDetail["code"], params: { title } } : null;
        case "refund:series": return title ? { code: "refund_unlock", params: { title } } : null;
        case "generation:ai_image": {
          const gen = gensById.get(ref);
          const by = name(gen?.character_id ?? undefined);
          return by ? { code: "generation_images_by", params: { n: gen?.count ?? 1, name: by } } : { code: "generation_images", params: { n: gen?.count ?? 1 } };
        }
        case "generation:ai_video": return { code: "generation_video", params: {} };
        case "refund:ai_image": case "refund:ai_video": return { code: "refund_generation", params: {} };
        case "generation:character": return name(ref) ? { code: "generation_character", params: { name: name(ref) } } : null;
        case "refund:character": return name(ref) ? { code: "refund_character", params: { name: name(ref) } } : null;
        case "heat_pool:heat_pool": return { code: "heat_pool", params: { title: ref } };
        case "invite_reward:referral": return ref !== accountId && name(ref) ? { code: "invite_reward", params: { name: name(ref) } } : null;
        default: return null;
      }
    })();
    if (d) out.set(r.id, d);
  }
  return out;
}
