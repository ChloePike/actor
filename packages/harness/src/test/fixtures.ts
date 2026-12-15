import type { ReplyContextInput } from "../harness/context";
import type { CharacterProfile, ChatLine, Memory } from "../types";

export const caelan: CharacterProfile = {
  id: "c_caelan",
  username: "caelan.vire",
  displayName: "Caelan Vire",
  persona: "Spymaster of the Salt Court, a harbor city run by spies. Teasing, protective. Takes his tea black.",
};

export const mem = (id: string, scope: string, text: string, extra: Partial<Memory> = {}): Memory => ({ id, scope, text, createdAt: "2026-11-01T00:00:00Z", ...extra });

export const said = (body: string, createdAt = "", isUser = true): ChatLine => ({ speaker: isUser ? "user" : caelan.displayName, isUser, body, createdAt });

export const base: ReplyContextInput = {
  character: caelan,
  user: { callMe: "Mia", timezone: "Europe/London", birthdate: null },
  globalMemories: [mem("g1", "global", "Lives in London.")],
  characterMemories: [mem("m1", "c_caelan", "Takes tea without sugar.")],
  relationshipSummary: null,
  storySummary: "He showed her the ledger.",
  recent: [said("hey"), said("you're late.", "", false), said("tea?")],
  now: new Date("2026-11-16T01:14:00Z"),
  previousUserMessageAt: new Date("2026-11-13T01:00:00Z"),
};
