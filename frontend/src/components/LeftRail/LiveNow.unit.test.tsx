import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { LiveNowRow } from "../../state/liveNow";
import { readCss, ruleIn } from "../../testing/css";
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

test("no rows render nothing at all", () => {
  const { container } = render(<LiveNow rows={[]} nowMs={NOW} />);
  expect(container.firstChild).toBeNull();
});

test("a row shows state word, title, time, caption and line as text", () => {
  const { container } = render(<LiveNow rows={[row()]} nowMs={NOW} />);
  const el = container.querySelector("[data-live-key]") as HTMLElement;
  expect(el.dataset.liveKey).toBe("chat:s1");
  expect(el.dataset.kind).toBe("chat");
  expect(el.dataset.state).toBe("working");
  expect(el.textContent).toContain("Working");
  expect(el.textContent).toContain("Dashboard v1");
  expect(el.textContent).toContain("17:20");
  expect(el.textContent).toContain("viki-agent");
  expect(el.textContent).toContain("Reading main.py");
  expect(container.querySelector(".breathe")).not.toBeNull();
  expect(container.querySelector(".sess, .lbl, [data-session-id]")).toBeNull();
});

test("the full line is the title attribute and the open button's description", () => {
  render(<LiveNow rows={[row({ line: "Reading <b>main.py</b>" })]} nowMs={NOW} />);
  const open = screen.getByRole("button", { name: /Dashboard v1/ });
  const described = document.getElementById(open.getAttribute("aria-describedby") ?? "");
  expect(described?.textContent).toBe("Reading <b>main.py</b>");
  expect(described?.getAttribute("title")).toBe("Reading <b>main.py</b>");
  expect(described?.querySelector("b")).toBeNull();
});

test("the selected row's accent bar is drawn beside the content and takes no clicks", () => {
  const bar = ruleIn(css, '.live-now-row[data-selected="true"]::before');
  expect(bar).toMatch(/position:\s*absolute/);
  // It lies over the row's button, so without this a click on it would open nothing.
  expect(bar).toMatch(/pointer-events:\s*none/);
});

test("the caption and the line are set apart by a dot whose spacing a flex row cannot swallow", () => {
  const { container, rerender } = render(<LiveNow rows={[row()]} nowMs={NOW} />);
  const dot = container.querySelector(".live-now-sep") as HTMLElement;
  // Spaces inside a flex item's own text collapse at its edges, so the gap is padding.
  expect(dot.textContent).toBe("·");
  expect(dot.getAttribute("aria-hidden")).toBe("true");
  expect(ruleIn(css, ".live-now-sep")).toMatch(/flex:\s*none/);
  expect(ruleIn(css, ".live-now-sep")).toMatch(/padding:\s*0 4px/);
  // A short caption keeps its words; the line beside it takes the cut.
  expect(ruleIn(css, ".live-now-caption")).toMatch(/flex:\s*0 0 auto/);
  expect(ruleIn(css, ".live-now-caption")).toMatch(/max-width:\s*45%/);
  rerender(<LiveNow rows={[row({ caption: "" })]} nowMs={NOW} />);
  expect(container.querySelector(".live-now-sep")).toBeNull();
  rerender(<LiveNow rows={[row({ line: "" })]} nowMs={NOW} />);
  expect(container.querySelector(".live-now-sep")).toBeNull();
});

test("glyph and kind mark follow state and kind", () => {
  const { container } = render(
    <LiveNow
      rows={[
        row({ key: "a", state: "needs", kind: "bot" }),
        row({ key: "b", state: "failed", kind: "routine" }),
        row({ key: "c", state: "done" }),
        row({ key: "d", state: "ready" }),
      ]}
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
});

test("a terminal's row carries the rail's terminal mark, names its kind and ends the terminal", () => {
  const onClose = vi.fn();
  const { container } = render(
    <LiveNow
      rows={[row({ key: "terminal:t", kind: "terminal", state: "needs", onClose })]}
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

test("the header counts rows that need the user, and only then", () => {
  const { rerender } = render(<LiveNow rows={[row()]} nowMs={NOW} />);
  expect(screen.getByRole("heading").textContent).toBe("Live now");
  rerender(<LiveNow rows={[row(), row({ key: "x", state: "needs" })]} nowMs={NOW} />);
  expect(screen.getByRole("heading").textContent).toBe("Live now · 1 needs you");
  rerender(
    <LiveNow
      rows={[row({ key: "x", state: "needs" }), row({ key: "y", state: "failed" })]}
      nowMs={NOW}
    />,
  );
  expect(screen.getByRole("heading").textContent).toBe("Live now · 2 need you");
});

test("rows keep the order they are given", () => {
  const { container } = render(
    <LiveNow rows={[row({ key: "z:1" }), row({ key: "a:1" })]} nowMs={NOW} />,
  );
  const keys = [...container.querySelectorAll("[data-live-key]")].map(
    (n) => (n as HTMLElement).dataset.liveKey,
  );
  expect(keys).toEqual(["z:1", "a:1"]);
});

test("clicking the row opens it", () => {
  const onOpen = vi.fn();
  render(<LiveNow rows={[row({ onOpen })]} nowMs={NOW} />);
  fireEvent.click(screen.getByRole("button", { name: /Dashboard v1/ }));
  expect(onOpen).toHaveBeenCalledTimes(1);
});

test("with neither Stop nor Close there is no actions button", () => {
  render(<LiveNow rows={[row()]} nowMs={NOW} />);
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
      <LiveNow rows={[row({ onClose: vi.fn() })]} nowMs={NOW} />
    </div>,
  );
  openMenu();
  expect(screen.getByRole("menu").closest(".rail-drawer")).not.toBeNull();
});

test("a docked rail's menu is not inside the row, so its scroll box cannot clip it", () => {
  const { container } = render(<LiveNow rows={[row({ onClose: vi.fn() })]} nowMs={NOW} />);
  openMenu();
  expect(container.contains(screen.getByRole("menu"))).toBe(false);
});

test("the menu offers Stop only with onStop and Close only with onClose", async () => {
  const onStop = vi.fn();
  const onClose = vi.fn();
  render(<LiveNow rows={[row({ onStop, onClose })]} nowMs={NOW} />);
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
  render(<LiveNow rows={[row({ onClose: vi.fn() })]} nowMs={NOW} />);
  openMenu();
  expect(screen.queryByRole("menuitem", { name: "Stop" })).toBeNull();
  expect(screen.getByRole("menuitem", { name: "Close session" })).toBeTruthy();
});

test("opening the menu does not open the row", () => {
  const onOpen = vi.fn();
  render(<LiveNow rows={[row({ onOpen, onClose: vi.fn() })]} nowMs={NOW} />);
  openMenu();
  expect(onOpen).not.toHaveBeenCalled();
});

test("Escape closes the menu and focus returns to the actions button", async () => {
  render(<LiveNow rows={[row({ onClose: vi.fn() })]} nowMs={NOW} />);
  const trigger = openMenu();
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  await settle();
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

test("a colour-labelled row draws the list's colour label; none without a colour", () => {
  const { container, rerender } = render(<LiveNow rows={[row({ color: "blue" })]} nowMs={NOW} />);
  const bar = container.querySelector(".live-now-color") as HTMLElement;
  expect(bar.dataset.color).toBe("blue");
  expect(bar.style.backgroundColor).toBe("var(--label-blue)");
  expect(bar.getAttribute("role")).toBe("img");
  expect(bar.getAttribute("aria-label")).toBe("Blue color label");
  rerender(<LiveNow rows={[row({ color: null })]} nowMs={NOW} />);
  expect(container.querySelector(".live-now-color")).toBeNull();
  rerender(<LiveNow rows={[row()]} nowMs={NOW} />);
  expect(container.querySelector(".live-now-color")).toBeNull();
});

test("a terminal row with an agent draws its icon in the kind slot and keeps the kind word", () => {
  const { container } = render(
    <LiveNow
      rows={[row({ key: "terminal:t", kind: "terminal", who: { kind: "agent", agent: "codex" } })]}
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
      rows={[
        row({ key: "terminal:a", kind: "terminal", who: { kind: "agent", agent: "shell" } }),
        row({
          key: "terminal:b",
          kind: "terminal",
          who: { kind: "agent", agent: "newcomer", label: "Newcomer" },
        }),
      ]}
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
      rows={[
        row({ key: "chat:a", who: { kind: "chat", model: "sonnet" } }),
        row({
          key: "chat:b",
          who: { kind: "chat", model: "viki-llm/c1/qwen", connection: "Local qwen" },
        }),
        row({ key: "chat:c" }),
      ]}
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
  const { container } = render(<LiveNow rows={[row({ kind: "bot" })]} nowMs={NOW} />);
  expect(container.querySelector('.live-now-kind [data-icon="bots"]')).not.toBeNull();
});
