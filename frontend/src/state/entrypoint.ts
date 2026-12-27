/**
 * Which process opened a session, and what to call it. `catalog.py`'s MAIN_ENTRYPOINTS is the
 * authority on the strings: "claude-vscode", "claude-desktop" (the Claude desktop app), "cli" (the
 * terminal) and "viki-agent".
 *
 * The label is here; the sentences that use it stay with the surface that owns their wording.
 */
export const VSCODE_ENTRYPOINT = "claude-vscode";
export const CLI_ENTRYPOINT = "cli";

/**
 * The badge form, for a row, a tooltip or a card: "VS Code", "CLI", "Claude desktop", or the value as it came.
 *
 * An unfamiliar entrypoint (`sdk-py`, a future driver) is shown verbatim rather than guessed at.
 * It is not pretty, but it is true, and it is the one form that cannot tell the user that
 * something is running somewhere it is not.
 */
export function entrypointBadge(entrypoint: string): string {
  if (entrypoint === VSCODE_ENTRYPOINT) return "VS Code";
  if (entrypoint === CLI_ENTRYPOINT) return "CLI";
  if (entrypoint === "claude-desktop") return "Claude desktop";
  return entrypoint;
}
