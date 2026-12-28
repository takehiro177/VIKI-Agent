import { expect, test, vi } from "vitest";
import type { BotRow } from "../../clients/messaging/botsApi";
import type { ProfileDefinition } from "../../clients/profiles/profileApi";
import { TEAM } from "./team";
import { readTeamText, TEAM_TEXT_HASH, teamTextCandidates } from "./teamText";

const chief = TEAM[0] as (typeof TEAM)[number];
const ops = TEAM[1] as (typeof TEAM)[number];

const bot = (seat: (typeof TEAM)[number], archived = false) =>
  ({
    bot_id: seat.seat,
    profile_id: seat.profileId,
    profile: { revision: 1, archived, identity: { name: seat.name } },
  }) as BotRow;

const read = (seat: (typeof TEAM)[number], instructions = seat.starter.instructions) =>
  ({
    profile_id: seat.profileId,
    archived: false,
    document: {
      identity: { name: seat.name, purpose: seat.starter.purpose },
      instructions,
    },
  }) as unknown as ProfileDefinition;

test("candidates are the unarchived Bots on a seat's fixed profile id", () => {
  const other = { ...bot(chief), profile_id: "x" };
  expect(
    teamTextCandidates([bot(chief), bot(ops, true), other]).map((row) => row.bot.bot_id),
  ).toEqual(["chief"]);
});

test("only the Bots whose text differs are returned", async () => {
  const get = vi.fn(async (id: string) =>
    id === chief.profileId ? read(chief, "mine") : read(ops),
  );
  const rows = await readTeamText([bot(chief), bot(ops)], { get });
  expect(rows.map((row) => row.bot.bot_id)).toEqual(["chief"]);
});

test("the seat text hash is FNV-1a over every seat's id, name, purpose and instructions", () => {
  let hash = 0x811c9dc5;
  const text = TEAM.flatMap(({ seat, starter }) => [
    seat,
    starter.name,
    starter.purpose,
    starter.instructions,
  ]).join("\0");
  for (const byte of new TextEncoder().encode(text)) {
    hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  }
  expect(TEAM_TEXT_HASH).toBe(hash.toString(16).padStart(8, "0"));
});
