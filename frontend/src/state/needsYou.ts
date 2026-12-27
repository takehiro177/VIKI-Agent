/**
 * What the user must still act on besides chats' own requests: paused Bot-thread rows and vault
 * proposal rows, as one ordered list. Pure and React-free.
 *
 * Rules:
 * - Thread rows are the `threads` input's own threads of this window's active `workspaceId`,
 *   paused and noted `waiting`, `noResult` or `verifierFailed` — every other note (`noProgress`,
 *   `verifierRequired`, `limit`, `finished`, `sourceError`, …) and every non-paused phase are left
 *   out. `bot` is the name of the member `noteBot` names, read from the thread's own `members`;
 *   null when `noteBot` is unset or names no current member.
 * - Proposal rows are the proposals with `attention`, in route order, minus a vault, skill,
 *   question, change or action proposal whose `origin.workspace_id` is not this window's active
 *   `workspaceId` — another vault's proposal still exists, but this window cannot act on it, so
 *   it neither counts nor shows here (it still lists, disabled, in Approvals).
 * - Order: threads, then proposals.
 */

import type { TeamThread } from "./botThreads";
import type {
  ActionProposalItem,
  ChangeProposalItem,
  QuestionProposalItem,
  VaultProposalItem,
} from "./decisionsApi";
import type { SkillProposalItem } from "./skillProposalsApi";

export type ProposalNeed =
  | VaultProposalItem
  | SkillProposalItem
  | QuestionProposalItem
  | ChangeProposalItem
  | ActionProposalItem;

export type NeedRow =
  | {
      kind: "thread";
      key: string;
      threadId: string;
      title: string;
      bot: string | null;
      note: "bots.thread.waiting" | "bots.thread.noResult" | "bots.thread.verifierFailed";
    }
  | { kind: "proposal"; key: string; item: ProposalNeed };

export interface NeedsYou {
  rows: NeedRow[];
}

type ThreadNeedNote = Extract<NeedRow, { kind: "thread" }>["note"];

/** A thread paused with a note that asks the owner to answer or read (`waiting`, `noResult`,
 * `verifierFailed`). The one test behind the Needs you row and the thread's tab and row marks. */
export function threadNeedsAnswer(
  thread: TeamThread,
): thread is TeamThread & { phase: "paused"; note: ThreadNeedNote } {
  return (
    thread.phase === "paused" &&
    (thread.note === "bots.thread.waiting" ||
      thread.note === "bots.thread.noResult" ||
      thread.note === "bots.thread.verifierFailed")
  );
}

export function needsYou(input: {
  workspaceId: string | null;
  proposals: readonly ProposalNeed[] | null /* null: unread */;
  threads?: readonly TeamThread[];
}): NeedsYou {
  const rows: NeedRow[] = [];
  const proposals: readonly ProposalNeed[] = input.proposals ?? [];
  const threads: readonly TeamThread[] = input.threads ?? [];

  for (const thread of threads) {
    if (thread.workspaceId !== input.workspaceId) continue;
    if (!threadNeedsAnswer(thread)) continue;
    const bot = thread.noteBot
      ? (thread.members.find((member) => member.key === thread.noteBot)?.name ?? null)
      : null;
    rows.push({
      kind: "thread",
      key: `thread:${thread.id}`,
      threadId: thread.id,
      title: thread.title,
      bot,
      note: thread.note,
    });
  }

  for (const item of proposals) {
    if (!item.attention) continue;
    if (item.origin.workspace_id !== input.workspaceId) continue;
    rows.push({ kind: "proposal", key: `proposal:${item.kind}:${item.id}`, item });
  }

  return { rows };
}
