import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import {
  AT,
  toolDone,
  toolStarted,
  turnDone,
  turnStarted,
  userMessage,
  view,
} from "../../accept/m2b/fakes";
import type { SessionRow } from "../../protocol";
import { emptyView, type SessionView, type ToolRowView, type Turn } from "../../state/view";
import type { RowContext } from "./rowState";
import { SessionList, type SessionListProps } from "./SessionList";

afterEach(cleanup);
const row: SessionRow = {
  session_id: "s1",
  title: "Activity",
  first_prompt: "",
  entrypoint: "viki-agent",
  modified: new Date(2026, 9, 12, 12).toISOString(),
  cli_version: "",
  other: false,
};
const turn = (over: Partial<Turn> = {}): Turn => ({
  id: "t1",
  user: null,
  blocks: [],
  status: "success",
  usage: null,
  durationMs: 0,
  history: false,
  ...over,
});
/** The state the row's mark shows, read from the shared StateMark's `data-state`. */
const markState = (container: HTMLElement) =>
  container.querySelector(".sess .m .state-mark")?.getAttribute("data-state") ?? null;
/** The row's words with the mark's own sr-only word left out. */
const metaWords = (container: HTMLElement) =>
  [...(container.querySelector(".m")?.childNodes ?? [])]
    .filter((node) => !(node instanceof HTMLElement && node.querySelector(".state-mark")))
    .map((node) => node.textContent)
    .join("");
/** No old edge, no old class, no old dot: only the mark marks the state. */
function expectNoEdge(container: HTMLElement) {
  expect(container.querySelector(".sess-activity")).toBeNull();
  expect(container.querySelector(".sess-has-activity")).toBeNull();
  expect(container.querySelector(".sess-dot")).toBeNull();
}
function mount(
  view: SessionView | null,
  over: Partial<RowContext> = {},
  props: Partial<SessionListProps> = {},
) {
  return render(
    <SessionList
      groups={[{ label: "Today", rows: [row] }]}
      other={[]}
      selectedId="s1"
      liveIds={new Set(["s1"])}
      nowMs={Date.now()}
      onOpen={vi.fn()}
      rowContext={{
        app: { sessions: view ? { s1: view } : {}, others: [], status: "open" },
        elsewhere: new Map(),
        ...over,
      }}
      {...props}
    />,
  );
}
const synced = { ...emptyView("s1"), synced: true, generation: "g1", requestId: "r1" };
const shells = [{ block_id: "r1", description: "private job", started_at: row.modified }];
function tool(name: string, over: Partial<ToolRowView> = {}): ToolRowView {
  return {
    id: name,
    tool: name,
    row: { head: name, rest: "private path", tail: "" },
    done: false,
    isError: false,
    summary: "",
    preview: "",
    ...over,
  };
}
function running(...rows: ToolRowView[]): Turn {
  return turn({ status: "running", blocks: [{ kind: "tools", id: "b1", rows }] });
}
const routed = {
  kind: "routing",
  id: "b2",
  agent: "helper",
  model: "",
  description: "",
  reason: "",
  status: "running",
  tools: [tool("Bash")],
} satisfies Turn["blocks"][number];
function start(status: "starting" | "started") {
  const names = { agent: "codex", title: "Add tests", model: "", followUpTo: "", refusal: "" };
  return {
    ...names,
    kind: "handover",
    id: "b4",
    handover: status === "started" ? "h1" : "",
    childId: "",
    status,
  } satisfies Turn["blocks"][number];
}

test.each([
  ["Shell", running(tool("Shell")), "Awaiting result"],
  ["Bash", running(tool("Bash")), "Awaiting result"],
  ["PowerShell", running(tool("PowerShell")), "Awaiting result"],
  ["command field", running(tool("Run", { command: "private command" })), "Awaiting result"],
  [
    "parallel",
    running(tool("Read"), tool("Bash"), tool("Write", { done: true })),
    "Awaiting result",
  ],
  ["non-command", running(tool("Bash", { done: true }), tool("Read")), "Using tool…"],
  ["finished", running(tool("Bash", { done: true })), "writing…"],
  ["routing", { ...running(), blocks: [routed] }, "Awaiting result"],
  ["finished route", { ...running(), blocks: [{ ...routed, status: "completed" }] }, "writing…"],
  [
    "a wait for another agent",
    { ...running(), blocks: [{ kind: "handback", id: "b3", done: false, states: [] }] },
    "Using tool…",
  ],
  [
    "a wait that is over",
    { ...running(), blocks: [{ kind: "handback", id: "b3", done: true, states: [] }] },
    "writing…",
  ],
  ["a start under way", { ...running(), blocks: [start("starting")] }, "Using tool…"],
  ["work handed over", { ...running(), blocks: [start("started")] }, "writing…"],
  ["history", { ...running(tool("Bash")), history: true }, "writing…"],
] satisfies [string, Turn, string][])(
  "%s reflects only pending calls in this turn",
  (_label, latest, words) => {
    const { container } = mount({ ...synced, turns: [running(tool("Bash")), latest] });
    expect(metaWords(container)).toBe(words);
    expect(markState(container)).toBe("working");
    expect(container.innerHTML).not.toContain("private");
  },
);

test("a command stays pending across steers until its result or the end of the turn", () => {
  function steer(id: string) {
    return [
      { type: "steer.pending", data: { steer_id: id, text: id, command: "", images: 0, at: AT } },
      { type: "steer.ended", data: { steer_id: id, outcome: "started" } },
      userMessage(id),
    ];
  }
  function words(state: SessionView) {
    const { container, unmount } = mount({ ...state, synced: true });
    const text = metaWords(container);
    unmount();
    return text;
  }
  const first = view([turnStarted, toolStarted("b", "Shell", tool("Shell").row), ...steer("one")]);
  expect(words(first)).toBe("Awaiting result");
  const second = view([toolStarted("r", "Read", tool("Read").row), ...steer("two")], first);
  expect(words(second)).toBe("Awaiting result");
  const readOnly = view([toolDone("b")], second);
  expect(words(readOnly)).toBe("Using tool…");
  expect(words(view([toolDone("r")], readOnly))).toBe("writing…");

  const cancelled = view([turnDone("cancelled")], second);
  expect(words(cancelled)).toBe("live · idle");
  expect(words(view([userMessage("new turn")], cancelled))).toBe("writing…");
});

test.each([
  [{ backgroundShells: shells }, "Background command"],
  [{ background: 1 }, "Background agent"],
  [{ backgroundShells: shells, background: 2 }, "Background work"],
] satisfies [Partial<SessionView>, string][])(
  "background work %o supersedes completion",
  (over, words) => {
    const { container } = mount({ ...synced, turns: [turn()], ...over });
    expect(metaWords(container)).toBe(words);
    expect(markState(container)).toBe("working");
    expect(container.innerHTML).not.toContain("private");
  },
);

test.each([
  ["closed", true, "Offline"],
  ["reconnecting", false, "Offline"],
  ["open", false, "Syncing…"],
] satisfies [RowContext["app"]["status"], boolean, string][])(
  "%s socket with synced=%s suppresses stale activity",
  (status, ready, words) => {
    for (const turns of [[turn()], [running(tool("Bash"))]]) {
      const view = { ...synced, synced: ready, turns, backgroundShells: shells };
      const { container, unmount } = mount(view, {
        app: { status, sessions: { s1: view }, others: [] },
      });
      expect(metaWords(container)).toBe(words);
      expect(markState(container)).toBeNull();
      expectNoEdge(container);
      unmount();
    }
  },
);

const organized = {
  organization: {
    isPinned: () => false,
    pending: new Set<string>(),
    onRename: vi.fn(),
    onPin: vi.fn(),
  },
  archive: { isArchived: () => false, pending: new Set<string>(), onToggle: vi.fn() },
};

test("an explicit block outranks running and background work", () => {
  const { container } = mount({
    ...synced,
    turns: [running(tool("Bash"))],
    background: 1,
    blocked: {
      reason: "live_elsewhere",
      holder: { session_id: "s1", entrypoint: "cli", title: "", pid: 1 },
    },
  });
  expect(metaWords(container)).toBe("CLIlive elsewhere");
  expect(markState(container)).toBeNull();
});

test("an elsewhere report outranks background work, but a current local call outranks the report", () => {
  const context = { elsewhere: new Map([["s1", "cli"]]) };
  const view = { ...synced, background: 1 };
  const idle = mount(view, context);
  expect(metaWords(idle.container)).toBe("CLIlive elsewhere");
  idle.unmount();
  const active = mount({ ...view, turns: [running(tool("Bash"))] }, context);
  expect(metaWords(active.container)).toBe("Awaiting result");
});

test("a refused open is not still syncing", () => {
  const { container } = mount({
    ...synced,
    synced: false,
    turns: [turn()],
    openRefused: "unavailable",
  });
  expect(metaWords(container)).toBe("Unavailable");
  expect(markState(container)).toBeNull();
});

test("a manual test wait replaces idle and completion on an eligible row", () => {
  const { container } = mount(
    { ...synced, turns: [turn()] },
    {},
    {
      ...organized,
      organization: { ...organized.organization, unreadOf: () => true },
      folderOf: () => "Workspace",
      testWaitOf: () => ({ marked: true, toggle: vi.fn() }),
    },
  );
  expect(screen.getByTitle("Marked as waiting for tests in this window").textContent).toBe(
    "Test queue",
  );
  expect(screen.getByRole("button", { name: /Activity.*Test queue/ })).toBeTruthy();
  expect(container.querySelector('.m [data-icon="clock"]')).not.toBeNull();
  expect(screen.getByRole("button", { name: "Session menu" })).toBeTruthy();
  expect(screen.getByText("Unread")).toBeTruthy();
  expect(screen.getByText("Workspace")).toBeTruthy();
  expect(metaWords(container)).not.toContain("idle");
  expect(markState(container)).toBeNull();
  expectNoEdge(container);
});

test.each([
  { turns: [running(tool("Bash"))] },
  { turns: [turn()], backgroundShells: shells },
  { turns: [turn()], closed: true },
] satisfies Partial<SessionView>[])("manual waits do not override %o", (over) => {
  const testWaitOf = vi.fn(() => ({ marked: true, toggle: vi.fn() }));
  mount({ ...synced, ...over }, {}, { ...organized, testWaitOf });
  expect(testWaitOf).not.toHaveBeenCalled();
});
test.each([false, true])(
  "running and thinking both show the working mark (thinking %s)",
  (thinking) => {
    const blocks: Turn["blocks"] = thinking
      ? [{ kind: "thinking", id: "b1", text: "", done: false, durationMs: null }]
      : [];
    const { container } = mount({
      ...emptyView("s1"),
      turns: [turn({ status: "running", blocks })],
    });
    expect(markState(container)).toBe("working");
    expect(container.querySelector(".state-mark-dot.breathe")).not.toBeNull();
    expect(metaWords(container)).toBe("writing…");
    expect(container.querySelector(".state-mark")?.parentElement?.getAttribute("aria-hidden")).toBe(
      "true",
    );
    expect(container.querySelector(".sess-selected")).not.toBeNull();
    expectNoEdge(container);
  },
);
test("the mark is hidden from assistive tech, so the row's name stays its title and meta", () => {
  mount({ ...emptyView("s1"), turns: [turn({ status: "running" })] });
  expect(screen.getByRole("button", { name: "Activitywriting…" })).toBeTruthy();
});
test.each([
  ["open", turn()],
  ["open", running(tool("Bash"))],
  ["reconnecting", running(tool("Bash"))],
] satisfies [RowContext["app"]["status"], Turn][])(
  "an open decision gets the needs mark while %s with %o",
  (status, latest) => {
    const view: SessionView = {
      ...synced,
      synced: status === "open",
      turns: [latest],
      cards: [
        {
          kind: "permission",
          nativeRequest: null,
          data: {
            tool_use_id: "p1",
            kind: "tool",
            tool: "Read",
            summary: "",
            question: "",
            reason: "",
            agent: "",
            plan: "",
          },
        },
      ],
    };
    const { container } = mount(view, { app: { status, sessions: { s1: view }, others: [] } });
    expect(markState(container)).toBe("needs");
    expect(container.querySelector(".chip")?.textContent).toBe("Needs review");
    expectNoEdge(container);
  },
);
test("only an observed successful latest turn gets a done mark, a static check", () => {
  const { container } = mount({ ...emptyView("s1"), turns: [turn()] });
  expect(markState(container)).toBe("done");
  expect(container.querySelector(".state-mark-dot")).toBeNull();
  expect(metaWords(container)).toBe("live · idle");
  expectNoEdge(container);
});
test.each([
  ["idle", {}],
  ["history", { turns: [turn({ history: true })] }],
  ["cancelled latest", { turns: [turn(), turn({ status: "cancelled" })] }],
  ["failed latest", { turns: [turn(), turn({ status: "error" })] }],
  ["closed", { turns: [turn()], closed: true }],
  ["error", { turns: [turn()], error: { code: "crashed", message: "", recoverable: false } }],
  [
    "blocked",
    {
      turns: [turn()],
      blocked: {
        reason: "live_elsewhere",
        holder: { session_id: "s1", entrypoint: "cli", title: "", pid: 1 },
      },
    },
  ],
  ["rate limit", { turns: [turn()], rateLimit: { status: "rejected", kind: "", resets_at: 0 } }],
  ["compacting", { turns: [turn()], compacting: true }],
] satisfies [string, Partial<SessionView>][])("%s does not claim completion", (_label, over) => {
  const { container } = mount({ ...emptyView("s1"), ...over });
  expect(container.querySelector(".state-mark")).toBeNull();
  expect(container.querySelector(".sess-activity")).toBeNull();
});
test("a finished reply whose background agents still run reads as working", () => {
  const { container } = mount({
    ...emptyView("s1"),
    synced: true,
    turns: [turn()],
    background: 2,
  });
  expect(markState(container)).toBe("working");
  expect(metaWords(container)).toBe("Background agent");
});
test("an unheld or externally held session does not claim completion", () => {
  expect(mount(null).container.querySelector(".state-mark")).toBeNull();
  cleanup();
  expect(
    mount(
      { ...emptyView("s1"), turns: [turn()] },
      { elsewhere: new Map([["s1", "cli"]]) },
    ).container.querySelector(".state-mark"),
  ).toBeNull();
});
test("a write tool's session still gets the done mark once idle, with no chip", () => {
  const blocks: Turn["blocks"] = [
    {
      kind: "tools",
      id: "b1",
      rows: [
        {
          id: "r1",
          tool: "Write",
          row: { head: "Write", rest: "", tail: "" },
          done: true,
          isError: false,
          summary: "",
          preview: "",
        },
      ],
    },
  ];
  const { container } = mount({ ...emptyView("s1"), turns: [turn({ blocks })] });
  expect(markState(container)).toBe("done");
  expect(container.querySelector(".chip")).toBeNull();
  expect(metaWords(container)).toBe("live · idle");
});
test("legacy callers retain their breathing dot without a mark", () => {
  const { container } = render(
    <SessionList
      groups={[{ label: "Today", rows: [row] }]}
      other={[]}
      selectedId={null}
      liveIds={new Set(["s1"])}
      nowMs={Date.now()}
      onOpen={vi.fn()}
    />,
  );
  expect(container.querySelector(".state-mark")).toBeNull();
  expect(container.querySelector(".sess-dot.breathe")).not.toBeNull();
});
