import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { SessionMetadata } from "../../clients/conversations/sessionMetadataApi";
import { SessionTabs, type SessionTabsProps } from "./Sessions";

afterEach(cleanup);

const NOW = Date.parse("2026-09-12T12:00:00Z");
const ago = (seconds: number) => new Date(NOW - seconds * 1000).toISOString();

type Row = SessionTabsProps["sessions"][number];
const row = (id: string, title: string, extra: Partial<Row> = {}): Row => ({
  session_id: id,
  revision: 1,
  title,
  pinned: false,
  archived: false,
  ...(extra as Partial<SessionMetadata>),
});

const ROWS: Row[] = [
  row("a", "Alpha"),
  row("b", "Beta", { state: "working", since: ago(30) }),
  row("c", "Gamma", { state: "needs", since: ago(60) }),
  row("d", "Delta", { state: "needs", since: ago(7200) }),
  row("e", "Epsilon", { state: "done", since: ago(300) }),
  row("f", "Zeta"),
  row("g", "Eta"),
];

function mount(extra: Partial<SessionTabsProps> = {}) {
  const props: SessionTabsProps = {
    sessions: ROWS,
    selectedId: "a",
    onSelect: vi.fn(),
    onClose: vi.fn(),
    nowMs: NOW,
    ...extra,
  };
  render(<SessionTabs {...props} />);
  return props;
}

const open = (count: number) =>
  fireEvent.click(screen.getByRole("button", { name: `All ${count} tabs` }));
const items = () => screen.getAllByRole("menuitem");
const titleOf = (item: Element) => item.querySelector(".tab-list-title")?.textContent;

test("a strip with fewer than four tabs has no list button", () => {
  mount({ sessions: ROWS.slice(0, 3) });
  expect(screen.queryByRole("button", { name: /All \d+ tabs/ })).toBeNull();
});

test("the button sits after the tablist, outside it", () => {
  mount();
  const button = screen.getByRole("button", { name: "All 7 tabs" });
  expect(button.textContent).toBe("All 7");
  expect(screen.getByRole("tablist").contains(button)).toBe(false);
  expect(button.parentElement?.className).toBe("session-strip");
});

test("the list groups Needs you, Finished, Working, then the rest, the longest wait first", () => {
  mount();
  open(7);
  const headings = [...document.querySelectorAll(".tab-list-heading")].map((n) => n.textContent);
  expect(headings).toEqual(["Needs you", "Finished", "Working", "Nothing new"]);
  expect(items().map(titleOf)).toEqual([
    "Delta",
    "Gamma",
    "Epsilon",
    "Beta",
    "Alpha",
    "Zeta",
    "Eta",
  ]);
});

test("a row with a time says how long, now under a minute, and marks the tab in view", () => {
  mount();
  open(7);
  const byTitle = (title: string) => items().find((item) => titleOf(item) === title) as HTMLElement;
  const time = (title: string) => byTitle(title).querySelector(".tab-list-time")?.textContent;
  expect(time("Delta")).toBe("2h");
  expect(time("Gamma")).toBe("1m");
  expect(time("Beta")).toBe("now");
  expect(time("Alpha")).toBeUndefined();
  expect(byTitle("Alpha").getAttribute("aria-current")).toBe("true");
  expect(byTitle("Alpha").hasAttribute("data-current")).toBe(true);
  expect(byTitle("Zeta").hasAttribute("aria-current")).toBe(false);
});

test("a handed-over chat's row ends with the chat that asked", () => {
  mount({ sessions: [...ROWS.slice(0, 6), row("g", "Eta", { asker: "Alpha" })] });
  open(7);
  const words = items().map((item) => item.querySelector(".tab-list-for")?.textContent);
  expect(words.filter(Boolean)).toEqual(["for Alpha"]);
  expect(items().find((item) => titleOf(item) === "Eta")?.textContent).toBe("Etafor Alpha");
});

test("choosing a row selects that tab", () => {
  const { onSelect } = mount();
  open(7);
  fireEvent.click(items()[1] as HTMLElement);
  expect(onSelect).toHaveBeenCalledWith("c");
});

test("the close item counts and closes only tabs with nothing new that may be closed", async () => {
  const closable = vi.fn(async (ids: readonly string[]) => ids.filter((id) => id !== "f"));
  const { onClose } = mount({
    sessions: [...ROWS, row("h", "Theta"), row("i", "Iota")],
    pinned: new Set(["h"]),
    closable,
  });
  expect(closable).not.toHaveBeenCalled();
  open(9);
  // Not the tab in view (a), one with a state, one refused (f) or a pinned one (h).
  fireEvent.click(await screen.findByRole("menuitem", { name: "Close the 2 with nothing new" }));
  expect(closable).toHaveBeenCalledTimes(1);
  expect(vi.mocked(onClose).mock.calls).toEqual([["g"], ["i"]]);
});

test("the close item is singular for one and absent for none", async () => {
  mount({ closable: async () => ["f"] });
  open(7);
  expect(
    await screen.findByRole("menuitem", { name: "Close the one with nothing new" }),
  ).toBeTruthy();
  cleanup();
  mount({ closable: async () => [] });
  open(7);
  await act(async () => {});
  expect(screen.queryByRole("menuitem", { name: /nothing new/ })).toBeNull();
});

test("when closing leaves too few tabs for the list, the tab in view takes the focus", async () => {
  function Strip() {
    const [sessions, setSessions] = useState([
      row("a", "Alpha"),
      ...ROWS.slice(5),
      row("h", "Iota"),
    ]);
    return (
      <SessionTabs
        sessions={sessions}
        selectedId="a"
        onSelect={() => {}}
        onClose={(id) => setSessions((now) => now.filter((item) => item.session_id !== id))}
        closable={async (ids) => ids}
        nowMs={NOW}
      />
    );
  }
  render(<Strip />);
  open(4);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Close the 3 with nothing new" }));
  expect(screen.queryByRole("button", { name: /All \d+ tabs/ })).toBeNull();
  await waitFor(() => expect(document.activeElement?.id).toBe("session-tab-a"));
});
