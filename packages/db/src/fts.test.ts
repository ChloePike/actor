import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { ftsQuery } from "./index.ts";

describe("ftsQuery", () => {
  it("quotes every term and joins them with implicit AND", () => {
    expect(ftsQuery("  film   camera ")).toBe('"film" "camera"');
  });

  it("escapes quotes and neutralises FTS5 operators", () => {
    expect(ftsQuery('say "hi" there')).toBe('"say" """hi""" "there"');
    expect(ftsQuery("foo OR bar* NEAR(x y) username:abc ^start")).toBe('"foo" "bar*" "NEAR(x" "username:abc" "^start"');
  });

  it("drops terms trigram cannot match and returns null when nothing is left", () => {
    expect(ftsQuery("a ab abc")).toBe('"abc"');
    expect(ftsQuery("  ")).toBeNull();
    expect(ftsQuery("ok no")).toBeNull();
  });

  it("strips control characters, dedupes and caps the number of terms", () => {
    expect(ftsQuery("abc\u0000def\nabc")).toBe('"abc" "def"');
    expect(ftsQuery("aaa bbb ccc ddd eee fff ggg", 3)).toBe('"aaa" "bbb" "ccc"');
  });

  it("normalises full-width input", () => {
    expect(ftsQuery("ａｂｃ")).toBe('"abc"');
  });

  it("never produces a syntax error in a real trigram index", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE VIRTUAL TABLE t USING fts5 (username, display_name, content='', contentless_delete=1, tokenize='trigram')");
    db.prepare("INSERT INTO t (rowid, username, display_name) VALUES (1, 'miravale', 'Mira \"The\" Vale')").run();
    const search = (q: string) => {
      const match = ftsQuery(q);
      return match ? db.prepare("SELECT rowid FROM t WHERE t MATCH ?").all(match).map((r) => r.rowid) : [];
    };
    for (const q of ['"', '"""', "(((", "NOT abc", "mira AND", "display_name:mira", "*mir", "NEAR(", "-- ;'", "x\"y\"z"]) expect(() => search(q)).not.toThrow();
    expect(search("rav")).toEqual([1]);
    expect(search("MIRA vale")).toEqual([1]);
    expect(search('"the"')).toEqual([1]);
    expect(search("mira zzz")).toEqual([]);
  });
});
