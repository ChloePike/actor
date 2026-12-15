import { describe, expect, it } from "vitest";
import { extractHashtags } from "./index.ts";

describe("extractHashtags", () => {
  it("finds tags after whitespace or punctuation and keeps the first spelling", () => {
    expect(extractHashtags("#FilmDiary shot today (#filmdiary) #clouds_today")).toEqual(["FilmDiary", "clouds_today"]);
  });
  it("ignores numbers, anchors in words and HTML entities", () => {
    expect(extractHashtags("issue #42, mail a#b, &#39; ok")).toEqual([]);
  });
  it("accepts non-Latin letters", () => {
    expect(extractHashtags("été #café #фильм")).toEqual(["café", "фильм"]);
  });
});
