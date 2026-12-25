import { describe, expect, it } from "vitest";
import type { BotRow } from "../clients/messaging/botsApi";
import type { TeamLive } from "../components/Bots/botStatus";
import { TEAM } from "../components/Bots/team";
import {
  BOTS_FOLD,
  type BotTreeInput,
  type BotTreeRow,
  botFoldKey,
  botTree,
  foldOpen,
  olderFoldKey,
} from "./botTree";
import type { LiveNowState } from "./liveNow";

const NOW = Date.parse("2026-12-03T12:00:00Z");
const HOUR = 3_600_000;
const ago = (hours: number): string => new Date(NOW - hours * HOUR).toISOString();
const WS = "w1";

function bot(id: string, name: string, over: Partial<BotRow> = {}): BotRow {
  return {
    bot_id: id,
    profile_id: `p-${id}`,
    workspace_id: WS,
    chat_session_id: `main-${id}`,
    profile: {
      revision: 1,
      archived: false,
      identity: { name, purpose: "", avatar_asset_id: null, accent: "slate", shape: "rounded" },
    },
    workspace: { name: "Home", policy: "ordinary", active: true },
    chat: { profile_revision: 1, started: true, archived: false },
    routine_ids: [],
    ...over,
  } as BotRow;
}

function seatBot(seat: string, id = seat): BotRow {
  const found = TEAM.find((s) => s.seat === seat);
  return bot(id, found?.name ?? seat, { profile_id: found?.profileId ?? id });
}

const chatRow = (
  id: string,
  botId: string,
  modified: string,
  role: "main" | "chat" | "run" = "chat",
): BotTreeRow => ({ session_id: id, modified, bot_id: botId, bot_role: role });

const LIVE: TeamLive = {
  online: true,
  sessions: {},
  others: [],
  routines: { status: "ready", items: [], scheduler: null, error: null },
  verifier: "unknown",
  sessionRows: [],
  nowMs: NOW,
};

function tree(over: Partial<BotTreeInput> = {}) {
  const states: Record<string, LiveNowState | null> = {};
  return botTree({
    bots: [],
    activeWorkspaceId: WS,
    rows: [],
    pending: new Map(),
    selectedId: null,
    folds: new Map(),
    nowMs: NOW,
    listingComplete: true,
    archived: new Set(),
    live: LIVE,
    stateOf: (id) => states[id] ?? null,
    titleOf: (id) => `title ${id}`,
    ...over,
  });
}

const withStates = (states: Record<string, LiveNowState | null>): Partial<BotTreeInput> => ({
  stateOf: (id) => states[id] ?? null,
});

const ids = (chats: { sessionId: string }[]): string[] => chats.map((c) => c.sessionId);

describe("botTree roster", () => {
  it("lists seats in roster order, then other Bots, for the active vault only", () => {
    const bots = [
      bot("x", "Zed"),
      seatBot("writer"),
      bot("away", "Far", { workspace_id: "w2" }),
      seatBot("chief"),
      bot("y", "Amy"),
    ];
    const t = tree({ bots });
    expect(t.bots.map((b) => b.name)).toEqual(["Chief", "Writer", "Zed", "Amy"]);
    expect(t.bots.map((b) => b.seat)).toEqual(["chief", "writer", null, null]);
    expect(t.count).toBe(4);
  });

  it("draws no row for an empty seat", () => {
    const t = tree({ bots: [seatBot("ops")] });
    expect(t.bots).toHaveLength(1);
    expect(t.count).toBe(1);
  });

  it("gives no Bots and a null count before the list is read", () => {
    expect(tree({ bots: null })).toEqual({ open: true, count: null, bots: [] });
  });

  it("gives no Bots without an active vault", () => {
    expect(tree({ bots: [bot("a", "A")], activeWorkspaceId: null })).toEqual({
      open: true,
      count: 0,
      bots: [],
    });
  });

  it("carries the Bot's status", () => {
    const t = tree({
      bots: [bot("a", "A", { chat: { profile_revision: 1, started: false, archived: false } })],
    });
    expect(t.bots[0]?.status.state).toBe("not_started");
  });
});

describe("botTree chats", () => {
  const a = bot("a", "Ann");

  it("puts the main chat first even without a row, with no modified time", () => {
    const t = tree({ bots: [a], rows: [chatRow("c1", "a", ago(1))] });
    const chats = t.bots[0]?.chats ?? [];
    expect(ids(chats)).toEqual(["main-a", "c1"]);
    expect(chats[0]).toMatchObject({ main: true, modified: null, title: "title main-a" });
    expect(chats[1]).toMatchObject({ main: false, modified: ago(1) });
  });

  it("keeps the main chat first when it needs you", () => {
    const t = tree({
      bots: [a],
      rows: [chatRow("c1", "a", ago(1))],
      ...withStates({ "main-a": "needs", c1: "needs" }),
    });
    expect(ids(t.bots[0]?.chats ?? [])).toEqual(["main-a", "c1"]);
  });

  it("takes the main chat's modified time from its row", () => {
    const t = tree({ bots: [a], rows: [chatRow("main-a", "a", ago(2), "main")] });
    expect(t.bots[0]?.chats[0]?.modified).toBe(ago(2));
    expect(ids(t.bots[0]?.chats ?? [])).toEqual(["main-a"]);
  });

  it("ranks needs you and failed, then working, then the rest, each newest first", () => {
    const rows = [
      chatRow("rest-old", "a", ago(5)),
      chatRow("rest-new", "a", ago(2)),
      chatRow("work-old", "a", ago(6)),
      chatRow("work-new", "a", ago(3)),
      chatRow("needs-old", "a", ago(8)),
      chatRow("failed-new", "a", ago(4)),
      chatRow("done", "a", ago(1)),
    ];
    const t = tree({
      bots: [a],
      rows,
      ...withStates({
        "needs-old": "needs",
        "failed-new": "failed",
        "work-old": "working",
        "work-new": "working",
        done: "done",
      }),
    });
    expect(ids(t.bots[0]?.chats ?? [])).toEqual([
      "main-a",
      "failed-new",
      "needs-old",
      "work-new",
      "work-old",
      "done",
      "rest-new",
      "rest-old",
    ]);
  });

  it("treats a chat without a modified time as newest, then breaks ties by session id", () => {
    const t = tree({
      bots: [a],
      rows: [chatRow("c2", "a", ago(1)), chatRow("c1", "a", ago(1)), chatRow("c0", "a", ago(0))],
      pending: new Map([["held", "a"]]),
    });
    expect(ids(t.bots[0]?.chats ?? [])).toEqual(["main-a", "held", "c0", "c1", "c2"]);
  });

  it("leaves out run rows, other Bots' rows and rows of no Bot", () => {
    const b = bot("b", "Bea");
    const t = tree({
      bots: [a, b],
      rows: [
        chatRow("run1", "a", ago(1), "run"),
        chatRow("theirs", "b", ago(1)),
        { session_id: "plain", modified: ago(1) },
        chatRow("mine", "a", ago(2)),
      ],
    });
    expect(ids(t.bots[0]?.chats ?? [])).toEqual(["main-a", "mine"]);
    expect(ids(t.bots[1]?.chats ?? [])).toEqual(["main-b", "theirs"]);
  });

  it("adds held chats once, only under their Bot, never twice", () => {
    const t = tree({
      bots: [a, bot("b", "Bea")],
      rows: [chatRow("c1", "a", ago(1))],
      pending: new Map([
        ["c1", "a"],
        ["held", "a"],
        ["main-a", "a"],
        ["other", "b"],
      ]),
    });
    expect(ids(t.bots[0]?.chats ?? [])).toEqual(["main-a", "held", "c1"]);
    expect(ids(t.bots[1]?.chats ?? [])).toEqual(["main-b", "other"]);
  });

  it("gives main chats only when rows carry no owner fields", () => {
    const t = tree({
      bots: [a, bot("b", "Bea")],
      rows: [
        { session_id: "main-a", modified: ago(1) },
        { session_id: "c1", modified: ago(1) },
      ],
    });
    expect(t.bots.map((b) => ids(b.chats))).toEqual([["main-a"], ["main-b"]]);
  });

  it("marks the selected chat", () => {
    const t = tree({ bots: [a], rows: [chatRow("c1", "a", ago(1))], selectedId: "c1" });
    expect(t.bots[0]?.chats.map((c) => c.selected)).toEqual([false, true]);
  });
});

describe("botTree blocked chats", () => {
  it("flags archived chats and an archived main chat", () => {
    const a = bot("a", "Ann", { chat: { profile_revision: 1, started: true, archived: true } });
    const t = tree({
      bots: [a],
      rows: [chatRow("main-a", "a", ago(1), "main"), chatRow("c1", "a", ago(1))],
      archived: new Set(["c1"]),
    });
    expect(t.bots[0]?.chats.map((c) => c.blocked)).toEqual(["archived", "archived"]);
  });

  it("flags a started main chat with no row only when the listing is complete", () => {
    const a = bot("a", "Ann");
    expect(tree({ bots: [a] }).bots[0]?.chats[0]?.blocked).toBe("transcript_missing");
    expect(tree({ bots: [a], listingComplete: false }).bots[0]?.chats[0]?.blocked).toBeNull();
    const fresh = bot("a", "Ann", {
      chat: { profile_revision: 1, started: false, archived: false },
    });
    expect(tree({ bots: [fresh] }).bots[0]?.chats[0]?.blocked).toBeNull();
    expect(
      tree({ bots: [a], rows: [chatRow("main-a", "a", ago(1), "main")] }).bots[0]?.chats[0]
        ?.blocked,
    ).toBeNull();
  });

  it("never reads a held or non-main chat as a missing transcript", () => {
    const t = tree({
      bots: [bot("a", "Ann")],
      rows: [chatRow("main-a", "a", ago(1), "main"), chatRow("c1", "a", ago(2))],
      pending: new Map([["held", "a"]]),
    });
    expect(t.bots[0]?.chats.map((c) => [c.sessionId, c.blocked])).toEqual([
      ["main-a", null],
      ["held", null],
      ["c1", null],
    ]);
  });

  it("does not pass an archived main chat on to the Bot's other chats", () => {
    const a = bot("a", "Ann", { chat: { profile_revision: 1, started: true, archived: true } });
    const t = tree({
      bots: [a],
      rows: [chatRow("main-a", "a", ago(1), "main"), chatRow("c1", "a", ago(2))],
      pending: new Map([["held", "a"]]),
    });
    expect(t.bots[0]?.chats.map((c) => [c.sessionId, c.blocked])).toEqual([
      ["main-a", "archived"],
      ["held", null],
      ["c1", null],
    ]);
  });

  it("reads an archived main chat with no row as archived, not as a missing transcript", () => {
    const a = bot("a", "Ann", { chat: { profile_revision: 1, started: true, archived: true } });
    expect(tree({ bots: [a], listingComplete: true }).bots[0]?.chats[0]?.blocked).toBe("archived");
  });
});

describe("botTree odd rows", () => {
  const a = bot("a", "Ann");

  it("lists a role main row on another session id as a non-main chat", () => {
    const t = tree({ bots: [a], rows: [chatRow("stray", "a", ago(1), "main")] });
    expect(t.bots[0]?.chats.map((c) => [c.sessionId, c.main])).toEqual([
      ["main-a", true],
      ["stray", false],
    ]);
  });

  it("keeps the first of two rows with one session id", () => {
    const t = tree({
      bots: [a, bot("b", "Bea")],
      rows: [
        chatRow("dup", "a", ago(1)),
        chatRow("dup", "b", ago(2)),
        chatRow("dup2", "b", ago(3), "run"),
        chatRow("dup2", "b", ago(4)),
      ],
    });
    expect(t.bots.map((b) => ids(b.chats))).toEqual([["main-a", "dup"], ["main-b"]]);
    expect(t.bots[0]?.chats[1]?.modified).toBe(ago(1));
  });

  it("sorts a row whose modified time cannot be read as the newest and never folds it", () => {
    const old = (n: number) => ago(24 * n + 1);
    const t = tree({
      bots: [a],
      rows: [
        chatRow("o1", "a", old(2)),
        chatRow("o2", "a", old(3)),
        chatRow("bad", "a", "not a date"),
        chatRow("fresh", "a", ago(1)),
      ],
    });
    expect(ids(t.bots[0]?.chats ?? [])).toEqual(["main-a", "bad", "fresh"]);
    expect(ids(t.bots[0]?.older ?? [])).toEqual(["o1", "o2"]);
  });
});

describe("botTree older chats", () => {
  const a = bot("a", "Ann");
  const day = (n: number) => ago(24 * n + 1);

  it("folds two or more settled day-old chats under older", () => {
    const t = tree({
      bots: [a],
      rows: [chatRow("fresh", "a", ago(2)), chatRow("o1", "a", day(2)), chatRow("o2", "a", day(1))],
    });
    expect(ids(t.bots[0]?.chats ?? [])).toEqual(["main-a", "fresh"]);
    expect(ids(t.bots[0]?.older ?? [])).toEqual(["o2", "o1"]);
  });

  it("shows exactly one old chat in place, never behind a fold", () => {
    const t = tree({
      bots: [a],
      rows: [chatRow("fresh", "a", ago(2)), chatRow("o1", "a", day(3))],
    });
    expect(ids(t.bots[0]?.chats ?? [])).toEqual(["main-a", "fresh", "o1"]);
    expect(t.bots[0]?.older).toEqual([]);
  });

  it("keeps a chat that is not yet a day old or has a state out of older", () => {
    const t = tree({
      bots: [a],
      rows: [
        chatRow("o1", "a", day(2)),
        chatRow("o2", "a", day(2)),
        chatRow("edge", "a", ago(24)),
        chatRow("busy", "a", day(5)),
      ],
      ...withStates({ busy: "done" }),
    });
    expect(ids(t.bots[0]?.older ?? [])).toEqual(["o1", "o2"]);
    expect(ids(t.bots[0]?.chats ?? [])).toEqual(["main-a", "edge", "busy"]);
  });

  it("never folds the selected chat away", () => {
    const t = tree({
      bots: [a],
      rows: [chatRow("o1", "a", day(2)), chatRow("o2", "a", day(2)), chatRow("o3", "a", day(2))],
      selectedId: "o2",
    });
    expect(ids(t.bots[0]?.older ?? [])).toEqual(["o1", "o3"]);
    expect(ids(t.bots[0]?.chats ?? [])).toContain("o2");
  });

  it("counts the selected chat out, so two old chats beside it show in place", () => {
    const t = tree({
      bots: [a],
      rows: [chatRow("o1", "a", day(2)), chatRow("o2", "a", day(2))],
      selectedId: "o2",
    });
    expect(t.bots[0]?.older).toEqual([]);
    expect(ids(t.bots[0]?.chats ?? [])).toEqual(["main-a", "o1", "o2"]);
  });

  it("does not fold held chats or the main chat", () => {
    const t = tree({
      bots: [a],
      rows: [
        chatRow("main-a", "a", day(9), "main"),
        chatRow("o1", "a", day(2)),
        chatRow("o2", "a", day(2)),
      ],
      pending: new Map([["held", "a"]]),
    });
    expect(ids(t.bots[0]?.chats ?? [])).toEqual(["main-a", "held"]);
  });
});

describe("botTree folds", () => {
  const a = bot("a", "Ann");
  const b = bot("b", "Bea");
  const rows = [chatRow("c1", "a", ago(1)), chatRow("c2", "b", ago(1))];

  it("opens only the selected chat's Bot by default", () => {
    const t = tree({ bots: [a, b], rows, selectedId: "c2" });
    expect(t.bots.map((x) => x.open)).toEqual([false, true]);
    expect(tree({ bots: [a, b], rows }).bots.map((x) => x.open)).toEqual([false, false]);
  });

  it("opens the Bot of a selected held chat that no row names yet", () => {
    const t = tree({ bots: [a, b], rows, pending: new Map([["held", "b"]]), selectedId: "held" });
    expect(t.bots.map((x) => x.open)).toEqual([false, true]);
  });

  it("opens the Bot of a selected main chat", () => {
    const t = tree({ bots: [a, b], rows, selectedId: "main-a" });
    expect(t.bots.map((x) => x.open)).toEqual([true, false]);
  });

  it("lets a manual fold or unfold win over the default", () => {
    const folds = new Map([
      [botFoldKey("a"), true],
      [botFoldKey("b"), false],
    ]);
    const t = tree({ bots: [a, b], rows, selectedId: "c2", folds });
    expect(t.bots.map((x) => x.open)).toEqual([true, false]);
  });

  it("keeps the whole section open unless folded, and the older fold shut unless unfolded", () => {
    expect(tree({ bots: [a] }).open).toBe(true);
    expect(tree({ bots: [a], folds: new Map([[BOTS_FOLD, false]]) }).open).toBe(false);
    expect(tree({ bots: [a] }).bots[0]?.olderOpen).toBe(false);
    const folds = new Map([[olderFoldKey("a"), true]]);
    expect(tree({ bots: [a], folds }).bots[0]?.olderOpen).toBe(true);
  });

  it("foldOpen reads the map, else the fallback", () => {
    expect(foldOpen(new Map(), "k", true)).toBe(true);
    expect(foldOpen(new Map(), "k", false)).toBe(false);
    expect(foldOpen(new Map([["k", false]]), "k", true)).toBe(false);
  });
});

describe("botTree summary fields", () => {
  it("counts working chats and reports the newest modified time", () => {
    const a = bot("a", "Ann");
    const t = tree({
      bots: [a],
      rows: [chatRow("c1", "a", ago(5)), chatRow("c2", "a", ago(2)), chatRow("c3", "a", ago(9))],
      pending: new Map([["held", "a"]]),
      ...withStates({ c1: "working", held: "working", c3: "done" }),
    });
    expect(t.bots[0]?.working).toBe(2);
    expect(t.bots[0]?.newest).toBe(ago(2));
  });

  it("counts the main chat's row in newest", () => {
    const t = tree({
      bots: [bot("a", "Ann")],
      rows: [chatRow("main-a", "a", ago(1), "main"), chatRow("c1", "a", ago(5))],
    });
    expect(t.bots[0]?.newest).toBe(ago(1));
  });

  it("reads newest across chats folded under older,and null when nothing has a time", () => {
    const a = bot("a", "Ann");
    const t = tree({
      bots: [a],
      rows: [chatRow("o1", "a", ago(24 * 4)), chatRow("o2", "a", ago(24 * 3))],
      ...withStates({ "main-a": "working" }),
    });
    expect(t.bots[0]?.older).toHaveLength(2);
    expect(t.bots[0]?.working).toBe(1);
    expect(t.bots[0]?.newest).toBe(ago(24 * 3));
    expect(tree({ bots: [a] }).bots[0]?.newest).toBeNull();
  });
});

describe("botTree with 64 Bots", () => {
  it("builds every Bot once, in order, with its own chats", () => {
    const bots = Array.from({ length: 64 }, (_, i) =>
      bot(`b${i}`, `Bot ${String(i).padStart(2, "0")}`),
    );
    const rows = bots.flatMap((b) => [
      chatRow(`${b.bot_id}-c1`, b.bot_id, ago(1)),
      chatRow(`${b.bot_id}-run`, b.bot_id, ago(1), "run"),
    ]);
    const t = tree({ bots, rows, selectedId: "b63-c1" });
    expect(t.count).toBe(64);
    expect(t.bots).toHaveLength(64);
    expect(t.bots.map((x) => x.bot.bot_id)).toEqual(bots.map((b) => b.bot_id));
    expect(t.bots.every((x) => x.chats.length === 2)).toBe(true);
    expect(t.bots.filter((x) => x.open).map((x) => x.bot.bot_id)).toEqual(["b63"]);
  });
});
