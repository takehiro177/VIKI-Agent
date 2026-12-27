import { useState } from "react";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { WorktreeJson } from "../../clients/code/rootsApi";
import { tf } from "../../i18n/t";
import { useRoots } from "../../state/sessionRoots";

/** The checkout a tab works in: the folder, or one of its ready worktrees. A chosen worktree that
 * goes away falls back to the folder and stays there, with `notice` saying so until the next
 * choice; one that was never ready falls back without a word. While a worktree is being removed the
 * tab shows the folder, and the choice comes back if the removal is refused. */
export function useCheckout(
  folder: WorkspaceJson,
  initialWorktree: string | null,
): {
  ready: readonly WorktreeJson[];
  worktreeId: string | null;
  choose(worktreeId: string | null): void;
  notice: string | null;
} {
  const rows = useRoots().worktrees.filter((row) => row.workspace_id === folder.workspace_id);
  const ready = rows.filter((row) => row.state === "ready");
  const [state, setState] = useState<{
    chosen: string | null;
    /** The chosen worktree as last seen ready, or as it was when it went away. */
    seen: { workspaceId: string; branch: string } | null;
  }>({ chosen: initialWorktree, seen: null });
  const row = ready.find((worktree) => worktree.worktree_id === state.chosen);
  const here = state.seen?.workspaceId === folder.workspace_id;
  const leaving = rows.some(
    (worktree) => worktree.worktree_id === state.chosen && worktree.state === "removing",
  );
  if (row && state.seen?.branch !== row.branch) {
    setState({ ...state, seen: { workspaceId: row.workspace_id, branch: row.branch } });
  } else if (!row && !leaving && state.chosen !== null && here) {
    setState({ ...state, chosen: null });
  }
  return {
    ready,
    worktreeId: row?.worktree_id ?? null,
    choose: (chosen) => setState({ chosen, seen: null }),
    notice:
      state.chosen === null && here && state.seen
        ? tf("worktrees.checkout_gone", { branch: state.seen.branch })
        : null,
  };
}
