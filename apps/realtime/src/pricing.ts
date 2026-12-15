// Paid messages (spec: Chat layer > Paid messages). Kept apart from the Durable Object so it runs in tests.

export interface MessagePricing {
  startPrice: number;
  perMessage: number;
  /** "Free for people I follow": the priced account follows the sender */
  exemptFollowed: boolean;
}

export interface PriceLookup {
  pricing(accountId: string): Promise<MessagePricing | null>;
  follows(followerId: string, followeeId: string): Promise<boolean>;
}

export interface PricedChat {
  group: boolean;
  memberIds: string[];
  /** Sender of the chat's first message; null while it has none */
  initiatorId: string | null;
  /** The sender already paid the start price here */
  senderStarted: boolean;
}

/**
 * What one message costs and to whom. Only the initiator of a one-to-one DM pays the other side's price: the start
 * price with the first paid message, the per-message price after that. The other side's replies are free, whoever
 * writes them (the person, the Character's model, or its owner writing as it), and group chats are free.
 */
export async function messagePrice(chat: PricedChat, senderId: string, lookup: PriceLookup): Promise<{ payeeId: string; price: number } | null> {
  if (chat.group || chat.memberIds.length !== 2) return null;
  if (chat.initiatorId !== null && chat.initiatorId !== senderId) return null;
  const payeeId = chat.memberIds.find((id) => id !== senderId);
  if (!payeeId) return null;
  const p = await lookup.pricing(payeeId);
  if (!p || (p.startPrice <= 0 && p.perMessage <= 0)) return null;
  if (p.exemptFollowed && (await lookup.follows(payeeId, senderId))) return null;
  const price = chat.senderStarted ? p.perMessage : Math.max(p.startPrice, p.perMessage);
  return price > 0 ? { payeeId, price } : null;
}
