/**
 * Chat status: what one chat says about itself for the chat Home, the first rule that matches:
 * needs (an open card), working (the last turn runs, or background agents or handed-over work do),
 * failed (a view error or a last turn in error), stopped (cancelled), done (succeeded), else ready.
 * Unlike Live now it has no seen or unseen rule and shows a done or failed chat that is on screen,
 * and it tells a stopped turn from a failed one. Pure and React-free, with no clock read: `since`
 * carries times and the caller measures the age.
 */
import { chatLine, cutLine, type HandedWork, turnEnd } from "./liveNow";
import { type SessionView, turnStartedAt } from "./view";

export type ChatStatusState = "needs" | "working" | "failed" | "stopped" | "done" | "ready";

export interface ChatStatus {
  state: ChatStatusState;
  /** One cut line, "" for a chat with nothing to say. */
  line: string;
  /** Since when the state holds, in ms since the epoch; null when the window cannot tell. */
  since: { kind: "running" | "ended"; at: number } | null;
  /** The number of prompts in the chat; null unless the view holds the chat's whole history (see
   * `holdsWholeHistory`), so a count of the loaded part would be wrong. */
  turn: number | null;
  /** The last turn's prompt time, only when that turn asked (`Turn.asked`); else null. */
  askedAt: string | null;
}

/** `work`: what the chat handed over and still goes on. */
export function chatStatus(view: SessionView, work: readonly HandedWork[] = []): ChatStatus {
  const last = view.turns.at(-1);
  const state = stateOf(view, work.length > 0);
  return {
    state,
    line: state === "ready" ? "" : cutLine(chatLine(view, work)),
    since: sinceOf(view, state),
    turn: holdsWholeHistory(view) ? view.turns.filter((t) => t.user).length : null,
    askedAt: last?.asked ? (turnStartedAt(last) ?? null) : null,
  };
}

/** No older page is left, no history request is pending or failed, and the server left no turn out
 * of the middle: its snapshot keeps the newest turns of this run, and no page brings the others. `historyCursor` is null for
 * a chat started here and after a page that ended the chain, a failed one included, so the cursor
 * alone cannot tell them apart; undefined means history was never asked for. */
function holdsWholeHistory(view: SessionView): boolean {
  return (
    view.historyCursor === null &&
    !view.truncated &&
    !view.historyLoading &&
    view.historyRequestId === null &&
    view.historyError === null
  );
}

function stateOf(view: SessionView, handing: boolean): ChatStatusState {
  if (view.cards.length > 0) return "needs";
  const last = view.turns.at(-1);
  if (last?.status === "running" || (view.background ?? 0) > 0 || handing) return "working";
  if (view.error !== null || last?.status === "error") return "failed";
  if (last?.status === "cancelled") return "stopped";
  if (last?.status === "success") return "done";
  return "ready";
}

function sinceOf(view: SessionView, state: ChatStatusState): ChatStatus["since"] {
  const last = view.turns.at(-1);
  const asked = last && turnStartedAt(last);
  if (!last || asked === undefined || last.history) return null;
  if (state === "working") {
    const at = Date.parse(asked);
    return last.status === "running" && Number.isFinite(at) ? { kind: "running", at } : null;
  }
  // A start or crash error says nothing about when it came.
  if (state === "failed" && last.status !== "error") return null;
  if (state !== "failed" && state !== "stopped" && state !== "done") return null;
  const ended = turnEnd(view.turns);
  return ended === null ? null : { kind: "ended", at: ended };
}
