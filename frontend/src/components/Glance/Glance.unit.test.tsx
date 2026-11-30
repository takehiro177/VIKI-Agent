import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GlanceCard, Glance as GlanceData } from "../../state/glance";
import { narrowBlock, readCss, ruleIn } from "../../testing/css";
import { LeftRail } from "../LeftRail/LeftRail";
import { Glance } from "./Glance";

afterEach(cleanup);

const NOW = new Date(2026, 10, 29, 12, 0).getTime();

function card(overrides: Partial<GlanceCard> = {}): GlanceCard {
  return {
    sessionId: "s1",
    title: "Fix the build",
    group: { kind: "chat", folder: null },
    column: "idle",
    line: "",
    elsewhere: false,
    stoppable: false,
    ...overrides,
  };
}

function glance(cards: GlanceCard[]): GlanceData {
  return {
    needs: cards.filter((c) => c.column === "needs"),
    working: cards.filter((c) => c.column === "working"),
    failed: cards.filter((c) => c.column === "failed"),
    done: cards.filter((c) => c.column === "done"),
    idle: cards.filter((c) => c.column === "idle"),
  };
}

function renderGlance(cards: GlanceCard[]) {
  const onOpen = vi.fn();
  const onStop = vi.fn();
  render(<Glance glance={glance(cards)} nowMs={NOW} onOpen={onOpen} onStop={onStop} />);
  return { onOpen, onStop };
}

describe("Glance", () => {
  it("shows five labelled columns in order, each with its count", () => {
    renderGlance([
      card({ sessionId: "a", column: "needs", title: "Approve" }),
      card({ sessionId: "b", column: "working", title: "Busy one" }),
      card({ sessionId: "c", column: "working", title: "Busy two" }),
      card({ sessionId: "d", column: "failed", title: "Broke" }),
    ]);
    expect(screen.getByRole("heading", { level: 1, name: "At a glance" })).toBe(
      document.activeElement,
    );
    const named = ["Needs you, 1", "Working, 2", "Failed, 1", "Done, 0", "Idle, 0"].map((name) =>
      screen.getByRole("region", { name }),
    );
    expect(named).toEqual(
      screen.getAllByRole("region").filter((r) => r.classList.contains("glance-column")),
    );
    expect(
      within(screen.getByRole("region", { name: "Done, 0" })).getByText("Nothing here"),
    ).toBeTruthy();
    expect(screen.queryByText("No agents are running.")).toBeNull();
  });

  it("says so when nothing is running", () => {
    renderGlance([]);
    expect(screen.getByRole("status").textContent).toBe("No agents are running.");
  });

  it("lists each group under its name, as a list labelled by it", () => {
    renderGlance([
      card({ sessionId: "a", title: "Daily", group: { kind: "bot", name: "Ops" } }),
      card({ sessionId: "b", title: "Brief", group: { kind: "routine", name: "Morning brief" } }),
      card({ sessionId: "c", title: "Plain", group: { kind: "chat", folder: "viki-agent" } }),
    ]);
    const idle = screen.getByRole("region", { name: "Idle, 3" });
    const lists = within(idle).getAllByRole("list");
    expect(lists.map((list) => list.getAttribute("aria-labelledby")).every(Boolean)).toBe(true);
    expect(within(idle).getByRole("list", { name: "Bot · Ops" })).toBeTruthy();
    expect(within(idle).getByRole("list", { name: "Routine · Morning brief" })).toBeTruthy();
    expect(within(idle).getByRole("list", { name: "Chats · viki-agent" })).toBeTruthy();
  });

  it("opens a chat and stops a running turn, each labelled with the chat's title", () => {
    const { onOpen, onStop } = renderGlance([
      card({ sessionId: "w", column: "working", title: "Busy one", stoppable: true }),
      card({ sessionId: "i", column: "idle", title: "Quiet one" }),
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Open Busy one" }));
    expect(onOpen).toHaveBeenCalledWith("w");
    fireEvent.click(screen.getByRole("button", { name: "Stop Busy one" }));
    expect(onStop).toHaveBeenCalledWith("w");
    expect(screen.getByRole("button", { name: "Open Quiet one" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Stop Quiet one" })).toBeNull();
  });

  it("gives a card live elsewhere no action", () => {
    renderGlance([card({ sessionId: "e", title: "Terminal work", elsewhere: true })]);
    expect(screen.getByText("Live elsewhere")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Terminal work/ })).toBeNull();
  });

  it("shows the line and since as plain text", () => {
    const markup = '<b>bold</b> <img src=x onerror="alert(1)">';
    renderGlance([
      card({
        column: "working",
        line: markup,
        since: new Date(2026, 10, 29, 11, 42).toISOString(),
        stoppable: true,
      }),
    ]);
    expect(screen.getByText(markup)).toBeTruthy();
    expect(document.querySelector(".glance-card b, .glance-card img")).toBeNull();
    expect(screen.getByText("since 11:42")).toBeTruthy();
  });
});

describe("the At a glance rail destination", () => {
  it("shows the Needs you and Failed count, and none at zero", () => {
    const onNavigate = vi.fn();
    const { rerender } = render(
      <LeftRail onNavigate={onNavigate} destinations={["chat", "glance"]} glanceAttention={3} />,
    );
    const button = screen.getByRole("button", { name: "At a glance, 3 need you" });
    expect(button.textContent).toBe("At a glance3");
    fireEvent.click(button);
    expect(onNavigate).toHaveBeenCalledWith("glance", undefined);
    rerender(
      <LeftRail onNavigate={onNavigate} destinations={["chat", "glance"]} glanceAttention={0} />,
    );
    expect(screen.getByRole("button", { name: "At a glance" }).textContent).toBe("At a glance");
  });
});

describe("Glance.css", () => {
  const css = readCss(import.meta.url, "Glance.css");

  it("wraps the columns with no horizontal scroll and stacks them when narrow", () => {
    const columns = ruleIn(css, ".glance-columns");
    expect(columns).toMatch(/grid-template-columns:\s*repeat\(auto-fit, minmax\(200px, 1fr\)\)/);
    expect(columns).not.toMatch(/overflow-x/);
    expect(ruleIn(narrowBlock(css), ".glance-columns")).toMatch(/grid-template-columns:\s*1fr/);
  });

  it("uses system colours under forced colours", () => {
    const forced = narrowBlock(css, "@media (forced-colors: active) {");
    expect(ruleIn(forced, ".glance-column")).toMatch(/border-top-color:\s*CanvasText/);
    expect(ruleIn(forced, ".glance-card:focus-within")).toMatch(/outline:\s*2px solid Highlight/);
  });
});
