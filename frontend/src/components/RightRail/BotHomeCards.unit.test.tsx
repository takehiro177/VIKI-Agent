/** BotHomeCards: the groups of a Bot's cards in its Home. The parent owns the fold state and the
 * rows of the Needs you group; these tests cover what the view draws and which callback it calls. */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { KanbanCard } from "../Kanban/kanbanCards";
import { BotHomeCards, type BotHomeCardsProps } from "./BotHomeCards";
import type { BotCardGroup } from "./botHomeGroups";

afterEach(cleanup);

const CHAT = "33333333-3333-4333-8333-333333333333";

function card(ref: string, status: string, title = `Card ${ref}`): KanbanCard {
  return { ref, title, owners: [], status, ageDays: null, stale: false, unread: null };
}

function cards(prefix: string, status: string, count: number): KanbanCard[] {
  return Array.from({ length: count }, (_, i) => card(`${prefix}${i + 1}`, status));
}

function setup(groups: BotCardGroup[], overrides: Partial<BotHomeCardsProps> = {}) {
  const props: BotHomeCardsProps = {
    groups,
    folds: new Map(),
    onFold: vi.fn(),
    renderNeeds: vi.fn((shown) => <div data-testid="needs-body">{shown.length} needs</div>),
    chatOf: () => null,
    onOpenChat: vi.fn(),
    onOpenNote: vi.fn(),
    ...overrides,
  };
  render(<BotHomeCards {...props} />);
  return props;
}

function head(name: RegExp): HTMLElement {
  return screen.getByRole("button", { name });
}

const ALL: BotCardGroup[] = [
  { id: "needs", cards: [card("kanban/n1.md", "review")] },
  { id: "working", cards: [card("kanban/w1.md", "working")] },
  { id: "planned", cards: [card("kanban/p1.md", "todo")] },
  { id: "closed", cards: [card("kanban/c1.md", "done")] },
];

test("needs and working start open, planned and closed start folded", () => {
  setup(ALL);
  expect(head(/^Needs you/).getAttribute("aria-expanded")).toBe("true");
  expect(head(/^In progress/).getAttribute("aria-expanded")).toBe("true");
  expect(head(/^Planned/).getAttribute("aria-expanded")).toBe("false");
  expect(head(/^Closed/).getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("Card kanban/p1.md")).toBeNull();
  expect(screen.queryByText("Card kanban/c1.md")).toBeNull();
  expect(screen.getByText("Card kanban/w1.md")).toBeTruthy();
});

test("a head names the group and its card count", () => {
  setup([{ id: "planned", cards: cards("kanban/p", "todo", 3) }]);
  expect(head(/^Planned/).textContent).toContain("3");
});

test("a stored fold wins over the default", () => {
  setup(ALL, {
    folds: new Map([
      ["home:planned", true],
      ["home:working", false],
    ]),
  });
  expect(head(/^Planned/).getAttribute("aria-expanded")).toBe("true");
  expect(head(/^In progress/).getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByText("Card kanban/p1.md")).toBeTruthy();
  expect(screen.queryByText("Card kanban/w1.md")).toBeNull();
});

test("a fold click asks the parent for the opposite state", () => {
  const props = setup(ALL);
  fireEvent.click(head(/^Planned/));
  expect(props.onFold).toHaveBeenCalledWith("home:planned", true);
  fireEvent.click(head(/^In progress/));
  expect(props.onFold).toHaveBeenCalledWith("home:working", false);
});

test("a group with no cards is not drawn", () => {
  setup([
    { id: "needs", cards: [] },
    { id: "working", cards: [card("kanban/w1.md", "working")] },
  ]);
  expect(screen.queryByRole("button", { name: /^Needs you/ })).toBeNull();
  expect(head(/^In progress/)).toBeTruthy();
});

test("six rows show whole with no button", () => {
  setup([{ id: "working", cards: cards("kanban/w", "working", 6) }]);
  expect(screen.getAllByRole("listitem")).toHaveLength(6);
  expect(screen.queryByRole("button", { name: /Show \d+ more/ })).toBeNull();
});

test("seven rows show five and Show 2 more reveals all seven", () => {
  setup([{ id: "working", cards: cards("kanban/w", "working", 7) }]);
  expect(screen.getAllByRole("listitem")).toHaveLength(5);
  fireEvent.click(screen.getByRole("button", { name: "Show 2 more" }));
  expect(screen.getAllByRole("listitem")).toHaveLength(7);
  expect(screen.queryByRole("button", { name: /Show \d+ more/ })).toBeNull();
});

test("the needs group is drawn by renderNeeds with the shown cards", () => {
  const props = setup([{ id: "needs", cards: cards("kanban/n", "review", 7) }]);
  const shown = vi.mocked(props.renderNeeds).mock.calls.at(-1)?.[0];
  expect(shown?.map((c) => c.ref)).toEqual([1, 2, 3, 4, 5].map((i) => `kanban/n${i}`));
  expect(screen.getByTestId("needs-body").textContent).toBe("5 needs");
  fireEvent.click(screen.getByRole("button", { name: "Show 2 more" }));
  expect(vi.mocked(props.renderNeeds).mock.calls.at(-1)?.[0]).toHaveLength(7);
});

test("a working row with a chat opens it", () => {
  const props = setup([{ id: "working", cards: [card("kanban/w1.md", "working")] }], {
    chatOf: (ref) => (ref === "kanban/w1.md" ? CHAT : null),
  });
  const open = screen.getByRole("button", { name: "Open chat" });
  expect(open.getAttribute("aria-describedby")).toBeTruthy();
  fireEvent.click(open);
  expect(props.onOpenChat).toHaveBeenCalledWith(CHAT);
});

test("a working row without a chat draws no Open chat", () => {
  setup([{ id: "working", cards: [card("kanban/w1.md", "working")] }]);
  expect(screen.queryByRole("button", { name: "Open chat" })).toBeNull();
});

test("a title click opens the card", () => {
  const props = setup([{ id: "working", cards: [card("kanban/w1.md", "working", "Ship it")] }]);
  const row = screen.getByRole("listitem");
  fireEvent.click(within(row).getByRole("button", { name: "Ship it" }));
  expect(props.onOpenNote).toHaveBeenCalledWith("kanban/w1.md");
});

test("a card title is drawn as text, not markup", () => {
  setup([{ id: "working", cards: [card("kanban/w1.md", "working", "<b>bold</b>")] }]);
  expect(screen.getByText("<b>bold</b>")).toBeTruthy();
});

test("marks: working and done draw one, planned and cancelled none", () => {
  setup(
    [
      { id: "working", cards: [card("kanban/w1.md", "working")] },
      {
        id: "closed",
        cards: [
          card("kanban/c1.md", "done", "Done one"),
          card("kanban/c2.md", "cancelled", "Dropped"),
        ],
      },
      { id: "planned", cards: [card("kanban/p1.md", "todo")] },
    ],
    {
      folds: new Map([
        ["home:closed", true],
        ["home:planned", true],
      ]),
    },
  );
  const rows = screen.getAllByRole("listitem");
  const marked = rows.map((row) => row.querySelector(".state-mark") !== null);
  expect(marked).toEqual([true, true, false, false]);
});
