import { ScriptedProvider } from "@app/model";
import { describe, expect, it } from "vitest";
import { imageReader } from "./ai.ts";

describe("imageReader", () => {
  it("sends the pictures in one call after the shared prompt and keys results by index", async () => {
    const model = new ScriptedProvider((req) => (req.purpose === "image_text" ? JSON.stringify({ results: [{ i: 1, text: "call +44 7700 900123", qr: false }, { i: 0, text: "", qr: true }, { i: 2, text: "x" }] }) : "{}"));
    const out = await imageReader(model).read(["data:a", "data:b", "data:c", "data:d"]);
    expect(out).toEqual([{ text: "", qr: true }, { text: "call +44 7700 900123", qr: false }, null, null]);
    expect(model.calls).toHaveLength(1);
    expect(model.calls[0]).toMatchObject({ purpose: "image_text", images: ["data:a", "data:b", "data:c", "data:d"] });
    expect(model.calls[0]!.messages[0]!.role).toBe("system");
  });
  it("answers an empty read for every picture in local dev", async () => {
    expect(await imageReader(new ScriptedProvider()).read(["data:a", "data:b"])).toEqual([{ text: "", qr: false }, { text: "", qr: false }]);
  });
});
