/** One synthetic session with handovers (handover.fixture.json, which
 * tests/test_handover_events.py proves the server produces) gives the same blocks live, from a
 * snapshot, from a replay and from history. */

import { expect, test } from "vitest";
import type { Envelope, HistoryPage, SessionSnapshot } from "../protocol";
import fixture from "./handover.fixture.json";
import { applyEnvelope, applyHistoryPage, applySnapshot } from "./sessionReducer";
import { emptyView, type SessionView } from "./view";

const GENERATION = "11111111-1111-4111-8111-111111111111";

function envelope(item: unknown, seq: number): Envelope {
  return {
    v: 2,
    session_id: "s1",
    generation: GENERATION,
    request_id: "",
    seq,
    ...(item as object),
  } as unknown as Envelope;
}

const live = (items: unknown[], start: SessionView = emptyView("s1")): SessionView =>
  items.reduce<SessionView>(
    (view, item) => applyEnvelope(view, envelope(item, view.seq + 1)),
    start,
  );

const blocks = (view: SessionView) => view.turns.flatMap((turn) => turn.blocks);

const EXPECTED = [
  {
    kind: "handover",
    id: "t1",
    agent: "codex",
    title: "Check the parser",
    model: "",
    followUpTo: "",
    handover: "h1",
    childId: "aaaaaaaa-1111-4111-8111-111111111111",
    status: "started",
    refusal: "",
  },
  {
    kind: "handover",
    id: "t2",
    agent: "claude",
    title: "Write the docs",
    model: "opus",
    followUpTo: "",
    handover: "h2",
    childId: "bbbbbbbb-1111-4111-8111-111111111111",
    status: "started",
    refusal: "",
  },
  {
    kind: "handover",
    id: "t3",
    agent: "codex",
    title: "One more",
    model: "",
    followUpTo: "",
    handover: "",
    childId: "",
    status: "refused",
    refusal: "full",
  },
  {
    kind: "handback",
    id: "t4",
    done: true,
    states: [
      { handover: "h1", state: "finished" },
      { handover: "h2", state: "failed" },
    ],
  },
  { kind: "handback", id: "t5", done: false, states: [] },
  {
    kind: "handback",
    id: "t6",
    done: true,
    states: [
      { handover: "h1", state: "finished" },
      { handover: "h2", state: "failed" },
    ],
  },
];

/** The turn the app opened by itself: no message of the owner's, and how each ask ended. */
const RETURN_TURN = {
  user: null,
  returned: [
    ["h1", "finished"],
    ["h2", "failed"],
  ],
  returnedAt: "2026-09-11T00:00:00.000Z",
};

test("live, replayed, snapshot and history give the same handover blocks", () => {
  expect(blocks(live(fixture))).toEqual(EXPECTED);
  expect(live(fixture).turns).toMatchObject([{ user: {} }, RETURN_TURN]);

  const half = live(fixture.slice(0, 4));
  expect(blocks(half).map((block) => block.kind === "handover" && block.status)).toEqual([
    "started",
    "starting",
  ]);
  expect(blocks(live(fixture.slice(4), half))).toEqual(EXPECTED);

  const snapshot = {
    v: 2,
    type: "session.snapshot",
    session_id: "s1",
    generation: GENERATION,
    request_id: "",
    seq: fixture.length,
    data: {
      events: fixture,
      state: {
        live: true,
        info: null,
        mode: "default",
        blocked: null,
        closed: false,
        error: null,
        compacting: false,
        context_percent: null,
        rate_limit: null,
      },
      truncated: false,
    },
  } as unknown as SessionSnapshot;
  expect(blocks(applySnapshot(emptyView("s1"), snapshot))).toEqual(EXPECTED);
  expect(applySnapshot(emptyView("s1"), snapshot).turns).toMatchObject([{}, RETURN_TURN]);

  const page = { events: fixture, next_before_uuid: null } as unknown as HistoryPage["data"];
  expect(blocks(applyHistoryPage(emptyView("s1"), page))).toEqual(EXPECTED);
  expect(applyHistoryPage(emptyView("s1"), page).turns).toMatchObject([{}, RETURN_TURN]);
});

test("the turn the app opens takes its id from turn.started, like a sent one", () => {
  const view = live([
    { type: "handover.returned", data: { ended: [["h1", "finished"]], at: "" } },
    { type: "turn.started", data: { turn_id: "turn-1" } },
  ]);
  expect(view.turns).toMatchObject([{ id: "turn-1", user: null, status: "running" }]);
  expect(view.turns[0]?.returned).toEqual([["h1", "finished"]]);
});

test("stop_handover stays a tool row, and its result reaches it behind the first row", () => {
  const started = (id: string, tool: string, handover?: object) => ({
    type: "tool.started",
    data: { block_id: id, tool, row: { head: tool, rest: "", tail: "" }, parent_id: "", handover },
  });
  const done = (id: string) => ({
    type: "tool.done",
    data: { block_id: id, is_error: false, summary: "ok", preview: "ok", tail: "" },
  });
  const view = live([
    fixture[0],
    started("r1", "Read"),
    started("s1", "mcp__viki__stop_handover", { tool: "stop_handover" }),
    done("s1"),
  ]);
  expect(blocks(view)).toMatchObject([
    {
      kind: "tools",
      rows: [
        { id: "r1", done: false },
        { id: "s1", done: true },
      ],
    },
  ]);
});

test("a subagent's call makes no card", () => {
  const call = fixture.find((item) => item.type === "tool.started");
  const own = { ...call, data: { ...call?.data, parent_id: "" } };
  const nested = { ...call, data: { ...call?.data, parent_id: "agent-1" } };
  expect(blocks(live([fixture[0], own])).map((block) => block.kind)).toEqual(["handover"]);
  expect(blocks(live([fixture[0], nested])).map((block) => block.kind)).not.toContain("handover");
});

test("a handed-over prompt says who wrote it", () => {
  const data = { text: "Check the parser.", command: "", at: "", from_agent: "claude" };
  expect(live([{ type: "user.message", data }]).turns[0]?.user).toMatchObject({
    text: "Check the parser.",
    fromAgent: "claude",
  });
  expect(live([fixture[0]]).turns[0]?.user).not.toHaveProperty("fromAgent");
});

test("what a message quoted for its agent stands beside its own text, live and from history", () => {
  const earlier = {
    messages: [{ agent: "claude", user: "First question", assistant: "First answer" }],
    left_out: 7,
  };
  const items = [
    { type: "user.message", data: { text: "Go on", command: "", at: "", earlier } },
    { type: "user.message", data: { text: "Next", command: "", at: "" } },
  ];
  const page = { events: items, next_before_uuid: null } as unknown as Parameters<
    typeof applyHistoryPage
  >[1];
  for (const { turns } of [live(items), applyHistoryPage(emptyView("s1"), page)]) {
    expect(turns.map((turn) => turn.user?.text)).toEqual(["Go on", "Next"]);
    expect(turns[0]?.earlier).toEqual(earlier);
    expect(turns[0]?.user).not.toHaveProperty("earlier");
    expect(turns[1]).not.toHaveProperty("earlier");
  }
});

test("a call's block says that it reads a copy, and the folder it was given", () => {
  const started = (id: string, role: string, folder = "") => ({
    type: "tool.started",
    data: {
      block_id: id,
      tool: "mcp__viki__hand_over",
      row: { head: "hand_over", rest: "", tail: "" },
      parent_id: "",
      handover: {
        tool: "hand_over",
        agent: "codex",
        title: "x",
        model: "",
        follow_up_to: "",
        role,
        folder,
      },
    },
  });
  const view = live([fixture[0], started("c1", "review"), started("c2", "", "/work/parser")]);
  const found = blocks(view);
  expect(found[0]).toMatchObject({ kind: "handover", review: true });
  expect(found[0]).not.toHaveProperty("folder");
  expect(found[1]).toMatchObject({ kind: "handover", folder: "/work/parser" });
  expect(found[1]).not.toHaveProperty("review");
});

test("a handed-over prompt brings the title of the work, live and from history", () => {
  const data = { text: "Check it.", command: "", at: "", from_agent: "claude" };
  const titled = { type: "user.message", data: { ...data, from_title: "Check the parser" } };
  expect(live([titled]).turns[0]?.user).toMatchObject({ fromTitle: "Check the parser" });
  expect(live([{ type: "user.message", data }]).turns[0]?.user).not.toHaveProperty("fromTitle");
  const page = { events: [titled], next_before_uuid: null } as unknown as HistoryPage["data"];
  expect(applyHistoryPage(emptyView("s1"), page).turns[0]?.user).toMatchObject({
    fromTitle: "Check the parser",
  });
});
