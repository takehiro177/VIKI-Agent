/**
 * The unload guard: what counts as work the user would lose by closing the window.
 * Views are built through the real reducer, so the rules are pinned against real event shapes.
 */
import { expect, test } from "vitest";
import { retryFlags } from "../components/Conversation/RetryReview";
import type { Envelope } from "../protocol";
import { applyEnvelope } from "./sessionReducer";
import type { AppSnapshot } from "./store";
import type { TerminalRow } from "./terminalProtocol";
import { terminalAtWork, unsavedWork, WRITE_TOOLS } from "./unload";
import { emptyView, type SessionView, type Turn } from "./view";

const AT = "2026-09-12T08:00:00.000Z";
const usage = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0 };

interface Item {
  type: string;
  data: Record<string, unknown>;
}

function run(items: Item[], sessionId = "s1"): SessionView {
  return items
    .map((item, i) => ({ v: 1, session_id: sessionId, seq: i + 1, ...item }) as unknown as Envelope)
    .reduce(applyEnvelope, emptyView(sessionId));
}

const turn: Item[] = [
  { type: "user.message", data: { text: "hi", command: "", at: AT } },
  { type: "turn.started", data: { turn_id: "t1" } },
];

function tool(id: string, name: string): Item {
  return {
    type: "tool.started",
    data: { block_id: id, tool: name, row: { head: name, rest: "x", tail: "" }, parent_id: "" },
  };
}

const done: Item = {
  type: "turn.done",
  data: { status: "success", usage, context_percent: null, duration_ms: 1 },
};

function snapshot(...views: SessionView[]): AppSnapshot {
  return {
    sessions: Object.fromEntries(views.map((view) => [view.sessionId, view])),
    others: [],
    status: "open",
  };
}

test("a finished turn never blocks the window, whatever tools it ran", () => {
  const view = run([...turn, tool("b1", "Write"), done]);
  expect(unsavedWork(snapshot(view))).toBe(false);
});

test("a running turn blocks the unload", () => {
  expect(unsavedWork(snapshot(run(turn)))).toBe(true);
});

test("background agents block the unload after the turn ended, until they end", () => {
  const working = run([
    ...turn,
    done,
    { type: "background.changed", data: { agents: 1, shells: [] } },
  ]);
  expect(unsavedWork(snapshot(working))).toBe(true);
  const ended = run([
    ...turn,
    done,
    { type: "background.changed", data: { agents: 1, shells: [] } },
    { type: "background.changed", data: { agents: 0, shells: [] } },
  ]);
  expect(unsavedWork(snapshot(ended))).toBe(false);
});

test("a background command alone never blocks the window", () => {
  const shell = {
    block_id: "toolu_01",
    description: "npm run dev",
    started_at: "2026-12-07T09:14:03.120Z",
  };
  const view = run([
    ...turn,
    done,
    { type: "background.changed", data: { agents: 0, shells: [shell] } },
  ]);
  expect(unsavedWork(snapshot(view))).toBe(false);
});

test("an open card blocks the unload after the turn ended", () => {
  const view = run([
    ...turn,
    {
      type: "permission.requested",
      data: { tool_use_id: "u1", kind: "tool", tool: "Bash", summary: "ls", reason: "", agent: "" },
    },
    done,
  ]);
  // turn.done clears cards, so raise one after it: the user is still being asked.
  const waiting = applyEnvelope(view, {
    v: 1,
    session_id: "s1",
    seq: 99,
    type: "permission.requested",
    data: { tool_use_id: "u2", kind: "tool", tool: "Bash", summary: "ls", reason: "", agent: "" },
  } as unknown as Envelope);
  expect(waiting.cards).toHaveLength(1);
  expect(unsavedWork(snapshot(waiting))).toBe(true);
});

test("a session closed mid-turn stops blocking the window", () => {
  const running = run(turn);
  expect(unsavedWork(snapshot(running))).toBe(true);
  const closed = applyEnvelope(running, {
    v: 1,
    session_id: "s1",
    seq: 50,
    type: "session.closed",
    data: { reason: "browser_gone" },
  } as unknown as Envelope);
  expect(closed.turns.at(-1)?.status).toBe("running"); // the reducer leaves it as it was
  expect(unsavedWork(snapshot(closed))).toBe(false);
});

test("the retry review flags every file-writing tool as a write, MultiEdit included", () => {
  const view = run([
    ...turn,
    tool("b1", "Edit"),
    tool("b2", "MultiEdit"),
    tool("b3", "Read"),
    tool("b4", "Monitor"),
    done,
  ]);
  const turnRows = view.turns.at(-1);
  expect(turnRows).toBeDefined();
  const flags = retryFlags(turnRows as Turn).map((row) => `${row.tool}:${row.flag}`);
  expect(flags).toEqual(["Edit:write", "MultiEdit:write", "Read:null", "Monitor:write"]);
  expect(WRITE_TOOLS).toContain("MultiEdit");
});

test("one busy session among idle ones is enough", () => {
  const idle = run([...turn, done], "s1");
  const busy = run(turn, "s2");
  expect(unsavedWork(snapshot(idle, busy))).toBe(true);
  expect(unsavedWork(snapshot(idle))).toBe(false);
  expect(unsavedWork({ sessions: {}, others: [], status: "open" })).toBe(false);
});

test.each([
  ["working", false, true],
  ["waiting", false, true],
  ["idle", false, false],
  [null, false, false],
  ["working", true, false],
] as const)(
  "a terminal that is %s (ended: %s) blocks the unload: %s",
  (activity, ended, blocks) => {
    const row = { terminal_id: "t1", agent: "claude", activity, ended } as TerminalRow;
    expect(terminalAtWork([row])).toBe(blocks);
  },
);
