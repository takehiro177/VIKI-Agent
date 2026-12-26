import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { QueueRow } from "../../state/decisionQueue";
import { createLauncherItems } from "../../state/launcherItems";
import { readCss, ruleIn } from "../../testing/css";
import { DecisionPage, type DecisionPageProps } from "./DecisionPage";

afterEach(cleanup);

const ROW: QueueRow = {
  key: "a",
  kind: "terminal",
  line: "line a",
  title: "title a",
  caption: "",
  onOpen: vi.fn(),
};

/** A settings tab that keeps something of its own, to show it survives a tab change. */
function Settings() {
  const [on, setOn] = useState(false);
  return (
    <button type="button" aria-pressed={on} onClick={() => setOn(true)}>
      A setting
    </button>
  );
}

function props(overrides: Partial<DecisionPageProps> = {}): DecisionPageProps {
  return {
    attention: 2,
    rows: [ROW],
    covered: { chats: new Set(), cards: new Set(), approvals: false },
    launcher: createLauncherItems(),
    notice: null,
    cardsOf: () => null,
    messageOf: () => "",
    onOpenApprovals: vi.fn(),
    onOpenUrl: vi.fn(),
    nowMs: 0,
    settings: vi.fn(() => <Settings />),
    target: { row: null, serial: 0 },
    ...overrides,
  };
}

const tab = (name: RegExp) => screen.getByRole("tab", { name });
const waiting = () => tab(/^Waiting for you/);
const settings = () => tab(/^How VIKI decides/);
const selected = () => screen.getByRole("tab", { selected: true }).textContent;
const paneHeading = () => document.querySelector(".dqueue-head h2");

test("opens on what waits, with the window's count and the focus on the pane", () => {
  render(<DecisionPage {...props()} />);
  expect(screen.getByRole("heading", { level: 1, name: "Decision" }).tabIndex).toBe(-1);
  expect(screen.getByRole("tablist", { name: "Decision" })).toBeTruthy();
  expect(waiting().querySelector(".attention-count")?.textContent).toBe("2");
  expect(selected()).toBe("Waiting for you2");
  expect(document.activeElement).toBe(paneHeading());
  expect(screen.getByRole("tabpanel").id).toBe(waiting().getAttribute("aria-controls"));
});

test("a count of zero shows no badge", () => {
  render(<DecisionPage {...props({ attention: 0 })} />);
  expect(document.querySelector(".attention-count")).toBeNull();
});

test("the settings are drawn when first opened and kept after", () => {
  const given = props();
  render(<DecisionPage {...given} />);
  expect(given.settings).not.toHaveBeenCalled();
  fireEvent.click(settings());
  fireEvent.click(screen.getByRole("button", { name: "A setting" }));
  fireEvent.click(waiting());
  expect(screen.queryByRole("button", { name: "A setting" })).toBeNull();
  fireEvent.click(settings());
  expect(screen.getByRole("button", { name: "A setting", pressed: true })).toBeTruthy();
});

test("arrows, Home and End move between the tabs and keep the focus on them", () => {
  render(<DecisionPage {...props()} />);
  const move = (key: string) => fireEvent.keyDown(document.activeElement as Element, { key });
  waiting().focus();
  for (const [key, name] of [
    ["ArrowRight", settings],
    ["ArrowRight", waiting],
    ["ArrowLeft", settings],
    ["Home", waiting],
    ["End", settings],
  ] as const) {
    move(key);
    expect(document.activeElement).toBe(name());
    expect(name().getAttribute("aria-selected")).toBe("true");
  }
  expect(waiting().tabIndex).toBe(-1);
});

test("a link to a row opens the settings; a new visit without one comes back", () => {
  const given = props({ target: { row: "model", serial: 1 } });
  const view = render(<DecisionPage {...given} />);
  expect(selected()).toBe("How VIKI decides");
  view.rerender(<DecisionPage {...given} target={{ row: null, serial: 2 }} />);
  expect(selected()).toBe("Waiting for you2");
  expect(document.activeElement).toBe(paneHeading());
  view.rerender(<DecisionPage {...given} target={{ row: "do", serial: 3 }} />);
  expect(selected()).toBe("How VIKI decides");
});

test("Open Approvals stands beside the tabs of what waits only", () => {
  const given = props();
  render(<DecisionPage {...given} />);
  fireEvent.click(screen.getByRole("button", { name: "Open Approvals" }));
  expect(given.onOpenApprovals).toHaveBeenCalledTimes(1);
  fireEvent.click(settings());
  expect(screen.queryByRole("button", { name: "Open Approvals" })).toBeNull();
});

test("the tabs are plain text on one hairline, and the page adds no inset of its own", () => {
  const base = readCss(import.meta.url, "../../styles/base.css");
  expect(ruleIn(base, ".page-tabs")).toMatch(/border-bottom:\s*1px solid var\(--line\)/);
  expect(ruleIn(base, '.page-tabs > [role="tab"][aria-selected="true"]')).toMatch(
    /border-bottom:\s*2px solid var\(--or\)/,
  );
  const css = readCss(import.meta.url, "DecisionPage.css");
  expect(ruleIn(css, ".dpage")).not.toMatch(/padding/);
});
