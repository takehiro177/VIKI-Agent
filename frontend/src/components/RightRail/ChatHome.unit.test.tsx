import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import {
  type Card,
  emptyView,
  type SessionView,
  type ToolRowView,
  type Turn,
} from "../../state/view";
import { ChatHome } from "./ChatHome";

afterEach(cleanup);

const NOW = new Date(2026, 11, 7, 15, 0, 0).getTime();
const at = (hour: number, minute: number) => new Date(2026, 11, 7, hour, minute).toISOString();

function turn(id: string, overrides: Partial<Turn> = {}): Turn {
  return {
    id,
    user: { text: `prompt ${id}`, command: "", at: at(14, 31) },
    blocks: [],
    status: "success",
    usage: null,
    durationMs: 0,
    history: false,
    ...overrides,
  };
}

function view(turns: Turn[], overrides: Partial<SessionView> = {}): SessionView {
  // historyCursor null: the whole history is here (a chat started in this window), unless a test
  // says otherwise.
  return { ...emptyView("s1"), info: null, turns, historyCursor: null, ...overrides };
}

function toolRow(tool: string): ToolRowView {
  return {
    id: `${tool}-1`,
    tool,
    row: { head: tool, rest: "x", tail: "" },
    done: true,
    isError: false,
    summary: "",
    preview: "",
  };
}

const QUESTION: Card = {
  kind: "question",
  data: {
    tool_use_id: "q1",
    questions: [{ header: "Pick", question: "Which one?", options: [], multi_select: false }],
  },
  nativeRequest: null,
};

function mount(v: SessionView, props: { open?: boolean; onJump?: (id: string) => void } = {}) {
  const onToggle = vi.fn();
  const onJump = props.onJump ?? vi.fn();
  render(
    <ChatHome
      view={v}
      nowMs={NOW}
      outlineOpen={props.open ?? true}
      onToggleOutline={onToggle}
      onJump={onJump}
    />,
  );
  return { onToggle, onJump };
}

test("a chat with no turns says nothing has run, with the Ready word and no sub-line", () => {
  mount(view([]));
  const card = screen.getByRole("region", { name: "Chat status" });
  expect(within(card).getByText("Nothing has run in this chat yet.")).toBeTruthy();
  expect(within(card).getAllByText("Ready")).toHaveLength(1);
  expect(card.textContent).not.toMatch(/Turn|waiting/);
});

test("a stopped turn reads Stopped, once", () => {
  mount(view([turn("a", { status: "cancelled", durationMs: 360_000 })]));
  const card = screen.getByRole("region", { name: "Chat status" });
  expect(within(card).getAllByText("Stopped")).toHaveLength(1);
  expect(within(card).getByText("Turn 1 · nothing is waiting for you")).toBeTruthy();
});

test("a running turn reads Working with its age in minutes and an asked sub-line", () => {
  mount(
    view([
      turn("a", {
        status: "running",
        asked: true,
        user: { text: "go", command: "", at: at(14, 58) },
      }),
    ]),
  );
  const card = screen.getByRole("region", { name: "Chat status" });
  expect(within(card).getAllByText("Working")).toHaveLength(1);
  expect(within(card).getByText("2m")).toBeTruthy();
  // The card data carries no time of its own, so the sub-line names none.
  expect(within(card).getByText("Turn 1 · asked you")).toBeTruthy();
  expect(card.textContent).not.toContain("14:58");
});

test("a finished live turn says how long ago it ended", () => {
  mount(
    view([turn("a", { durationMs: 60_000, user: { text: "go", command: "", at: at(14, 53) } })]),
  );
  expect(screen.getByText("6m ago")).toBeTruthy();
  expect(screen.getAllByText("Done")).toHaveLength(1);
});

test.each([false, true])("Home shows the reported Codex turn duration (history %s)", (history) => {
  mount(view([turn("a", { durationMs: 40_000, history })], { provider: "codex" }));
  const card = screen.getByRole("region", { name: "Chat status" });
  expect(within(card).getByText(/40s elapsed/)).toBeTruthy();
});

test("a failed chat and a chat that needs you read their words", () => {
  mount(view([turn("a", { status: "error" })]));
  expect(screen.getAllByText("Failed")).toHaveLength(1);
  cleanup();
  mount(view([turn("a")], { cards: [QUESTION] }));
  expect(screen.getAllByText("Needs you")).toHaveLength(1);
  expect(screen.getByText("Which one?")).toBeTruthy();
  expect(screen.queryByText(/nothing is waiting/)).toBeNull();
});

test("a reopened chat still loading its history says nothing is empty and no turn number", () => {
  mount(view([], { historyCursor: undefined, historyLoading: true }));
  const card = screen.getByRole("region", { name: "Chat status" });
  expect(within(card).getAllByText("Ready")).toHaveLength(1);
  expect(card.textContent).not.toMatch(/Nothing has run|Turn/);
});

test("a chat whose history page failed does not claim nothing has run", () => {
  mount(view([], { historyCursor: null, historyError: "unavailable" }));
  const card = screen.getByRole("region", { name: "Chat status" });
  expect(card.textContent).not.toMatch(/Nothing has run|Turn/);
});

test("older pages left: partial turns carry no Turn n and no empty line", () => {
  mount(view([], { historyCursor: "c1" }));
  const card = screen.getByRole("region", { name: "Chat status" });
  expect(card.textContent).not.toMatch(/Nothing has run|Turn/);
  cleanup();
  mount(view([turn("a")], { historyCursor: "c1" }));
  expect(screen.getByRole("region", { name: "Chat status" }).textContent).not.toMatch(/Turn \d/);
});

test("a history turn shows no time and leaves out Turn n while older pages wait", () => {
  mount(view([turn("a", { history: true })], { historyCursor: "c1" }));
  const card = screen.getByRole("region", { name: "Chat status" });
  expect(card.textContent).not.toMatch(/ago|Turn/);
  expect(within(card).getByText("nothing is waiting for you")).toBeTruthy();
});

test("the outline lists rows in time order with marks named for a screen reader", () => {
  const rows = toolRow("Edit");
  mount(
    view([
      turn("a", { blocks: [{ kind: "tools", id: "b1", rows: [rows] }] as Turn["blocks"] }),
      turn("b", { asked: true, status: "running" }),
      turn("c"),
    ]),
  );
  const buttons = screen.getAllByRole("button", { name: /prompt/ });
  expect(buttons.map((b) => b.textContent)).toEqual([
    expect.stringContaining("prompt a"),
    expect.stringContaining("prompt b"),
    expect.stringContaining("prompt c"),
  ]);
  expect(
    within(buttons[0] as HTMLElement).getByRole("img", { name: "Changed files" }),
  ).toBeTruthy();
  expect(within(buttons[1] as HTMLElement).getByRole("img", { name: "Asked you" })).toBeTruthy();
  expect(within(buttons[1] as HTMLElement).getByRole("img", { name: "Working" })).toBeTruthy();
  expect(buttons[2]?.className).toContain("is-latest");
  expect(buttons[0]?.getAttribute("title")).toBe("Jump to this turn");
  expect(within(buttons[0] as HTMLElement).getByText("14:31")).toBeTruthy();
});

test("clicking a row jumps to its turn", () => {
  const { onJump } = mount(view([turn("a"), turn("b")]));
  fireEvent.click(screen.getByRole("button", { name: /prompt a/ }));
  expect(onJump).toHaveBeenCalledWith("a");
});

test("more than six prompts show the newest five, then Show all", () => {
  const turns = Array.from({ length: 8 }, (_, i) => turn(`t${i + 1}`));
  mount(view(turns));
  expect(screen.getByText("8")).toBeTruthy();
  expect(screen.queryByText("prompt t3")).toBeNull();
  expect(screen.getByText("prompt t4")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Show all 8/ }));
  expect(screen.getByText("prompt t1")).toBeTruthy();
});

test("the fold button calls the toggle and a closed fold hides its rows", () => {
  const { onToggle } = mount(view([turn("a")]), { open: false });
  expect(screen.queryByText("prompt a")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Outline" }));
  expect(onToggle).toHaveBeenCalledTimes(1);
});

test("older pages add a note, a blank prompt reads (no text), no prompts hides the outline", () => {
  mount(
    view([turn("a", { user: { text: "  \n ", command: "", at: at(14, 31) } })], {
      historyCursor: "c1",
    }),
  );
  expect(screen.getByText("(no text)")).toBeTruthy();
  expect(screen.getByText("Earlier prompts load when you scroll up the chat.")).toBeTruthy();
  cleanup();
  mount(view([turn("a", { user: null })]));
  expect(screen.queryByRole("button", { name: "Outline" })).toBeNull();
});

test("markup in a prompt renders literally", () => {
  mount(
    view([turn("a", { user: { text: "<b>bold</b> & <img src=x>", command: "", at: at(14, 31) } })]),
  );
  expect(screen.getByText("<b>bold</b> & <img src=x>")).toBeTruthy();
  expect(
    document.querySelector(".chat-home-outline-text b, .chat-home-outline-text img"),
  ).toBeNull();
});

test("the status card ends with one runs-on line once it is known, in every state", () => {
  const { rerender } = render(
    <ChatHome
      view={view([turn("a")])}
      nowMs={NOW}
      outlineOpen
      onToggleOutline={vi.fn()}
      onJump={vi.fn()}
      runsOn="Powered by Claude · Sonnet · low"
    />,
  );
  expect(document.querySelector(".chat-home-runs")?.textContent).toBe(
    "Powered by Claude · Sonnet · low",
  );
  rerender(
    <ChatHome
      view={view([turn("a", { status: "running" })])}
      nowMs={NOW}
      outlineOpen
      onToggleOutline={vi.fn()}
      onJump={vi.fn()}
      runsOn="x"
    />,
  );
  expect(document.querySelector(".chat-home-runs")?.textContent).toBe("x");
  rerender(
    <ChatHome
      view={view([turn("a")])}
      nowMs={NOW}
      outlineOpen
      onToggleOutline={vi.fn()}
      onJump={vi.fn()}
      runsOn=""
    />,
  );
  expect(document.querySelector(".chat-home-runs")).toBeNull();
});
