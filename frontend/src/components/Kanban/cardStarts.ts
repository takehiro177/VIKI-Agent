/**
 * Decides, from a Kanban read, which todo code cards the window-side start runner
 * (`CardStartRunner.tsx`) may start by itself (E1b section 4, "Window"). Pure and read-only:
 * takes one snapshot of the lanes and the Bots list, answers what to start; the caller claims
 * the run and starts the task thread. The server's first-start rule, cap and holds are what bind;
 * this only keeps the window from asking for what it can already see is refused.
 */
import type { BotCardRun, BotRow } from "../../clients/messaging/botsApi";
import {
  cardRuns,
  type KanbanCard,
  type KanbanLane,
  type KanbanListing,
  startTarget,
} from "./kanbanCards";

/** How many cards may run from an automatic start at once (the server's `MAX_AUTO_CARDS`). */
export const MAX_AUTO_CARDS = 2;

export interface StartAction {
  ref: string;
  card: KanbanCard;
  /** The card's owner Bot, granted the card's project. */
  bot: BotRow;
}

export interface StartActionsInput {
  workspaceId: string;
  bots: readonly BotRow[];
  lanes: readonly KanbanLane[];
  listing: KanbanListing;
  /** Workspace ids of the projects switched to Bots work on their own. */
  autoIds: ReadonlySet<string>;
  /** Refs to pass over before the cap is applied (cards this window has seen refused or fail, and
   * cards that answered busy on this read), so they do not hold one of its slots. */
  skip?: ReadonlySet<string> | undefined;
  /** Refs the runner holds a kept session id for (a start whose answer was lost or came back busy).
   * Such a card is let through while its newest run is the live automatic claim that session made,
   * so the server can replay it, and that run does not take the slot it replays into. */
  kept?: ReadonlySet<string> | undefined;
}

/** Whether `run` is a live task run from an automatic start: the claim a kept session made. */
export function isLiveAutoClaim(run: BotCardRun): boolean {
  return run.kind === "task" && run.auto === true && run.state === "live";
}

/** Cards of this workspace with a live run that began as an automatic start, not counting `kept`. */
function liveAutoCards(
  bots: readonly BotRow[],
  workspaceId: string,
  kept: ReadonlySet<string> | undefined,
): number {
  const refs = new Set<string>();
  for (const bot of bots) {
    if (bot.workspace_id !== workspaceId) continue;
    for (const run of bot.card_runs ?? []) {
      if (run.auto === true && run.state === "live" && !kept?.has(run.ref)) refs.add(run.ref);
    }
  }
  return refs.size;
}

/** The todo cards to start now, oldest change first (a card with no modified time last, ties in
 * listing order): a card that passes `startTarget`, whose owner Bot's granted project is in
 * `autoIds`, that no Bot has any run for (a `kept` card may have its own live automatic claim) and
 * that is not in `skip`; at most `MAX_AUTO_CARDS` minus the live automatic runs. */
export function startActions({
  workspaceId,
  bots,
  lanes,
  listing,
  autoIds,
  skip,
  kept,
}: StartActionsInput): StartAction[] {
  const room = MAX_AUTO_CARDS - liveAutoCards(bots, workspaceId, kept);
  if (room <= 0 || autoIds.size === 0) return [];
  const runs = cardRuns(bots, workspaceId);
  const found: { action: StartAction; modified: number | undefined }[] = [];
  for (const card of lanes.find((lane) => lane.id === "todo")?.cards ?? []) {
    if (skip?.has(card.ref)) continue;
    const newest = runs.get(card.ref);
    if (newest && !(kept?.has(card.ref) && isLiveAutoClaim(newest.run))) continue;
    const target = startTarget(card, bots, workspaceId);
    if (target?.kind !== "start") continue;
    const folder = target.bot.code_folder;
    if (!folder || !autoIds.has(folder.workspace_id)) continue;
    found.push({
      action: { ref: card.ref, card, bot: target.bot },
      modified: listing.modified.get(card.ref),
    });
  }
  return found
    .sort((a, b) => {
      if (a.modified === undefined) return b.modified === undefined ? 0 : 1;
      if (b.modified === undefined) return -1;
      return a.modified - b.modified;
    })
    .slice(0, room)
    .map((entry) => entry.action);
}
