/**
 * The open chats' background shell commands as run-list rows (S5). The window keeps each chat's
 * list on `SessionView.backgroundShells` (state/sessionReducer.ts, from the `background.changed`
 * frame and the snapshot); this only flattens them for the right rail's Working group. Pure: no
 * clock read, so the caller supplies the age from its own tick.
 */
import type { SessionView } from "./view";

export interface ShellRow {
  /** `shell:{sessionId}:{blockId}` — distinct from a run's `{sessionId}:{blockId}` key. */
  key: string;
  sessionId: string;
  blockId: string;
  command: string;
  /** Epoch ms the driver saw the task start; null when the frame's time does not parse. */
  startedAt: number | null;
}

/** Oldest first, a shell with no readable start last, ties by key. A closed chat lists none: its
 * process is gone, so the shells ended with it even if no clearing frame arrived. */
export function shellRows(sessions: Readonly<Record<string, SessionView>>): ShellRow[] {
  const rows: ShellRow[] = [];
  for (const [sessionId, view] of Object.entries(sessions)) {
    if (view.closed) continue;
    for (const shell of view.backgroundShells ?? []) {
      const started = Date.parse(shell.started_at);
      rows.push({
        key: `shell:${sessionId}:${shell.block_id}`,
        sessionId,
        blockId: shell.block_id,
        command: shell.description === "" ? "Background command" : shell.description,
        startedAt: Number.isNaN(started) ? null : started,
      });
    }
  }
  return rows.sort(
    (a, b) =>
      (a.startedAt ?? Number.POSITIVE_INFINITY) - (b.startedAt ?? Number.POSITIVE_INFINITY) ||
      (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
}
