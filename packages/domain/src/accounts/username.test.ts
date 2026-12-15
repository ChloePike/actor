import { Username } from "@app/contracts";
import * as v from "valibot";
import { describe, expect, it } from "vitest";

const ok = (u: string) => v.safeParse(Username, u).success;

describe("username rules (Telegram, 4-char minimum)", () => {
  it("accepts", () => {
    for (const u of ["abcd", "a1_b", "chloe_pike", "Chloe", `a${"b".repeat(31)}`]) expect(ok(u), u).toBe(true);
  });
  it("rejects", () => {
    for (const u of ["abc", "1abc", "_abc", "abc_", "ab__cd", "ab-cd", "ab.cd", `a${"b".repeat(32)}`, "abcé"]) expect(ok(u), u).toBe(false);
  });
  it("normalizes case and whitespace", () => expect(v.parse(Username, "  ChloePike ")).toBe("chloepike"));
});
