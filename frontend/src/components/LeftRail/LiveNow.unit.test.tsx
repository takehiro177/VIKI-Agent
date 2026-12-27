import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { LiveNowGroup, LiveNowRow } from "../../state/liveNow";
import { narrowBlock, readCss, ruleIn } from "../../testing/css";
import { LiveNow } from "./LiveNow";

afterEach(cleanup);

// jsdom applies no stylesheet, so layout that only CSS gives is checked against the source.
const css = readCss(import.meta.url, "LiveNow.css");

// Local time, serialised: timeLabel reads local hours.
const NOW = new Date(2026, 8, 12, 19, 30).getTime();
const SINCE = new Date(2026, 8, 12, 17, 20).toISOString();

const row = (over: Partial<LiveNowRow> = {}): LiveNowRow => ({
  key: "chat:s1",
  kind: "chat",
  state: "working",
  title: "Dashboard v1",
  caption: "viki-agent",
  line: "Reading main.py",
  since: SINCE,
  selected: false,
  onOpen: vi.fn(),
  ...over,
});

const groups = (...entries: [LiveNowGroup, ...LiveNowRow[]][]) =>
  entries.map(([group, ...rows]) => ({ group, rows }));
/** One group holding these rows; Working unless a test says otherwise. */
const of = (rows: LiveNowRow[], group: LiveNowGroup = "working") => [{ group, rows }];

const sheet = readCss(import.meta.url, "LeftRail.css");

test("no groups render nothing at all", () => {
  const { container } = render(<LiveNow groups={[]} nowMs={NOW} />);
  expect(container.firstChild).toBeNull();
});

test("each group has a heading with its name and the number of rows", () => {
  const { container } = render(
    <LiveNow
      groups={groups(
        ["needs", row({ key: "n", state: "needs" })],
        ["done", row({ key: "d1", state: "done" }), row({ key: "d2", state: "done" })],
        ["working", row({ key: "w" })],
        ["idle", row({ key: "t", kind: "terminal", state: "ready" })],
      )}
      nowMs={NOW}
    />,
  );
  expect(screen.getByRole("region", { name: "Live list" }).className).toBe("live-now");
  expect(screen.getAllByRole("heading").map((h) => h.textContent)).toEqual([
    "Needs you 1",
    "Finished 2",
    "Working 1",
    "Terminals 1",
  ]);
  // Needs you stands alone; the other groups share the box that scrolls under it.
  const section = container.querySelector(".live-now") as HTMLElement;
  expect([...section.children].map((el) => el.getAttribute("data-group") ?? el.className)).toEqual([
    "needs",
    "live-now-rest",
  ]);
  expect(
    [...section.querySelectorAll(".live-now-rest > .live-now-group")].map((el) =>
      el.getAttribute("data-group"),
    ),
  ).toEqual(["done", "working", "idle"]);
});

test("one group alone draws no empty box beside it", () => {
  const { container, rerender } = render(
    <LiveNow groups={of([row({ state: "needs" })], "needs")} nowMs={NOW} />,
  );
  expect(container.querySelector(".live-now-rest")).toBeNull();
  rerender(<LiveNow groups={of([row()])} nowMs={NOW} />);
  expect(container.querySelector('[data-group="needs"]')).toBeNull();
});

test("a Needs you row shows state word, title, caption and line as text", () => {
  const { container } = render(
    <LiveNow groups={of([row({ state: "needs" })], "needs")} nowMs={NOW} />,
  );
  const el = container.querySelector("[data-live-key]") as HTMLElement;
  expect(el.dataset.liveKey).toBe("chat:s1");
  expect(el.dataset.kind).toBe("chat");
  expect(el.dataset.state).toBe("needs");
  expect(el.textContent).toContain("Needs you");
  expect(el.textContent).toContain("Dashboard v1");
  expect(el.querySelector(".live-now-caption")?.textContent).toBe("viki-agent");
  expect(el.querySelector(".live-now-line")?.textContent).toBe("Reading main.py");
  expect(container.querySelector(".sess, .lbl, [data-session-id]")).toBeNull();
});

test("outside Needs you the second line is only the description and the tooltip", () => {
  const { container, rerender } = render(<LiveNow groups={of([row()])} nowMs={NOW} />);
  const open = () => screen.getByRole("button", { name: /Dashboard v1/ });
  const description = () =>
    document.getElementById(open().getAttribute("aria-describedby") ?? "") as HTMLElement;
  expect(container.querySelector(".live-now-sub")).toBeNull();
  expect(description().className).toBe("sr-only");
  expect(description().textContent).toBe("viki-agent · Reading main.py");
  expect(open().getAttribute("title")).toBe("viki-agent · Reading main.py");
  rerender(<LiveNow groups={of([row({ caption: "" })])} nowMs={NOW} />);
  expect(open().getAttribute("title")).toBe("Reading main.py");
  rerender(<LiveNow groups={of([row({ caption: "", line: "" })])} nowMs={NOW} />);
  expect(open().getAttribute("title")).toBeNull();
  expect(description().textContent).toBe("");
});

test("the time is how long the row has been in its group, with the moment as its tooltip", () => {
  const at = (ms: number) => new Date(NOW - ms).toISOString();
  const { container } = render(
    <LiveNow
      groups={of([
        row({ key: "a", since: at(59_000) }),
        row({ key: "b", since: at(12 * 60_000) }),
        row({ key: "c", since: SINCE }),
      ])}
      nowMs={NOW}
    />,
  );
  const times = [...container.querySelectorAll(".live-now-time")];
  expect(times.map((el) => el.textContent)).toEqual(["now", "12m", "2h"]);
  expect(times[2]?.getAttribute("title")).toBe("Since 17:20");
});

test("a row with no time shows none", () => {
  const { since: _since, ...untimed } = row();
  const { container } = render(<LiveNow groups={of([untimed], "idle")} nowMs={NOW} />);
  const time = container.querySelector(".live-now-time");
  expect(time?.textContent).toBe("");
  expect(time?.getAttribute("title")).toBeNull();
});

test("a Needs you line is the tooltip and the open button's description, as text", () => {
  render(
    <LiveNow
      groups={of([row({ state: "needs", line: "Reading <b>main.py</b>" })], "needs")}
      nowMs={NOW}
    />,
  );
  const open = screen.getByRole("button", { name: /Dashboard v1/ });
  const described = document.getElementById(open.getAttribute("aria-describedby") ?? "");
  expect(described?.textContent).toBe("Reading <b>main.py</b>");
  expect(open.getAttribute("title")).toBe("viki-agent · Reading <b>main.py</b>");
  expect(described?.querySelector("b")).toBeNull();
});

test("a short rail draws a Needs you row on one line and keeps its description (jsdom applies no CSS)", () => {
  const short = narrowBlock(css, "@container rail-lists (max-height: 700px)");
  const sub = ruleIn(short, '.live-now-group[data-group="needs"] .live-now-sub');
  // Hidden from view only: display or visibility would take it from assistive tech too.
  expect(sub).toMatch(/clip-path:\s*inset\(50%\)/);
  expect(sub).not.toMatch(/display:|visibility:/);
  expect(ruleIn(sheet, ".rail-lists")).toMatch(/container:\s*rail-lists \/ size/);
});

test("Needs you and the rest scroll apart, and the rest gives way first (jsdom applies no CSS)", () => {
  expect(ruleIn(css, '.live-now-group[data-group="needs"]')).toMatch(/overflow-y:\s*auto/);
  expect(ruleIn(css, '.live-now-group[data-group="needs"]')).toMatch(/flex:\s*0 1 auto/);
  expect(ruleIn(css, ".live-now-rest")).toMatch(/overflow-y:\s*auto/);
  expect(css).toMatch(/\.live-now-rest:has\([^{]*\{\s*flex:\s*0 10000 auto;\s*min-height:\s*82px/);
  expect(css).not.toMatch(/position:\s*sticky/);
});

test("the actions button lies over the time, stays in the Tab order and takes no room (jsdom applies no CSS)", () => {
  const more = ruleIn(css, ".live-now-actions");
  expect(more).toMatch(/position:\s*absolute/);
  expect(more).toMatch(/opacity:\s*0;/);
  expect(more).not.toMatch(/display:\s*none|visibility:\s*hidden/);
});

test("the selected row's accent bar is drawn beside the content and takes no clicks", () => {
  const bar = ruleIn(css, '.live-now-row[data-selected="true"]::before');
  expect(bar).toMatch(/position:\s*absolute/);
  // It lies over the row's button, so without this a click on it would open nothing.
  expect(bar).toMatch(/pointer-events:\s*none/);
});

test("the caption and the line are set apart by a dot whose spacing a flex row cannot swallow", () => {
  const needs = (over: Partial<LiveNowRow>) => of([row({ state: "needs", ...over })], "needs");
  const { container, rerender } = render(<LiveNow groups={needs({})} nowMs={NOW} />);
  const dot = container.querySelector(".live-now-sep") as HTMLElement;
  // Spaces inside a flex item's own text collapse at its edges, so the gap is padding.
  expect(dot.textContent).toBe("·");
  expect(dot.getAttribute("aria-hidden")).toBe("true");
  expect(ruleIn(css, ".live-now-sep")).toMatch(/flex:\s*none/);
  expect(ruleIn(css, ".live-now-sep")).toMatch(/padding:\s*0 4px/);
  // A short caption keeps its words; the line beside it takes the cut.
  expect(ruleIn(css, ".live-now-caption")).toMatch(/flex:\s*0 0 auto/);
  expect(ruleIn(css, ".live-now-caption")).toMatch(/max-width:\s*45%/);
  rerender(<LiveNow groups={needs({ caption: "" })} nowMs={NOW} />);
  expect(container.querySelector(".live-now-sep")).toBeNull();
  rerender(<LiveNow groups={needs({ line: "" })} nowMs={NOW} />);
  expect(container.querySelector(".live-now-sep")).toBeNull();
});

test("glyph and kind mark follow state and kind", () => {
  const { container } = render(
    <LiveNow
      groups={of([
        row({ key: "a", state: "needs", kind: "bot" }),
        row({ key: "b", state: "failed", kind: "routine" }),
        row({ key: "c", state: "done" }),
        row({ key: "d", state: "ready" }),
        row({ key: "e", state: "needs", kind: "thread" }),
        row({ key: "f", state: "needs", kind: "card" }),
        row({ key: "g", state: "needs", kind: "proposal" }),
      ])}
      nowMs={NOW}
    />,
  );
  const icons = (key: string) =>
    [...container.querySelectorAll(`[data-live-key="${key}"] [data-icon]`)].map((n) =>
      n.getAttribute("data-icon"),
    );
  expect(icons("a")).toEqual(["question", "bots"]);
  expect(icons("b")).toEqual(["statusBlocked", "routines"]);
  expect(icons("c")).toEqual(["check"]);
  expect(icons("d")).toEqual(["statusTodo"]);
  expect(icons("e")).toEqual(["question", "threads"]);
  expect(icons("f")).toEqual(["question", "kanban"]);
  expect(icons("g")).toEqual(["question", "shield"]);
  const word = (key: string) =>
    container.querySelector(`[data-live-key="${key}"] .live-now-kind .sr-only`)?.textContent;
  expect(["e", "f", "g"].map(word)).toEqual(["Bot thread", "Kanban card", "Proposal"]);
});

test("a terminal's row carries the rail's terminal mark, names its kind and ends the terminal", () => {
  const onClose = vi.fn();
  const { container } = render(
    <LiveNow
      groups={of([row({ key: "terminal:t", kind: "terminal", state: "needs", onClose })])}
      nowMs={NOW}
    />,
  );
  const icons = [...container.querySelectorAll('[data-live-key="terminal:t"] [data-icon]')].map(
    (n) => n.getAttribute("data-icon"),
  );
  expect(icons).toEqual(["question", "terminal"]);
  expect(container.querySelector(".live-now-kind .sr-only")?.textContent).toBe("Terminal");
  openMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "End terminal" }));
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("rows keep the order they are given", () => {
  const { container } = render(
    <LiveNow groups={of([row({ key: "z:1" }), row({ key: "a:1" })])} nowMs={NOW} />,
  );
  const keys = [...container.querySelectorAll("[data-live-key]")].map(
    (n) => (n as HTMLElement).dataset.liveKey,
  );
  expect(keys).toEqual(["z:1", "a:1"]);
});

test("clicking the row opens it", () => {
  const onOpen = vi.fn();
  render(<LiveNow groups={of([row({ onOpen })])} nowMs={NOW} />);
  fireEvent.click(screen.getByRole("button", { name: /Dashboard v1/ }));
  expect(onOpen).toHaveBeenCalledTimes(1);
});

test("with neither Stop nor Close there is no actions button", () => {
  render(<LiveNow groups={of([row()])} nowMs={NOW} />);
  expect(screen.queryByRole("button", { name: "Actions for Dashboard v1" })).toBeNull();
});

const openMenu = (title = "Dashboard v1") => {
  const trigger = screen.getByRole("button", { name: `Actions for ${title}` });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  return trigger;
};
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

test("in a drawer the menu opens inside the drawer, even right after the row mounts", () => {
  render(
    <div className="rail-drawer">
      <LiveNow groups={of([row({ onClose: vi.fn() })])} nowMs={NOW} />
    </div>,
  );
  openMenu();
  expect(screen.getByRole("menu").closest(".rail-drawer")).not.toBeNull();
});

test("a docked rail's menu is not inside the row, so its scroll box cannot clip it", () => {
  const { container } = render(<LiveNow groups={of([row({ onClose: vi.fn() })])} nowMs={NOW} />);
  openMenu();
  expect(container.contains(screen.getByRole("menu"))).toBe(false);
});

test("the menu offers Stop only with onStop and Close only with onClose", async () => {
  const onStop = vi.fn();
  const onClose = vi.fn();
  render(<LiveNow groups={of([row({ onStop, onClose })])} nowMs={NOW} />);
  openMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "Stop" }));
  expect(onStop).toHaveBeenCalledTimes(1);
  await settle();
  expect(screen.queryByRole("menu")).toBeNull();
  openMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "Close session" }));
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("a menu with only Close hides Stop", () => {
  render(<LiveNow groups={of([row({ onClose: vi.fn() })])} nowMs={NOW} />);
  openMenu();
  expect(screen.queryByRole("menuitem", { name: "Stop" })).toBeNull();
  expect(screen.getByRole("menuitem", { name: "Close session" })).toBeTruthy();
});

test("opening the menu does not open the row", () => {
  const onOpen = vi.fn();
  render(<LiveNow groups={of([row({ onOpen, onClose: vi.fn() })])} nowMs={NOW} />);
  openMenu();
  expect(onOpen).not.toHaveBeenCalled();
});

test("Escape closes the menu and focus returns to the actions button", async () => {
  render(<LiveNow groups={of([row({ onClose: vi.fn() })])} nowMs={NOW} />);
  const trigger = openMenu();
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  await settle();
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

test("when the row with the focus leaves, the row now in its place takes it, then the list below", async () => {
  const [a, b, c] = ["a", "b", "c"].map((key) => row({ key, title: key, onClose: vi.fn() }));
  const list = (...rows: (LiveNowRow | undefined)[]) => (
    <>
      <LiveNow groups={rows.length ? of(rows as LiveNowRow[]) : []} nowMs={NOW} />
      <div className="rail-sessions">
        <button type="button" className="sess">
          Older chat
        </button>
      </div>
    </>
  );
  const focused = () =>
    document.activeElement?.closest("[data-live-key]")?.getAttribute("data-live-key") ??
    document.activeElement?.textContent;
  const { rerender } = render(list(a, b, c));
  const trigger = screen.getByRole("button", { name: "Actions for b" });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Close session" }));
  await waitFor(() => expect(document.activeElement).toBe(trigger));

  await act(async () => rerender(list(a, c)));
  expect(focused()).toBe("c");
  await act(async () => rerender(list(a)));
  expect(focused()).toBe("a");
  await act(async () => rerender(list()));
  expect(focused()).toBe("Older chat");
});

test("the focus goes with a row that changes group, also from its open menu", async () => {
  const mine = (over: Partial<LiveNowRow>) => row({ key: "mine", title: "Mine", ...over });
  const other = row({ key: "other" });
  const { container, rerender } = render(
    <LiveNow groups={groups(["working", mine({ onClose: vi.fn() }), other])} nowMs={NOW} />,
  );
  const opener = () => container.querySelector('[data-live-key="mine"] .live-now-open');
  (opener() as HTMLElement).focus();
  await act(async () =>
    rerender(
      <LiveNow
        groups={groups(["done", mine({ state: "done", onClose: vi.fn() })], ["working", other])}
        nowMs={NOW}
      />,
    ),
  );
  expect(document.activeElement).toBe(opener());

  const trigger = screen.getByRole("button", { name: "Actions for Mine" });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  await screen.findByRole("menuitem", { name: "Close session" });
  await act(async () =>
    rerender(
      <LiveNow
        groups={groups(["needs", mine({ state: "needs" })], ["working", other])}
        nowMs={NOW}
      />,
    ),
  );
  expect(document.activeElement).toBe(opener());
});

test("a row that goes without the focus leaves the focus where it is", async () => {
  const [a, b] = ["a", "b"].map((key) => row({ key, title: key }));
  const { rerender } = render(<LiveNow groups={of([a, b] as LiveNowRow[])} nowMs={NOW} />);
  await act(async () => rerender(<LiveNow groups={of([a] as LiveNowRow[])} nowMs={NOW} />));
  expect(document.activeElement).toBe(document.body);
});

test("a colour-labelled row draws the list's colour label; none without a colour", () => {
  const { container, rerender } = render(
    <LiveNow groups={of([row({ color: "blue" })])} nowMs={NOW} />,
  );
  const bar = container.querySelector(".live-now-color") as HTMLElement;
  expect(bar.dataset.color).toBe("blue");
  expect(bar.style.backgroundColor).toBe("var(--label-blue)");
  expect(bar.getAttribute("role")).toBe("img");
  expect(bar.getAttribute("aria-label")).toBe("Blue color label");
  rerender(<LiveNow groups={of([row({ color: null })])} nowMs={NOW} />);
  expect(container.querySelector(".live-now-color")).toBeNull();
  rerender(<LiveNow groups={of([row()])} nowMs={NOW} />);
  expect(container.querySelector(".live-now-color")).toBeNull();
});

test("a terminal row with an agent draws its icon in the kind slot and keeps the kind word", () => {
  const { container } = render(
    <LiveNow
      groups={of([
        row({ key: "terminal:t", kind: "terminal", who: { kind: "agent", agent: "codex" } }),
      ])}
      nowMs={NOW}
    />,
  );
  const slot = container.querySelector(".live-now-kind") as HTMLElement;
  expect(slot.querySelector('img[src="/logos/agents/codex.svg"]')).not.toBeNull();
  expect(slot.querySelector('[data-icon="terminal"]')).toBeNull();
  expect(slot.querySelector(".sr-only")?.textContent).toBe("Terminal");
});

test("a shell row keeps the terminal glyph; an agent without an icon gets a letter tile", () => {
  const { container } = render(
    <LiveNow
      groups={of([
        row({ key: "terminal:a", kind: "terminal", who: { kind: "agent", agent: "shell" } }),
        row({
          key: "terminal:b",
          kind: "terminal",
          who: { kind: "agent", agent: "newcomer", label: "Newcomer" },
        }),
      ])}
      nowMs={NOW}
    />,
  );
  expect(
    container.querySelector('[data-live-key="terminal:a"] .live-now-kind [data-icon="terminal"]'),
  ).not.toBeNull();
  expect(container.querySelector('[data-live-key="terminal:b"] .mark-tile')?.textContent).toBe("N");
});

test("a chat row with who draws the chat's mark and has no kind word", () => {
  const { container } = render(
    <LiveNow
      groups={of([
        row({ key: "chat:a", who: { kind: "chat", model: "sonnet" } }),
        row({
          key: "chat:b",
          who: { kind: "chat", model: "viki-llm/c1/qwen", connection: "Local qwen" },
        }),
        row({ key: "chat:c" }),
      ])}
      nowMs={NOW}
    />,
  );
  const slot = (key: string) => container.querySelector(`[data-live-key="${key}"] .live-now-kind`);
  expect(slot("chat:a")?.querySelector('img[src="/logos/agents/claude.svg"]')).not.toBeNull();
  expect(slot("chat:a")?.querySelector(".sr-only")).toBeNull();
  expect(slot("chat:b")?.querySelector(".mark-tile")?.textContent).toBe("L");
  expect(slot("chat:c")).toBeNull();
});

test("a row without who keeps its kind icon", () => {
  const { container } = render(<LiveNow groups={of([row({ kind: "bot" })])} nowMs={NOW} />);
  expect(container.querySelector('.live-now-kind [data-icon="bots"]')).not.toBeNull();
});

test("a row chatMenu answers draws that menu, and any other row keeps its own", () => {
  render(
    <LiveNow
      groups={of([
        row({ key: "session:s1", sessionId: "s1", onClose: vi.fn() }),
        row({ key: "terminal:t", kind: "terminal", title: "Shell", onClose: vi.fn() }),
      ])}
      nowMs={NOW}
      chatMenu={(r) => (r.sessionId ? <button type="button">Session menu</button> : null)}
    />,
  );
  expect(screen.getByRole("button", { name: "Session menu" }).parentElement?.className).toBe(
    "live-now-actions",
  );
  expect(screen.queryByRole("button", { name: "Actions for Dashboard v1" })).toBeNull();
  expect(screen.getByRole("button", { name: "Actions for Shell" })).toBeTruthy();
});

const logos = (node: Element | null) =>
  [...(node?.querySelectorAll("img") ?? [])].map((img) => img.getAttribute("src"));

test("a chat two agents wrote shows both logos, the present one first, and says so", () => {
  const who = { kind: "chat" as const, model: null, provider: "codex" as const };
  const { container } = render(
    <LiveNow groups={of([row({ who: { ...who, before: ["claude"] } })])} nowMs={NOW} />,
  );
  const slot = container.querySelector(".live-now-kind");
  expect(logos(slot)).toEqual(["/logos/agents/codex.svg", "/logos/agents/claude.svg"]);
  expect(slot?.getAttribute("title")).toBe("Codex now, Claude Code before");
  expect(slot?.querySelector(".sr-only")?.textContent).toBe("Codex now, Claude Code before");
});

test("a model connection's letter tile stands before the earlier agent's logo", () => {
  const who = {
    kind: "chat" as const,
    model: "viki-llm/conn/qwen",
    connection: "Mine",
    before: ["codex" as const],
  };
  const { container } = render(<LiveNow groups={of([row({ who })])} nowMs={NOW} />);
  const slot = container.querySelector(".live-now-kind");
  expect(slot?.querySelector(".row-agents > :first-child")?.textContent).toBe("M");
  expect(logos(slot)).toEqual(["/logos/agents/codex.svg"]);
  expect(slot?.getAttribute("title")).toBe("Claude Code now, Codex before");
});

test("a handed-over chat's row keeps its one logo", () => {
  const who = { kind: "chat" as const, model: null, before: ["codex" as const] };
  const handed = { askerId: "a", state: null, unread: false };
  const { container } = render(<LiveNow groups={of([row({ who, handed })])} nowMs={NOW} />);
  const slot = container.querySelector(".live-now-kind");
  expect(logos(slot)).toEqual(["/logos/agents/claude.svg"]);
  expect(slot?.getAttribute("title")).toBeNull();
});
