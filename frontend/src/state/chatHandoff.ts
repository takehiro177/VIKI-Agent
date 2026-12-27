import type { SessionView, Turn } from "./view";

/** The chat that goes on with another agent. The server reads its messages and quotes them. */
export interface ChatContinuation {
  session_id: string;
  generation: string;
}

/** An ended turn the next agent is told about, even when its reply failed. One the app opened
 * for handed-over work has a reply and no message. */
export function carriesContext(turn: Turn): boolean {
  return turn.status !== "running" && Boolean(turn.user || turn.returned);
}

export function canChangeAgent(view: SessionView): boolean {
  return (
    view.synced &&
    !view.closed &&
    !view.cards.length &&
    !view.steers?.length &&
    !view.turns.some((turn) => turn.status === "running")
  );
}
