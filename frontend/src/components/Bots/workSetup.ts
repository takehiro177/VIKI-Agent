/**
 * Work setup: pure reads over the Bots list that say what a card or project still needs before a
 * Bot can start its work: the card's project tag or an owner Bot.
 */
import type { BotRow } from "../../clients/messaging/botsApi";
import { type KanbanCard, startTarget, wakeTarget } from "../Kanban/kanbanCards";
import { type SeatId, seatOf, TEAM, teamRoster } from "./team";

export type StartGap = "tag" | "one_tag" | "bot";

export interface CardStartGaps {
  gaps: StartGap[];
  bot: BotRow | null;
  seat: SeatId | null;
  seatName: string | null;
}

/** What a todo or working card still lacks before Start works, or null when nothing is missing or
 * the card is a vault-only card (no project tag, owner other than a folderless Engineer). */
export function cardStartGaps(
  card: KanbanCard,
  bots: readonly BotRow[],
  vaultId: string,
): CardStartGaps | null {
  const target = startTarget(card, bots, vaultId);
  if (target === null || target.kind === "start") return null;
  const owner = wakeTarget(card.owners, bots, vaultId);
  const ownerBot = owner !== null && "bot" in owner ? owner.bot : null;
  const roster = teamRoster(bots, vaultId);
  const seat: SeatId | null =
    (ownerBot && roster.seats.find((s) => s.bot === ownerBot)?.seat.seat) ||
    card.owners.map(seatOf).find((s) => s !== null) ||
    null;
  const seatName = TEAM.find((s) => s.seat === seat)?.name ?? null;
  const done = (gaps: StartGap[]): CardStartGaps => ({ gaps, bot: ownerBot, seat, seatName });
  switch (target.reason) {
    case "several_projects":
      return done(["one_tag"]);
    case "no_owner":
      return done(["bot"]);
    case "no_project":
      if (seat !== "engineer") return null;
      return done(ownerBot ? ["tag"] : ["tag", "bot"]);
  }
}
