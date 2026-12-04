/** What the right rail is about: nothing, one chat, one chat of a Bot, or a shared thread. */
export type RailSubject =
  | { kind: "none" }
  | { kind: "chat"; sessionId: string }
  | { kind: "bot"; sessionId: string; botId: string }
  | { kind: "thread"; threadId: string };

/** A thread in front wins over the chat behind it: a thread has no chat of its own, each Bot's turn
 * runs in a chat of that Bot. */
export function railSubject(
  sessionId: string | null,
  botId: string | null,
  threadId?: string | null,
): RailSubject {
  if (threadId) return { kind: "thread", threadId };
  if (!sessionId) return { kind: "none" };
  if (botId) return { kind: "bot", sessionId, botId };
  return { kind: "chat", sessionId };
}
