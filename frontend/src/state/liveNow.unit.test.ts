// @vitest-environment node
/**
 * liveNow.ts: who is in Live now (membership by state, the on-screen pin, background agents), the
 * line sources and their cut, markup-looking text, kind and caption, `since`, and the groups,
 * order and places of `placeLiveNow`.
 */
import { describe, expect, it } from "vitest";
import type { OtherSession, PermissionRequestedData } from "../protocol";
import {
  chatLine,
  chatState,
  cutLine,
  finishedSinceShown,
  type HandedWork,
  LINE_CHARS,
  type LiveNowLookups,
  type LiveNowPlaces,
  type LiveNowRow,
  liveNowOf,
  type Pin,
  placeLiveNow,
  turnEnd,
} from "./liveNow";
import type { RunRequests } from "./runGroups";
import type { AppSnapshot } from "./store";
import {
  type Block,
  type Card,
  emptyView,
  type SessionView,
  type ToolRowView,
  type Turn,
} from "./view";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const D = "44444444-4444-4444-8444-444444444444";
const AT = "2026-11-29T09:00:00.000Z";
/** Later than every turn these tests finish, so a chat counts as seen unless a test says not. */
const SHOWN_LATER = Date.parse("2026-11-29T12:00:00.000Z");
const ERROR = { code: "internal", message: "boom", recoverable: false } as const;

function turn(overrides: Partial<Turn> = {}): Turn {
  return {
    id: "t1",
    user: { text: "go", command: "", at: AT },
    blocks: [],
    status: "success",
    usage: null,
    durationMs: 0,
    history: false,
    ...overrides,
  };
}

function text(value: string, done = true): Block {
  return { kind: "text", id: `x-${value.length}`, text: value, done };
}

function tool(head: string, rest: string, done: boolean): ToolRowView {
  return {
    id: `tool-${head}`,
    tool: head,
    row: { head, rest, tail: "" },
    done,
    isError: false,
    summary: "",
    preview: "",
  };
}

function permission(id: string, overrides: Partial<PermissionRequestedData> = {}): Card {
  return {
    kind: "permission",
    data: {
      tool_use_id: id,
      kind: "tool",
      tool: "Write",
      summary: "notes/plan.md",
      question: "",
      reason: "",
      agent: "",
      plan: "",
      ...overrides,
    },
    nativeRequest: null,
  };
}

function question(questionText: string): Card {
  return {
    kind: "question",
    data: {
      tool_use_id: "q1",
      questions: [{ header: "Pick", question: questionText, options: [], multi_select: false }],
    },
    nativeRequest: null,
  };
}

function view(id: string, overrides: Partial<SessionView> = {}): SessionView {
  return { ...emptyView(id), info: null, ...overrides };
}

function snapshot(views: SessionView[], others: OtherSession[] = []): AppSnapshot {
  return {
    sessions: Object.fromEntries(views.map((v) => [v.sessionId, v])),
    others,
    status: "open",
    live: { ids: new Set(views.map((v) => v.sessionId)), startedSince: new Set() },
  };
}

function lookups(overrides: Partial<LiveNowLookups> = {}): LiveNowLookups {
  return {
    titleOf: (id) => `Chat ${id.slice(0, 1)}`,
    botOf: () => null,
    routineOf: () => null,
    unreadOf: () => false,
    lastShownOf: () => SHOWN_LATER,
    shownTurnOf: () => null,
    onScreen: null,
    ...overrides,
  };
}

/** Never shown in this window, so a finished turn counts as unseen. */
const NEVER = lookups({ lastShownOf: () => null });

function only(sessions: ReturnType<typeof liveNowOf>) {
  expect(sessions).toHaveLength(1);
  return sessions[0] as (typeof sessions)[number];
}

function states(app: AppSnapshot, using = lookups(), pin: Pin | null = null) {
  return liveNowOf(app, using, pin).map((s) => [s.sessionId, s.state]);
}

describe("membership", () => {
  it("shows an open permission, plan or question card as Needs you", () => {
    for (const card of [permission("p1"), permission("p2", { kind: "plan" }), question("Which?")]) {
      const sessions = liveNowOf(snapshot([view(A, { cards: [card] })]), lookups(), null);
      expect(only(sessions).state).toBe("needs");
    }
  });

  it("shows a running turn as Working", () => {
    const running = view(A, { turns: [turn({ status: "running" })] });
    expect(only(liveNowOf(snapshot([running]), lookups(), null)).state).toBe("working");
  });

  it("shows a start or crash error as Failed, seen or not", () => {
    expect(only(liveNowOf(snapshot([view(A, { error: ERROR })]), lookups(), null)).state).toBe(
      "failed",
    );
  });

  it("shows a last turn that ended in error as Failed until it has been seen", () => {
    // Started 09:00, ran a minute: failed 09:01.
    const failedTurn = view(A, { turns: [turn({ status: "error", durationMs: 60_000 })] });
    const shownAt = (iso: string) => lookups({ lastShownOf: () => Date.parse(iso) });
    expect(
      only(liveNowOf(snapshot([failedTurn]), shownAt("2026-11-29T09:00:30.000Z"), null)).state,
    ).toBe("failed");
    expect(liveNowOf(snapshot([failedTurn]), shownAt("2026-11-29T09:02:00.000Z"), null)).toEqual(
      [],
    );
    expect(only(liveNowOf(snapshot([failedTurn]), NEVER, null)).state).toBe("failed");
  });

  it("shows a turn that finished after the chat was last shown as Done, and one seen since not at all", () => {
    const finished = view(A, { turns: [turn({ status: "success", durationMs: 60_000 })] });
    const shownAt = (iso: string) => lookups({ lastShownOf: () => Date.parse(iso) });
    expect(
      only(liveNowOf(snapshot([finished]), shownAt("2026-11-29T09:00:30.000Z"), null)).state,
    ).toBe("done");
    expect(liveNowOf(snapshot([finished]), shownAt("2026-11-29T09:02:00.000Z"), null)).toEqual([]);
  });

  it("shows a finished turn as Done when the chat was never shown in this window", () => {
    const finished = view(A, { turns: [turn({ status: "success", durationMs: 60_000 })] });
    expect(only(liveNowOf(snapshot([finished]), NEVER, null)).state).toBe("done");
    const noEnd = view(A, { turns: [turn({ status: "success", user: null })] });
    expect(only(liveNowOf(snapshot([noEnd]), NEVER, null)).state).toBe("done");
    // A turn read from history finished before this window could show it.
    const old = view(A, { turns: [turn({ status: "success", history: true, durationMs: 5 })] });
    expect(liveNowOf(snapshot([old]), NEVER, null)).toEqual([]);
  });

  it("shows the turn Claude Code started by itself until that turn has been on screen", () => {
    // Its background agents ended while the user was in another chat: no prompt, so no known end.
    for (const [status, state] of [
      ["success", "done"],
      ["error", "failed"],
    ] as const) {
      const answered = view(A, {
        turns: [
          turn({ id: "t1", status: "success", durationMs: 60_000 }),
          turn({ id: "t2", status, user: null, durationMs: 5_000 }),
        ],
      });
      const shown = (id: string | null) => lookups({ shownTurnOf: () => id });
      expect(only(liveNowOf(snapshot([answered]), shown("t1"), null)).state).toBe(state);
      expect(only(liveNowOf(snapshot([answered]), shown(null), null)).state).toBe(state);
      expect(liveNowOf(snapshot([answered]), shown("t2"), null)).toEqual([]);
    }
  });

  it("never shows the chat on screen as Done or as a failed turn, unread or not", () => {
    const onScreen = lookups({ onScreen: A, lastShownOf: () => null, unreadOf: () => true });
    const finished = view(A, { turns: [turn({ status: "success", durationMs: 60_000 })] });
    expect(liveNowOf(snapshot([finished]), onScreen, null)).toEqual([]);
    const failed = view(A, { turns: [turn({ status: "error", durationMs: 60_000 })] });
    expect(liveNowOf(snapshot([failed]), onScreen, null)).toEqual([]);
  });

  it("still shows a finished chat marked unread as Done after it was seen", () => {
    const finished = view(A, { turns: [turn({ status: "success", durationMs: 60_000 })] });
    expect(
      only(liveNowOf(snapshot([finished]), lookups({ unreadOf: () => true }), null)).state,
    ).toBe("done");
    expect(liveNowOf(snapshot([finished]), lookups(), null)).toEqual([]);
  });

  it("leaves out an idle chat: no turn, or a cancelled one, unread or not", () => {
    expect(liveNowOf(snapshot([view(A)]), lookups(), null)).toEqual([]);
    const cancelled = view(A, { turns: [turn({ status: "cancelled" })] });
    expect(liveNowOf(snapshot([cancelled]), lookups({ unreadOf: () => true }), null)).toEqual([]);
  });

  it("applies the rules in order: a card beats a running turn, which beats an error", () => {
    const all = view(A, {
      cards: [permission("p1")],
      turns: [turn({ status: "running" })],
      error: ERROR,
    });
    expect(only(liveNowOf(snapshot([all]), lookups({ unreadOf: () => true }), null)).state).toBe(
      "needs",
    );
    const runningWithError = view(A, { turns: [turn({ status: "running" })], error: ERROR });
    expect(only(liveNowOf(snapshot([runningWithError]), lookups(), null)).state).toBe("working");
    const failedUnread = view(A, { turns: [turn({ status: "success" })], error: ERROR });
    expect(
      only(liveNowOf(snapshot([failedUnread]), lookups({ unreadOf: () => true }), null)).state,
    ).toBe("failed");
  });

  it("leaves out a closed session, one the live list does not name and one with no view", () => {
    const app: AppSnapshot = {
      sessions: {
        [A]: view(A, { closed: true, error: ERROR }),
        [B]: view(B, { error: ERROR }),
        [C]: view(C, { error: ERROR }),
      },
      others: [],
      status: "open",
      live: { ids: new Set([A, B, D]), startedSince: new Set() },
    };
    expect(liveNowOf(app, lookups(), null).map((s) => s.sessionId)).toEqual([B]);
  });

  it("takes a session whose start came after the last live list", () => {
    const app: AppSnapshot = {
      sessions: { [A]: view(A, { error: ERROR }) },
      others: [],
      status: "open",
      live: { ids: new Set(), startedSince: new Set([A]) },
    };
    expect(only(liveNowOf(app, lookups(), null)).sessionId).toBe(A);
  });

  it("takes a session that asks before the live list names it", () => {
    const app: AppSnapshot = {
      sessions: { [A]: view(A, { cards: [permission("p1")] }), [B]: view(B, { error: ERROR }) },
      others: [],
      status: "open",
      live: { ids: new Set(), startedSince: new Set() },
    };
    expect(states(app)).toEqual([[A, "needs"]]);
  });

  it("leaves out a session another process holds, which its list row marks as live elsewhere", () => {
    const others: OtherSession[] = [
      { session_id: B, entrypoint: "cli", pid: 7, title: "Terminal work" },
      { session_id: A, entrypoint: "cli", pid: 8, title: "Duplicate" },
    ];
    const app = snapshot([view(A, { turns: [turn({ status: "running" })] })], others);
    expect(states(app)).toEqual([[A, "working"]]);
  });
});

describe("background agents", () => {
  const settled = (background: number | undefined) =>
    view(A, {
      turns: [turn({ status: "success", durationMs: 60_000 })],
      ...(background === undefined ? {} : { background }),
    });

  it("shows a chat whose turn is over but whose background agents still run as Working", () => {
    expect(states(snapshot([settled(2)]))).toEqual([[A, "working"]]);
    // Unseen, it would be Done without them.
    expect(states(snapshot([settled(1)]), NEVER)).toEqual([[A, "working"]]);
    expect(states(snapshot([settled(0)]), NEVER)).toEqual([[A, "done"]]);
    expect(states(snapshot([settled(undefined)]))).toEqual([]);
  });

  it("says how many agents run, as the line", () => {
    expect(only(liveNowOf(snapshot([settled(1)]), lookups(), null)).line).toBe(
      "1 background agent running",
    );
    expect(only(liveNowOf(snapshot([settled(3)]), lookups(), null)).line).toBe(
      "3 background agents running",
    );
  });

  it("keeps the running tool as the line when the turn runs too", () => {
    const running = view(A, {
      background: 2,
      turns: [
        turn({
          status: "running",
          blocks: [{ kind: "tools", id: "g", rows: [tool("Edit", "src/x.ts", false)] }],
        }),
      ],
    });
    expect(only(liveNowOf(snapshot([running]), lookups(), null)).line).toBe("Edit src/x.ts …");
  });

  it("is not stoppable by a turn that is over", () => {
    expect(only(liveNowOf(snapshot([settled(1)]), lookups(), null)).stoppable).toBe(false);
    const running = view(A, { turns: [turn({ status: "running" })] });
    expect(only(liveNowOf(snapshot([running]), lookups(), null)).stoppable).toBe(true);
  });

  it("leaves a waiting card as Needs you even while background agents run", () => {
    const withCard = view(A, { background: 1, cards: [permission("p1")] });
    expect(states(snapshot([withCard]))).toEqual([[A, "needs"]]);
  });
});

describe("handed-over work", () => {
  const codex = { agent: "codex" as const, title: "Add settings tests" };
  const claude = { agent: "claude" as const, title: "Write the docs" };
  const handing = (...work: HandedWork[]) =>
    lookups({ handingOf: () => work.length > 0, workOf: () => work });
  const over = (overrides: Partial<Turn> = {}) =>
    turn({ durationMs: 60_000, blocks: [text("I asked Codex.")], ...overrides });
  const lineOf = (chat: SessionView, using: LiveNowLookups) =>
    only(liveNowOf(snapshot([chat]), using, null)).line;

  it("keeps the asking chat under Working once its own reply is over, and without a process", () => {
    const chat = view(A, { turns: [over()] });
    const idle = { ...snapshot([chat]), live: { ids: new Set<string>(), startedSince: new Set() } };
    expect(states(idle as AppSnapshot, handing(codex))).toEqual([[A, "working"]]);
    expect(states(idle as AppSnapshot)).toEqual([]);
  });

  it("says who works on what, or how many are at work", () => {
    const chat = view(A, { turns: [over()] });
    expect(lineOf(chat, handing(codex))).toBe("Codex works on Add settings tests");
    expect(lineOf(chat, handing(codex, claude))).toBe("2 agents at work");
    // The chat's own background agents work too.
    expect(lineOf({ ...chat, background: 1 }, handing(codex))).toBe("2 agents at work");
    const thinking = view(A, { turns: [turn({ status: "running" })] });
    expect(lineOf(thinking, handing(codex))).toBe("Codex works on Add settings tests");
    // One that waits for the user is not at work, whatever the others do.
    expect(lineOf(chat, handing({ ...codex, needs: true }))).toBe("Codex needs you");
    expect(lineOf(chat, handing(claude, { ...codex, needs: true }))).toBe("Codex needs you");
  });

  it("lets the chat's own card, error and running tool speak first, and its wait", () => {
    const running = (block: Block) =>
      view(A, { turns: [turn({ status: "running", blocks: [block] })] });
    const using = handing(codex);
    const edit: Block = { kind: "tools", id: "g", rows: [tool("Edit", "src/x.ts", false)] };
    expect(lineOf(running(edit), using)).toBe("Edit src/x.ts …");
    expect(lineOf(view(A, { cards: [question("Which file?")] }), using)).toBe("Which file?");
    expect(lineOf(view(A, { turns: [over()], error: ERROR }), using)).toBe("boom");
    const failure: Block = {
      kind: "notice",
      id: "n",
      tone: "error",
      subject: "overloaded",
      detail: "Overloaded. Try again.",
    };
    const failed = view(A, { turns: [over({ status: "error", blocks: [failure] })] });
    expect(lineOf(failed, using)).toBe("Overloaded. Try again.");
    const wait: Block = { kind: "handback", id: "w", done: false, states: [] };
    expect(lineOf(running(wait), using)).toBe("Waiting for the other agent");
  });

  it("then says what the chat itself says", () => {
    const chat = view(A, { turns: [over()] });
    expect(states(snapshot([chat]), NEVER)).toEqual([[A, "done"]]);
    expect(lineOf(chat, NEVER)).toBe("I asked Codex.");
  });
});

describe("the pin", () => {
  const finished = view(A, { turns: [turn({ status: "success", durationMs: 60_000 })] });

  it("keeps a chat that was in Live now when it came on screen, as Ready once it is idle", () => {
    const onScreen = lookups({ onScreen: A, lastShownOf: () => null });
    const pin: Pin = { sessionId: A, live: true };
    expect(liveNowOf(snapshot([finished]), onScreen, null)).toEqual([]);
    const kept = only(liveNowOf(snapshot([finished]), onScreen, pin));
    expect(kept.state).toBe("ready");
    expect(kept.since).toBe("2026-11-29T09:01:00.000Z");
    expect(kept.line).toBe("");
  });

  it("keeps a pinned row's own state while it has one", () => {
    const pin: Pin = { sessionId: A, live: true };
    const running = view(A, { turns: [turn({ status: "running" })] });
    expect(states(snapshot([running]), lookups({ onScreen: A }), pin)).toEqual([[A, "working"]]);
    expect(states(snapshot([finished]), NEVER, pin)).toEqual([[A, "done"]]);
  });

  it("leaves a chat that was not in Live now out while it works or is done", () => {
    const pin: Pin = { sessionId: A, live: false };
    const running = view(A, { turns: [turn({ status: "running" })] });
    expect(liveNowOf(snapshot([running]), lookups({ onScreen: A }), pin)).toEqual([]);
    expect(liveNowOf(snapshot([finished]), NEVER, pin)).toEqual([]);
  });

  it("lists that chat all the same once it needs the user or failed", () => {
    const pin: Pin = { sessionId: A, live: false };
    const onScreen = lookups({ onScreen: A });
    const needs = view(A, { cards: [permission("p1")] });
    expect(states(snapshot([needs]), onScreen, pin)).toEqual([[A, "needs"]]);
    expect(states(snapshot([view(A, { error: ERROR })]), onScreen, pin)).toEqual([[A, "failed"]]);
  });

  it("only changes the pinned chat", () => {
    const pin: Pin = { sessionId: B, live: false };
    const app = snapshot([
      view(A, { turns: [turn({ status: "running" })] }),
      view(B, { turns: [turn({ status: "running" })] }),
    ]);
    expect(states(app, lookups(), pin)).toEqual([[A, "working"]]);
    const live: Pin = { sessionId: B, live: true };
    expect(states(snapshot([view(A), view(B)]), lookups(), live)).toEqual([[B, "ready"]]);
  });

  it("does not bring back a closed session or one the live list does not name", () => {
    const pin: Pin = { sessionId: A, live: true };
    expect(liveNowOf(snapshot([view(A, { closed: true })]), lookups(), pin)).toEqual([]);
    const unlisted: AppSnapshot = {
      sessions: { [A]: view(A) },
      others: [],
      status: "open",
      live: { ids: new Set(), startedSince: new Set() },
    };
    expect(liveNowOf(unlisted, lookups(), pin)).toEqual([]);
  });
});

describe("kind and caption", () => {
  const app = () => snapshot([view(A, { error: ERROR })]);

  it("is a plain chat with its folder as the caption, or none", () => {
    const withFolder = only(liveNowOf(app(), lookups({ folderOf: () => "viki-agent" }), null));
    expect(withFolder).toMatchObject({ kind: "chat", caption: "viki-agent", title: "Chat 1" });
    expect(only(liveNowOf(app(), lookups(), null)).caption).toBe("");
  });

  it("is a handed-over chat with the chat that asked as the caption, before its folder", () => {
    const using = lookups({ folderOf: () => "viki-agent", askerOf: () => "Fix the settings page" });
    expect(only(liveNowOf(app(), using, null)).caption).toBe("for Fix the settings page");
    const unknown = lookups({ folderOf: () => "viki-agent", askerOf: () => null });
    expect(only(liveNowOf(app(), unknown, null)).caption).toBe("viki-agent");
  });

  it("is a Bot with its name as the caption", () => {
    const row = only(liveNowOf(app(), lookups({ botOf: () => ({ name: "Ops" }) }), null));
    expect(row).toMatchObject({ kind: "bot", caption: "Ops" });
  });

  it("is a routine with its name as the caption, and a routine match beats a Bot", () => {
    const row = only(
      liveNowOf(
        app(),
        lookups({ botOf: () => ({ name: "Ops" }), routineOf: () => "Morning brief" }),
        null,
      ),
    );
    expect(row).toMatchObject({ kind: "routine", caption: "Morning brief" });
  });

  it("carries the session id", () => {
    expect(only(liveNowOf(app(), lookups(), null)).sessionId).toBe(A);
  });
});

describe("the line", () => {
  it("words a waiting tool card as Running work does, with how many more wait", () => {
    const one = liveNowOf(snapshot([view(A, { cards: [permission("p1")] })]), lookups(), null);
    expect(only(one).line).toBe("Wants to write notes/plan.md");
    const two = liveNowOf(
      snapshot([view(A, { cards: [permission("p1"), permission("p2", { tool: "Bash" })] })]),
      lookups(),
      null,
    );
    expect(only(two).line).toBe("Wants to write notes/plan.md (+1 more)");
  });

  it.each([
    [
      "a Codex command, whose summary is its folder",
      { tool: "Codex command", summary: "C:/repo", host_command: "npm test" },
      "Wants to run npm test",
    ],
    [
      "an MCP tool",
      { tool: "mcp__github__create_pull_request", summary: "" },
      "Wants to use github · create_pull_request",
    ],
    [
      "work to hand over, by its title",
      { tool: "Hand over", summary: "Add settings tests\nCover each field.\nModel: gpt-x" },
      "Wants to hand over Add settings tests",
    ],
    [
      "a check to ask for, by its title",
      { tool: "Ask for a check", summary: "Parser change\nCheck parser.py." },
      "Wants to ask for a check: Parser change",
    ],
    ["a tool with no summary", { tool: "Write", summary: "" }, "Waiting for your approval"],
  ])("words %s", (_name, request, line) => {
    const app = snapshot([view(A, { cards: [permission("p1", request)] })]);
    expect(only(liveNowOf(app, lookups(), null)).line).toBe(line);
  });

  it("names a plan by its heading", () => {
    const plan = permission("p1", { kind: "plan", plan: "Intro\n\n## Move the list  \n\n- one" });
    const app = snapshot([view(A, { cards: [plan] })]);
    expect(only(liveNowOf(app, lookups(), null)).line).toBe("Approve the plan: Move the list");
  });

  it("names a plan card and shows a question's own text", () => {
    const plan = liveNowOf(
      snapshot([view(A, { cards: [permission("p1", { kind: "plan" })] })]),
      lookups(),
      null,
    );
    expect(only(plan).line).toBe("Waiting for plan approval");
    const asked = liveNowOf(
      snapshot([view(A, { cards: [question("Which folder?")] })]),
      lookups(),
      null,
    );
    expect(only(asked).line).toBe("Which folder?");
  });

  it("shows the running turn's newest tool, its head and target, with … until it is done", () => {
    const running = (row: ToolRowView) =>
      view(A, {
        turns: [
          turn({
            status: "running",
            blocks: [{ kind: "tools", id: row.id, rows: [tool("Read", "a.md", true), row] }],
          }),
        ],
      });
    expect(
      only(liveNowOf(snapshot([running(tool("Edit", "src/x.ts", false))]), lookups(), null)).line,
    ).toBe("Edit src/x.ts …");
    expect(only(liveNowOf(snapshot([running(tool("Grep", "", true))]), lookups(), null)).line).toBe(
      "Grep",
    );
  });

  it("shows a running subagent's newest tool", () => {
    const routing: Block = {
      kind: "routing",
      id: "r1",
      agent: "researcher",
      model: "",
      description: "",
      reason: "",
      status: "running",
      tools: [tool("WebFetch", "example.com", false)],
    };
    const sessions = liveNowOf(
      snapshot([view(A, { turns: [turn({ status: "running", blocks: [routing] })] })]),
      lookups(),
      null,
    );
    expect(only(sessions).line).toBe("WebFetch example.com …");
  });

  it("says Thinking or Writing while a turn runs with no tool", () => {
    const thinking: Block = { kind: "thinking", id: "k", text: "", done: false, durationMs: null };
    const think = view(A, { turns: [turn({ status: "running", blocks: [thinking] })] });
    expect(only(liveNowOf(snapshot([think]), lookups(), null)).line).toBe("Thinking");
    const write = view(A, { turns: [turn({ status: "running", blocks: [text("Draft", false)] })] });
    expect(only(liveNowOf(snapshot([write]), lookups(), null)).line).toBe("Writing");
  });

  it("falls back to the newest finished assistant text, skipping VIKI directive lines", () => {
    const finished = view(A, {
      turns: [
        turn({ id: "t1", blocks: [text("Older answer")] }),
        turn({ id: "t2", blocks: [text("Newer answer"), text("VIKI_DONE")] }),
      ],
    });
    expect(only(liveNowOf(snapshot([finished]), NEVER, null)).line).toBe("Newer answer");
    const directiveOnly = view(A, {
      turns: [
        turn({ id: "t1", blocks: [text("First")] }),
        turn({ id: "t2", blocks: [text("VIKI_DONE")] }),
      ],
    });
    expect(only(liveNowOf(snapshot([directiveOnly]), NEVER, null)).line).toBe("First");
    const pin: Pin = { sessionId: A, live: true };
    expect(only(liveNowOf(snapshot([view(A)]), lookups(), pin)).line).toBe("");
  });

  it("says why a chat failed: a start or crash error's message, flattened and cut", () => {
    const message = `Claude Code could not start:
  ${"the CLI is missing ".repeat(10)}`;
    const failed = view(A, {
      error: { code: "internal", message, recoverable: false },
      turns: [turn({ blocks: [text("An earlier answer")] })],
    });
    const row = only(liveNowOf(snapshot([failed]), lookups(), null));
    expect(row.state).toBe("failed");
    expect(row.line).toBe(cutLine(message));
    expect(row.line.startsWith("Claude Code could not start: the CLI")).toBe(true);
    expect(Array.from(row.line)).toHaveLength(LINE_CHARS);
    const markup = view(A, {
      error: { code: "internal", message: "<b>bad</b>", recoverable: false },
    });
    expect(only(liveNowOf(snapshot([markup]), lookups(), null)).line).toBe("<b>bad</b>");
  });

  it("keeps a failed turn's derived line, or its error text when that line would be empty", () => {
    const errorNotice: Block = {
      kind: "notice",
      id: "e1",
      tone: "error",
      subject: "rate_limited",
      detail: "Usage limit reached",
    };
    const withText = view(A, {
      turns: [turn({ status: "error", blocks: [text("Partial answer"), errorNotice] })],
    });
    expect(only(liveNowOf(snapshot([withText]), NEVER, null)).line).toBe("Partial answer");
    const bare = view(A, { turns: [turn({ status: "error", blocks: [errorNotice] })] });
    expect(only(liveNowOf(snapshot([bare]), NEVER, null)).line).toBe("Usage limit reached");
    const codeOnly = view(A, {
      turns: [turn({ status: "error", blocks: [{ ...errorNotice, detail: "" }] })],
    });
    expect(only(liveNowOf(snapshot([codeOnly]), NEVER, null)).line).toBe("rate_limited");
    const nothing = view(A, { turns: [turn({ status: "error" })] });
    expect(only(liveNowOf(snapshot([nothing]), NEVER, null)).line).toBe("");
  });

  it("puts a failed last turn's own error before an older turn's reply", () => {
    const errorNotice: Block = {
      kind: "notice",
      id: "e1",
      tone: "error",
      subject: "rate_limited",
      detail: "Usage limit reached",
    };
    const failedLast = view(A, {
      turns: [
        turn({ id: "t1", blocks: [text("Older answer")] }),
        turn({ id: "t2", status: "error", blocks: [errorNotice] }),
      ],
    });
    expect(only(liveNowOf(snapshot([failedLast]), NEVER, null)).line).toBe("Usage limit reached");
    // A failed last turn with no words of its own still falls back to an older turn's reply.
    const silent = view(A, {
      turns: [
        turn({ id: "t1", blocks: [text("Older answer")] }),
        turn({ id: "t2", status: "error" }),
      ],
    });
    expect(only(liveNowOf(snapshot([silent]), NEVER, null)).line).toBe("Older answer");
  });

  it("cuts a long line at LINE_CHARS with an ellipsis, on one line", () => {
    expect(cutLine("a\n  b\tc")).toBe("a b c");
    const long = "x".repeat(LINE_CHARS + 30);
    const cut = cutLine(long);
    expect(Array.from(cut)).toHaveLength(LINE_CHARS);
    expect(cut.endsWith("…")).toBe(true);
    expect(cutLine("y".repeat(LINE_CHARS))).toBe("y".repeat(LINE_CHARS));
    // A cut never splits a surrogate pair.
    const emoji = "😀".repeat(LINE_CHARS + 1);
    expect(Array.from(cutLine(emoji))).toEqual([...Array(LINE_CHARS - 1).fill("😀"), "…"]);
    const finished = view(A, { turns: [turn({ blocks: [text(`${"word ".repeat(60)}end`)] })] });
    expect(Array.from(only(liveNowOf(snapshot([finished]), NEVER, null)).line)).toHaveLength(
      LINE_CHARS,
    );
  });

  it("keeps HTML-looking text as plain characters and drops markdown marks", () => {
    const markup = '<img src=x onerror="alert(1)"> **bold** [link](javascript:alert(1))';
    const sessions = liveNowOf(
      snapshot([view(A, { turns: [turn({ blocks: [text(markup)] })] })]),
      NEVER,
      null,
    );
    // The tag stays literal text (nothing renders it); emphasis and the link's markup go, so the
    // line reads as the chat shows it and the link's target never reaches the line.
    expect(only(sessions).line).toBe('<img src=x onerror="alert(1)"> bold link');
  });
});

describe("since", () => {
  it("is the running turn's start, the card's raise time, or the end of a finished turn", () => {
    const running = liveNowOf(
      snapshot([view(A, { turns: [turn({ status: "running" })] })]),
      lookups(),
      null,
    );
    expect(only(running).since).toBe(AT);
    const requests: RunRequests = new Map([
      [A, new Map([["p1", { run: null, raisedAt: Date.parse("2026-11-29T09:05:00.000Z") }]])],
    ]);
    const waiting = liveNowOf(
      snapshot([view(A, { cards: [permission("p1")] })]),
      lookups({ requests }),
      null,
    );
    expect(only(waiting).since).toBe("2026-11-29T09:05:00.000Z");
    const done = liveNowOf(
      snapshot([view(A, { turns: [turn({ durationMs: 60_000 })] })]),
      lookups({ unreadOf: () => true }),
      null,
    );
    expect(only(done).since).toBe("2026-11-29T09:01:00.000Z");
  });

  it("is left out when the window cannot tell", () => {
    for (const v of [
      view(A, { cards: [permission("p1")] }),
      view(A, { error: ERROR }),
      view(A, { turns: [turn({ status: "running", user: null })] }),
      view(A, { turns: [turn({ history: true, durationMs: 5 })] }),
    ]) {
      const sessions = liveNowOf(snapshot([v]), lookups({ unreadOf: () => true }), null);
      expect(only(sessions)).not.toHaveProperty("since");
    }
  });
});

describe("chatState", () => {
  const seen = (overrides: Partial<Parameters<typeof chatState>[1]> = {}) => ({
    onScreen: null,
    unreadOf: () => false,
    lastShownOf: () => SHOWN_LATER,
    shownTurnOf: () => null,
    ...overrides,
  });
  const never = seen({ lastShownOf: () => null });

  it("says needs for an open card, ahead of every other state", () => {
    const running = turn({ status: "running" });
    expect(chatState(view(A, { cards: [permission("p1")], turns: [running] }), seen())).toBe(
      "needs",
    );
  });

  it("says working for a running turn and for background agents alone", () => {
    expect(chatState(view(A, { turns: [turn({ status: "running" })] }), seen())).toBe("working");
    expect(chatState(view(A, { turns: [turn()], background: 2 }), seen())).toBe("working");
  });

  it("says failed for a start or crash error and for an unseen error turn only", () => {
    expect(chatState(view(A, { error: ERROR }), seen())).toBe("failed");
    const errored = view(A, { turns: [turn({ status: "error", durationMs: 60_000 })] });
    expect(chatState(errored, never)).toBe("failed");
    expect(chatState(errored, seen())).toBeNull();
  });

  it("says done for an unseen success and null for a seen one", () => {
    const finished = view(A, { turns: [turn({ durationMs: 60_000 })] });
    expect(chatState(finished, never)).toBe("done");
    expect(chatState(finished, seen({ unreadOf: () => true }))).toBe("done");
    expect(chatState(finished, seen())).toBeNull();
  });

  it("says null for the chat on screen, however its last turn ended", () => {
    const onScreen = seen({ onScreen: A, lastShownOf: () => null, unreadOf: () => true });
    expect(chatState(view(A, { turns: [turn()] }), onScreen)).toBeNull();
    expect(chatState(view(A, { turns: [turn({ status: "error" })] }), onScreen)).toBeNull();
  });

  it("never says ready, which only the pin gives", () => {
    expect(chatState(view(A), seen())).toBeNull();
  });
});

type Item = Pick<LiveNowRow, "key" | "kind" | "state" | "title" | "since">;

const item = (key: string, over: Partial<Item> = {}): Item => ({
  key,
  kind: "chat",
  state: "needs",
  title: key,
  ...over,
});

const iso = (ms: number) => new Date(ms).toISOString();
const T = Date.parse(AT);
const NONE: LiveNowPlaces = new Map();

/** Each group's name followed by its keys, top to bottom. */
const drawnKeys = (placed: ReturnType<typeof placeLiveNow<Item>>) =>
  placed.groups.map(({ group, rows }) => [group, ...rows.map((row) => row.key)]);

describe("placeLiveNow", () => {
  it.each([
    ["needs", "chat", "needs"],
    ["failed", "chat", "needs"],
    ["working", "chat", "working"],
    ["done", "chat", "done"],
    ["ready", "chat", "done"],
    ["ready", "terminal", "idle"],
    ["needs", "terminal", "needs"],
    ["needs", "card", "needs"],
  ] as const)("puts a %s %s under %s", (state, kind, group) => {
    const placed = placeLiveNow([item("a", { state, kind })], NONE, T);
    expect(drawnKeys(placed)).toEqual([[group, "a"]]);
  });

  it("lists the groups in the order they are read, and only those with rows", () => {
    const placed = placeLiveNow(
      [
        item("t", { kind: "terminal", state: "ready" }),
        item("w", { state: "working" }),
        item("d", { state: "done" }),
        item("n"),
      ],
      NONE,
      T,
    );
    expect(drawnKeys(placed)).toEqual([
      ["needs", "n"],
      ["done", "d"],
      ["working", "w"],
      ["idle", "t"],
    ]);
  });

  it("puts the longest first in a group, ties by title and then key", () => {
    const placed = placeLiveNow(
      [
        item("new", { since: iso(T - 1000) }),
        item("b", { since: iso(T - 5000), title: "Same" }),
        item("a", { since: iso(T - 5000), title: "Same" }),
        item("first", { since: iso(T - 5000), title: "Able" }),
        item("old", { since: iso(T - 9000) }),
      ],
      NONE,
      T,
    );
    expect(drawnKeys(placed)).toEqual([["needs", "old", "first", "a", "b", "new"]]);
  });

  it("orders idle terminals by title and gives them no time", () => {
    const terminal = (key: string, since: number) =>
      item(key, { kind: "terminal", state: "ready", since: iso(since) });
    const placed = placeLiveNow([terminal("b", T - 9000), terminal("a", T - 1000)], NONE, T);
    expect(drawnKeys(placed)).toEqual([["idle", "a", "b"]]);
    for (const row of placed.groups[0]?.rows ?? []) expect(row).not.toHaveProperty("since");
  });

  const sinceOfFirst = (placed: ReturnType<typeof placeLiveNow<Item>>) =>
    placed.groups[0]?.rows[0]?.since;

  it("gives a row with no time the window's clock and takes its own time once when earlier", () => {
    const first = placeLiveNow([item("a")], NONE, T);
    expect(sinceOfFirst(first)).toBe(iso(T));
    const later = placeLiveNow([item("a")], first.places, T + 5000);
    expect(sinceOfFirst(later)).toBe(iso(T));
    const known = placeLiveNow([item("a", { since: iso(T - 3000) })], later.places, T + 6000);
    expect(sinceOfFirst(known)).toBe(iso(T - 3000));
    for (const since of [iso(T - 8000), iso(T + 2000)]) {
      expect(sinceOfFirst(placeLiveNow([item("a", { since })], known.places, T + 7000))).toBe(
        iso(T - 3000),
      );
    }
  });

  it("does not take an own time later than when the row was first seen", () => {
    const first = placeLiveNow([item("a")], NONE, T);
    const next = placeLiveNow([item("a", { since: iso(T + 2000) })], first.places, T + 5000);
    expect(sinceOfFirst(next)).toBe(iso(T));
  });

  it("keeps a row's place when one of its two cards is answered", () => {
    const rows = (since: number) => [
      item("a", { since: iso(since) }),
      item("b", { since: iso(T - 5000) }),
    ];
    const first = placeLiveNow(rows(T - 9000), NONE, T);
    const answered = placeLiveNow(rows(T - 1000), first.places, T + 1000);
    expect(drawnKeys(answered)).toEqual([["needs", "a", "b"]]);
    expect(sinceOfFirst(answered)).toBe(iso(T - 9000));
  });

  it("gives a new time on a change of group", () => {
    const working = placeLiveNow([item("a", { state: "working", since: iso(T - 9000) })], NONE, T);
    const done = placeLiveNow([item("a", { state: "done" })], working.places, T + 4000);
    expect(sinceOfFirst(done)).toBe(iso(T + 4000));
  });

  it("cuts a time in the future to now", () => {
    const placed = placeLiveNow([item("a", { since: iso(T + 60_000) })], NONE, T);
    expect(sinceOfFirst(placed)).toBe(iso(T));
  });

  it("keeps a Failed row under Needs you when it becomes Ready, until it works again", () => {
    const failed = placeLiveNow([item("a", { state: "failed" })], NONE, T);
    const opened = placeLiveNow([item("a", { state: "ready" })], failed.places, T + 1000);
    expect(drawnKeys(opened)).toEqual([["needs", "a"]]);
    expect(opened.groups[0]?.rows[0]?.state).toBe("failed");
    expect(opened.attention).toBe(1);
    const working = placeLiveNow([item("a", { state: "working" })], opened.places, T + 2000);
    expect(drawnKeys(working)).toEqual([["working", "a"]]);
    expect(working.attention).toBe(0);
  });

  it("counts the rows under Needs you", () => {
    const rows = [item("1"), item("2", { state: "failed" }), item("3", { state: "done" })];
    expect(placeLiveNow(rows, NONE, T).attention).toBe(2);
    expect(placeLiveNow(rows.slice(2), NONE, T).attention).toBe(0);
    expect(placeLiveNow([], NONE, T).attention).toBe(0);
  });

  it("never reorders rows that stay in their group, over random histories", () => {
    for (let seed = 1; seed <= 200; seed++) randomHistory(seed);
  });
});

/** A small seeded generator (mulberry32), so a failing history can be replayed by its seed. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Thirty steps of arrivals, departures, state changes and late or changed own times. */
function randomHistory(seed: number): void {
  const random = seeded(seed);
  const pick = <T>(from: readonly T[]) => from[Math.floor(random() * from.length)] as T;
  const rows = new Map<string, Item>();
  let places = NONE;
  let before: string[][] = [];
  let now = T;
  for (let step = 0; step < 30; step++) {
    now += 1000;
    const action = pick(["arrive", "arrive", "leave", "state", "time"] as const);
    const key = `k${Math.floor(random() * 8)}`;
    const row = rows.get(key);
    let arrived: string | null = null;
    const states = ["needs", "working", "failed", "done", "ready"] as const;
    const ownTime = () => iso(now - Math.floor(random() * 40_000) + 5000);
    if (!row) {
      if (action !== "arrive") continue;
      rows.set(key, {
        ...item(key, {
          state: pick(states),
          kind: pick(["chat", "terminal", "card"] as const),
          title: pick(["x", "y", "z"]),
        }),
        ...(random() < 0.5 ? { since: ownTime() } : {}),
      });
      arrived = key;
    } else if (action === "leave") rows.delete(key);
    else if (action === "state") rows.set(key, { ...row, state: pick(states) });
    else if (action === "time") rows.set(key, { ...row, since: ownTime() });

    const placed = placeLiveNow([...rows.values()], places, now);
    const after = drawnKeys(placed);
    const where = `seed ${seed}, step ${step}`;
    for (const [group, ...keys] of after) {
      const old = before.find((entry) => entry[0] === group)?.slice(1) ?? [];
      const stayed = (list: string[]) =>
        list.filter(
          (k) => k !== arrived && old.includes(k) && keys.includes(k) && places.get(k)?.known,
        );
      expect(stayed(keys), where).toEqual(stayed(old));
      if (arrived === null || !keys.includes(arrived)) continue;
      // An arrival leaves the other rows as they were; with no time of its own it joins at the end.
      expect(
        keys.filter((k) => k !== arrived),
        where,
      ).toEqual(old);
      if (group !== "idle" && rows.get(arrived)?.since === undefined) {
        expect(keys.at(-1), where).toBe(arrived);
      }
    }
    places = placed.places;
    before = after;
  }
}

describe("exports the chat Home shares", () => {
  it("chatLine is the uncut line Live now cuts", () => {
    const long = "y".repeat(300);
    const v = view(A, { cards: [question(long)] });
    expect(chatLine(v)).toBe(long);
    expect(only(liveNowOf(snapshot([v]), lookups(), null)).line).toBe(cutLine(long));
  });

  it("a chat that waits for handed-over work says for whom", () => {
    const handed = (handover: string, agent: string): Block => ({
      kind: "handover",
      id: `call-${handover}`,
      agent,
      title: "Add tests",
      model: "",
      followUpTo: "",
      handover,
      childId: B,
      status: "started",
      refusal: "",
    });
    const wait = (done: boolean, states: { handover: string; state: string }[] = []): Block => ({
      kind: "handback",
      id: `wait-${states.length}-${done}`,
      done,
      states,
    });
    const line = (...blocks: Block[]) =>
      chatLine(view(A, { turns: [turn({ status: "running", blocks })] }));
    const [codex, claude] = [handed("h1", "codex"), handed("h2", "claude")];
    expect(line(codex, wait(false))).toBe("Waiting for Codex");
    expect(line(codex, claude, wait(false))).toBe("Waiting for Codex and Claude Code");
    const read = wait(true, [
      { handover: "h1", state: "finished" },
      { handover: "h2", state: "working" },
    ]);
    expect(line(codex, claude, read, wait(false))).toBe("Waiting for Claude Code");
    expect(line(codex, wait(true, [{ handover: "h1", state: "finished" }]))).not.toMatch(/Waiting/);
    // The app's own message brought the first one back; the reply it opened waits for the other.
    const back = turn({ user: null, returned: [["h1", "finished"]], status: "running" });
    const turns = [turn({ blocks: [codex, claude] }), { ...back, blocks: [wait(false)] }];
    expect(chatLine(view(A, { turns }))).toBe("Waiting for Claude Code");
  });

  it("turnEnd is the prompt time plus the duration, null when unknown", () => {
    expect(turnEnd([turn({ durationMs: 1000 })])).toBe(Date.parse(AT) + 1000);
    expect(turnEnd([turn({ durationMs: 0 })])).toBeNull();
    expect(turnEnd([turn({ user: null, durationMs: 1000 })])).toBeNull();
    expect(turnEnd([])).toBeNull();
  });

  it("a reply that took more messages ended its duration after the first one", () => {
    const later = new Date(Date.parse(AT) + 540_000).toISOString();
    const read = { text: "and this", command: "", at: later };
    const parts = [
      turn(),
      turn({ id: "t1:steer", user: read }),
      turn({ id: "t1:steer:steer", user: read, durationMs: 600_000 }),
    ];
    expect(turnEnd(parts)).toBe(Date.parse(AT) + 600_000);
    expect(turnEnd(parts.slice(1))).toBeNull();
    const steered = view(A, { turns: parts });
    expect(finishedSinceShown(steered, Date.parse(AT) + 599_999, null)).toBe(true);
    expect(finishedSinceShown(steered, Date.parse(AT) + 600_001, null)).toBe(false);
  });
});
