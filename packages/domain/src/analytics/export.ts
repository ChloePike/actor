/** CSV exports of the daily tables, read a page at a time in key order so the response streams. */
import type { ExportTable } from "@app/contracts";
import { many } from "@app/db";
import type { Ctx } from "../context.ts";

const PAGE = 500;

type Value = string | number | null;

interface Table {
  header: string[];
  /** Rows of [from, to], after the keyset, in key order; LIMIT bound last */
  sql: string;
  keyLength: number;
  cells: (r: Value[]) => Value[];
}

const usd = (micros: Value) => (Number(micros) / 1e6).toFixed(6);

const TABLES: Record<ExportTable, Table> = {
  stats: {
    header: ["day", "metric", "value"],
    sql: "SELECT day, metric, value FROM stats_daily WHERE day >= ? AND day <= ? AND (day, metric) > (?, ?) ORDER BY day, metric LIMIT ?",
    keyLength: 2,
    cells: (r) => r,
  },
  model_usage: {
    header: ["day", "purpose", "model", "calls", "failures", "input_tokens", "output_tokens", "cost_usd"],
    sql: `SELECT day, purpose, model, calls, failures, input_tokens, output_tokens, cost_micros FROM model_usage_daily
           WHERE day >= ? AND day <= ? AND (day, purpose, model) > (?, ?, ?) ORDER BY day, purpose, model LIMIT ?`,
    keyLength: 3,
    cells: (r) => [...r.slice(0, 7), usd(r[7]!)],
  },
  character_cost: {
    header: ["day", "character_id", "username", "cost_usd"],
    sql: `SELECT c.day, c.character_id, a.username, c.cost_micros FROM character_cost_daily c LEFT JOIN accounts a ON a.id = c.character_id
           WHERE c.day >= ? AND c.day <= ? AND (c.day, c.character_id) > (?, ?) ORDER BY c.day, c.character_id LIMIT ?`,
    keyLength: 2,
    cells: (r) => [r[0]!, r[1]!, r[2] ?? "", usd(r[3]!)],
  },
};

function csvCell(v: Value): string {
  const s = v === null ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

const line = (cells: Value[]) => `${cells.map(csvCell).join(",")}\r\n`;

/** The header line, then one chunk of lines per page of rows between the UTC days `from` and `to` */
export async function* exportCsv(ctx: Ctx, table: ExportTable, from: string, to: string): AsyncGenerator<string> {
  const t = TABLES[table];
  yield line(t.header);
  let key: Value[] = Array(t.keyLength).fill("");
  for (;;) {
    const rows = (await many<Record<string, Value>>(ctx.db.get("core"), t.sql, from, to, ...key, PAGE)).map((r) => Object.values(r));
    if (!rows.length) return;
    yield rows.map((r) => line(t.cells(r))).join("");
    if (rows.length < PAGE) return;
    key = rows[rows.length - 1]!.slice(0, t.keyLength);
  }
}
