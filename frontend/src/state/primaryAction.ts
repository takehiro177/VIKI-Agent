import type { ProjectFacts } from "./stage";

export type PrimaryAction =
  | { kind: "trust" }
  | { kind: "none" }
  | { kind: "retry" }
  | { kind: "remove_from_list" }
  | { kind: "clean_up" }
  | { kind: "answer_in_chat" }
  | { kind: "open_chat" }
  | { kind: "commit" }
  | { kind: "commit_in_chat" }
  | { kind: "start_chat" }
  | { kind: "integrate"; base: string }
  | { kind: "fix_conflicts" }
  | { kind: "update_from_base" }
  | { kind: "sync" }
  | { kind: "pull" }
  | { kind: "push"; count: number };

/** The main-button table's B1 and B2 rows, first match wins (rows 12, 15 and 19-26 stay the chat fallback). There is no Merge action.
 * A Bot's worktree never gets a git kind (rows 6, 12, 14 and 16-18): the worktree page offers it none. */
export function primaryAction(f: ProjectFacts): PrimaryAction {
  if (!f.trusted) return { kind: "trust" };
  if (f.phase === "setting_up") return { kind: "none" };
  if (f.phase === "failed") return { kind: "retry" };
  if (f.missing) return { kind: "remove_from_list" };
  if (f.merged) return { kind: "clean_up" };
  const g = f.git;
  if (!f.bot && g !== null && ((g.conflicts ?? 0) > 0 || (g.operation ?? null) !== null)) {
    return { kind: "fix_conflicts" };
  }
  if (f.chats.waitingId !== null) return { kind: "answer_in_chat" };
  if (f.chats.runningId !== null) return { kind: "open_chat" };
  const chat: PrimaryAction = f.chats.count > 0 ? { kind: "open_chat" } : { kind: "start_chat" };
  if (g === null) return chat;
  if (g.changes > 0) return g.committable ? { kind: "commit" } : { kind: "commit_in_chat" };
  const up = g.upstream ?? null;
  if (g.ahead === 0 && (up?.behind ?? 0) === 0) return chat;
  if (!g.remote) {
    if (g.fastForward) return { kind: "integrate", base: g.base };
    return (g.behind ?? 0) > 0 && !f.bot ? { kind: "update_from_base" } : chat;
  }
  if (up !== null && !f.bot) {
    if (up.ahead > 0 && up.behind > 0) return { kind: "sync" };
    if (up.behind > 0) return { kind: "pull" };
    if (up.ahead > 0) return { kind: "push", count: up.ahead };
  }
  return chat;
}
