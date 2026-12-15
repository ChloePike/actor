/**
 * Spam and ad text check, run with the AI scan (antispam.text). Each signal adds to a score; at `threshold` the text
 * is blocked with the label "spam". Terms and domains are matched case-insensitively as substrings, so admins can list
 * phrases in any language.
 */
import { CONFIG_DEFAULTS } from "../config/index.ts";
import type { Ctx } from "../context.ts";

export interface SpamRules {
  /** More links than this scores 1 */
  maxLinks: number;
  /** Links to these domains (or their subdomains) score 1 each */
  domains: string[];
  /** Each phrase found scores termWeight */
  terms: string[];
  termWeight: number;
  /** In texts of 8+ words, one word making up at least this share of them scores 0.5 */
  maxRepeat: number;
  threshold: number;
}

const URL_RE = /\bhttps?:\/\/([^\s/?#]+)[^\s]*|\bwww\.([^\s/?#]+)/gi;

export function spamScore(text: string, rules: SpamRules): number {
  const lower = text.toLowerCase();
  let score = 0;
  const hosts = [...lower.matchAll(URL_RE)].map((m) => (m[1] ?? m[2] ?? "").replace(/^www\./, ""));
  if (hosts.length > rules.maxLinks) score += 1;
  for (const d of rules.domains) {
    const dom = d.toLowerCase();
    if (hosts.some((h) => h === dom || h.endsWith(`.${dom}`))) score += 1;
  }
  for (const t of rules.terms) if (t && lower.includes(t.toLowerCase())) score += rules.termWeight;
  const words = lower.split(/\s+/).filter(Boolean);
  if (words.length >= 8) {
    const counts = new Map<string, number>();
    for (const w of words) counts.set(w, (counts.get(w) ?? 0) + 1);
    if (Math.max(...counts.values()) / words.length >= rules.maxRepeat) score += 0.5;
  }
  return score;
}

/** ["spam"] when the text crosses the threshold, else [] (merged with the AI labels) */
export async function spamLabels(ctx: Ctx, text: string): Promise<string[]> {
  if (!text) return [];
  const rules = { ...CONFIG_DEFAULTS["antispam.text"], ...(await ctx.config.get<Partial<SpamRules>>("antispam.text", CONFIG_DEFAULTS["antispam.text"])) };
  return spamScore(text, rules) >= rules.threshold ? ["spam"] : [];
}
