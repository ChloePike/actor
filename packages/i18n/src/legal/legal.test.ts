import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LOCALES } from "../index.ts";
import { ACCEPTED_DOCS, fillPlaceholders, isLegalDoc, LEGAL_PLACEHOLDERS, parseLegal, TERMS_VERSION } from "./index.ts";

const dir = new URL("./", import.meta.url).pathname;
const locales = Object.keys(LOCALES);
const read = (locale: string, doc: string) => parseLegal(readFileSync(`${dir}${locale}/${doc}.md`, "utf8"));
const docsOf = (locale: string) => (existsSync(dir + locale) ? readdirSync(dir + locale).filter((f) => f.endsWith(".md")).map((f) => f.slice(0, -3)).sort() : []);

describe("legal documents", () => {
  it("every locale has the same documents, all known ids", () => {
    const ref = docsOf("zh-CN");
    for (const d of ref) expect(isLegalDoc(d), d).toBe(true);
    for (const l of locales) expect(docsOf(l)).toEqual(ref);
    for (const d of ACCEPTED_DOCS) expect(ref).toContain(d);
  });

  it("each document has a version, the same in every locale, a title and parallel sections", () => {
    for (const doc of docsOf("zh-CN")) {
      const ref = read("zh-CN", doc);
      expect(ref.version, doc).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(ref.title, doc).not.toBe("");
      const sections = (b: string) => b.match(/^#{2,3} /gm)?.length ?? 0;
      for (const l of locales) {
        const p = read(l, doc);
        expect(p.version, `${l}/${doc}`).toBe(ref.version);
        expect(sections(p.body), `${l}/${doc} headings`).toBe(sections(ref.body));
      }
    }
  });

  it("only uses known placeholders", () => {
    for (const l of locales)
      for (const doc of docsOf(l)) {
        const names = [...readFileSync(`${dir}${l}/${doc}.md`, "utf8").matchAll(/\{\{\s*([a-z_]+)\s*\}\}/g)].map((m) => m[1]);
        for (const n of names) expect(LEGAL_PLACEHOLDERS, `${l}/${doc}: {{${n}}}`).toContain(n);
      }
  });

  it("TERMS_VERSION is the newest version of the accepted documents", () => {
    const newest = ACCEPTED_DOCS.map((d) => read("zh-CN", d).version).sort().at(-1);
    expect(TERMS_VERSION).toBe(newest);
  });
});

describe("parseLegal", () => {
  it("skips the review comment, reads front matter and the title", () => {
    const p = parseLegal("<!-- draft -->\n---\nversion: 2026-01-02\n---\n\n# Terms\n\n## 1. One\n\nText");
    expect(p).toEqual({ version: "2026-01-02", title: "Terms", body: "## 1. One\n\nText" });
  });
  it("accepts front matter before the comment", () => {
    expect(parseLegal("---\nversion: \"2026-01-02\"\n---\n<!-- draft -->\n# T\nx").version).toBe("2026-01-02");
  });
});

describe("fillPlaceholders", () => {
  it("fills known names, marks unset ones and leaves unknown ones", () => {
    expect(fillPlaceholders("{{company}} at {{ address }}, {{other}}, {{min_age}}", { company: "Acme", address: "", min_age: 13 })).toBe("Acme at [address], {{other}}, 13");
  });
});
