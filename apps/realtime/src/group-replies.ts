// Which Characters answer a person's message in a group (spec: Characters in group chats). Kept apart from the
// Durable Object so it runs in tests.

export interface GroupTurn {
  /** Character members of the group */
  characterIds: string[];
  /** Members the message @-mentions, in order */
  mentionIds: string[];
  /** "Characters can speak on their own" */
  speak: boolean;
  /** Sender of the message this one replies to, if any */
  replyToSenderId: string | null;
  /** Senders of the newest messages before this one, oldest first */
  recentSenderIds: string[];
  /** Most Characters answering one message when several are mentioned (chat.group_mention_replies) */
  maxMentioned: number;
}

/**
 * Mentioned Characters always answer (up to maxMentioned). Otherwise, with speaking on, exactly one answers: the one
 * replied to, else the one who spoke last in the recent messages (the conversation it is in), else one at random.
 * Only a person's message gets answers, so Characters never answer each other, and one message costs at most
 * maxMentioned replies.
 */
export function groupResponders(turn: GroupTurn, random: () => number = Math.random): string[] {
  const characters = new Set(turn.characterIds);
  const mentioned = [...new Set(turn.mentionIds.filter((id) => characters.has(id)))].slice(0, Math.max(0, turn.maxMentioned));
  if (mentioned.length) return mentioned;
  if (!turn.speak || !characters.size) return [];
  if (turn.replyToSenderId && characters.has(turn.replyToSenderId)) return [turn.replyToSenderId];
  const recent = turn.recentSenderIds.findLast((id) => characters.has(id));
  if (recent) return [recent];
  return [turn.characterIds[Math.floor(random() * turn.characterIds.length)]!];
}
