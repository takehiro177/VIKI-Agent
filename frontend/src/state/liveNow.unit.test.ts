// @vitest-environment node
/**
 * liveNow.ts: who is in Live now (membership by state, the on-screen pin, background agents), the
 * line sources and their cut, markup-looking text, kind and caption, `since`, and the fixed order.
 */
import { describe, expect, it } from "vitest";
import type { OtherSession, PermissionRequestedData } from "../protocol";
import {
  chatLine,
  chatState,
  cutLine,
  LINE_CHARS,
  type LiveNowLookups,
  type LiveNowRow,
  liveNowAttention,
  liveNowOf,
  orderLiveNow,
  type Pin,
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
    // With no known end, it still counts when never shown, and not once shown.
    const noEnd = view(A, { turns: [turn({ status: "success", user: null })] });
    expect(only(liveNowOf(snapshot([noEnd]), NEVER, null)).state).toBe("done");
    expect(liveNowOf(snapshot([noEnd]), lookups({ lastShownOf: () => 0 }), null)).toEqual([]);
    // A turn read from history finished before this window could show it.
    const old = view(A, { turns: [turn({ status: "success", history: true, durationMs: 5 })] });
    expect(liveNowOf(snapshot([old]), NEVER, null)).toEqual([]);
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

  it("leaves out a session another process holds, which its list row marks as live elsewhere", () => {
    const others: OtherSession[] = [
      { session_id: B, entrypoint: "cli", pid: 7, title: "Terminal work" },
      { session_id: A, entrypoint: "cli", pid: 8, title: "Duplicate" },
    ];
    const app = snapshot([view(A, { turns: [turn({ status: "running" })] })], others);
    expect(states(app)).toEqual([[A, "working"]]);
  });

  it("counts Needs you and Failed for the rail", () => {
    const rows = liveNowOf(
      snapshot([
        view(A, { cards: [permission("p1")] }),
        view(B, { error: ERROR }),
        view(C, { turns: [turn({ status: "running" })] }),
        view(D),
      ]),
      lookups(),
      null,
    );
    expect(liveNowAttention(rows)).toBe(2);
    expect(liveNowAttention([])).toBe(0);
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

  it("keeps a chat that was not in Live now out of it, whatever it does meanwhile", () => {
    const pin: Pin = { sessionId: A, live: false };
    const running = view(A, { turns: [turn({ status: "running" })] });
    expect(liveNowOf(snapshot([running]), lookups({ onScreen: A }), pin)).toEqual([]);
    const needs = view(A, { cards: [permission("p1")] });
    expect(liveNowOf(snapshot([needs]), lookups({ onScreen: A }), pin)).toEqual([]);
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
    expect(only(one).line).toBe("Waiting for approval · Write notes/plan.md");
    const two = liveNowOf(
      snapshot([view(A, { cards: [permission("p1"), permission("p2", { tool: "Bash" })] })]),
      lookups(),
      null,
    );
    expect(only(two).line).toBe("Waiting for approval · Write notes/plan.md (+1 more)");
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
    const errored = view(A, { turns: [turn({ status: "error" })] });
    expect(chatState(errored, never)).toBe("failed");
    expect(chatState(errored, seen())).toBeNull();
  });

  it("says done for an unseen success and null for a seen one", () => {
    const finished = view(A, { turns: [turn()] });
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

describe("order", () => {
  type Item = Pick<LiveNowRow, "key" | "state" | "title">;
  const item = (key: string, state: LiveNowRow["state"], title: string): Item => ({
    key,
    state,
    title,
  });

  it("puts needs you and failed first, then the rest, each by title", () => {
    const rows = [
      item("chat:1", "working", "Alpha"),
      item("chat:2", "done", "Beta"),
      item("chat:3", "failed", "Zulu"),
      item("chat:4", "needs", "Mike"),
      item("chat:5", "ready", "Able"),
      item("chat:6", "needs", "Charlie"),
    ];
    expect(orderLiveNow(rows).map((r) => r.key)).toEqual([
      "chat:6",
      "chat:4",
      "chat:3",
      "chat:5",
      "chat:1",
      "chat:2",
    ]);
  });

  it("does not move a row when only its state changes inside a group, and leaves the input alone", () => {
    const before = [item("a", "working", "One"), item("b", "working", "Two")];
    const after = [item("a", "done", "One"), item("b", "working", "Two")];
    expect(orderLiveNow(before).map((r) => r.key)).toEqual(["a", "b"]);
    expect(orderLiveNow(after).map((r) => r.key)).toEqual(["a", "b"]);
    const input = [item("b", "working", "Two"), item("a", "working", "One")];
    orderLiveNow(input);
    expect(input.map((r) => r.key)).toEqual(["b", "a"]);
  });

  it("breaks a tie in title by key, so the order is the same on every render", () => {
    const rows = [item("routine:2", "working", "Same"), item("bot:1", "working", "Same")];
    expect(orderLiveNow(rows).map((r) => r.key)).toEqual(["bot:1", "routine:2"]);
    expect(orderLiveNow([...rows].reverse()).map((r) => r.key)).toEqual(["bot:1", "routine:2"]);
  });

  it("counts needs and failed rows for the header", () => {
    const rows = [item("1", "needs", "a"), item("2", "failed", "b"), item("3", "done", "c")];
    expect(liveNowAttention(rows)).toBe(2);
  });
});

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
    expect(turnEnd(turn({ durationMs: 1000 }))).toBe(Date.parse(AT) + 1000);
    expect(turnEnd(turn({ durationMs: 0 }))).toBeNull();
    expect(turnEnd(turn({ user: null, durationMs: 1000 }))).toBeNull();
  });
});
