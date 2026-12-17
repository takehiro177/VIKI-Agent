import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { WorktreeJson } from "../../clients/code/rootsApi";
import type { BotRow } from "../../clients/messaging/botsApi";
import type { PullRead } from "../../state/projects";
import { shareable } from "../../state/sharedProjects";
import { fallbackTitle } from "../../state/vaultOverviewStats";
import type { CardTitles } from "../Kanban/KanbanNeedsCount";
import { botName } from "./team";

export interface TaskLabel {
  /** Empty when the view should keep its own untitled-thread label. */
  title: string;
  pr: string;
  /** Keep a matching number inside the title visible even when the header truncates it. */
  inlinePr?: string;
  copy?: WorktreeJson;
}

export type TaskLabelOf = (bot: BotRow, sessionId: string, title: string) => TaskLabel;

/** Card refs can recur across vaults and across successive copies of one card.
 * Only the bound copy can associate a task session with a project pull request. */
export function taskCopies(
  vault: string | null | undefined,
  trees: readonly WorktreeJson[],
  folders: readonly WorkspaceJson[],
): Map<string, WorktreeJson | null> {
  const copies = new Map<string, WorktreeJson | null>();
  const trusted = new Set(folders.filter(shareable).map((folder) => folder.workspace_id));
  for (const tree of trees) {
    const link = tree.bot_copy?.tasks;
    if (
      !link ||
      link.vault_id !== vault ||
      tree.bot_copy?.kind !== "task" ||
      tree.bot_copy?.released ||
      tree.state !== "ready" ||
      !trusted.has(tree.workspace_id) ||
      (tree.card && tree.card.vault_id !== vault)
    )
      continue;
    for (const sessionId of link.session_ids)
      copies.set(sessionId, copies.has(sessionId) ? null : tree);
  }
  return copies;
}

export function botTaskLabel(
  bot: BotRow,
  sessionId: string,
  chatTitle: string,
  cards: CardTitles | null,
  copies: ReadonlyMap<string, WorktreeJson | null>,
  pulls: ReadonlyMap<string, PullRead> | undefined,
): TaskLabel {
  const run = bot.card_runs?.find((item) => item.session_id === sessionId);
  const copy = copies.get(sessionId);
  const bound =
    copy?.bot_copy?.tasks?.vault_id === bot.workspace_id &&
    (!copy.card || !run || copy.card.ref === run.ref)
      ? copy
      : undefined;
  const ref = bound?.card?.ref ?? run?.ref;
  const title =
    (ref && cards?.workspaceId === bot.workspace_id && cards.titles.get(ref)) ||
    (chatTitle.trim() && chatTitle !== botName(bot) && chatTitle !== "Untitled session"
      ? chatTitle
      : "") ||
    (ref ? fallbackTitle(ref) : "");
  const read = bound && pulls?.get(bound.workspace_id);
  const row =
    bound && read?.status === "ok" && read.refusal === null
      ? read.byWorktree.get(bound.worktree_id)
      : undefined;
  const number =
    row && "pull" in row && row.worktree_id === bound?.worktree_id ? row.pull?.number : undefined;
  const embedded = number && title.match(new RegExp(`\\bPR\\s*#${number}\\b`, "i"))?.[0];
  return {
    title,
    pr: number && !embedded ? `PR #${number}` : "",
    ...(embedded ? { inlinePr: embedded } : {}),
    ...(bound ? { copy: bound } : {}),
  };
}
