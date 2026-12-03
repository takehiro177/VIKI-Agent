/** What the right rail is about: nothing, one chat, or one chat of a Bot. */
export type RailSubject =
  | { kind: "none" }
  | { kind: "chat"; sessionId: string }
  | { kind: "bot"; sessionId: string; botId: string };

export function railSubject(sessionId: string | null, botId: string | null): RailSubject {
  if (!sessionId) return { kind: "none" };
  if (botId) return { kind: "bot", sessionId, botId };
  return { kind: "chat", sessionId };
}
