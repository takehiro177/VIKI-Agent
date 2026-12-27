import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { HandoverEntry } from "../../clients/conversations/handoversApi";
import type { HandoversStore } from "../../state/handovers";
import { AppStore } from "../../state/store";
import {
  type Block,
  type Card,
  emptyView,
  type HandoverBlock,
  type SessionView,
  type Turn,
} from "../../state/view";
import { Conversation } from "./Conversation";
import { HandoverContext, renderLiveHandovers } from "./Handovers";

afterEach(cleanup);

const PARENT = "aaaaaaaa-0000-4000-8000-000000000001";
const CHILD = "bbbbbbbb-0000-4000-8000-000000000002";

const handover = (over: Partial<HandoverBlock> = {}): HandoverBlock => ({
  kind: "handover",
  id: "t1",
  agent: "codex",
  title: "Check the parser",
  model: "",
  followUpTo: "",
  handover: "h1",
  childId: CHILD,
  status: "started",
  refusal: "",
  ...over,
});

const turn = (blocks: Block[], over: Partial<Turn> = {}): Turn => ({
  id: "turn-1",
  user: { text: "go", at: "2026-01-01T00:00:00Z", command: "" },
  blocks,
  status: "running",
  usage: null,
  durationMs: 0,
  history: false,
  ...over,
});

const view = (sessionId: string, turns: Turn[], over: Partial<SessionView> = {}): SessionView => ({
  ...emptyView(sessionId),
  synced: true,
  turns,
  ...over,
});

const entry = (over: Partial<HandoverEntry> = {}): HandoverEntry => ({
  handover: "h1",
  callId: "t1",
  sessionId: CHILD,
  agent: "codex",
  state: "working",
  askedAt: "2026-01-01T00:00:00Z",
  doneAt: null,
  givenAt: null,
  resetsAt: null,
  held: false,
  ...over,
});

const tools = (rest: string): Block => ({
  kind: "tools",
  id: "c-tool",
  rows: [
    {
      id: "c-tool",
      tool: "Read",
      row: { head: "Read", rest, tail: "" },
      done: false,
      isError: false,
      summary: "",
      preview: "",
    },
  ],
});

const task = (blocks: Block[], over: Partial<Turn> = {}): Turn =>
  turn(blocks, {
    id: "child-turn",
    user: { text: "Cover the empty file.", at: "", command: "", fromAgent: "claude" },
    ...over,
  });

function mount(
  parent: SessionView,
  child: SessionView | null,
  entries: HandoverEntry[],
  extra: { stop?: HandoversStore["stop"]; give?: HandoversStore["give"] } = {},
) {
  const store = new AppStore();
  store.update(PARENT, () => parent);
  if (child) store.update(CHILD, () => child);
  const map = new Map([[PARENT, entries]]);
  const records: HandoversStore = {
    subscribe: () => () => {},
    snapshot: () => map,
    refresh: vi.fn(async () => {}),
    stop: extra.stop ?? vi.fn(async () => {}),
    give: extra.give ?? vi.fn(async () => {}),
    askedBy: () => null,
    reads: () => false,
  };
  const answered = vi.fn();
  const services = {
    store,
    observe: vi.fn(() => () => {}),
    records,
    answered,
    request: vi.fn((_sessionId: string, _toolUseId?: string) => (
      <button type="button" onClick={answered}>
        Allow once
      </button>
    )),
    open: vi.fn(),
    openUrl: vi.fn(),
  };
  // The window is open, so a request can be answered.
  Object.assign(store.getSnapshot(), { status: "open" });
  render(
    <HandoverContext.Provider value={{ parentId: PARENT, services }}>
      <Conversation
        view={parent}
        nowMs={0}
        onOpenUrl={() => {}}
        renderHandovers={renderLiveHandovers}
      />
    </HandoverContext.Provider>,
  );
  /** What the server says from now on; drawn with the next change of either chat. */
  const record = (over: Partial<HandoverEntry>) => map.set(PARENT, [entry(over)]);
  return { ...services, record };
}

test("without the window's services a handover reads as a card with no buttons", () => {
  const parent = view(PARENT, [
    turn([handover({ status: "refused", refusal: "agent_not_ready" })]),
  ]);
  render(<Conversation view={parent} nowMs={0} onOpenUrl={() => {}} />);
  expect(
    screen.getByRole("group", { name: /handed this to Codex: Check the parser/ }),
  ).toBeTruthy();
  expect(screen.getByText(/^Codex is not installed or not signed in$/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Open|Stop/ })).toBeNull();
});

test("neighbouring handovers go into one group", () => {
  const parent = view(PARENT, [turn([handover(), handover({ id: "t2", handover: "h2" })])]);
  render(<Conversation view={parent} nowMs={0} onOpenUrl={() => {}} />);
  expect(screen.getByRole("group", { name: "2 handed over" })).toBeTruthy();
});

test("the card follows the other chat, which it observes", () => {
  const services = mount(
    view(PARENT, [turn([handover()])]),
    view(CHILD, [task([tools("src/parser.py")])]),
    [entry()],
  );
  expect(screen.getByText("Read src/parser.py …")).toBeTruthy();
  expect(services.observe).toHaveBeenCalledWith(CHILD);
  act(() =>
    services.store.update(CHILD, (v) => ({ ...v, turns: [task([tools("src/lexer.py")])] })),
  );
  expect(screen.getByText("Read src/lexer.py …")).toBeTruthy();
});

const asks = (toolUseId: string): Card =>
  ({ kind: "permission", data: { kind: "tool", tool_use_id: toolUseId, tool: "Bash" } }) as never;
const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 520)));

test("the other chat's request is on the card, and a press already on its way misses it", async () => {
  const child = view(CHILD, [task([])], { cards: [asks("u1")] });
  const services = mount(view(PARENT, [turn([handover()])]), child, [entry()]);
  expect(services.request).toHaveBeenLastCalledWith(CHILD);
  const allow = screen.getByRole("button", { name: "Allow once" });
  const press = () => {
    fireEvent.mouseDown(allow, { detail: 1 });
    fireEvent.click(allow, { detail: 1 });
  };
  press();
  expect(services.answered).not.toHaveBeenCalled();
  await settled();
  // A press that began too early is not for it either, however late it ends.
  fireEvent.click(allow, { detail: 1 });
  expect(services.answered).not.toHaveBeenCalled();
  press();
  expect(services.answered).toHaveBeenCalledOnce();
});

test("the question before a start is asked on that handover's card", () => {
  const starting = handover({ status: "starting", handover: "", childId: "" });
  const services = mount(view(PARENT, [turn([starting])], { cards: [asks("t1")] }), null, []);
  expect(services.request).toHaveBeenLastCalledWith(PARENT, "t1");
  expect(screen.getByRole("button", { name: "Allow once" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^(Open|Stop)/ })).toBeNull();
  cleanup();
  const other = mount(view(PARENT, [turn([starting])], { cards: [asks("t9")] }), null, []);
  expect(other.request).not.toHaveBeenCalled();
  expect(screen.getAllByText("Starting").length).toBeGreaterThan(0);
});

test("Open and Stop act on that handover, and a failed Stop says so", async () => {
  const stop = vi.fn(async () => {
    throw new Error("no");
  });
  const services = mount(view(PARENT, [turn([handover()])]), null, [entry()], { stop });
  fireEvent.click(screen.getByRole("button", { name: "Open: Check the parser" }));
  expect(services.open).toHaveBeenCalledWith(PARENT, CHILD);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Stop: Check the parser" }));
  });
  expect(stop).toHaveBeenCalledWith(PARENT, "h1");
  expect(screen.getByText("Could not stop it. Try again.")).toBeTruthy();
  services.record({ state: "finished", doneAt: "2026-01-01T00:04:00Z" });
  const said: Block = { kind: "text", id: "a", text: "All green.", done: true };
  act(() => services.store.update(CHILD, () => view(CHILD, [task([said], { status: "success" })])));
  expect(document.querySelector(".handover-line")?.textContent).toBe("All green.");
});

test("a Stop that is out says so until the server answers, whatever the closing chat does", async () => {
  let answer: () => void = () => {};
  const stop = vi.fn(() => new Promise<void>((resolve) => (answer = resolve)));
  const child = view(CHILD, [task([])], { cards: [asks("u1")] });
  const services = mount(view(PARENT, [turn([handover()])]), child, [entry()], { stop });
  const line = () => document.querySelector(".handover-line")?.textContent;
  fireEvent.click(screen.getByRole("button", { name: "Stop: Check the parser" }));
  fireEvent.click(screen.getByRole("button", { name: "Stop: Check the parser" }));
  expect(stop).toHaveBeenCalledTimes(1);
  expect(line()).toBe("Stopping…");
  expect(screen.queryByRole("button", { name: "Allow once" })).toBeNull();
  const ended = view(CHILD, [task([], { status: "cancelled" })]);
  act(() => services.store.update(CHILD, () => ended));
  expect(line()).toBe("Stopping…");
  act(() => services.store.update(CHILD, () => ({ ...ended, closed: true })));
  expect(line()).toBe("Stopping…");
  services.record({ state: "stopped", doneAt: "2026-01-01T00:04:00Z" });
  await act(async () => answer());
  expect(line()).toBe("Stopped");
});

test("a finished handover unfolds the task, the steps and the result", () => {
  const child = view(CHILD, [
    task(
      [
        tools("src/parser.py"),
        { kind: "text", id: "a", text: "Added **three** tests.", done: true },
      ],
      {
        status: "success",
      },
    ),
  ]);
  mount(view(PARENT, [turn([handover()])]), child, [
    entry({ state: "finished", doneAt: "2026-01-01T00:04:00Z" }),
  ]);
  expect(screen.getByText("Added three tests.")).toBeTruthy();
  expect(screen.getByText("4 min")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Check the parser/, expanded: false }));
  expect(screen.getByText("Cover the empty file.")).toBeTruthy();
  expect(screen.getByText("Read src/parser.py …")).toBeTruthy();
});

test.each([
  ["", "cancelled", "Stopped"],
  ["", "success", "Not started"],
  ["declined", "success", "Not started · You said no"],
  ["a_later_code", "success", "Not started"],
] as const)("a call refused as %j in a reply that ended %s reads %s", (refusal, status, line) => {
  const refused = handover({ status: "refused", refusal, childId: "", handover: "" });
  mount(view(PARENT, [turn([refused], { status })]), null, []);
  expect(document.querySelector(".handover-line")?.textContent).toBe(line);
});

test("the server's record wins over a stopped call's refusal", () => {
  mount(
    view(PARENT, [
      turn([handover({ status: "refused", refusal: "", childId: "" })], { status: "cancelled" }),
    ]),
    null,
    [entry()],
  );
  expect(screen.getByRole("button", { name: "Stop: Check the parser" })).toBeTruthy();
});

test("a wait says for whom, then brings the result", () => {
  const wait: Block = { kind: "handback", id: "t9", done: false, states: [] };
  mount(
    view(PARENT, [turn([handover(), { kind: "text", id: "x", text: "ok", done: true }, wait])]),
    null,
    [entry()],
  );
  expect(screen.getByText("Waiting for Codex")).toBeTruthy();
  cleanup();
  mount(
    view(PARENT, [
      turn([
        handover(),
        { kind: "handback", id: "t9", done: true, states: [{ handover: "h1", state: "finished" }] },
      ]),
    ]),
    null,
    [entry({ state: "finished", doneAt: "2026-01-01T00:04:00Z" })],
  );
  expect(screen.getByText("Result: Check the parser · 4 min")).toBeTruthy();
});

test("in a Codex chat the cards, the wait and the results go between Codex and Claude Code", () => {
  const work = [
    handover({ agent: "claude" }),
    handover({ id: "t2", agent: "claude", handover: "h2" }),
  ];
  const show = (done: boolean, entries: HandoverEntry[], turns: Turn[] = []) => {
    const states = done ? ["h1", "h2"].map((id) => ({ handover: id, state: "finished" })) : [];
    const wait: Block = { kind: "handback", id: "t9", done, states };
    const parent = view(PARENT, [turn([...work, wait]), ...turns], { provider: "codex" });
    mount(parent, null, entries);
  };
  const both = (over: Partial<HandoverEntry>) => [
    entry({ agent: "claude", ...over }),
    entry({ agent: "claude", handover: "h2", callId: "t2", ...over }),
  ];
  show(false, both({}));
  const cards = { name: "Codex handed this to Claude Code: Check the parser" };
  expect(screen.getByRole("group", { name: "2 handed over" })).toBeTruthy();
  expect(screen.getAllByRole("group", cards)).toHaveLength(2);
  expect(screen.getByText("Waiting for Claude Code")).toBeTruthy();
  cleanup();

  const back = turn([], { id: "turn-2", user: null, returned: [["h1", "finished"]] });
  show(true, both({ state: "finished", doneAt: "2026-01-01T00:04:00Z" }), [back]);
  expect(screen.getAllByText("Claude Code to Codex")).toHaveLength(3);
});

test("another agent's task is never the user's own message, nor theirs to retry", () => {
  const show = (stopped: Turn) =>
    render(
      <Conversation
        view={view(CHILD, [stopped])}
        nowMs={0}
        onOpenUrl={() => {}}
        onRetryTurn={() => {}}
      />,
    );
  show(task([], { status: "cancelled" }));
  expect(screen.getByText("From Claude Code")).toBeTruthy();
  expect(screen.getByText("Cover the empty file.")).toBeTruthy();
  expect(document.querySelector(".user-turn")).toBeNull();
  expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
  cleanup();
  show(turn([], { status: "cancelled" }));
  expect(screen.getByRole("button", { name: /Retry/ })).toBeTruthy();
});

test("a follow-up is its own card; the first keeps its finished state", () => {
  mount(view(PARENT, [turn([handover(), handover({ id: "t2", followUpTo: "h1" })])]), null, [
    entry({ state: "finished", doneAt: "2026-01-01T00:04:00Z" }),
    entry({ callId: "t2" }),
  ]);
  expect(screen.getByText("1 working · 1 finished")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Stop: Check the parser" })).toHaveLength(1);
});

const ended = (over: Partial<HandoverEntry> = {}) =>
  entry({ state: "finished", doneAt: "2026-01-01T00:04:00Z", ...over });
const done = (blocks: Block[], over: Partial<Turn> = {}) =>
  turn(blocks, { status: "success", ...over });
const GIVE = { name: "Give to this chat: Check the parser" };

// The work goes along when the chat's agent changes, so its result comes to the present one.
const EARLIER = { part: { sessionId: "before", provider: "codex" } } as const;
test.each([
  ["", {}],
  [" that an earlier part of the chat asked for", EARLIER],
])("a result%s that waits has one button, which gives it to this chat", async (_, part) => {
  const give = vi.fn(async () => {});
  mount(view(PARENT, [done([handover()], part)]), null, [ended({ held: true })], { give });
  fireEvent.click(screen.getByRole("button", GIVE));
  await act(async () => {});
  expect(give).toHaveBeenCalledWith(PARENT);
  expect(screen.queryByText("Giving it to this chat…")).toBeNull();
});

test("the button is not offered for a result that does not wait, nor while the chat runs", () => {
  mount(view(PARENT, [done([handover()])]), null, [ended()]);
  expect(screen.queryByRole("button", GIVE)).toBeNull();
  cleanup();
  mount(view(PARENT, [done([handover()]), turn([], { id: "turn-2" })]), null, [
    ended({ held: true }),
  ]);
  expect(screen.queryByRole("button", GIVE)).toBeNull();
});

test("a click on the button says so until the server answers, and a refusal is said too", async () => {
  let refuse = (_error: Error): void => {};
  const give = vi.fn(() => new Promise<void>((_, reject) => (refuse = reject)));
  mount(view(PARENT, [done([handover()])]), null, [ended({ held: true })], { give });
  fireEvent.click(screen.getByRole("button", GIVE));
  expect(screen.getByText("Giving it to this chat…")).toBeTruthy();
  expect(screen.queryByRole("button", GIVE)).toBeNull();
  await act(async () => refuse(new Error("handovers_refused")));
  expect(screen.getByText("Could not give it. Try again.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", GIVE));
  expect(give).toHaveBeenCalledTimes(2);
});

test("a refusal is gone once the chat has run again", async () => {
  const give = vi.fn(() => Promise.reject(new Error("handovers_refused")));
  const asked = done([handover()]);
  const { store } = mount(view(PARENT, [asked]), null, [ended({ held: true })], { give });
  fireEvent.click(screen.getByRole("button", GIVE));
  await act(async () => {});
  expect(screen.getByText("Could not give it. Try again.")).toBeTruthy();
  for (const status of ["running", "success"] as const)
    act(() =>
      store.update(PARENT, () => view(PARENT, [asked, turn([], { id: "turn-2", status })])),
    );
  expect(screen.queryByText("Could not give it. Try again.")).toBeNull();
  expect(screen.getByRole("button", GIVE)).toBeTruthy();
});

const returnedTo = (blocks: Block[]) => {
  const returned = done([...blocks, { kind: "text", id: "r", text: "It passes.", done: true }], {
    id: "turn-2",
    user: null,
    returned: [["h1", "finished"]],
    returnedAt: "2026-01-01T00:04:00Z",
  });
  mount(view(PARENT, [done([handover()]), returned]), null, [ended({ givenAt: "x" })]);
  return document.querySelector('[data-turn-id="turn-2"]');
};

test("a turn the app opened shows the result line where a bubble would be", () => {
  const second = returnedTo([]);
  expect(second?.querySelector(".handback")?.textContent).toContain(
    "Result: Check the parser · 4 min",
  );
  expect(second?.textContent).toContain("It passes.");
  expect(second?.querySelector(".user-at")).toBeNull();
});

test("the reply's own handover_result draws no second line for it", () => {
  const second = returnedTo([
    { kind: "handback", id: "t6", done: true, states: [{ handover: "h1", state: "finished" }] },
  ]);
  expect(second?.querySelectorAll(".handback")).toHaveLength(1);
});

test("a follow-up made and read in that reply has its own line", () => {
  const second = returnedTo([
    handover({ id: "t7", title: "Cover the empty file", followUpTo: "h1" }),
    { kind: "handback", id: "t8", done: true, states: [{ handover: "h1", state: "failed" }] },
  ]);
  const lines = [...(second?.querySelectorAll(".handback") ?? [])].map((line) => line.textContent);
  expect(lines).toHaveLength(2);
  expect(lines[1]).toContain("Failed: Cover the empty file");
});

const readCheck = (over: Partial<HandoverEntry> = {}) =>
  entry({ state: "finished", doneAt: "2026-01-01T00:04:00Z", review: true, ...over });

test("a check says it reads a copy and how many files changed since", () => {
  mount(
    view(PARENT, [turn([handover({ review: true })], { status: "success" })]),
    view(CHILD, [task([tools("src/parser.py")], { status: "success" })]),
    [readCheck({ moved: 3 })],
  );
  expect(screen.getByText("Reads a copy")).toBeTruthy();
  expect(screen.getByText(/^3 files changed since/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { expanded: false, name: /Check the parser/ }));
  expect(screen.getByText(/as it was when the copy was made/)).toBeTruthy();
});

test.each([[0], [undefined]])("a check with %s changed files says nothing about them", (moved) => {
  mount(view(PARENT, [turn([handover({ review: true })])]), null, [
    readCheck(moved === undefined ? {} : { moved }),
  ]);
  expect(screen.getByText("Reads a copy")).toBeTruthy();
  expect(screen.queryByText(/changed since/)).toBeNull();
});

test("ordinary work has neither", () => {
  mount(view(PARENT, [turn([handover()])]), null, [entry()]);
  expect(screen.queryByText("Reads a copy")).toBeNull();
});

test("a follow-up's card learns from the record that it reads a copy", () => {
  mount(view(PARENT, [turn([handover({ followUpTo: "h1" })])]), null, [readCheck({ moved: 1 })]);
  expect(screen.getByText("Reads a copy")).toBeTruthy();
  expect(screen.getByText(/^1 file changed since/)).toBeTruthy();
});
