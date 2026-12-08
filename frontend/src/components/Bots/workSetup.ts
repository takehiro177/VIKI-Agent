/**
 * Work setup: pure reads over the Bots list that say what a card or project still needs before a
 * Bot can start its work: the card's project tag, an owner Bot, or that Bot's granted folder.
 */
import type { BotCodeFolder, BotRow } from "../../clients/messaging/botsApi";
import { type KanbanCard, startTarget, wakeTarget } from "../Kanban/kanbanCards";
import { type SeatId, seatOf, TEAM, teamRoster } from "./team";

export interface SetupBot {
  bot: BotRow;
  seat: SeatId | null;
  project: BotCodeFolder | null;
}

/** This vault's Bots in roster order (seats in TEAM order, then the others); other vaults' Bots left out. */
export function vaultBots(bots: readonly BotRow[], vaultId: string): SetupBot[] {
  const roster = teamRoster(bots, vaultId);
  const seated: SetupBot[] = [];
  for (const { seat, bot } of roster.seats) {
    if (bot) seated.push({ bot, seat: seat.seat, project: bot.code_folder ?? null });
  }
  const others = roster.others.map((bot) => ({
    bot,
    seat: null,
    project: bot.code_folder ?? null,
  }));
  return [...seated, ...others];
}

/** This vault's Bots whose granted folder is the project's workspace. */
export function projectHolders(
  bots: readonly BotRow[],
  vaultId: string,
  projectId: string,
): BotRow[] {
  return vaultBots(bots, vaultId)
    .filter((entry) => entry.project?.workspace_id === projectId)
    .map((entry) => entry.bot);
}

/** The vault's Engineer seat Bot, or null. */
export function engineerBot(bots: readonly BotRow[], vaultId: string): BotRow | null {
  return teamRoster(bots, vaultId).seats.find(({ seat }) => seat.seat === "engineer")?.bot ?? null;
}

export type StartGap = "tag" | "one_tag" | "bot" | "project";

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
    case "not_granted":
      return { ...done(["project"]), bot: target.bot ?? ownerBot };
    case "no_project":
      if (ownerBot?.code_folder) return done(["tag"]);
      if (seat !== "engineer") return null;
      return done(ownerBot ? ["tag", "project"] : ["tag", "bot"]);
  }
}
