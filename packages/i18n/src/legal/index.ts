/**
 * Legal documents: Markdown per locale in `legal/<locale>/<doc>.md`, each with a `version` in its front matter. The
 * web app bundles them as lazy chunks; the API only needs TERMS_VERSION, the version accounts accept.
 */

export const LEGAL_DOCS = ["terms", "privacy", "guidelines", "cookies", "paid-services", "creator-agreement", "drama-partner-terms"] as const;
export type LegalDoc = (typeof LEGAL_DOCS)[number];

export const isLegalDoc = (s: string): s is LegalDoc => (LEGAL_DOCS as readonly string[]).includes(s);

/** Documents accepted at sign-up. Later versions apply on continued use after notice in the app (no re-accept step). */
export const ACCEPTED_DOCS = ["terms", "privacy"] as const satisfies readonly LegalDoc[];

/**
 * The version stored in `accounts.terms_version` at sign-up: the newer of the terms and privacy front matter versions
 * (dates, so they sort as strings). Bump it together with those files; the legal test checks they agree.
 */
export const TERMS_VERSION = "2026-12-15";

/** Values the operator fills in through admin config `legal.*`, keyed by their `{{placeholder}}` name. */
export const LEGAL_PLACEHOLDERS = [
  "service",
  "company",
  "address",
  "jurisdiction",
  "contact_email",
  "effective_date",
  "min_age",
  "nsfw_age",
  "delete_undo_days",
  "export_days",
] as const;
export type LegalPlaceholder = (typeof LEGAL_PLACEHOLDERS)[number];

export interface ParsedLegal {
  version: string;
  /** Text of the first `# ` heading */
  title: string;
  /** Markdown after the front matter, without HTML comments and the title */
  body: string;
}

/** Strips HTML comments (the review notes at the top of each file), reads the `---` front matter and the title. */
export function parseLegal(src: string): ParsedLegal {
  let s = src.replace(/<!--[\s\S]*?-->/g, "").replace(/^\s+/, "");
  const meta: Record<string, string> = {};
  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(s);
  if (fm) {
    for (const line of fm[1]!.split(/\r?\n/)) {
      const m = /^([\w-]+):\s*(.*?)\s*$/.exec(line);
      if (m) meta[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
    }
    s = s.slice(fm[0].length);
  }
  const title = /^#[ \t]+(.+)$/m.exec(s);
  const body = title ? s.slice(0, title.index) + s.slice(title.index + title[0].length) : s;
  return { version: meta.version ?? "", title: title?.[1]!.trim() ?? "", body: body.trim() };
}

/** Replaces `{{name}}`; a value that is not set yet shows as `[name]` so a missing one is visible, never blank. */
export function fillPlaceholders(md: string, values: Partial<Record<LegalPlaceholder, string | number>>): string {
  return md.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (whole, name: string) => {
    if (!(LEGAL_PLACEHOLDERS as readonly string[]).includes(name)) return whole;
    const v = values[name as LegalPlaceholder];
    return v === undefined || v === "" ? `[${name}]` : String(v);
  });
}
