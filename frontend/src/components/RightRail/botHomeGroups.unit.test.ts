import { describe, expect, it } from "vitest";
import type { BotCardRun, BotRow } from "../../clients/messaging/botsApi";
import type {
  CardRunView,
  KanbanCard,
  KanbanLane,
  KanbanLaneId,
  NeedsYouSet,
} from "../Kanban/kanbanCards";
import {
  type BotCardGroupId,
  botCardGroups,
  botSeat,
  HOME_FOLD,
  homeFoldDefault,
  runChat,
  shownRows,
} from "./botHomeGroups";

const ENGINEER_PROFILE = "3f1c9a6e-5b2d-4e8f-9a07-c41d2b6e8f53";
const UUID = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

function bot(id: string, profileId: string, name: string | null, workspace = "w1"): BotRow {
  return {
    bot_id: id,
    profile_id: profileId,
    workspace_id: workspace,
    profile: name
      ? {
          revision: 1,
          archived: false,
          identity: { name, purpose: "", avatar_asset_id: null, accent: "slate", shape: "rounded" },
        }
      : null,
  } as BotRow;
}

function card(ref: string, owners: string[] = [], status: string | null = null): KanbanCard {
  return { ref, title: ref, owners, status, ageDays: null, stale: false, unread: null };
}

function lane(id: KanbanLaneId, cards: KanbanCard[]): KanbanLane {
  return { id, cards };
}

function view(b: BotRow, over: Partial<BotCardRun> = {}): CardRunView {
  return {
    bot: b,
    run: {
      ref: "r",
      kind: "task",
      review_key: null,
      fixes: 0,
      state: "ended",
      started_at: "2026-11-17T08:00:00.000Z",
      ended_at: null,
      ...over,
    },
  };
}

const none: NeedsYouSet = { cards: [], held: [], stopped: [], asking: [] };
const eng = bot("b-eng", ENGINEER_PROFILE, "Engineer");
const other = bot("b-other", "p-x", "Someone");

function ids(groups: { id: BotCardGroupId; cards: KanbanCard[] }[]) {
  return groups.map((g) => [g.id, g.cards.map((c) => c.ref)]);
}

describe("botSeat", () => {
  it("gives the seat teamRoster assigns, else null", () => {
    expect(botSeat(eng, [eng, other], "w1")).toBe("engineer");
    expect(botSeat(other, [eng, other], "w1")).toBeNull();
    expect(botSeat(eng, [eng], "w2")).toBeNull();
  });
});

describe("botCardGroups", () => {
  it("claims cards by the seat's owner tag, in group order, dropping empty groups", () => {
    const a = card("a", ["engineer"]);
    const w = card("w", ["engineer"]);
    const t = card("t", ["engineer"]);
    const d = card("d", ["engineer"]);
    const x = card("x", ["engineer"]);
    const notMine = card("n", ["ops"]);
    const groups = botCardGroups({
      lanes: [
        lane("todo", [t, notMine]),
        lane("working", [w]),
        lane("cancelled", [x]),
        lane("done", [d]),
        lane("other", [card("o", ["engineer"])]),
        lane("unread", [card("u", ["engineer"])]),
      ],
      set: { cards: [a, notMine], held: [], stopped: [], asking: [] },
      runs: new Map(),
      botId: "b-eng",
      seat: "engineer",
    });
    expect(ids(groups)).toEqual([
      ["needs", ["a"]],
      ["working", ["w"]],
      ["planned", ["t"]],
      ["closed", ["d", "x"]],
    ]);
  });

  it("lists a card that waits for the first Start under Needs you, not under Planned", () => {
    const t = card("t", ["engineer"]);
    const groups = botCardGroups({
      lanes: [lane("todo", [t])],
      set: none,
      runs: new Map(),
      botId: "b-eng",
      seat: "engineer",
      starts: [t],
    });
    expect(ids(groups)).toEqual([["needs", ["t"]]]);
  });

  it("omits groups with no cards", () => {
    const groups = botCardGroups({
      lanes: [lane("todo", [card("t", ["engineer"])])],
      set: none,
      runs: new Map(),
      botId: "b-eng",
      seat: "engineer",
    });
    expect(ids(groups)).toEqual([["planned", ["t"]]]);
  });

  it("claims a card by its newest run's Bot, and rejects another Bot's run", () => {
    const mine = card("m");
    const theirs = card("o", ["engineer"]);
    const groups = botCardGroups({
      lanes: [lane("todo", [mine, theirs])],
      set: none,
      runs: new Map([
        ["m", view(eng)],
        ["o", view(other)],
      ]),
      botId: "b-eng",
      seat: null,
    });
    expect(ids(groups)).toEqual([["planned", ["m"]]]);
  });

  it("lets a Bot with no seat own only cards through runs, never through owner tags", () => {
    const tagged = card("tag", ["engineer"]);
    const groups = botCardGroups({
      lanes: [lane("todo", [tagged])],
      set: none,
      runs: new Map(),
      botId: "b-eng",
      seat: null,
    });
    expect(groups).toEqual([]);
  });

  it("puts stopped cards after needs cards, and out of working and planned", () => {
    const n = card("n", ["engineer"]);
    const s1 = card("s1", ["engineer"]);
    const s2 = card("s2", ["engineer"]);
    const groups = botCardGroups({
      lanes: [lane("working", [s1]), lane("todo", [s2])],
      set: { cards: [n], held: [], stopped: [s1, s2], asking: [] },
      runs: new Map(),
      botId: "b-eng",
      seat: "engineer",
    });
    expect(ids(groups)).toEqual([["needs", ["n", "s1", "s2"]]]);
  });

  it("counts an asking card in needs, after needs cards, and out of working and planned", () => {
    const n = card("n", ["engineer"]);
    const a1 = card("a1", ["engineer"]);
    const a2 = card("a2", ["engineer"]);
    const groups = botCardGroups({
      lanes: [lane("working", [a1]), lane("todo", [a2])],
      set: { cards: [n], held: [], stopped: [], asking: [a1, a2] },
      runs: new Map(),
      botId: "b-eng",
      seat: "engineer",
    });
    expect(ids(groups)).toEqual([["needs", ["n", "a1", "a2"]]]);
  });

  it("adds held cards to working, minus stopped, and each card shows once", () => {
    const w = card("w", ["engineer"]);
    const h = card("h", ["engineer"]);
    const groups = botCardGroups({
      lanes: [lane("working", [w])],
      set: { cards: [], held: [h, card("hx", ["ops"])], stopped: [], asking: [] },
      runs: new Map(),
      botId: "b-eng",
      seat: "engineer",
    });
    expect(ids(groups)).toEqual([["working", ["w", "h"]]]);
    const seen = groups.flatMap((g) => g.cards.map((c) => c.ref));
    expect(new Set(seen).size).toBe(seen.length);
  });
});

describe("shownRows", () => {
  it("never hides exactly one row", () => {
    expect(shownRows(0)).toBe(0);
    expect(shownRows(5)).toBe(5);
    expect(shownRows(6)).toBe(6);
    expect(shownRows(7)).toBe(5);
    expect(shownRows(3, 2)).toBe(3);
    expect(shownRows(4, 2)).toBe(2);
  });
});

describe("runChat", () => {
  it("returns the newest run's uuid session id", () => {
    const v = view(eng, { session_id: UUID });
    expect(runChat(new Map([["r", v]]), "r")).toBe(UUID);
  });

  it("is null for no run, no session id, or a non-uuid one", () => {
    expect(runChat(new Map(), "r")).toBeNull();
    expect(runChat(new Map([["r", view(eng)]]), "r")).toBeNull();
    expect(runChat(new Map([["r", view(eng, { session_id: "b3" })]]), "r")).toBeNull();
    expect(
      runChat(new Map([["r", view(eng, { session_id: UUID.toUpperCase() })]]), "r"),
    ).toBeNull();
  });
});

describe("fold keys", () => {
  it("names and defaults each group", () => {
    expect(HOME_FOLD("needs")).toBe("home:needs");
    expect(HOME_FOLD("closed")).toBe("home:closed");
    expect(homeFoldDefault("needs")).toBe(true);
    expect(homeFoldDefault("working")).toBe(true);
    expect(homeFoldDefault("planned")).toBe(false);
    expect(homeFoldDefault("closed")).toBe(false);
  });
});
