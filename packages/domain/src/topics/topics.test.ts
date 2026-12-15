import { describe, expect, it } from "vitest";
import { testCtx, testEnv } from "../testing/index.ts";
import { extractHashtags, indexPost } from "./index.ts";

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

describe("indexPost", () => {
  it("adds new hashtags and removes dropped ones when a post is edited", async () => {
    const env = testEnv();
    const ctx = testCtx(env, null, 3_600_000);
    const topicRows = () => env.content.prepare("SELECT tag, posts FROM topics ORDER BY tag").all();
    const postTags = () => env.content.prepare("SELECT tag FROM hashtags WHERE post_id = 'p1' ORDER BY tag").all().map((r) => (r as { tag: string }).tag);

    await indexPost(ctx, "p1", "#cats and #dogs");
    await indexPost(ctx, "p2", "#cats");
    await indexPost(ctx, "p1", "#cats and #dogs");
    expect(topicRows()).toEqual([{ tag: "cats", posts: 2 }, { tag: "dogs", posts: 1 }]);

    await indexPost(ctx, "p1", "#Cats and #birds");
    expect(postTags()).toEqual(["birds", "cats"]);
    expect(topicRows()).toEqual([{ tag: "birds", posts: 1 }, { tag: "cats", posts: 2 }, { tag: "dogs", posts: 0 }]);

    await indexPost(ctx, "p1", "");
    await indexPost(ctx, "p1", "");
    expect(postTags()).toEqual([]);
    expect(topicRows()).toEqual([{ tag: "birds", posts: 0 }, { tag: "cats", posts: 1 }, { tag: "dogs", posts: 0 }]);
  });
});
