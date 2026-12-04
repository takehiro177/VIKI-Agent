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
  | { kind: "integrate"; base: string };

/** B1's rows of the main-button table, first match wins. There is no Merge action in B1. */
export function primaryAction(f: ProjectFacts): PrimaryAction {
  if (!f.trusted) return { kind: "trust" };
  if (f.phase === "setting_up") return { kind: "none" };
  if (f.phase === "failed") return { kind: "retry" };
  if (f.missing) return { kind: "remove_from_list" };
  if (f.merged) return { kind: "clean_up" };
  if (f.chats.waitingId !== null) return { kind: "answer_in_chat" };
  if (f.chats.runningId !== null) return { kind: "open_chat" };
  const chat: PrimaryAction = f.chats.count > 0 ? { kind: "open_chat" } : { kind: "start_chat" };
  const g = f.git;
  if (g === null) return chat;
  if (g.changes > 0) return g.committable ? { kind: "commit" } : { kind: "commit_in_chat" };
  if (g.ahead === 0) return chat;
  if (!g.remote && g.fastForward) return { kind: "integrate", base: g.base };
  return chat;
}
