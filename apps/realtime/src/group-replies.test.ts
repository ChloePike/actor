import { describe, expect, it } from "vitest";
import { groupResponders, type GroupTurn } from "./group-replies.ts";

const turn: GroupTurn = { characterIds: ["mira", "noa"], mentionIds: [], speak: true, replyToSenderId: null, recentSenderIds: [], maxMentioned: 3 };

describe("group responders", () => {
  it("lets mentioned Characters answer, speaking on or off, up to the cap", () => {
    expect(groupResponders({ ...turn, mentionIds: ["ann", "noa", "noa"], speak: false })).toEqual(["noa"]);
    expect(groupResponders({ ...turn, mentionIds: ["noa", "mira"], maxMentioned: 1 })).toEqual(["noa"]);
  });

  it("keeps Characters quiet without a mention when speaking is off", () => {
    expect(groupResponders({ ...turn, speak: false, replyToSenderId: "mira", recentSenderIds: ["mira"] })).toEqual([]);
    expect(groupResponders({ ...turn, characterIds: [] })).toEqual([]);
  });

  it("otherwise picks one: the one replied to, the last to speak, or one at random", () => {
    expect(groupResponders({ ...turn, replyToSenderId: "noa", recentSenderIds: ["mira"] })).toEqual(["noa"]);
    expect(groupResponders({ ...turn, replyToSenderId: "ann", recentSenderIds: ["noa", "mira", "ann"] })).toEqual(["mira"]);
    expect(groupResponders({ ...turn, recentSenderIds: ["ann"] }, () => 0.99)).toEqual(["noa"]);
  });
});
