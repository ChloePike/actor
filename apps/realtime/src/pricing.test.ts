import { describe, expect, it } from "vitest";
import { messagePrice, type MessagePricing, type PriceLookup } from "./pricing.ts";

function lookup(prices: Record<string, MessagePricing>, follows: Array<[string, string]> = []): PriceLookup {
  return {
    pricing: async (id) => prices[id] ?? null,
    follows: async (a, b) => follows.some(([x, y]) => x === a && y === b),
  };
}

// Mira (a Character) charges 200 to start and 5 per message; Ann is a person who writes to her.
const mira: MessagePricing = { startPrice: 200, perMessage: 5, exemptFollowed: true };
const dm = { group: false, memberIds: ["ann", "mira"], initiatorId: null as string | null, senderStarted: false };

describe("message pricing", () => {
  it("charges the initiator the start price first, then the per-message price", async () => {
    const l = lookup({ mira });
    expect(await messagePrice(dm, "ann", l)).toEqual({ payeeId: "mira", price: 200 });
    expect(await messagePrice({ ...dm, initiatorId: "ann", senderStarted: true }, "ann", l)).toEqual({ payeeId: "mira", price: 5 });
  });

  it("never charges the other side's replies, model-written or by hand", async () => {
    // Ann also has prices; Mira's replies (the model's or her owner's) still cost nothing.
    const l = lookup({ mira, ann: { startPrice: 50, perMessage: 3, exemptFollowed: false } });
    expect(await messagePrice({ ...dm, initiatorId: "ann", senderStarted: true }, "mira", l)).toBeNull();
  });

  it("makes whoever writes first the initiator", async () => {
    const l = lookup({ mira, ann: { startPrice: 50, perMessage: 3, exemptFollowed: false } });
    expect(await messagePrice({ ...dm, initiatorId: "mira" }, "ann", l)).toBeNull();
    expect(await messagePrice({ ...dm, initiatorId: "mira" }, "mira", l)).toEqual({ payeeId: "ann", price: 50 });
  });

  it("is free for people the priced account follows, when it exempts them", async () => {
    expect(await messagePrice(dm, "ann", lookup({ mira }, [["mira", "ann"]]))).toBeNull();
    // Ann following Mira does not count.
    expect(await messagePrice(dm, "ann", lookup({ mira }, [["ann", "mira"]]))).toEqual({ payeeId: "mira", price: 200 });
    expect(await messagePrice(dm, "ann", lookup({ mira: { ...mira, exemptFollowed: false } }, [["mira", "ann"]]))).toEqual({ payeeId: "mira", price: 200 });
  });

  it("is free in group chats and without prices", async () => {
    expect(await messagePrice({ ...dm, memberIds: ["ann", "mira", "noa"] }, "ann", lookup({ mira }))).toBeNull();
    // A group down to two members is still a group.
    expect(await messagePrice({ ...dm, group: true }, "ann", lookup({ mira }))).toBeNull();
    expect(await messagePrice(dm, "ann", lookup({}))).toBeNull();
    expect(await messagePrice(dm, "ann", lookup({ mira: { startPrice: 0, perMessage: 0, exemptFollowed: false } }))).toBeNull();
  });

  it("handles a start or per-message price of 0", async () => {
    expect(await messagePrice(dm, "ann", lookup({ mira: { startPrice: 0, perMessage: 5, exemptFollowed: false } }))).toEqual({ payeeId: "mira", price: 5 });
    expect(await messagePrice({ ...dm, initiatorId: "ann", senderStarted: true }, "ann", lookup({ mira: { startPrice: 200, perMessage: 0, exemptFollowed: false } }))).toBeNull();
  });
});
