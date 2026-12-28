/**
 * AgentRuns: the right rail's run list. Builds its own small session/turn/routing-block fixtures
 * (the same shapes runGroups.unit.test.ts uses) rather than going through a live socket, since
 * grouping itself is already covered there — these tests cover what this component renders and
 * wires on top of that groups.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { HandoverEntry } from "../../clients/conversations/handoversApi";
import { type RunsApi, RunsApiError } from "../../clients/conversations/runsApi";
import type { RunTranscript, SubagentsApi } from "../../clients/conversations/subagentsApi";
import type { PermissionRequestedData } from "../../protocol";
import type { ShellRow } from "../../state/backgroundShells";
import type { RunRequests } from "../../state/runGroups";
import type { Card, HandoverBlock, RoutingBlock, SessionView, Turn } from "../../state/view";
import { emptyView } from "../../state/view";
import { readCss, ruleIn } from "../../testing/css";
import { AgentRuns, type AgentRunsProps } from "./AgentRuns";
import type { RunStops } from "./RunStop";

afterEach(cleanup);

const RUNTIME = "33333333-3333-4333-8333-333333333333";
const TURN_REQ = "55555555-5555-4555-8555-555555555555";

function routing(id: string, overrides: Partial<RoutingBlock> = {}): RoutingBlock {
  return {
    kind: "routing",
    id,
    agent: "researcher",
    model: "sonnet",
    description: "Find the daily note template",
    reason: "",
    status: "running",
    tools: [],
    ...overrides,
  };
}

function turn(id: string, blocks: Turn["blocks"], overrides: Partial<Turn> = {}): Turn {
  return {
    id,
    user: null,
    blocks,
    status: "running",
    usage: null,
    durationMs: 0,
    history: false,
    ...overrides,
  };
}

function view(sessionId: string, overrides: Partial<SessionView> = {}): SessionView {
  return { ...emptyView(sessionId), ...overrides };
}

function permissionCard(
  requestId: string,
  agentName: string,
  overrides: Partial<PermissionRequestedData> = {},
): Extract<Card, { kind: "permission" }> {
  return {
    kind: "permission",
    data: {
      tool_use_id: `tu-${requestId}`,
      kind: "tool",
      tool: "Write",
      summary: "30-knowledge/x.md",
      question: "",
      reason: "",
      agent: agentName,
      plan: "",
      ...overrides,
    },
    nativeRequest: { runtime_id: RUNTIME, request_id: requestId, turn_id: TURN_REQ },
  };
}

function baseProps(overrides: Partial<AgentRunsProps> = {}): AgentRunsProps {
  return {
    sessions: {},
    selectedId: null,
    labelOf: (id) => `Chat ${id}`,
    nowMs: 0,
    reviewed: new Set<string>(),
    onReviewed: vi.fn(),
    onJump: vi.fn(),
    api: undefined,
    ...overrides,
  };
}

function transcript(overrides: Partial<RunTranscript> = {}): RunTranscript {
  return {
    prompt: "",
    lines: [],
    omitted: 0,
    partial: false,
    startedAt: null,
    tokens: null,
    ...overrides,
  };
}

function fakeApi(result: Partial<RunTranscript> = {}): SubagentsApi {
  return { read: vi.fn().mockResolvedValue(transcript(result)) };
}

function fakeRunsApi(stop: RunsApi["stop"] = vi.fn().mockResolvedValue(undefined)): RunsApi {
  return { requests: vi.fn().mockResolvedValue([]), stop };
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** Peek on a run that raises its request while it is open. */
async function peekThenWait(overrides: Partial<AgentRunsProps>): Promise<HTMLElement> {
  const running = view("s1", { turns: [turn("t0", [routing("r1")])] });
  const props = baseProps({ ...overrides, sessions: { s1: running } });
  const { container, rerender } = render(<AgentRuns {...props} />);
  fireEvent.click(container.querySelector('[data-run-key="s1:r1"] .run-open') as HTMLElement);
  await flush();
  const waiting = { ...running, cards: [permissionCard("req-1", "researcher")] };
  rerender(<AgentRuns {...props} sessions={{ s1: waiting }} />);
  return container;
}

test("shows the empty line when no open chat holds a run", () => {
  render(<AgentRuns {...baseProps()} />);
  expect(screen.getByText("No agent runs in open chats.")).toBeTruthy();
  expect(document.querySelector(".run-group")).toBeNull();
});

test("renders only the non-empty groups, in order, each counted; an empty one is hidden", () => {
  const sessions = {
    s1: view("s1", {
      turns: [turn("t0", [routing("r1"), routing("r2", { status: "completed" })])],
    }),
    s2: view("s2", {
      turns: [turn("t0", [routing("r3", { status: "completed" })], { history: true })],
    }),
  };
  // r2 (completed, live, unreviewed) -> review; r3 (completed, from history) -> done.
  const { container, rerender } = render(<AgentRuns {...baseProps({ sessions })} />);

  const headings = [...container.querySelectorAll(".run-group .lbl")].map((el) => el.textContent);
  expect(headings).toEqual(["Working 1", "Ready for review 1"]);
  expect(container.querySelector(".run-done summary")?.textContent).toBe("Done 1");
  // The count is its own span so CSS can colour it, as "LABEL n" in Bot Home's group heads.
  expect(container.querySelector(".run-group .lbl .run-group-count")?.textContent).toBe("1");
  expect(container.querySelector(".run-done summary .run-group-count")?.textContent).toBe("1");
  expect(container.querySelector('[data-run-key="s1:r1"]')).toBeTruthy();
  expect(container.querySelector('[data-run-key="s1:r2"]')).toBeTruthy();
  expect(container.querySelector('[data-run-key="s2:r3"]')).toBeTruthy();

  rerender(<AgentRuns {...baseProps({ sessions: { s2: sessions.s2 } })} />);
  expect(container.querySelector(".run-group")).toBeNull();
});

test("a run that waits for the user comes first under Working, says what it asks and can stop", () => {
  const sessions = {
    s1: view("s1", {
      turns: [turn("t0", [routing("r1"), routing("r2", { agent: "connector" })])],
      cards: [permissionCard("req-1", "connector", { tool: "Bash", summary: "git push" })],
    }),
  };
  const { container } = render(<AgentRuns {...baseProps({ sessions, runs: fakeRunsApi() })} />);
  // Its chat is the one row under Needs you, so the words and their count are not said again.
  expect(screen.queryByText(/^Needs you/)).toBeNull();
  expect(container.querySelector(".run-group .lbl")?.textContent).toBe("Working 2");
  const rows = [...container.querySelectorAll<HTMLElement>("[data-run-key]")];
  expect(rows.map((row) => row.dataset.runKey)).toEqual(["s1:r2", "s1:r1"]);
  expect(rows[0]?.textContent).toContain("git push");
  expect(rows[0]?.querySelector(".run-stop")).toBeTruthy();
});

test("a running row's counters tick once a second once a fake api reports its stats", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date(0));
    const api = fakeApi({ startedAt: 0, tokens: 500 });
    const sessions = { s1: view("s1", { turns: [turn("t0", [routing("r1")])] }) };
    render(<AgentRuns {...baseProps({ sessions, api, selectedId: "s1", nowMs: 0 })} />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText("this chat · 0s · ~500 tokens")).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByText("this chat · 1s · ~500 tokens")).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});

test("the doing-now line shows the newest nested tool row, or a finished run's own summary", () => {
  const running = routing("r1", {
    tools: [
      {
        id: "tr1",
        tool: "Read",
        row: { head: "Read", rest: "a.md", tail: "" },
        done: true,
        isError: false,
        summary: "",
        preview: "",
      },
      {
        id: "tr2",
        tool: "Grep",
        row: { head: "rg", rest: "-il linter", tail: "" },
        done: false,
        isError: false,
        summary: "",
        preview: "",
      },
    ],
  });
  const done = routing("r2", { status: "completed", summary: "Found the template." });
  const sessions = { s1: view("s1", { turns: [turn("t0", [running, done])] }) };
  const { container } = render(<AgentRuns {...baseProps({ sessions })} />);

  expect(screen.getByText("rg -il linter …")).toBeTruthy();
  expect(screen.getByText("Found the template.")).toBeTruthy();
  expect(container.querySelector('[data-run-key="s1:r1"] .run-open')?.getAttribute("title")).toBe(
    "rg -il linter …",
  );
});

test("a waiting row's line shows its request's hidden characters as codes and draws its line breaks", () => {
  const at = (...points: number[]): string => String.fromCodePoint(...points);
  // Painted raw, the override would reverse the text after it and the one clipped line would
  // show the line break as a space, so the row would name a command other than the one waiting.
  const summary = `echo ok${at(0x202e)}\nrm -rf ./build`;
  // A finished run's closing words are not a request: an emoji's joiner there stays as written.
  const closing = `Done ${at(0x1f469, 0x200d, 0x1f4bb)}\nsecond line`;
  const sessions = {
    s1: view("s1", {
      turns: [
        turn("t0", [
          routing("r1"),
          routing("r2", { agent: "writer", status: "completed", summary: closing }),
        ]),
      ],
      cards: [permissionCard("req-1", "researcher", { tool: "Bash", summary })],
    }),
  };
  const { container } = render(<AgentRuns {...baseProps({ sessions })} />);

  const waiting = container.querySelector('[data-run-key="s1:r1"] .run-open');
  const shown = "Wants to run echo ok<U+202E> ↵ rm -rf ./build";
  expect(waiting?.querySelector(".run-line:last-child")?.textContent).toBe(shown);
  expect(waiting?.getAttribute("title")).toBe(shown);

  const finished = container.querySelector('[data-run-key="s1:r2"] .run-open');
  expect(finished?.querySelector(".run-line:last-child")?.textContent).toBe(closing);
});

test("Mark reviewed hands back every Ready for review row's key, newest first", () => {
  const sessions = {
    s1: view("s1", {
      turns: [
        turn("t0", [
          routing("r1", { status: "completed" }),
          routing("r2", { status: "completed" }),
        ]),
      ],
    }),
  };
  const onReviewed = vi.fn();
  render(<AgentRuns {...baseProps({ sessions, onReviewed })} />);
  fireEvent.click(screen.getByText("Mark reviewed"));
  expect(onReviewed).toHaveBeenCalledWith(["s1:r2", "s1:r1"]);
});

describe("focus inside a row that leaves its group", () => {
  const runs = (...statuses: RoutingBlock["status"][]) => ({
    s1: view("s1", {
      turns: [
        turn(
          "t0",
          statuses.map((status, i) => routing(`r${i + 1}`, { status })),
        ),
      ],
    }),
  });

  test("goes to the list when the stopped run was the only one working", async () => {
    const props = baseProps({ sessions: runs("running"), runs: fakeRunsApi() });
    const { container, rerender } = render(<AgentRuns {...props} />);
    fireEvent.click(container.querySelector(".run-stop") as HTMLElement);
    fireEvent.click(screen.getByRole("button", { name: "Stop run" }));
    await flush();
    expect(document.activeElement).toBe(screen.getByRole("status"));
    rerender(<AgentRuns {...props} sessions={runs("stopped")} />);
    await flush();
    expect(document.activeElement).toBe(container.querySelector(".agent-runs"));
  });

  test("goes to another working run's own row, never to its Stop", async () => {
    const props = baseProps({
      sessions: runs("running", "running"),
      runs: fakeRunsApi(),
      api: fakeApi(),
    });
    const { container, rerender } = render(<AgentRuns {...props} />);
    await flush();
    const stop = container.querySelector<HTMLElement>('[data-run-key="s1:r2"] .run-stop');
    stop?.focus();
    rerender(<AgentRuns {...props} sessions={runs("running", "stopped")} />);
    await flush();
    expect(document.activeElement).toBe(
      container.querySelector('[data-run-key="s1:r1"] .run-open'),
    );
  });

  test("goes to the list after Mark reviewed, and stays where the user put it", async () => {
    const props = baseProps({ sessions: runs("completed") });
    const reviewed = new Set(["s1:r1"]);
    const first = render(<AgentRuns {...props} />);
    screen.getByText("Mark reviewed").focus();
    first.rerender(<AgentRuns {...props} reviewed={reviewed} />);
    await flush();
    expect(document.activeElement).toBe(first.container.querySelector(".agent-runs"));
    first.unmount();

    const second = render(<AgentRuns {...props} />);
    second.rerender(<AgentRuns {...props} reviewed={reviewed} />);
    await flush();
    expect(document.activeElement).toBe(document.body);
  });
});

test("Done is folded shut by default and lists newest first", () => {
  const sessions = {
    s1: view("s1", {
      turns: [
        turn("t0", [routing("r1", { status: "completed" })], { history: true }),
        turn("t1", [routing("r2", { status: "completed" })], { history: true }),
      ],
    }),
  };
  const { container } = render(<AgentRuns {...baseProps({ sessions })} />);
  const details = container.querySelector(".run-done") as HTMLDetailsElement;
  expect(details.open).toBe(false);
  expect(
    [...details.querySelectorAll(".run")].map((el) => el.getAttribute("data-run-key")),
  ).toEqual(["s1:r2", "s1:r1"]);
});

test("opening Peek replaces the groups; Back returns to them and refocuses the row", async () => {
  const api = fakeApi();
  const sessions = { s1: view("s1", { turns: [turn("t0", [routing("r1")])] }) };
  const { container } = render(<AgentRuns {...baseProps({ sessions, api })} />);
  const openButton = container.querySelector('[data-run-key="s1:r1"] .run-open') as HTMLElement;

  fireEvent.click(openButton);
  await flush();
  expect(container.querySelector(".run-peek")).toBeTruthy();
  expect(container.querySelector(".run-group")).toBeNull();

  fireEvent.click(screen.getByText("Back"));
  expect(container.querySelector(".run-peek")).toBeNull();
  expect(document.activeElement).toBe(container.querySelector('[data-run-key="s1:r1"] .run-open'));
});

test("Back to a run that now waits on the user focuses its row", async () => {
  const api = fakeApi();
  const running = view("s1", { turns: [turn("t0", [routing("r1")])] });
  const props = baseProps({ sessions: { s1: running }, api });
  const { container, rerender } = render(<AgentRuns {...props} />);
  fireEvent.click(container.querySelector('[data-run-key="s1:r1"] .run-open') as HTMLElement);
  await flush();

  const waiting = { ...running, cards: [permissionCard("req-1", "researcher")] };
  rerender(<AgentRuns {...props} sessions={{ s1: waiting }} />);
  fireEvent.click(screen.getByText("Back"));
  const row = container.querySelector('[data-run-key="s1:r1"] .run-open');
  expect(row).toBeTruthy();
  expect(document.activeElement).toBe(row);
});

test("the peeked run leaving the groups returns to the list on its own", async () => {
  const api = fakeApi();
  const sessions = { s1: view("s1", { turns: [turn("t0", [routing("r1")])] }) };
  const { container, rerender } = render(<AgentRuns {...baseProps({ sessions, api })} />);
  fireEvent.click(container.querySelector('[data-run-key="s1:r1"] .run-open') as HTMLElement);
  await flush();
  expect(container.querySelector(".run-peek")).toBeTruthy();

  rerender(<AgentRuns {...baseProps({ sessions: {}, api })} />);
  expect(container.querySelector(".run-peek")).toBeNull();
  expect(screen.getByText("No agent runs in open chats.")).toBeTruthy();
});

test("a peeked run that leaves the groups leaves focus where somebody types", async () => {
  const api = fakeApi();
  const sessions = { s1: view("s1", { turns: [turn("t0", [routing("r1")])] }) };
  const ui = (next: typeof sessions | Record<string, never>) => (
    <>
      <input aria-label="Message" />
      <AgentRuns {...baseProps({ sessions: next, api })} />
    </>
  );
  const { container, rerender } = render(ui(sessions));
  fireEvent.click(container.querySelector('[data-run-key="s1:r1"] .run-open') as HTMLElement);
  await flush();
  const box = screen.getByLabelText("Message");
  box.focus();
  rerender(ui({}));
  expect(container.querySelector(".run-peek")).toBeNull();
  expect(document.activeElement).toBe(box);
});

test("Peek marks a row reviewed only once it is finished, whether already so or becoming so", async () => {
  const onReviewed = vi.fn();
  const api = fakeApi();
  const running = {
    s1: view("s1", { turns: [turn("t0", [routing("r1", { status: "running" })])] }),
  };
  const { container, rerender } = render(
    <AgentRuns {...baseProps({ sessions: running, api, onReviewed })} />,
  );
  fireEvent.click(container.querySelector('[data-run-key="s1:r1"] .run-open') as HTMLElement);
  await flush();
  expect(onReviewed).not.toHaveBeenCalled();

  const finished = {
    s1: view("s1", { turns: [turn("t0", [routing("r1", { status: "completed" })])] }),
  };
  rerender(<AgentRuns {...baseProps({ sessions: finished, api, onReviewed })} />);
  expect(onReviewed).toHaveBeenCalledWith(["s1:r1"]);
});

test("Peek opened directly on a Ready for review row marks it reviewed right away", async () => {
  const onReviewed = vi.fn();
  const api = fakeApi();
  const sessions = {
    s1: view("s1", { turns: [turn("t0", [routing("r1", { status: "completed" })])] }),
  };
  const { container } = render(<AgentRuns {...baseProps({ sessions, api, onReviewed })} />);
  fireEvent.click(container.querySelector('[data-run-key="s1:r1"] .run-open') as HTMLElement);
  await flush();
  expect(onReviewed).toHaveBeenCalledWith(["s1:r1"]);
});

test("Jump reports the session and block and never reviews a run still running", () => {
  const onJump = vi.fn(() => true);
  const onReviewed = vi.fn();
  const sessions = { s1: view("s1", { turns: [turn("t0", [routing("r1")])] }) };
  const { container } = render(<AgentRuns {...baseProps({ sessions, onJump, onReviewed })} />);
  fireEvent.click(container.querySelector('[data-run-key="s1:r1"] .run-jump') as HTMLElement);
  expect(onJump).toHaveBeenCalledWith("s1", "r1");
  expect(onReviewed).not.toHaveBeenCalled();
});

test("Jump on a finished row also marks it reviewed", () => {
  const onJump = vi.fn(() => true);
  const onReviewed = vi.fn();
  const sessions = {
    s1: view("s1", {
      turns: [turn("t0", [routing("r1", { status: "completed" })], { history: true })],
    }),
  };
  const { container } = render(<AgentRuns {...baseProps({ sessions, onJump, onReviewed })} />);
  fireEvent.click(container.querySelector('[data-run-key="s1:r1"] .run-jump') as HTMLElement);
  expect(onJump).toHaveBeenCalledWith("s1", "r1");
  expect(onReviewed).toHaveBeenCalledWith(["s1:r1"]);
});

test("a Jump the app refuses never marks a finished row reviewed", () => {
  const onJump = vi.fn(() => false);
  const onReviewed = vi.fn();
  const sessions = {
    s1: view("s1", {
      turns: [turn("t0", [routing("r1", { status: "completed" })], { history: true })],
    }),
  };
  const { container } = render(<AgentRuns {...baseProps({ sessions, onJump, onReviewed })} />);
  fireEvent.click(container.querySelector('[data-run-key="s1:r1"] .run-jump') as HTMLElement);
  expect(onJump).toHaveBeenCalledWith("s1", "r1");
  expect(onReviewed).not.toHaveBeenCalled();
});

test("without a SubagentsApi a row is an inert div: no button, and nothing is ever read", () => {
  const sessions = { s1: view("s1", { turns: [turn("t0", [routing("r1")])] }) };
  const { container } = render(<AgentRuns {...baseProps({ sessions, api: undefined })} />);
  const openArea = container.querySelector('[data-run-key="s1:r1"] .run-open');
  expect(openArea?.tagName).toBe("DIV");
  expect(container.querySelector("button.run-open")).toBeNull();
  fireEvent.click(openArea as HTMLElement);
  expect(container.querySelector(".run-peek")).toBeNull();
});

test("a run row never carries the roster's own classes or data-agent", () => {
  const sessions = {
    s1: view("s1", {
      turns: [
        turn("t0", [
          routing("r1", { agent: "workflow" }),
          routing("r2", { agent: "general-purpose", status: "completed" }),
        ]),
      ],
      cards: [permissionCard("req-1", "subagent")],
    }),
    s2: view("s2", {
      turns: [
        turn("t0", [routing("r3", { agent: "curator", status: "completed" })], { history: true }),
      ],
    }),
  };
  const { container } = render(<AgentRuns {...baseProps({ sessions, reviewed: new Set() })} />);
  for (const selector of [".agent", ".s", ".s-on", ".q", ".rt", ".chip", "[data-agent]"]) {
    expect(container.querySelector(selector)).toBeNull();
  }
});

test("markup in a run's description renders as literal text, never an element", () => {
  const hostile = "<img src=x onerror=alert(1)>";
  const sessions = {
    s1: view("s1", { turns: [turn("t0", [routing("r1", { description: hostile })])] }),
  };
  render(<AgentRuns {...baseProps({ sessions })} />);
  expect(document.querySelector("img")).toBeNull();
  expect(screen.getAllByText((text) => text.includes(hostile)).length).toBeGreaterThan(0);
});

test("markup in a tool's rest, a finished summary, and the chat label renders as text", () => {
  const hostile = "<img src=x onerror=alert(1)>";
  const running = routing("r1", {
    tools: [
      {
        id: "tr1",
        tool: "Grep",
        row: { head: "rg", rest: hostile, tail: "" },
        done: false,
        isError: false,
        summary: "",
        preview: "",
      },
    ],
  });
  const done = routing("r2", { status: "completed", summary: hostile });
  const sessions = { s1: view("s1", { turns: [turn("t0", [running, done])] }) };
  render(<AgentRuns {...baseProps({ sessions, labelOf: () => hostile })} />);

  expect(document.querySelector("img")).toBeNull();
  expect(screen.getAllByText((text) => text.includes(hostile)).length).toBeGreaterThan(0);
});

test("a waiting run's agent, chat label and request render as literal text, never an element", () => {
  const hostile = "<img src=x onerror=alert(1)>";
  const sessions = {
    s1: view("s1", {
      turns: [turn("t0", [routing("r1", { agent: hostile })])],
      cards: [permissionCard("req-1", hostile, { tool: "Bash", summary: hostile })],
    }),
  };
  const { container } = render(<AgentRuns {...baseProps({ sessions, labelOf: () => hostile })} />);

  expect(document.querySelector("img")).toBeNull();
  expect(container.querySelector(".run")?.textContent?.split(hostile)).toHaveLength(4);
});

test("a finished row is never read for its stats; only needs and working rows are", async () => {
  const api: SubagentsApi = { read: vi.fn().mockResolvedValue(transcript()) };
  const sessions = {
    s1: view("s1", {
      turns: [turn("t0", [routing("r1", { status: "completed" })], { history: true })],
    }),
  };
  render(<AgentRuns {...baseProps({ sessions, api })} />);
  await flush();
  expect(api.read).not.toHaveBeenCalled();
});

test("Back after Peek moved a reviewed row into Done opens the fold and focuses it", async () => {
  const onReviewed = vi.fn();
  const api = fakeApi();
  const sessions = {
    s1: view("s1", { turns: [turn("t0", [routing("r1", { status: "completed" })])] }),
  };
  const { container, rerender } = render(
    <AgentRuns {...baseProps({ sessions, api, onReviewed })} />,
  );
  fireEvent.click(container.querySelector('[data-run-key="s1:r1"] .run-open') as HTMLElement);
  await flush();
  expect(onReviewed).toHaveBeenCalledWith(["s1:r1"]);

  // App adds the reviewed key and re-renders; the row now sits in Done while Peek
  // stays open (see the module doc's "Reviewing").
  rerender(
    <AgentRuns {...baseProps({ sessions, api, onReviewed, reviewed: new Set(["s1:r1"]) })} />,
  );

  fireEvent.click(screen.getByText("Back"));
  await flush();

  const fold = container.querySelector(".run-done") as HTMLDetailsElement;
  expect(fold.open).toBe(true);
  expect(document.activeElement).toBe(container.querySelector('[data-run-key="s1:r1"] .run-open'));
});

test("a Done fold the user opened stays open after Peek, then Back, on a done row", async () => {
  const api = fakeApi();
  const sessions = {
    s1: view("s1", {
      turns: [turn("t0", [routing("r1", { status: "completed" })], { history: true })],
    }),
  };
  const { container } = render(<AgentRuns {...baseProps({ sessions, api })} />);
  fireEvent.click(container.querySelector(".run-done summary") as HTMLElement);
  expect((container.querySelector(".run-done") as HTMLDetailsElement).open).toBe(true);

  fireEvent.click(container.querySelector('[data-run-key="s1:r1"] .run-open') as HTMLElement);
  await flush();
  fireEvent.click(screen.getByText("Back"));
  await flush();

  expect((container.querySelector(".run-done") as HTMLDetailsElement).open).toBe(true);
});

test("a Done fold the user opened stays open after Peek on a row outside Done, then Back", async () => {
  const api = fakeApi();
  const sessions = {
    s1: view("s1", {
      turns: [
        turn("t0", [routing("r0", { status: "completed" })], { history: true }),
        turn("t1", [routing("r1")]),
      ],
    }),
  };
  const { container } = render(<AgentRuns {...baseProps({ sessions, api })} />);
  fireEvent.click(container.querySelector(".run-done summary") as HTMLElement);
  expect((container.querySelector(".run-done") as HTMLDetailsElement).open).toBe(true);
  // Let jsdom's queued "toggle" task run, as a browser would long before the user's next
  // click: only then has onToggle's state update landed, before Peek unmounts this details
  // element and Back remounts it. A 0ms timeout is enough, because jsdom already queued that
  // toggle task before this one, so it runs first regardless of this delay's length.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  fireEvent.click(container.querySelector('[data-run-key="s1:r1"] .run-open') as HTMLElement);
  await flush();
  fireEvent.click(screen.getByText("Back"));
  await flush();

  expect((container.querySelector(".run-done") as HTMLDetailsElement).open).toBe(true);
});

test("a running row shows RunStop after Jump once runs is set, not otherwise", () => {
  const sessions = { s1: view("s1", { turns: [turn("t0", [routing("r1")])] }) };
  const { container, rerender } = render(<AgentRuns {...baseProps({ sessions })} />);
  expect(container.querySelector('[data-run-key="s1:r1"] .run-stop')).toBeNull();

  rerender(<AgentRuns {...baseProps({ sessions, runs: fakeRunsApi() })} />);
  expect(container.querySelector('[data-run-key="s1:r1"] .run-stop')).toBeTruthy();
});

test("Stop asks, then Stop run calls runs.stop with the row's session and block ids", () => {
  const stop = vi.fn().mockResolvedValue(undefined);
  const sessions = { s1: view("s1", { turns: [turn("t0", [routing("r1")])] }) };
  const { container } = render(<AgentRuns {...baseProps({ sessions, runs: fakeRunsApi(stop) })} />);
  fireEvent.click(container.querySelector('[data-run-key="s1:r1"] .run-stop') as HTMLElement);
  fireEvent.click(screen.getByRole("button", { name: "Stop run" }));
  expect(stop).toHaveBeenCalledWith("s1", "r1");
});

test("a finished row never shows RunStop even with runs set", () => {
  const sessions = {
    s1: view("s1", {
      turns: [turn("t0", [routing("r1", { status: "completed" })], { history: true })],
    }),
  };
  const { container } = render(<AgentRuns {...baseProps({ sessions, runs: fakeRunsApi() })} />);
  expect(container.querySelector('[data-run-key="s1:r1"] .run-stop')).toBeNull();
});

test("an ended row (session closed, block still running) shows no Stop even with runs set", () => {
  const sessions = { s1: view("s1", { closed: true, turns: [turn("t0", [routing("r1")])] }) };
  const { container } = render(<AgentRuns {...baseProps({ sessions, runs: fakeRunsApi() })} />);
  expect(container.querySelector('[data-run-key="s1:r1"] .run-stop')).toBeNull();
  expect(container.querySelector(".run-done summary")?.textContent).toBe("Done 1");
});

test.each(["idle", "sending"] as const)(
  "a row that starts to wait after %s leaves focus on an input outside the panel",
  (phase) => {
    const sessions = { s1: view("s1", { turns: [turn("t0", [routing("r1")])] }) };
    // Never resolves: the test only needs the row to reach and hold idle/sending, never sent.
    const runs = fakeRunsApi(() => new Promise<void>(() => {}));
    const { rerender } = render(
      <div>
        <input aria-label="composer" />
        <AgentRuns {...baseProps({ sessions, runs })} />
      </div>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Stop researcher in Chat s1" }));
    fireEvent.click(
      screen.getByRole("button", { name: phase === "idle" ? "Keep running" : "Stop run" }),
    );
    const composer = screen.getByRole("textbox", { name: "composer" });
    composer.focus();
    expect(document.activeElement).toBe(composer);

    // The run raises a request, so its row moves up in the list. The user's own typing target
    // must keep focus regardless.
    const waiting = { s1: { ...sessions.s1, cards: [permissionCard("req-1", "researcher")] } };
    rerender(
      <div>
        <input aria-label="composer" />
        <AgentRuns {...baseProps({ sessions: waiting, runs })} />
      </div>,
    );
    expect(document.activeElement).toBe(composer);
  },
);

test("a stops prop is read instead of this component's own hook", () => {
  const sessions = { s1: view("s1", { turns: [turn("t0", [routing("r1")])] }) };
  const phase = vi.fn(() => ({ kind: "confirm" }) as const);
  const stops: RunStops = { phase, ask: vi.fn(), cancel: vi.fn(), send: vi.fn() };
  render(<AgentRuns {...baseProps({ sessions, runs: fakeRunsApi(), stops })} />);
  // This component's own hook would start every key idle (undefined), rendering a plain "Stop"
  // button; reading `stops.phase` instead shows the confirm dialog it (falsely) reports.
  expect(screen.getByText("Stop researcher now?")).toBeTruthy();
  expect(phase).toHaveBeenCalledWith("s1:r1");
});

test("requests feeds groupRuns: a peeked run that starts waiting reads its own waiting time", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date(0));
    const requests: RunRequests = new Map([
      ["s1", new Map([["tu-req-1", { run: "r1", raisedAt: 1000 }]])],
    ]);
    await peekThenWait({ api: fakeApi(), requests, nowMs: 5000 });
    expect(screen.getByText((text) => text.includes("waiting 4s"))).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});

test("Peek shows Stop for a live running row once runs is set", async () => {
  const api = fakeApi();
  const { container } = render(
    <AgentRuns
      {...baseProps({
        sessions: { s1: view("s1", { turns: [turn("t0", [routing("r1")])] }) },
        api,
        runs: fakeRunsApi(),
      })}
    />,
  );
  fireEvent.click(container.querySelector('[data-run-key="s1:r1"] .run-open') as HTMLElement);
  await flush();
  expect(container.querySelector(".run-peek .run-stop")).toBeTruthy();
});

test("the Stop that leaves Peek with its run hands focus to Back", async () => {
  const live = { s1: view("s1", { turns: [turn("t0", [routing("r1")])] }) };
  const props = baseProps({ sessions: live, api: fakeApi(), runs: fakeRunsApi() });
  const { container, rerender } = render(<AgentRuns {...props} />);
  fireEvent.click(container.querySelector('[data-run-key="s1:r1"] .run-open') as HTMLElement);
  await flush();
  fireEvent.click(container.querySelector(".run-stop") as HTMLElement);
  fireEvent.click(screen.getByRole("button", { name: "Stop run" }));
  await flush();
  const ended = { s1: view("s1", { turns: [turn("t0", [routing("r1", { status: "stopped" })])] }) };
  rerender(<AgentRuns {...props} sessions={ended} />);
  await flush();
  expect(container.querySelector(".run-stop-status")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Back" }));
});

test("Peek shows no Stop for a finished row even with runs set", async () => {
  const api = fakeApi();
  const sessions = {
    s1: view("s1", {
      turns: [turn("t0", [routing("r1", { status: "completed" })], { history: true })],
    }),
  };
  const { container } = render(
    <AgentRuns {...baseProps({ sessions, api, runs: fakeRunsApi() })} />,
  );
  fireEvent.click(container.querySelector('[data-run-key="s1:r1"] .run-open') as HTMLElement);
  await flush();
  expect(container.querySelector(".run-peek .run-stop")).toBeNull();
});

test("Peek offers Allow once/Deny for a needs row's own request once onDecide is set", async () => {
  const api = fakeApi();
  const onDecide = vi.fn(async () => {});
  const container = await peekThenWait({ api, onDecide });

  expect(container.querySelector(".run-peek-requests")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /^Allow once:/ }));
  expect(onDecide).toHaveBeenCalledWith("s1", "tu-req-1", true);
});

test("without onDecide, Peek offers no Allow/Deny even for a row with a pending request", async () => {
  const api = fakeApi();
  const container = await peekThenWait({ api });
  expect(container.querySelector(".run-peek-requests")).toBeNull();
});

const START = Date.parse("2026-12-07T09:00:00.000Z");

function shellRow(overrides: Partial<ShellRow> = {}): ShellRow {
  return {
    key: "shell:s1:t1",
    sessionId: "s1",
    blockId: "t1",
    command: "npm run dev",
    startedAt: START,
    ...overrides,
  };
}

test("a shell row shows its command and chat with an age, counted in Working, with Jump only", () => {
  // The row's age uses the later of `nowMs` and the component's own clock, so pin the clock too.
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date(START + 12 * 60_000));
    const onJump = vi.fn();
    const { container } = render(
      <AgentRuns
        {...baseProps({
          shells: [shellRow(), shellRow({ key: "shell:s2:t9", sessionId: "s2", blockId: "t9" })],
          selectedId: "s1",
          nowMs: START + 12 * 60_000,
          onJump,
        })}
      />,
    );
    expect(container.querySelector(".run-group .lbl")?.textContent).toBe("Working 2");
    expect(screen.queryByText("No agent runs in open chats.")).toBeNull();
    const rows = container.querySelectorAll(".run.chat-home-shell");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("npm run dev");
    expect(rows[0]?.textContent).toContain("this chat · 12m");
    expect(rows[1]?.textContent).toContain("Chat s2 · 12m");
    expect(container.querySelector(".chat-home-shell .run-stop")).toBeNull();
    expect(container.querySelector(".chat-home-shell .run-open")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Jump to npm run dev in this chat" }));
    expect(onJump).toHaveBeenCalledWith("s1", null);
  } finally {
    vi.useRealTimers();
  }
});

test("shell rows come after the running runs and add to their Working count", () => {
  const sessions = { s1: view("s1", { turns: [turn("t0", [routing("r1")])] }) };
  const { container } = render(
    <AgentRuns {...baseProps({ sessions, shells: [shellRow({ sessionId: "s1" })] })} />,
  );
  expect(container.querySelector(".run-group .lbl")?.textContent).toBe("Working 2");
  const keys = [...container.querySelectorAll(".run-group .run")].map(
    (el) => el.getAttribute("data-run-key") ?? "shell",
  );
  expect(keys).toEqual(["s1:r1", "shell"]);
});

test("the command renders as text and carries its full text as the title", () => {
  const command = '<img src=x onerror="alert(1)"> && sleep 999';
  const { container } = render(<AgentRuns {...baseProps({ shells: [shellRow({ command })] })} />);
  expect(container.querySelector(".chat-home-shell img")).toBeNull();
  const el = container.querySelector(".chat-home-shell-command");
  expect(el?.textContent).toBe(command);
  expect(el?.getAttribute("title")).toBe(command);
});

test("a shell row keeps the chat and the age in their own spans, so a long title cannot cut the age", () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date(START + 12 * 60_000));
    const { container } = render(
      <AgentRuns
        {...baseProps({
          shells: [shellRow({ sessionId: "s2" })],
          labelOf: () => "A very long chat title that cannot fit a 240 px sidebar",
          nowMs: START + 12 * 60_000,
        })}
      />,
    );
    const meta = container.querySelector(".chat-home-shell-meta");
    expect(meta?.querySelector(".chat-home-shell-chat")?.textContent).toBe(
      "A very long chat title that cannot fit a 240 px sidebar",
    );
    expect(meta?.querySelector(".chat-home-shell-age")?.textContent).toBe(" · 12m");
    expect(
      screen.getByRole("button", { name: /^Jump to npm run dev in A very long chat title/ }),
    ).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});

test("a shell row's CSS truncates the chat and pins the age", () => {
  const css = readCss(import.meta.url, "AgentRuns.css");
  const chat = ruleIn(css, ".chat-home-shell-chat");
  expect(chat).toMatch(/min-width:\s*0/);
  expect(chat).toMatch(/text-overflow:\s*ellipsis/);
  expect(ruleIn(css, ".chat-home-shell-age")).toMatch(/flex:\s*none/);
});

test("a shell with a null start shows its chat and no age", () => {
  const { container } = render(
    <AgentRuns {...baseProps({ shells: [shellRow({ startedAt: null })], nowMs: START })} />,
  );
  const meta = container.querySelector(".chat-home-shell-meta");
  expect(meta?.textContent).toBe("Chat s1");
  expect(meta?.textContent).not.toContain(" · ");
  expect(container.querySelector(".chat-home-shell-age")).toBeNull();
});

test("a shell with a known start shows its age; the tick runs with only shells", () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date(START));
    const { container } = render(
      <AgentRuns {...baseProps({ shells: [shellRow()], nowMs: START })} />,
    );
    expect(container.textContent).toContain("Chat s1 · 0s");
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(container.textContent).toContain("Chat s1 · 3s");
  } finally {
    vi.useRealTimers();
  }
});

test("without shells (or with none) nothing changes", () => {
  const { container } = render(<AgentRuns {...baseProps({ shells: [] })} />);
  expect(screen.getByText("No agent runs in open chats.")).toBeTruthy();
  expect(container.querySelector(".chat-home-shell")).toBeNull();
});

test("CSS: the shell command is mono and truncates; Jump does not shrink", () => {
  const css = readCss(import.meta.url, "AgentRuns.css");
  const command = ruleIn(css, ".chat-home-shell-command");
  expect(command).toMatch(/font-family:\s*var\(--font-mono\)/);
  expect(command).toMatch(/min-width:\s*0/);
  expect(command).toMatch(/text-overflow:\s*ellipsis/);
  expect(command).toMatch(/white-space:\s*nowrap/);
  expect(ruleIn(css, ".run-jump")).toMatch(/flex:\s*none/);
});

test("CSS: the shell icon box is 18px, as wide as the subagent face, glyph centred", () => {
  const icon = ruleIn(readCss(import.meta.url, "AgentRuns.css"), ".chat-home-shell-icon");
  expect(icon).toMatch(/width:\s*18px/);
  expect(icon).toMatch(/justify-content:\s*center/);
});

test("CSS: a group's count is dim, rows sit on the 7px text edge", () => {
  const css = readCss(import.meta.url, "AgentRuns.css");
  expect(ruleIn(css, ".run-group-count")).toMatch(/color:\s*var\(--t3\)/);
  // Heads and the fold sit on edge 0; a row paints a hover fill, so its text keeps edge 7.
  expect(ruleIn(css, ".run-group-head")).toMatch(/margin:\s*0 0 4px/);
  expect(ruleIn(css, ".run")).toMatch(/padding:\s*8px calc\(1px \+ 6px\)/);
});

/** A call of chat `s1` that handed work to `child`, and its place in the record. */
const handoverBlock = (id: string, childId: string): HandoverBlock => ({
  kind: "handover",
  id,
  status: "started",
  agent: "codex",
  title: `Card ${id}`,
  model: "",
  followUpTo: "",
  handover: `h-${id}`,
  childId,
  refusal: "",
});
const entry = (id: string, childId: string, over: Partial<HandoverEntry> = {}): HandoverEntry => ({
  handover: `h-${id}`,
  callId: id,
  sessionId: childId,
  agent: "codex",
  state: "working",
  askedAt: "2026-12-26T09:00:00Z",
  doneAt: null,
  givenAt: null,
  resetsAt: null,
  held: false,
  ...over,
});
const LATER = Date.parse("2026-12-26T09:02:10Z");

describe("the chats an open chat handed work to", () => {
  const ENDED = { state: "finished", doneAt: "2026-12-26T09:04:00Z" } as const;
  const asks = view("c-asks", {
    cards: [permissionCard("q", "")],
    turns: [turn("t0", [], { status: "running" })],
  });
  const sessions = {
    s1: view("s1", {
      turns: [
        turn("t0", [handoverBlock("old", "c-old")], { history: true }),
        turn("t1", [
          routing("r1"),
          routing("r2", { status: "completed" }),
          handoverBlock("goes", "c-goes"),
          handoverBlock("asks", "c-asks"),
          handoverBlock("done", "c-done"),
        ]),
      ],
    }),
    "c-asks": asks,
  };
  const mount = (over: Partial<AgentRunsProps> = {}) => {
    const handedOver = {
      chats: over.sessions ?? sessions,
      records: new Map([
        [
          "s1",
          [
            entry("old", "c-old", ENDED),
            entry("goes", "c-goes"),
            entry("asks", "c-asks"),
            entry("done", "c-done", ENDED),
          ],
        ],
      ]),
      titleOf: (id: string, card: string) => (id === "c-goes" ? "Add settings tests" : card),
      onOpen: vi.fn(),
      onStop: vi.fn(() => new Promise<void>(() => {})),
    };
    const props = baseProps({ sessions, nowMs: LATER, handedOver, ...over });
    return { ...render(<AgentRuns {...props} />), handedOver, onReviewed: props.onReviewed };
  };
  const rowOf = (key: string) => document.querySelector(`[data-run-key="${key}"]`) as HTMLElement;
  const words = (key: string) =>
    [...rowOf(key).querySelectorAll(".run-line")].map((el) => el.textContent);

  test("stand beside its subagents in the same groups, first the one that needs the user", () => {
    vi.useFakeTimers({ now: LATER });
    const { container } = mount();
    const keys = (group: string) =>
      [...container.querySelectorAll(`${group} [data-run-key]`)].map((el) =>
        el.getAttribute("data-run-key"),
      );
    expect(keys(".run-group:nth-child(1)")).toEqual(["asks", "s1:r1", "goes"]);
    expect(keys(".run-group:nth-child(2)")).toEqual(["s1:r2", "done"]);
    expect(keys(".run-done")).toEqual(["old"]);
    expect([...container.querySelectorAll(".lbl")].map((el) => el.textContent)).toEqual([
      "Working 3",
      "Ready for review 2",
      "Done 1",
    ]);
    vi.useRealTimers();
  });

  test("each says its logo, name, state, time and chat, in the card's words", () => {
    vi.useFakeTimers({ now: LATER });
    mount({ selectedId: "s1" });
    expect(rowOf("goes").querySelector('img[src="/logos/agents/codex.svg"]')).not.toBeNull();
    expect(words("goes")).toEqual(["Add settings tests", "Working · 2:10 · this chat"]);
    expect(words("asks")).toEqual(["Card asks", "Needs you · 2:10 · this chat"]);
    expect(words("done")).toEqual(["Card done", "Finished · 4 min · this chat"]);
    vi.useRealTimers();
  });

  test("Open shows the chat; a finished one counts as reviewed then, one at work does not", () => {
    const { handedOver, onReviewed } = mount();
    fireEvent.click(screen.getByRole("button", { name: "Open: Add settings tests" }));
    expect(handedOver.onOpen).toHaveBeenLastCalledWith("s1", "c-goes");
    expect(onReviewed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Open: Card done" }));
    expect(handedOver.onOpen).toHaveBeenLastCalledWith("s1", "c-done");
    expect(onReviewed).toHaveBeenCalledWith(["done"]);
  });

  test("Mark reviewed takes them along", () => {
    const { onReviewed } = mount();
    fireEvent.click(screen.getByRole("button", { name: "Mark reviewed" }));
    expect(onReviewed).toHaveBeenCalledWith(["s1:r2", "done"]);
  });

  test("Stop is the card's: one click, only while it works, and it says when it failed", async () => {
    const { handedOver } = mount();
    expect(screen.queryByRole("button", { name: "Stop: Card done" })).toBeNull();
    const stop = screen.getByRole("button", { name: "Stop: Add settings tests" });
    fireEvent.click(stop);
    fireEvent.click(stop);
    expect(handedOver.onStop.mock.calls).toEqual([["s1", "h-goes"]]);
    expect(words("goes").at(-1)).toBe("Stopping…");
    cleanup();

    const failing = mount();
    failing.handedOver.onStop.mockRejectedValueOnce(new Error("refused"));
    fireEvent.click(screen.getByRole("button", { name: "Stop: Add settings tests" }));
    await flush();
    expect(words("goes").at(-1)).toBe("Could not stop it. Try again.");
  });

  test("alone, they are the list; without any, nothing changes", () => {
    const alone = { s1: view("s1", { turns: [turn("t0", [handoverBlock("goes", "c-goes")])] }) };
    const { container, unmount, handedOver } = mount({ sessions: alone });
    expect(container.querySelector(".runs-empty")).toBeNull();
    expect(rowOf("goes")).not.toBeNull();
    unmount();
    const plain = { s1: view("s1", { turns: [turn("t0", [routing("r1")])] }) };
    const before = render(<AgentRuns {...baseProps({ sessions: plain })} />).container.innerHTML;
    cleanup();
    const none = { ...handedOver, chats: plain, records: new Map() };
    const { innerHTML } = mount({ sessions: plain, nowMs: 0, handedOver: none }).container;
    expect(innerHTML).toBe(before);
  });
});

test.each(["row", "peek"])(
  "a refused stop from the %s names the chat's own agent",
  async (from) => {
    const sessions = {
      s1: view("s1", { provider: "codex", turns: [turn("t0", [routing("r1")])] }),
    };
    const runs = fakeRunsApi(vi.fn().mockRejectedValue(new RunsApiError("refused")));
    const { container } = render(<AgentRuns {...baseProps({ sessions, runs, api: fakeApi() })} />);
    if (from === "peek") {
      fireEvent.click(container.querySelector('[data-run-key="s1:r1"] .run-open') as HTMLElement);
      await flush();
    }
    fireEvent.click(screen.getByRole("button", { name: /^Stop .+ in / }));
    fireEvent.click(screen.getByRole("button", { name: "Stop run" }));
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("Codex did not stop this run.");
  },
);
