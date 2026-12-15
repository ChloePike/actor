import { describe, expect, it } from "vitest";
import { createT, LOCALES, resolveLocale } from "./index.ts";

describe("i18n", () => {
  it("every locale has the reference keys", () => {
    const ref = Object.keys(LOCALES["zh-CN"].catalog).sort();
    for (const l of Object.values(LOCALES)) expect(Object.keys(l.catalog).sort()).toEqual(ref);
  });
  it("interpolates", () => {
    expect(createT("en")("drama.episode", { n: 3 })).toBe("Episode 3");
  });
  it("picks the plural form from n", () => {
    const t = createT("en");
    expect(t("stories.poll.votes", { n: 1 })).toBe("1 vote");
    expect(t("stories.poll.votes", { n: 2 })).toBe("2 votes");
    expect(createT("zh-CN")("stories.poll.votes", { n: 1 })).not.toContain("|");
  });
  it("resolves locales", () => {
    expect(resolveLocale("en-GB")).toBe("en");
    expect(resolveLocale("fr")).toBe("zh-CN");
  });
});
