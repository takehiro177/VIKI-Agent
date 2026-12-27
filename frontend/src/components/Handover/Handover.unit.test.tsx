import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { readCss, ruleIn } from "../../testing/css";
import { type HandbackItem, HandbackLine } from "./HandbackLine";
import { HandoverCard, type HandoverCardProps } from "./HandoverCard";
import { HandoverGroup } from "./HandoverGroup";
import { type HandoverState, handoverTime, refusedLine } from "./words";

afterEach(cleanup);

const START = "2026-01-01T10:00:00Z";
const NOW = Date.parse(START) + 130_000;

const base: HandoverCardProps = {
  from: "claude",
  to: "codex",
  title: "Add settings tests",
  model: "Test model",
  state: "working",
  line: "Running npm test",
  startedAt: START,
  endedAt: null,
  nowMs: NOW,
};

const NAME = "Claude Code handed this to Codex: Add settings tests";

const card = (props: Partial<HandoverCardProps> = {}) => <HandoverCard {...base} {...props} />;
const ended = (state: HandoverState, more: Partial<HandoverCardProps> = {}) =>
  card({ state, endedAt: "2026-01-01T10:04:00Z", ...more });

const STATES: [HandoverState, string, string][] = [
  ["starting", "Starting", "2:10"],
  ["working", "Working", "2:10"],
  ["needs", "Needs you", "2:10"],
  ["finished", "Finished", "4 min"],
  ["failed", "Failed", "4 min"],
  ["limit", "Usage limit", "4 min"],
  ["stopped", "Stopped", "4 min"],
  ["interrupted", "Stopped when VIKI Agent closed", "4 min"],
  ["refused", "Not started", ""],
];

test.each(STATES)("%s shows its word, its time and who has the work", (state, word, time) => {
  const { container } = render(ended(state));
  const group = screen.getByRole("group", { name: NAME });
  expect(container.querySelector(".state-mark .sr-only")?.textContent).toBe(word);
  expect(container.querySelector(".handover-time")?.textContent ?? "").toBe(time);
  expect(within(group).getByText("Codex · Test model")).toBeTruthy();
});

test("every state has its own mark shape", () => {
  const shapes = STATES.map(([state]) => {
    const { container, unmount } = render(card({ state }));
    const mark = container.querySelector(".state-mark");
    const shape = mark?.querySelector("path")?.getAttribute("d") ?? "dot";
    unmount();
    return shape;
  });
  expect(new Set(shapes).size).toBe(STATES.length);
});

test("an unchosen model leaves the agent's name alone", () => {
  render(card({ model: "" }));
  expect(screen.getByText("Codex")).toBeTruthy();
});

test.each(["C:\\work\\code\\parser", "/home/me/work/parser/"])(
  "the folder of %s is said by its name, and whole on hover",
  (folder) => {
    render(card({ folder }));
    expect(screen.getByText("Codex · Test model · parser").title).toBe(folder);
  },
);

test("Open and Stop are named, work from the keyboard, and Stop goes when the work ends", () => {
  const onOpen = vi.fn();
  const onStop = vi.fn();
  const view = render(card({ onOpen, onStop }));
  const open = screen.getByRole("button", { name: "Open: Add settings tests" });
  const stop = screen.getByRole("button", { name: "Stop: Add settings tests" });
  // Native buttons: Enter and Space click them without code of ours.
  expect([open.tagName, stop.tagName]).toEqual(["BUTTON", "BUTTON"]);
  fireEvent.click(open);
  fireEvent.click(stop);
  expect([onOpen.mock.calls.length, onStop.mock.calls.length]).toEqual([1, 1]);
  stop.focus();
  view.rerender(ended("finished", { onOpen, onStop }));
  expect(screen.queryByRole("button", { name: /^Stop/ })).toBeNull();
  expect(document.activeElement).toBe(open);
});

test("with no Open, focus on a leaving Stop goes to the card", () => {
  const view = render(card({ onStop: () => {} }));
  screen.getByRole("button", { name: /^Stop/ }).focus();
  view.rerender(ended("stopped", { onStop: () => {} }));
  expect(document.activeElement).toBe(screen.getByRole("group", { name: NAME }));
});

test("focus on an answered request stays in the card", () => {
  const asking = card({ state: "needs", request: <button type="button">Allow once</button> });
  const view = render(asking);
  screen.getByRole("button", { name: "Allow once" }).focus();
  view.rerender(card({}));
  expect(document.activeElement).toBe(screen.getByRole("group", { name: NAME }));
});

test("a focused button stays focused while the line and state change", () => {
  const view = render(card({ onOpen: () => {} }));
  const open = screen.getByRole("button", { name: /^Open/ });
  open.focus();
  view.rerender(card({ onOpen: () => {}, state: "needs", request: <span>ask</span> }));
  view.rerender(ended("finished", { onOpen: () => {}, line: "Done" }));
  expect(document.activeElement).toBe(open);
});

test("needs shows the request in place of the line", () => {
  const view = render(card({ state: "needs", request: <button type="button">Allow once</button> }));
  expect(screen.getByRole("button", { name: "Allow once" })).toBeTruthy();
  expect(screen.queryByText("Running npm test")).toBeNull();
  view.rerender(card({ request: <button type="button">Allow once</button> }));
  expect(screen.queryByRole("button", { name: "Allow once" })).toBeNull();
  expect(screen.getByText("Running npm test")).toBeTruthy();
});

test("a refused card says why and has no buttons", () => {
  render(
    ended("refused", {
      line: refusedLine("agent_limit", "codex"),
      onOpen: () => {},
      onStop: () => {},
      children: <p>task</p>,
    }),
  );
  expect(document.querySelector(".handover-line")?.textContent).toBe(
    "Not started · Codex is at its usage limit",
  );
  expect(screen.queryAllByRole("button")).toEqual([]);
});

test("an ended line names how it ended, once", () => {
  const lineOf = (element: ReturnType<typeof card>) => {
    const { container, unmount } = render(element);
    const text = container.querySelector(".handover-line")?.textContent;
    unmount();
    return text;
  };
  expect(lineOf(ended("failed", { line: "The test run broke." }))).toBe(
    "Failed · The test run broke.",
  );
  expect(lineOf(ended("failed", { line: "Failed to start." }))).toBe("Failed to start.");
  expect(lineOf(ended("interrupted", { line: "" }))).toBe("Stopped when VIKI Agent closed");
  expect(lineOf(ended("finished", { line: "Three tests added." }))).toBe("Three tests added.");
});

test("a card unfolds its children and folds them again", () => {
  render(ended("finished", { children: <p>the whole result</p> }));
  const toggle = screen.getByRole("button", { expanded: false });
  expect(screen.queryByText("the whole result")).toBeNull();
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText("the whole result")).toBeTruthy();
  fireEvent.click(toggle);
  expect(screen.queryByText("the whole result")).toBeNull();
});

test("the files a handover changed", () => {
  const { container } = render(ended("finished", { files: { count: 2, added: 84, removed: 0 } }));
  expect(container.querySelector(".handover-files")?.textContent).toBe("2 files +84 −0");
});

test("a change of state is said once, politely; steps and a fresh card are not", () => {
  const view = render(card({ state: "starting" }));
  const region = view.container.querySelector("[aria-live]");
  expect(region?.getAttribute("aria-live")).toBe("polite");
  expect(region?.textContent).toBe("");
  view.rerender(card({ line: "Reading a file" }));
  expect(region?.textContent).toBe("");
  view.rerender(card({ state: "needs" }));
  expect(region?.textContent).toBe("Needs you: Add settings tests");
  view.rerender(card({ state: "needs", line: "another step", nowMs: NOW + 1000 }));
  expect(region?.textContent).toBe("Needs you: Add settings tests");
  view.rerender(ended("finished"));
  expect(region?.textContent).toBe("Codex, Add settings tests: Finished");
});

test("marks are decorative", () => {
  const { container } = render(card());
  expect(container.querySelector(".agent-pair")?.getAttribute("aria-hidden")).toBe("true");
});

test("a 400 character word is held on one line, with the whole text on hover", () => {
  const word = "x".repeat(400);
  const { container } = render(card({ title: word, line: word }));
  for (const selector of [".handover-title", ".handover-line"]) {
    expect(container.querySelector(selector)?.getAttribute("title")).toBe(word);
  }
  const css = readCss(import.meta.url, "Handover.css");
  expect(ruleIn(css, ".handover-line")).toMatch(/text-overflow:\s*ellipsis/);
  expect(css).toMatch(/\.handover-title,\s*\.handover-who\s*\{[^}]*text-overflow:\s*ellipsis/);
});

test("running time is a clock, ended time is whole minutes", () => {
  const at = (ms: number) => new Date(Date.parse(START) + ms).toISOString();
  expect(handoverTime("working", START, null, Date.parse(at(5_000)))).toBe("0:05");
  expect(handoverTime("working", START, null, Date.parse(at(3_725_000)))).toBe("1:02:05");
  expect(handoverTime("finished", START, at(20_000), 0)).toBe("1 min");
  expect(handoverTime("finished", START, at(3_900_000), 0)).toBe("1 h 5 min");
  expect(handoverTime("finished", START, null, 0)).toBe("");
  expect(handoverTime("working", null, null, 0)).toBe("");
});

const items = (...states: HandoverState[]) =>
  states.map((state, index) => ({ ...base, id: `c${index}`, title: `Task ${index}`, state }));
const titles = () =>
  [...document.querySelectorAll(".handover-title")].map((node) => node.textContent);

test("a group counts its handovers and shows three", () => {
  render(<HandoverGroup items={items("working", "working", "finished", "stopped", "refused")} />);
  const group = screen.getByRole("group", { name: "5 handed over" });
  expect(group.querySelector(".handover-counts")?.textContent).toBe(
    "2 working · 1 finished · 1 stopped · 1 not started",
  );
  expect(titles()).toEqual(["Task 0", "Task 1", "Task 2"]);
  const more = screen.getByRole("button", { name: "Show more" });
  fireEvent.click(more);
  expect(titles()).toHaveLength(5);
  expect(more.textContent).toBe("Show less");
  fireEvent.click(more);
  expect(titles()).toHaveLength(3);
});

test("needs you, failed and usage limit are never folded", () => {
  render(
    <HandoverGroup
      items={items("working", "working", "working", "finished", "needs", "failed", "limit")}
    />,
  );
  expect(titles()).toEqual(["Task 0", "Task 1", "Task 2", "Task 4", "Task 5", "Task 6"]);
  expect(document.querySelector(".handover-counts")?.textContent).toBe(
    "1 needs you · 3 working · 1 finished · 1 failed · 1 at a usage limit",
  );
});

test("a card that was shown for attention is not taken away", () => {
  const view = render(<HandoverGroup items={items("working", "working", "working", "needs")} />);
  view.rerender(<HandoverGroup items={items("working", "working", "working", "working")} />);
  expect(titles()).toHaveLength(4);
  expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
});

test("one handover stands alone, and stays unfolded when a second one joins it", () => {
  const unfolding = (...states: HandoverState[]) =>
    items(...states).map((item) => ({ ...item, children: "the whole result" }));
  const view = render(<HandoverGroup items={unfolding("working")} />);
  expect(screen.queryByRole("group", { name: "1 handed over" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Task 0/ }));
  view.rerender(<HandoverGroup items={unfolding("working", "starting")} />);
  expect(screen.getByRole("group", { name: "2 handed over" })).toBeTruthy();
  expect(screen.getByRole("button", { name: /Task 0/ }).getAttribute("aria-expanded")).toBe("true");
});

test("three or fewer have no fold", () => {
  render(<HandoverGroup items={items("working", "working", "working")} />);
  expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
});

const item = (over: Partial<HandbackItem> = {}): HandbackItem => ({
  id: "h1",
  agent: "codex",
  title: "Add settings tests",
  state: "working",
  startedAt: START,
  endedAt: null,
  ...over,
});

const lines = (done: boolean, ...list: HandbackItem[]) => {
  const { container, unmount } = render(<HandbackLine asker="claude" done={done} items={list} />);
  const text = [...container.querySelectorAll(".handback > span:not([aria-hidden])")].map(
    (node) => node.textContent,
  );
  unmount();
  return text;
};

test("the waiting line names who is waited for, or who needs you", () => {
  const said = (...list: HandbackItem[]) => lines(false, ...list).at(-1);
  expect(said(item())).toBe("Waiting for Codex");
  expect(said(item(), item({ id: "h2" }), item({ id: "h3", agent: "claude" }))).toBe(
    "Waiting for Codex and Claude Code",
  );
  expect(said(item({ agent: "claude" }), item({ id: "h2", state: "needs" }))).toBe(
    "Codex needs you",
  );
  expect(said()).toBe("Waiting for the other agent");
});

test("after the wait, one line for each handover that ended", () => {
  render(
    <HandbackLine
      asker="claude"
      done
      items={[
        item({ state: "finished", endedAt: "2026-01-01T10:04:00Z" }),
        item({ id: "h2", state: "limit", title: "Speed review" }),
        item({ id: "h3" }),
      ]}
    />,
  );
  expect([...document.querySelectorAll(".handback")].map((node) => node.textContent)).toEqual([
    "→Codex to Claude CodeResult: Add settings tests · 4 min",
    "→Codex to Claude CodeUsage limit: Speed review",
  ]);
});

test("a wait that ended with everything still working draws nothing", () => {
  const { container } = render(<HandbackLine asker="claude" done items={[item()]} />);
  expect(container.innerHTML).toBe("");
});
