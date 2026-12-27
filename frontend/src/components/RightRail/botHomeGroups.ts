/** Bot Home's card groups: pure rules over Kanban's lanes and needs-you set, no React. */
import type { BotRow } from "../../clients/messaging/botsApi";
import { type SeatId, teamRoster } from "../Bots/team";
import type {
  CardRunView,
  KanbanCard,
  KanbanLane,
  KanbanLaneId,
  NeedsYouSet,
} from "../Kanban/kanbanCards";

export type BotCardGroupId = "needs" | "working" | "planned" | "closed";
export interface BotCardGroup {
  id: BotCardGroupId;
  cards: KanbanCard[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The seat `teamRoster` gives this Bot in the workspace, or null (an "other" Bot owns no tag). */
export function botSeat(bot: BotRow, bots: readonly BotRow[], workspaceId: string): SeatId | null {
  const entry = teamRoster(bots, workspaceId).seats.find((s) => s.bot?.bot_id === bot.bot_id);
  return entry?.seat.seat ?? null;
}

export function botCardGroups(input: {
  lanes: readonly KanbanLane[];
  set: NeedsYouSet;
  runs: ReadonlyMap<string, CardRunView>;
  botId: string;
  seat: SeatId | null;
  /** The cards that wait for the owner's first Start (`cardsAwaitingStart`). */
  starts?: readonly KanbanCard[];
}): BotCardGroup[] {
  const { lanes, set, runs, botId, seat, starts = [] } = input;
  const mine = (card: KanbanCard): boolean =>
    (seat !== null && card.owners.includes(seat)) || runs.get(card.ref)?.bot.bot_id === botId;
  const pick = (cards: readonly KanbanCard[]) => cards.filter(mine);
  const laneCards = (id: KanbanLaneId) => lanes.find((l) => l.id === id)?.cards ?? [];
  const listed = new Set([...set.stopped, ...set.asking, ...starts].map((c) => c.ref));
  const live = (cards: readonly KanbanCard[]) => pick(cards).filter((c) => !listed.has(c.ref));

  const groups: BotCardGroup[] = [
    {
      id: "needs",
      cards: [...pick(set.cards), ...pick(set.stopped), ...pick(set.asking), ...pick(starts)],
    },
    { id: "working", cards: [...live(laneCards("working")), ...live(set.held)] },
    { id: "planned", cards: live(laneCards("todo")) },
    { id: "closed", cards: [...pick(laneCards("done")), ...pick(laneCards("cancelled"))] },
  ];
  // A card the rules put in two groups (a held card also in the working lane) shows once, first.
  const seen = new Set<string>();
  return groups
    .map((g) => ({
      id: g.id,
      cards: g.cards.filter((c) => !seen.has(c.ref) && seen.add(c.ref)),
    }))
    .filter((g) => g.cards.length > 0);
}

/** Never hides exactly one row: "Show 1 more" would cost the same space as the row. */
export function shownRows(total: number, limit = 5): number {
  return total <= limit + 1 ? total : limit;
}

export function HOME_FOLD(id: BotCardGroupId): string {
  return `home:${id}`;
}

export function homeFoldDefault(id: BotCardGroupId): boolean {
  return id === "needs" || id === "working";
}

/** The newest run's chat, only when it is a real session id (a thread tab id never qualifies). */
export function runChat(runs: ReadonlyMap<string, CardRunView>, ref: string): string | null {
  const id = runs.get(ref)?.run.session_id;
  return id !== undefined && UUID.test(id) ? id : null;
}
