/**
 * Decides, from a Kanban read, which passed review cards the window-side Checker launcher
 * (`CardCheckRunner.tsx`) may publish by itself (SN section 4, "Window"). Pure and read-only: takes
 * one snapshot of Bots and cards, answers what to publish; the caller asks the server, which
 * decides again and is what binds. This only keeps the window from asking for what it can already
 * see is not due.
 */
import type { BotRow } from "../../clients/messaging/botsApi";
import { type CardCheckEntry, checkPassed } from "./cardChecks";
import { cardRuns, type KanbanCard } from "./kanbanCards";

/** What the window knows of a card's own worktree copy and its pull request. */
export interface CardCopyState {
  /** The project the copy belongs to: must be in `autoIds` for the card to publish by itself. */
  workspaceId: string;
  openPr: boolean;
  merged: boolean;
  /** The owner closed its pull request: it is never reopened by itself. */
  closed: boolean;
}

export interface PublishAction {
  kind: "publish";
  ref: string;
  reviewKey: string;
  card: KanbanCard;
}

export interface PublishActionsInput {
  workspaceId: string;
  bots: readonly BotRow[];
  cards: readonly CardCheckEntry[];
  /** Workspace ids of the projects switched to Bots work on their own. */
  autoIds: ReadonlySet<string>;
  copyOf: (ref: string) => CardCopyState | null;
}

/** Every publish the launcher should ask for right now, one per eligible card, in the order given.
 * A card passes when `checkPassed` holds, the newest run of its ref (all Bots) is that review key's
 * check, its copy sits in a project in `autoIds` with no open, merged or closed pull request, and no
 * run of the ref was an automatic publish. */
export function publishActions({
  workspaceId,
  bots,
  cards,
  autoIds,
  copyOf,
}: PublishActionsInput): PublishAction[] {
  if (autoIds.size === 0) return [];
  const newest = cardRuns(bots, workspaceId);
  const actions: PublishAction[] = [];
  for (const entry of cards) {
    const { card, key } = entry;
    if (key === null || !checkPassed(entry, bots, workspaceId)) continue;
    const latest = newest.get(card.ref)?.run;
    if (latest?.kind !== "check" || latest.review_key !== key) continue;
    const copy = copyOf(card.ref);
    if (!copy || !autoIds.has(copy.workspaceId)) continue;
    if (copy.openPr || copy.merged || copy.closed) continue;
    if (
      bots.some(
        (bot) =>
          bot.workspace_id === workspaceId &&
          (bot.card_runs ?? []).some((run) => run.ref === card.ref && run.auto_published === true),
      )
    )
      continue;
    actions.push({ kind: "publish", ref: card.ref, reviewKey: key, card });
  }
  return actions;
}
