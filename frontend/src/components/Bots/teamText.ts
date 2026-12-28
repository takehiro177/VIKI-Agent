/**
 * The shipped text of the team seats against the text of the Bots on them: what the Team text card
 * lists and the update notice counts.
 */
import type { BotRow } from "../../clients/messaging/botsApi";
import type { ProfileApi, ProfileDefinition } from "../../clients/profiles/profileApi";
import { TEAM } from "./team";

export interface TeamTextRow {
  bot: BotRow;
  starter: { name: string; purpose: string; instructions: string };
  read: ProfileDefinition;
}

export function renameStarter({ starter, read }: Pick<TeamTextRow, "starter" | "read">) {
  return starter.name === "Verifier" && read.document.identity.name === "Checker";
}

/** Whether a profile already has its starter's name, purpose and instructions. */
export const hasText = (read: ProfileDefinition, starter: TeamTextRow["starter"]) =>
  !renameStarter({ starter, read }) &&
  read.document.identity.purpose === starter.purpose &&
  read.document.instructions === starter.instructions;

/** The unarchived Bots on a seat's fixed profile id, each with that seat's starter. */
export function teamTextCandidates(bots: readonly BotRow[]) {
  return bots.flatMap((bot) => {
    const starter = TEAM.find((seat) => seat.profileId === bot.profile_id)?.starter;
    return starter && bot.profile && !bot.profile.archived ? [{ bot, starter }] : [];
  });
}

/** The candidates whose profile text differs from the starter. Rejects when any read fails. */
export async function readTeamText(
  bots: readonly BotRow[],
  profileApi: Pick<ProfileApi, "get">,
): Promise<TeamTextRow[]> {
  const reads = await Promise.all(
    teamTextCandidates(bots).map(async ({ bot, starter }) => ({
      bot,
      starter,
      read: await profileApi.get(bot.profile_id),
    })),
  );
  return reads.filter(({ starter, read }) => !read.archived && !hasText(read, starter));
}

/** FNV-1a (32 bit, over UTF-8) as 8 hex digits. */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) {
    hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** Changes whenever a seat's shipped name, purpose or instructions change. */
export const TEAM_TEXT_HASH = fnv1a(
  TEAM.flatMap(({ seat, starter }) => [
    seat,
    starter.name,
    starter.purpose,
    starter.instructions,
  ]).join("\0"),
);
