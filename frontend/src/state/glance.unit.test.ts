/**
 * glance.ts: who is on At a glance, the column rules and their order, each line source, the cut,
 * markup-looking text, sessions live elsewhere, closed sessions and grouping.
 */
import { describe, expect, it } from "vitest";
import type { OtherSession, PermissionRequestedData } from "../protocol";
import {
  cutLine,
  type GlanceLookups,
  glanceAttention,
  glanceGroups,
  glanceOf,
  LINE_CHARS,
} from "./glance";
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

function lookups(overrides: Partial<GlanceLookups> = {}): GlanceLookups {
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

function only(glance: ReturnType<typeof glanceOf>) {
  const cards = [
    ...glance.needs,
    ...glance.working,
    ...glance.failed,
    ...glance.done,
    ...glance.idle,
  ];
  expect(cards).toHaveLength(1);
  return cards[0] as (typeof cards)[number];
}

describe("columns", () => {
  it("puts an open permission, plan or question card in Needs you", () => {
    for (const card of [permission("p1"), permission("p2", { kind: "plan" }), question("Which?")]) {
      const glance = glanceOf(snapshot([view(A, { cards: [card] })]), lookups());
      expect(only(glance).column).toBe("needs");
    }
  });

  it("puts a running turn in Working", () => {
    const glance = glanceOf(
      snapshot([view(A, { turns: [turn({ status: "running" })] })]),
      lookups(),
    );
    expect(only(glance).column).toBe("working");
  });

  it("puts a start or crash error, or a last turn that ended in error, in Failed", () => {
    const error = { code: "internal", message: "boom", recoverable: false } as const;
    expect(only(glanceOf(snapshot([view(A, { error })]), lookups())).column).toBe("failed");
    const failedTurn = view(A, { turns: [turn({ status: "error" })] });
    expect(only(glanceOf(snapshot([failedTurn]), lookups())).column).toBe("failed");
  });

  it("puts a turn that finished after the chat was last shown in Done, and one seen since in Idle", () => {
    // Started 09:00, ran a minute: finished 09:01.
    const finished = view(A, { turns: [turn({ status: "success", durationMs: 60_000 })] });
    const shownAt = (iso: string) => lookups({ lastShownOf: () => Date.parse(iso) });
    expect(only(glanceOf(snapshot([finished]), shownAt("2026-11-29T09:00:30.000Z"))).column).toBe(
      "done",
    );
    expect(only(glanceOf(snapshot([finished]), shownAt("2026-11-29T09:02:00.000Z"))).column).toBe(
      "idle",
    );
  });

  it("puts a finished turn in Done when the chat was never shown in this window", () => {
    const finished = view(A, { turns: [turn({ status: "success", durationMs: 60_000 })] });
    const never = lookups({ lastShownOf: () => null });
    expect(only(glanceOf(snapshot([finished]), never)).column).toBe("done");
    // With no known end, it still counts when never shown, and not once shown.
    const noEnd = view(A, { turns: [turn({ status: "success", user: null })] });
    expect(only(glanceOf(snapshot([noEnd]), never)).column).toBe("done");
    expect(only(glanceOf(snapshot([noEnd]), lookups({ lastShownOf: () => 0 }))).column).toBe(
      "idle",
    );
    // A turn read from history finished before this window could show it.
    const old = view(A, { turns: [turn({ status: "success", history: true, durationMs: 5 })] });
    expect(only(glanceOf(snapshot([old]), never)).column).toBe("idle");
  });

  it("never puts the chat on screen in Done, unread or not", () => {
    const finished = view(A, { turns: [turn({ status: "success", durationMs: 60_000 })] });
    const onScreen = lookups({ onScreen: A, lastShownOf: () => null, unreadOf: () => true });
    expect(only(glanceOf(snapshot([finished]), onScreen)).column).toBe("idle");
  });

  it("still puts a finished chat marked unread in Done after it was seen", () => {
    const finished = view(A, { turns: [turn({ status: "success", durationMs: 60_000 })] });
    expect(only(glanceOf(snapshot([finished]), lookups({ unreadOf: () => true }))).column).toBe(
      "done",
    );
    expect(only(glanceOf(snapshot([finished]), lookups())).column).toBe("idle");
  });

  it("puts everything else in Idle: no turn, or a cancelled one", () => {
    expect(only(glanceOf(snapshot([view(A)]), lookups())).column).toBe("idle");
    const cancelled = view(A, { turns: [turn({ status: "cancelled" })] });
    expect(only(glanceOf(snapshot([cancelled]), lookups({ unreadOf: () => true }))).column).toBe(
      "idle",
    );
  });

  it("applies the rules in order: a card beats a running turn, which beats an error", () => {
    const error = { code: "internal", message: "boom", recoverable: false } as const;
    const all = view(A, {
      cards: [permission("p1")],
      turns: [turn({ status: "running" })],
      error,
    });
    expect(only(glanceOf(snapshot([all]), lookups({ unreadOf: () => true }))).column).toBe("needs");
    const runningWithError = view(A, { turns: [turn({ status: "running" })], error });
    expect(only(glanceOf(snapshot([runningWithError]), lookups())).column).toBe("working");
    const failedUnread = view(A, { turns: [turn({ status: "success" })], error });
    expect(only(glanceOf(snapshot([failedUnread]), lookups({ unreadOf: () => true }))).column).toBe(
      "failed",
    );
  });

  it("counts Needs you and Failed for the rail", () => {
    const error = { code: "internal", message: "boom", recoverable: false } as const;
    const glance = glanceOf(
      snapshot([
        view(A, { cards: [permission("p1")] }),
        view(B, { error }),
        view(C, { turns: [turn({ status: "running" })] }),
        view(D),
      ]),
      lookups(),
    );
    expect(glanceAttention(glance)).toBe(2);
  });
});

describe("who is on the glance", () => {
  it("leaves out a closed session, one the live list does not name and one with no view", () => {
    const app: AppSnapshot = {
      sessions: { [A]: view(A, { closed: true }), [B]: view(B), [C]: view(C) },
      others: [],
      status: "open",
      live: { ids: new Set([A, B, D]), startedSince: new Set() },
    };
    const glance = glanceOf(app, lookups());
    expect(glance.idle.map((card) => card.sessionId)).toEqual([B]);
  });

  it("takes a session whose start came after the last live list", () => {
    const app: AppSnapshot = {
      sessions: { [A]: view(A) },
      others: [],
      status: "open",
      live: { ids: new Set(), startedSince: new Set([A]) },
    };
    expect(only(glanceOf(app, lookups())).sessionId).toBe(A);
  });

  it("shows a session live elsewhere in Idle, read-only, unless it is already on the glance", () => {
    const others: OtherSession[] = [
      { session_id: B, entrypoint: "cli", pid: 7, title: "Terminal work" },
      { session_id: A, entrypoint: "cli", pid: 8, title: "Duplicate" },
    ];
    const glance = glanceOf(
      snapshot([view(A, { turns: [turn({ status: "running" })] })], others),
      lookups(),
    );
    expect(glance.working.map((card) => card.sessionId)).toEqual([A]);
    expect(glance.idle).toEqual([
      {
        sessionId: B,
        title: "Terminal work",
        group: { kind: "chat", folder: null },
        column: "idle",
        line: "",
        elsewhere: true,
        stoppable: false,
      },
    ]);
  });
});

describe("the line", () => {
  it("words a waiting tool card as Running work does, with how many more wait", () => {
    const one = glanceOf(snapshot([view(A, { cards: [permission("p1")] })]), lookups());
    expect(only(one).line).toBe("Waiting for approval · Write notes/plan.md");
    const two = glanceOf(
      snapshot([view(A, { cards: [permission("p1"), permission("p2", { tool: "Bash" })] })]),
      lookups(),
    );
    expect(only(two).line).toBe("Waiting for approval · Write notes/plan.md (+1 more)");
  });

  it("names a plan card and shows a question's own text", () => {
    const plan = glanceOf(
      snapshot([view(A, { cards: [permission("p1", { kind: "plan" })] })]),
      lookups(),
    );
    expect(only(plan).line).toBe("Waiting for plan approval");
    const asked = glanceOf(snapshot([view(A, { cards: [question("Which folder?")] })]), lookups());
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
      only(glanceOf(snapshot([running(tool("Edit", "src/x.ts", false))]), lookups())).line,
    ).toBe("Edit src/x.ts …");
    expect(only(glanceOf(snapshot([running(tool("Grep", "", true))]), lookups())).line).toBe(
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
    const glance = glanceOf(
      snapshot([view(A, { turns: [turn({ status: "running", blocks: [routing] })] })]),
      lookups(),
    );
    expect(only(glance).line).toBe("WebFetch example.com …");
  });

  it("says Thinking or Writing while a turn runs with no tool", () => {
    const thinking: Block = { kind: "thinking", id: "k", text: "", done: false, durationMs: null };
    const think = view(A, { turns: [turn({ status: "running", blocks: [thinking] })] });
    expect(only(glanceOf(snapshot([think]), lookups())).line).toBe("Thinking");
    const write = view(A, { turns: [turn({ status: "running", blocks: [text("Draft", false)] })] });
    expect(only(glanceOf(snapshot([write]), lookups())).line).toBe("Writing");
  });

  it("falls back to the newest finished assistant text, skipping VIKI directive lines", () => {
    const finished = view(A, {
      turns: [
        turn({ id: "t1", blocks: [text("Older answer")] }),
        turn({ id: "t2", blocks: [text("Newer answer"), text("VIKI_DONE")] }),
      ],
    });
    expect(only(glanceOf(snapshot([finished]), lookups())).line).toBe("Newer answer");
    const directiveOnly = view(A, {
      turns: [
        turn({ id: "t1", blocks: [text("First")] }),
        turn({ id: "t2", blocks: [text("VIKI_DONE")] }),
      ],
    });
    expect(only(glanceOf(snapshot([directiveOnly]), lookups())).line).toBe("First");
    expect(only(glanceOf(snapshot([view(A)]), lookups())).line).toBe("");
  });

  it("says why a chat failed: a start or crash error's message, flattened and cut", () => {
    const message = `Claude Code could not start:
  ${"the CLI is missing ".repeat(10)}`;
    const failed = view(A, {
      error: { code: "internal", message, recoverable: false },
      turns: [turn({ blocks: [text("An earlier answer")] })],
    });
    const card = only(glanceOf(snapshot([failed]), lookups()));
    expect(card.column).toBe("failed");
    expect(card.line).toBe(cutLine(message));
    expect(card.line.startsWith("Claude Code could not start: the CLI")).toBe(true);
    expect(Array.from(card.line)).toHaveLength(LINE_CHARS);
    const markup = view(A, {
      error: { code: "internal", message: "<b>bad</b>", recoverable: false },
    });
    expect(only(glanceOf(snapshot([markup]), lookups())).line).toBe("<b>bad</b>");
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
    expect(only(glanceOf(snapshot([withText]), lookups())).line).toBe("Partial answer");
    const bare = view(A, { turns: [turn({ status: "error", blocks: [errorNotice] })] });
    expect(only(glanceOf(snapshot([bare]), lookups())).line).toBe("Usage limit reached");
    const codeOnly = view(A, {
      turns: [turn({ status: "error", blocks: [{ ...errorNotice, detail: "" }] })],
    });
    expect(only(glanceOf(snapshot([codeOnly]), lookups())).line).toBe("rate_limited");
    const nothing = view(A, { turns: [turn({ status: "error" })] });
    expect(only(glanceOf(snapshot([nothing]), lookups())).line).toBe("");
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
    expect(Array.from(only(glanceOf(snapshot([finished]), lookups())).line)).toHaveLength(
      LINE_CHARS,
    );
  });

  it("keeps markup-looking text as plain characters", () => {
    const markup = '<img src=x onerror="alert(1)"> **bold** [link](javascript:alert(1))';
    const glance = glanceOf(
      snapshot([view(A, { turns: [turn({ blocks: [text(markup)] })] })]),
      lookups(),
    );
    expect(only(glance).line).toBe(markup);
  });
});

describe("since", () => {
  it("is the running turn's start, the card's raise time, or the end of a finished turn", () => {
    const running = glanceOf(
      snapshot([view(A, { turns: [turn({ status: "running" })] })]),
      lookups(),
    );
    expect(only(running).since).toBe(AT);
    const requests: RunRequests = new Map([
      [A, new Map([["p1", { run: null, raisedAt: Date.parse("2026-11-29T09:05:00.000Z") }]])],
    ]);
    const waiting = glanceOf(
      snapshot([view(A, { cards: [permission("p1")] })]),
      lookups({ requests }),
    );
    expect(only(waiting).since).toBe("2026-11-29T09:05:00.000Z");
    const done = glanceOf(
      snapshot([view(A, { turns: [turn({ durationMs: 60_000 })] })]),
      lookups({ unreadOf: () => true }),
    );
    expect(only(done).since).toBe("2026-11-29T09:01:00.000Z");
  });

  it("is left out when the window cannot tell", () => {
    const error = { code: "internal", message: "boom", recoverable: false } as const;
    for (const v of [
      view(A, { cards: [permission("p1")] }),
      view(A, { error }),
      view(A, { turns: [turn({ status: "running", user: null })] }),
      view(A, { turns: [turn({ history: true, durationMs: 5 })] }),
    ]) {
      expect(only(glanceOf(snapshot([v]), lookups()))).not.toHaveProperty("since");
    }
  });
});

describe("grouping", () => {
  it("groups Bots, then routines, then chats, each by name, then by title", () => {
    const ids = [A, B, C, D];
    const glance = glanceOf(
      snapshot(ids.map((id) => view(id))),
      lookups({
        titleOf: (id) => ({ [A]: "Zeta", [B]: "Alpha", [C]: "Mid", [D]: "Beta" })[id] ?? "",
        botOf: (id) => (id === A || id === D ? { name: "Ops" } : null),
        routineOf: (id) => (id === C ? "Morning brief" : null),
        folderOf: (id) => (id === B ? "viki-agent" : null),
      }),
    );
    expect(glance.idle.map((card) => card.title)).toEqual(["Beta", "Zeta", "Mid", "Alpha"]);
    expect(glanceGroups(glance.idle).map((group) => [group.label, group.cards.length])).toEqual([
      ["Bot · Ops", 2],
      ["Routine · Morning brief", 1],
      ["Chats · viki-agent", 1],
    ]);
  });

  it("names an unnamed Bot and a chat with no folder generically; a routine match beats a Bot", () => {
    const glance = glanceOf(
      snapshot([view(A), view(B), view(C)]),
      lookups({
        botOf: (id) => (id === C ? null : { name: "" }),
        routineOf: (id) => (id === B ? "Inbox sweep" : null),
      }),
    );
    expect(glanceGroups(glance.idle).map((group) => group.label)).toEqual([
      "Bot",
      "Routine · Inbox sweep",
      "Chats",
    ]);
  });
});
