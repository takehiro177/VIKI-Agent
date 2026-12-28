// @vitest-environment node
/**
 * chatOutline.ts: one row per turn with a prompt, cached per finished turn so a streamed token
 * only rescans the running turn (AC-11).
 */
import { describe, expect, it } from "vitest";
import { chatOutline } from "./chatOutline";
import { emptyView, type SessionView, type ToolRowView, type Turn } from "./view";

const AT = "2026-12-07T09:00:00.000Z";

function row(id: string, tool: string, options: { done?: boolean; isError?: boolean } = {}) {
  const { done = true, isError = false } = options;
  const out: ToolRowView = {
    id,
    tool,
    row: { head: tool, rest: "x", tail: "" },
    done,
    isError,
    summary: "",
    preview: "",
  };
  return out;
}

function turn(id: string, overrides: Partial<Turn> = {}): Turn {
  return {
    id,
    user: { text: `prompt ${id}`, command: "", at: AT },
    blocks: [],
    status: "success",
    usage: null,
    durationMs: 0,
    history: false,
    ...overrides,
  };
}

function view(turns: Turn[], overrides: Partial<SessionView> = {}): SessionView {
  return { ...emptyView("s1"), info: null, turns, ...overrides };
}

describe("chatOutline rows", () => {
  it("lists one row per turn with a prompt, in order, skipping turns without one", () => {
    const outline = chatOutline(view([turn("a"), turn("b", { user: null }), turn("c")]));
    expect(outline.rows.map((r) => r.turnId)).toEqual(["a", "c"]);
    expect(outline.rows[0]).toEqual({
      turnId: "a",
      at: AT,
      text: "prompt a",
      changed: false,
      asked: false,
      live: false,
    });
  });

  it("takes the first non-blank line, cut, and rejoins the slash command", () => {
    const first = turn("a", {
      user: { text: "\n  \n  hello   world\nsecond", command: "", at: AT },
    });
    const cmd = turn("b", { user: { text: "arg", command: "/plan", at: AT } });
    const bare = turn("c", { user: { text: "", command: "/plan", at: AT } });
    const long = turn("d", { user: { text: "x".repeat(500), command: "", at: AT } });
    const outline = chatOutline(view([first, cmd, bare, long]));
    expect(outline.rows.map((r) => r.text.slice(0, 20))).toEqual([
      "hello world",
      "/plan arg",
      "/plan",
      "x".repeat(20),
    ]);
    expect(outline.rows[3]?.text.length).toBeLessThan(500);
  });

  it("gives an empty text for a blank prompt", () => {
    const blank = turn("a", { user: { text: "  \n ", command: "", at: AT } });
    expect(chatOutline(view([blank])).rows[0]?.text).toBe("");
  });
});

describe("chatOutline marks", () => {
  it("marks changed by main and subagent rows, not by a failed edit or a Read", () => {
    const main = turn("a", { blocks: [{ kind: "tools", id: "1", rows: [row("1", "Edit")] }] });
    const sub = turn("b", {
      blocks: [
        {
          kind: "routing",
          id: "r",
          agent: "w",
          model: "m",
          description: "",
          reason: "",
          status: "completed",
          tools: [row("2", "Write")],
        },
      ],
    });
    const failed = turn("c", {
      blocks: [{ kind: "tools", id: "3", rows: [row("3", "Edit", { isError: true })] }],
    });
    const open = turn("d", {
      blocks: [{ kind: "tools", id: "4", rows: [row("4", "Edit", { done: false })] }],
    });
    const read = turn("e", { blocks: [{ kind: "tools", id: "5", rows: [row("5", "Read")] }] });
    const outline = chatOutline(view([main, sub, failed, open, read]));
    expect(outline.rows.map((r) => r.changed)).toEqual([true, true, false, false, false]);
  });

  it("marks a request_user_input row as asked without a live card", () => {
    const ask = turn("a", {
      blocks: [{ kind: "tools", id: "1", rows: [row("1", "request_user_input")] }],
    });
    expect(chatOutline(view([ask])).rows[0]?.asked).toBe(true);
  });

  it("marks asked by the flag and by AskUserQuestion or ExitPlanMode rows", () => {
    const flagged = turn("a", { asked: true });
    const ask = turn("b", {
      blocks: [{ kind: "tools", id: "1", rows: [row("1", "AskUserQuestion")] }],
    });
    const plan = turn("c", {
      blocks: [{ kind: "tools", id: "2", rows: [row("2", "ExitPlanMode")] }],
    });
    const plain = turn("d");
    expect(chatOutline(view([flagged, ask, plan, plain])).rows.map((r) => r.asked)).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });

  it("marks only a running live turn as live", () => {
    const running = turn("b", { status: "running" });
    const historyRunning = turn("c", { status: "running", history: true });
    const outline = chatOutline(view([turn("a"), running, historyRunning]));
    expect(outline.rows.map((r) => r.live)).toEqual([false, true, false]);
  });
});

describe("chatOutline olderNotLoaded", () => {
  it("is true only when historyCursor is a string", () => {
    expect(chatOutline(view([turn("a")], { historyCursor: "c1" })).olderNotLoaded).toBe(true);
    expect(chatOutline(view([turn("a")], { historyCursor: null })).olderNotLoaded).toBe(false);
    expect(chatOutline(view([turn("a")], { historyCursor: undefined })).olderNotLoaded).toBe(false);
  });
});

describe("chatOutline cost (AC-11)", () => {
  /** A turn whose `blocks` reads are counted: a getter on the turn itself, so the count is the
   * number of times anything walked its blocks. */
  function counted(id: string, counter: { reads: number }): Turn {
    const t = turn(id);
    const blocks = [{ kind: "tools" as const, id: `b${id}`, rows: [row(id, "Edit")] }];
    Object.defineProperty(t, "blocks", {
      get() {
        counter.reads += 1;
        return blocks;
      },
      enumerable: true,
    });
    return t;
  }

  it("never rescans finished turns when only the last turn is replaced", () => {
    const counter = { reads: 0 };
    const finished = [counted("a", counter), counted("b", counter), counted("c", counter)];
    const first = chatOutline(view([...finished, turn("d", { status: "running" })]));
    const afterFirst = counter.reads;
    expect(afterFirst).toBeGreaterThan(0);
    const second = chatOutline(view([...finished, turn("d", { status: "running", asked: true })]));
    expect(counter.reads).toBe(afterFirst);
    expect(second.rows.map((r) => r.turnId)).toEqual(first.rows.map((r) => r.turnId));
    expect(second.rows[3]?.asked).toBe(true);
  });

  it("scans the running turn on every call", () => {
    const counter = { reads: 0 };
    const running = counted("a", counter);
    running.status = "running";
    const turns = [running];
    chatOutline(view(turns));
    const once = counter.reads;
    chatOutline(view([...turns]));
    expect(counter.reads).toBe(once * 2);
  });

  it("returns the same object when turns and cursor are unchanged", () => {
    const turns = [turn("a"), turn("b")];
    expect(chatOutline(view(turns))).toBe(chatOutline(view(turns)));
    expect(chatOutline(view(turns, { historyCursor: "c" }))).not.toBe(chatOutline(view(turns)));
  });

  it("reports (without bounding) a timing for 300 turns with a 100-row running turn", () => {
    const turns = Array.from({ length: 299 }, (_, i) => turn(`t${i}`));
    const rows = Array.from({ length: 100 }, (_, i) => row(`r${i}`, "Read"));
    const running = turn("run", {
      status: "running",
      blocks: [{ kind: "tools", id: "big", rows }],
    });
    chatOutline(view([...turns, running]));
    const start = performance.now();
    const runs = 200;
    for (let i = 0; i < runs; i++) chatOutline(view([...turns, { ...running }]));
    const perCall = (performance.now() - start) / runs;
    console.info(`chatOutline 300 turns, 100-row running turn: ${perCall.toFixed(4)} ms per call`);
    // A wall-clock bound flakes under load; the structural proof is the Proxy read count above.
    expect(Number.isFinite(perCall)).toBe(true);
  });
});
