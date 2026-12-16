/**
 * Spam and ad text check (antispam.text), rule-based and run on every text and on the text read from images. Each signal adds to a score; at `threshold` the text
 * is blocked with the label "spam". Terms and domains are matched case-insensitively as substrings, so admins can list
 * phrases in any language.
 */
import contacts from "@app/harness/spam-contacts";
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
  /** Score of a phone number, an e-mail address or a contact handle (each counted once) */
  contactWeight: number;
  /** Apps whose "name: handle" counts as a contact, besides the shipped list */
  handles: string[];
  threshold: number;
}

const URL_RE = /\bhttps?:\/\/([^\s/?#]+)[^\s]*|\bwww\.([^\s/?#]+)/gi;

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/i;
const PHONE_RE = /(?<![\d.])\+?\d(?:[\s().-]?\d){7,14}(?![\d])/g;
const HANDLE = "@?[a-z0-9][a-z0-9_.-]{3,}";
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** An 8 to 15 digit number (spaces, dots, dashes and brackets allowed inside), as phone numbers are written */
export function hasPhone(text: string): boolean {
  return [...text.matchAll(PHONE_RE)].some((m) => {
    const digits = m[0].replace(/\D/g, "").length;
    return digits >= 8 && digits <= 15 && !/^\d{4}[-.]\d{2}[-.]\d{2}$/.test(m[0]);
  });
}

/** "WeChat: abc123", "telegram @abc": an app with a handle after it */
export function hasHandle(text: string, extra: string[]): boolean {
  const lower = text.toLowerCase();
  return [...contacts.apps, ...extra].some((app) => {
    const a = escape(app.toLowerCase());
    const re = /^[\x00-\x7f]+$/.test(app)
      ? new RegExp(`\\b${a}\\b\\s*(?:(?:id|number|no\\.?)\\s*)?[:\\uff1a@=]\\s*${HANDLE}|\\b${a}\\s+id\\s*[:\\uff1a]?\\s*${HANDLE}`)
      : new RegExp(`${a}\\s*(?:\\u53f7|id)?\\s*[:\\uff1a]?\\s*@?[a-z0-9][a-z0-9_.-]{4,}`);
    return re.test(lower);
  });
}

/** "add me on telegram": a solicitation phrase next to an app name, without a handle (half a contact) */
export function hasSolicitation(text: string, extra: string[]): boolean {
  const lower = text.toLowerCase();
  return contacts.phrases.some((p) => lower.includes(p)) && [...contacts.apps, ...extra].some((a) => (/^[\x00-\x7f]+$/.test(a) ? new RegExp(`\\b${escape(a.toLowerCase())}\\b`).test(lower) : lower.includes(a.toLowerCase())));
}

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
  if (rules.contactWeight > 0) {
    if (EMAIL_RE.test(lower)) score += rules.contactWeight;
    if (hasPhone(lower)) score += rules.contactWeight;
    if (hasHandle(lower, rules.handles)) score += rules.contactWeight;
    else if (hasSolicitation(lower, rules.handles)) score += rules.contactWeight / 2;
  }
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
