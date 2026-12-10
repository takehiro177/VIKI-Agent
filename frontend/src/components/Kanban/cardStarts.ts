/**
 * Decides, from a Kanban read, which todo cards the window-side start runner
 * (`CardStartRunner.tsx`) may start by itself. Pure and read-only:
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
  /** The card's owner Bot. */
  bot: BotRow;
}

export interface StartActionsInput {
  workspaceId: string;
  bots: readonly BotRow[];
  /** Registered projects of the same Bots list read, project slug to workspace id. */
  projects: ReadonlyMap<string, string>;
  lanes: readonly KanbanLane[];
  listing: KanbanListing;
  /** Workspace ids of the projects switched to Bots work on their own. */
  autoIds: ReadonlySet<string>;
  /** Whether this vault is switched to Bots work on their own: a plain card (no project tag) starts
   * only then. */
  autoVault?: boolean | undefined;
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

/** The todo cards to start now: first the `kept` cards that pass, whose own live automatic claim
 * the server replays, then fresh ones, each group oldest change first (a card with no modified time
 * last, ties in listing order). A card passes `startTarget`, its project tag maps to a registered project
 * in `autoIds` (a card with no project tag needs `autoVault`), no Bot has a run for it other than a Bot-thread run (a Bot thread's turn that named
 * it, as when one Bot hands it to another; a `kept` card may have its own live automatic claim) and it
 * is not in `skip`. A replayed card holds a server slot already, so it counts against
 * `MAX_AUTO_CARDS` with the other live automatic runs, and fresh cards get what is left. */
export function startActions({
  workspaceId,
  bots,
  projects,
  lanes,
  listing,
  autoIds,
  autoVault,
  skip,
  kept,
}: StartActionsInput): StartAction[] {
  if (autoIds.size === 0 && autoVault !== true) return [];
  // A Bot-thread run is no start: a card one Bot handed to another still starts by itself.
  const runs = cardRuns(
    bots.map((bot) => ({
      ...bot,
      card_runs: (bot.card_runs ?? []).filter((run) => run.kind !== "thread"),
    })),
    workspaceId,
  );
  const replays: Found[] = [];
  const fresh: Found[] = [];
  for (const card of lanes.find((lane) => lane.id === "todo")?.cards ?? []) {
    if (skip?.has(card.ref)) continue;
    const newest = runs.get(card.ref);
    const replay =
      newest !== undefined && kept?.has(card.ref) === true && isLiveAutoClaim(newest.run);
    if (newest && !replay) continue;
    const target = startTarget(card, bots, workspaceId);
    if (target?.kind !== "start") continue;
    if (card.project === undefined) {
      if (autoVault !== true) continue;
    } else {
      const project = projects.get(card.project);
      if (project === undefined || !autoIds.has(project)) continue;
    }
    (replay ? replays : fresh).push({
      action: { ref: card.ref, card, bot: target.bot },
      modified: listing.modified.get(card.ref),
    });
  }
  const replayRefs = new Set(replays.map((entry) => entry.action.ref));
  const room = MAX_AUTO_CARDS - liveAutoCards(bots, workspaceId, replayRefs) - replays.length;
  return [...oldestFirst(replays), ...oldestFirst(fresh).slice(0, Math.max(room, 0))].map(
    (entry) => entry.action,
  );
}

interface Found {
  action: StartAction;
  modified: number | undefined;
}

function oldestFirst(found: Found[]): Found[] {
  return found.sort((a, b) => {
    if (a.modified === undefined) return b.modified === undefined ? 0 : 1;
    if (b.modified === undefined) return -1;
    return a.modified - b.modified;
  });
}
