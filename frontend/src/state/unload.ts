/**
 * The unload guard: closing the window while VIKI or its agents work, or wait on the user,
 * asks first. Vault git state never does: closing the window loses no file, so there is nothing to
 * ask about. Pure functions; App.tsx registers the listener (unload.unit.test.ts pins the rules).
 */
import type { AppSnapshot } from "./store";
import type { TerminalRow } from "./terminalProtocol";
import { presence } from "./view";

/** Sorted; RetryReview also reads this list, and session.py holds the same names as a
 * frozenset. */
export const WRITE_TOOLS: readonly string[] = [
  "Bash",
  "Edit",
  "Monitor",
  "MultiEdit",
  "NotebookEdit",
  "PowerShell",
  "Shell",
  "Write",
];

/** True when any view the page holds, and has not seen closed, is at work — a running turn, a
 * card waiting for the user or background agents, which the last window's close ends once its
 * grace is over. A background command does not count: a dev server never ends. A closed view
 * never counts on its own: session.closed leaves its last turn's status as it was, so a session
 * closed mid-turn must not block the window for good. */
export function unsavedWork(app: AppSnapshot): boolean {
  for (const view of Object.values(app.sessions)) {
    if (view.closed) continue;
    if (presence(view) !== "idle" || (view.background ?? 0) > 0) return true;
  }
  return false;
}

/** True while an agent in a terminal works or waits for input: the last window's close ends it. A
 * plain shell reports no activity, so it never asks. */
export function terminalAtWork(rows: readonly TerminalRow[]): boolean {
  return rows.some(
    (row) => !row.ended && (row.activity === "working" || row.activity === "waiting"),
  );
}
