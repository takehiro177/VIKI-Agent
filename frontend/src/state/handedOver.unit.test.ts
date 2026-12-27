// @vitest-environment node
/** Who stands under whom, in which order, and how each handed-over chat goes. */
import { describe, expect, it } from "vitest";
import type { HandoverEntry } from "../clients/conversations/handoversApi";
import type { SearchHit, SearchResult, SessionRow } from "../protocol";
import {
  askingChats,
  handedFacts,
  handedOverRuns,
  orderHanded,
  type PlaceHandedOver,
  placeHandedOver,
  withHandedOver,
} from "./handedOver";
import type { LiveNowGroup, LiveNowRow } from "./liveNow";
import { type Block, emptyView, type SessionView, type Turn } from "./view";

const row = (session_id: string, over: Partial<SessionRow> = {}): SessionRow => ({
  session_id,
  title: session_id,
  first_prompt: "",
  entrypoint: "viki-agent",
  modified: "2026-01-02T10:00:00.000Z",
  cli_version: "",
  other: false,
  ...over,
});

const live = (sessionId: string, over: Partial<LiveNowRow> = {}): LiveNowRow => ({
  key: `session:${sessionId}`,
  sessionId,
  kind: "chat",
  state: "working",
  title: sessionId,
  caption: "",
  line: "",
  selected: false,
  onOpen: () => {},
  ...over,
});

const entry = (over: Partial<HandoverEntry> = {}): HandoverEntry => ({
  handover: "h1",
  callId: "call-1",
  sessionId: "c1",
  agent: "codex",
  state: "working",
  askedAt: "2026-01-02T09:00:00.000Z",
  doneAt: null,
  givenAt: null,
  resetsAt: null,
  held: false,
  ...over,
});

const turn = (over: Partial<Turn> = {}): Turn => ({
  id: "t1",
  user: { text: "go", command: "", at: "2026-01-02T09:30:00.000Z" },
  blocks: [],
  status: "success",
  usage: null,
  durationMs: 0,
  history: false,
  ...over,
});

const view = (sessionId: string, over: Partial<SessionView> = {}): SessionView => ({
  ...emptyView(sessionId),
  synced: true,
  ...over,
});

type Groups = PlaceHandedOver["groups"];
const groups = (entries: Partial<Record<LiveNowGroup, string[]>>): Groups =>
  Object.entries(entries).map(([group, ids]) => ({
    group: group as LiveNowGroup,
    rows: ids.map((id) => live(id)),
  }));

/** Every chat the lists hold, and who asked whom: `c1: "p"` says p handed work to c1. */
function place(
  askers: Record<string, string>,
  over: { groups?: Groups; rows?: SessionRow[]; archive?: boolean } & {
    pinned?: string[];
    archived?: string[];
    onScreen?: string;
  } = {},
) {
  const placed = placeHandedOver({
    groups: over.groups ?? [],
    rows: over.rows ?? [],
    askers: new Map(Object.entries(askers)),
    isPinned: (id) => over.pinned?.includes(id) ?? false,
    isArchived: (id) => over.archived?.includes(id) ?? false,
    archive: over.archive ?? false,
    onScreen: (id) => id === over.onScreen,
  });
  return {
    live: Object.fromEntries(
      placed.groups.map(({ group, rows }) => [group, rows.map((item) => item.sessionId)]),
    ),
    dated: placed.rows.map((item) => item.session_id),
    under: Object.fromEntries(placed.under),
  };
}

describe("who asked", () => {
  it("the list says it after a reload, the asking chat's record before the list has the chat", () => {
    const records = new Map([
      ["p", [entry(), entry({ callId: "call-2" }), entry({ sessionId: "c2" })]],
      ["q", [entry({ sessionId: "c3" })]],
    ]);
    const rows = [row("p", { asked_by: null }), row("c3", { asked_by: "newer" }), row("c4")];
    expect(Object.fromEntries(askingChats(rows, records))).toEqual({
      c1: "p",
      c2: "p",
      c3: "newer",
    });
    expect(Object.fromEntries(askingChats([row("c1", { asked_by: "p" })], new Map()))).toEqual({
      c1: "p",
    });
  });
});

describe("placeHandedOver", () => {
  it("leaves lists without handed-over work as they were", () => {
    const before = { groups: groups({ needs: ["a"], working: ["b"] }), rows: [row("b"), row("d")] };
    const placed = placeHandedOver({
      ...before,
      askers: new Map(),
      isPinned: () => false,
      isArchived: () => false,
      archive: false,
      onScreen: () => false,
    });
    expect(placed.groups).toEqual(before.groups);
    expect(placed.rows).toEqual([before.rows[1]]);
    expect(placed.under.size).toBe(0);
  });

  it("puts a working and a finished one under the asking chat in Live now, and nowhere else", () => {
    const rows = [row("p"), row("c1"), row("c2"), row("c3"), row("x")];
    const lists = { groups: groups({ done: ["c1", "x"], working: ["p", "c2"] }), rows };
    expect(place({ c1: "p", c2: "p", c3: "p" }, lists)).toEqual({
      live: { done: ["x"], working: ["p"] },
      dated: [],
      under: { p: ["c1", "c2", "c3"] },
    });
    // A group that held handed-over chats alone goes.
    expect(place({ c1: "p", c2: "p", x: "p" }, lists).live).toEqual({ working: ["p"] });
  });

  it("follows the asking chat into the dated list, a chat that still works included", () => {
    const lists = { groups: groups({ working: ["c1"] }), rows: [row("p"), row("c1"), row("c2")] };
    expect(place({ c1: "p", c2: "p" }, lists)).toEqual({
      live: {},
      dated: ["p"],
      under: { p: ["c1", "c2"] },
    });
  });

  it("leaves one that needs the user its own row, and out of the block", () => {
    const lists = {
      groups: groups({ needs: ["c1"], working: ["p", "c2"] }),
      rows: [row("p"), row("c1"), row("c2")],
    };
    expect(place({ c1: "p", c2: "p" }, lists)).toEqual({
      live: { needs: ["c1"], working: ["p"] },
      dated: [],
      under: { p: ["c2"] },
    });
  });

  it("keeps the work of two asking chats apart", () => {
    const lists = {
      groups: groups({ working: ["p", "c1", "c2"] }),
      rows: [row("p"), row("q"), row("c1"), row("c2")],
    };
    expect(place({ c1: "p", c2: "q" }, lists)).toEqual({
      live: { working: ["p"] },
      dated: ["q"],
      under: { p: ["c1"], q: ["c2"] },
    });
  });

  it("stands alone, as today, when the asking chat has no row on show", () => {
    const alone = { live: { working: ["c1"] }, dated: ["c2"], under: {} };
    const lists = { groups: groups({ working: ["c1"] }), rows: [row("c1"), row("c2")] };
    // Deleted, in another vault, or left out of a partial list.
    expect(place({ c1: "gone", c2: "gone" }, lists)).toEqual(alone);
    // In the collapsed Other group.
    const other = { ...lists, rows: [...lists.rows, row("p", { other: true })] };
    expect(place({ c1: "p", c2: "p" }, other)).toEqual({ ...alone, dated: ["c2", "p"] });
    // Archived, in the collapsed Other group of the archive.
    expect(place({ c1: "p", c2: "p" }, { ...other, archived: ["p"] })).toEqual({
      ...alone,
      dated: ["c2", "p"],
    });
  });

  it("follows an archived asking chat into the archive", () => {
    const rows = [row("p"), row("c1"), row("c2")];
    // Out of the list with it, but for one that is live, pinned or on screen. The archive filter
    // comes after this.
    const askers = { c1: "p", c2: "p", c3: "p", c4: "p" };
    const list = {
      rows: [...rows, row("c3"), row("c4")],
      archived: ["p"],
      groups: groups({ working: ["c1"] }),
      pinned: ["c3"],
    };
    expect(place(askers, list)).toEqual({
      live: { working: ["c1"] },
      dated: ["p", "c3"],
      under: {},
    });
    expect(place(askers, { ...list, onScreen: "c4" }).dated).toEqual(["p", "c3", "c4"]);
    const archive = { rows, archive: true };
    const under = { p: ["c1", "c2"] };
    expect(place({ c1: "p", c2: "p" }, { ...archive, archived: ["p"] }).under).toEqual(under);
    expect(place({ c1: "p", c2: "p" }, { ...archive, archived: ["p", "c1", "c2"] })).toEqual({
      live: {},
      dated: ["p"],
      under,
    });
  });

  it("leaves one the user archived out of the block of a chat that is not archived", () => {
    const rows = [row("p"), row("c1"), row("c2")];
    const archived = ["c1"];
    // The archive filter hides it here, and shows it alone in the archive.
    expect(place({ c1: "p", c2: "p" }, { rows, archived })).toMatchObject({
      dated: ["p", "c1"],
      under: { p: ["c2"] },
    });
    const working = { rows, archived, groups: groups({ working: ["p"] }) };
    expect(place({ c1: "p", c2: "p" }, { ...working, archive: true })).toMatchObject({
      dated: ["c1"],
      under: { p: ["c2"] },
    });
  });

  it("stands one the user pinned in Pinned by itself, also while it works", () => {
    const lists = {
      groups: groups({ needs: ["c3"], working: ["p", "c1"] }),
      rows: [row("p"), row("c1"), row("c2"), row("c3")],
      pinned: ["c1", "c2", "c3"],
    };
    const askers = { c1: "p", c2: "p", c3: "p" };
    expect(place(askers, lists)).toEqual({
      live: { needs: ["c3"], working: ["p"] },
      dated: ["c1", "c2"],
      under: {},
    });
    // The archive shows no pinned chat, so one that works keeps its live row.
    expect(place(askers, { ...lists, archive: true }).live).toEqual({
      needs: ["c3"],
      working: ["p", "c1"],
    });
  });

  it("hosts nothing under a chat that was itself handed over", () => {
    const rows = [row("p"), row("c1"), row("deep"), row("self")];
    expect(place({ c1: "p", deep: "c1", self: "self" }, { rows })).toEqual({
      live: {},
      dated: ["p", "deep", "self"],
      under: { p: ["c1"] },
    });
  });
});

describe("how a handed-over chat goes", () => {
  const ended = entry({ state: "limit", doneAt: "2026-01-02T09:20:00.000Z" });
  const running = view("c1", { turns: [turn({ status: "running" })] });
  const finished = view("c1", { turns: [turn({ status: "error", durationMs: 60_000 })] });
  const read = view("c1", { turns: [turn({ history: true })] });

  it("the chat says it while it is live, the record once the work has ended", () => {
    expect(handedFacts(entry(), running, undefined).state).toBe("working");
    expect(handedFacts(entry(), undefined, undefined).state).toBe("working");
    expect(handedFacts(entry({ state: "needs_user" }), undefined, undefined).state).toBe("needs");
    expect(handedFacts(ended, finished, undefined).state).toBe("limit");
    expect(handedFacts(ended, read, undefined).state).toBe("limit");
    expect(handedFacts(undefined, finished, undefined).state).toBe("failed");
    // The user goes on talking there after the work has ended.
    expect(handedFacts(ended, running, undefined).state).toBe("working");
  });

  it("nothing is claimed of a chat known from the list alone", () => {
    expect(handedFacts(undefined, undefined, "2026-01-02T10:00:00.000Z")).toEqual({
      state: null,
      since: "2026-01-02T10:00:00.000Z",
    });
    expect(handedFacts(undefined, read, undefined)).toEqual({ state: null });
  });

  it("counts from the start of the work, then from the last word in the chat", () => {
    const at = (...facts: Parameters<typeof handedFacts>) => handedFacts(...facts).since;
    const listed = "2026-01-02T09:10:00.000Z";
    expect(at(entry(), running, listed)).toBe("2026-01-02T09:00:00.000Z");
    expect(at(undefined, running, listed)).toBe("2026-01-02T09:30:00.000Z");
    // The list was read while the work went on.
    expect(at(ended, undefined, listed)).toBe("2026-01-02T09:20:00.000Z");
    expect(at(ended, undefined, "2026-01-02T11:00:00.000Z")).toBe("2026-01-02T11:00:00.000Z");
    expect(at(undefined, finished, listed)).toBe("2026-01-02T09:31:00.000Z");
  });

  it("orders the ones at work first, then the newest first", () => {
    const item = (id: string, state: "working" | "finished" | "needs" | null, hour: string) =>
      live(id, {
        since: `2026-01-02T${hour}:00:00.000Z`,
        handed: { askerId: "p", state, unread: false },
      });
    const rows = [
      item("old", "finished", "07"),
      item("early", "working", "08"),
      item("quiet", null, "11"),
      item("late", "working", "09"),
      item("asks", "needs", "06"),
    ];
    expect(orderHanded(rows).map((one) => one.sessionId)).toEqual([
      "late",
      "early",
      "asks",
      "quiet",
      "old",
    ]);
    expect(orderHanded([live("b"), live("a")]).map((one) => one.sessionId)).toEqual(["a", "b"]);
  });
});

describe("beside the subagents", () => {
  const call = (id: string, childId: string, over: Record<string, string> = {}): Block => ({
    kind: "handover",
    id,
    agent: "codex",
    title: `Card ${id}`,
    model: "",
    followUpTo: "",
    handover: childId ? "h1" : "",
    childId,
    status: childId ? "started" : "refused",
    refusal: "",
    ...over,
  });
  const asker = (blocks: Block[], over: Partial<Turn> = {}) =>
    view("p", { turns: [turn({ status: "running", blocks, ...over })] });
  const runs = (sessions: SessionView[], entries: HandoverEntry[], reviewed: string[] = []) =>
    handedOverRuns(
      Object.fromEntries(sessions.map((one) => [one.sessionId, one])),
      new Map([["p", entries]]),
      new Set(reviewed),
    );
  const ids = (list: { childId: string }[]) => list.map((one) => one.childId);

  it("lists each handed-over chat once, in the subagents' groups, by the card's own rule", () => {
    const blocks = [call("a", "c1"), call("b", "c2"), call("c", "c3"), call("d", "")];
    const entries = [
      entry({ callId: "a", sessionId: "c1" }),
      entry({ callId: "b", sessionId: "c2" }),
      entry({ callId: "c", sessionId: "c3", state: "finished", doneAt: "2026-01-02T09:05:00Z" }),
    ];
    const question = view("c2", {
      cards: [
        {
          kind: "question",
          data: { tool_use_id: "q", questions: [] },
          nativeRequest: null,
        },
      ],
      turns: [turn({ status: "running" })],
    });
    const found = runs([asker(blocks), question], entries);
    expect(ids(found.needs)).toEqual(["c2"]);
    expect(ids(found.working)).toEqual(["c1"]);
    expect(ids(found.review)).toEqual(["c3"]);
    expect(found.done).toEqual([]);
    expect(found.review[0]).toMatchObject({
      key: "c",
      parentId: "p",
      agent: "codex",
      title: "Card c",
      handover: "h1",
      facts: { state: "finished", endedAt: "2026-01-02T09:05:00Z" },
    });
  });

  it("a looked-at result, a stopped one and one from an earlier window are Done", () => {
    const ended = (state: HandoverEntry["state"]) => [entry({ callId: "a", state })];
    const now = asker([call("a", "c1")]);
    const before = asker([call("a", "c1")], { history: true });
    expect(ids(runs([now], ended("failed")).review)).toEqual(["c1"]);
    expect(ids(runs([now], ended("failed"), ["a"]).done)).toEqual(["c1"]);
    expect(ids(runs([now], ended("stopped")).done)).toEqual(["c1"]);
    expect(ids(runs([before], ended("finished")).done)).toEqual(["c1"]);
  });

  it("work that goes on is there although its card is not loaded", () => {
    const entries = [
      entry({ callId: "a", sessionId: "c1", state: "finished" }),
      entry({ callId: "b", sessionId: "c2" }),
    ];
    const { working, ...others } = runs([asker([])], entries);
    expect(working).toMatchObject([
      { key: "b", childId: "c2", title: "Codex", handover: "h1", facts: { state: "working" } },
    ]);
    expect(others).toEqual({ needs: [], review: [], done: [] });
  });

  it("a follow-up is the same chat, at work again", () => {
    const blocks = [call("a", "c1"), call("b", "c1", { followUpTo: "h1" })];
    const found = runs(
      [asker(blocks)],
      [entry({ callId: "a", state: "finished" }), entry({ callId: "b" })],
    );
    expect(ids(found.working)).toEqual(["c1"]);
    expect(found.working[0]?.key).toBe("b");
    expect(found.review).toEqual([]);
  });
});

describe("withHandedOver", () => {
  const hit = (session_id: string, title: string, role: SearchHit["role"]): SearchHit => ({
    session_id,
    title,
    role,
    snippet: role === "title" ? title : "some words",
    at: "",
  });
  const answer = (hits: SearchHit[], over: Partial<SearchResult> = {}): SearchResult => ({
    hits,
    state: "ready",
    reason: "",
    scanned: 3,
    total: 3,
    request_id: "r1",
    ...over,
  });
  const chats = [
    { session_id: "c1", title: "Add settings tests" },
    { session_id: "c2", title: "Write the help page" },
  ];
  const found = (result: SearchResult, query: string) =>
    withHandedOver(result, query, chats).hits.map((one) => [one.session_id, one.role]);

  it("finds a handed-over chat by its name here, above what the search found", () => {
    const others = answer([hit("x", "Plain", "user")]);
    expect(found(others, "  SETTINGS ")).toEqual([
      ["c1", "title"],
      ["x", "user"],
    ]);
    expect(found(others, "nothing")).toEqual([["x", "user"]]);
  });

  it("does not repeat a name the search found, and keeps that chat's other hits", () => {
    const both = [hit("c1", "Add settings tests", "title"), hit("c1", "x", "user")];
    expect(found(answer(both), "tests")).toEqual([
      ["c1", "title"],
      ["c1", "user"],
    ]);
  });

  it("leaves a failed search and a query below the search's floor as they are", () => {
    const failed = answer([], { state: "error" });
    expect(withHandedOver(failed, "tests", chats)).toBe(failed);
    const short = answer([]);
    expect(withHandedOver(short, "t", chats)).toBe(short);
  });
});
