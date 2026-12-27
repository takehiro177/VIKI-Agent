import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { t, tf } from "../../i18n/t";
import type { TerminalRow } from "../../state/terminalProtocol";
import type { StartTerminalResult } from "../../state/terminals";
import { TerminalPane } from "./TerminalPane";
import type { TerminalScreens } from "./TerminalScreens";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const WS = "00000000-0000-4000-8000-0000000000a1";
const WT = "00000000-0000-4000-8000-0000000000c1";

const row = (over: Partial<TerminalRow> = {}): TerminalRow => ({
  terminal_id: "term-1",
  workspace_id: WS,
  worktree_id: WT,
  agent: "claude",
  label: "Claude",
  title: "Build",
  activity: null,
  failed: false,
  exit_code: null,
  ended: false,
  created_at: "2026-11-28T00:00:00Z",
  cols: 80,
  rows: 24,
  ...over,
});

function fakeScreens(log: string[] = []) {
  return {
    mount: vi.fn((id: string) => log.push(`mount ${id}`)),
    unmount: vi.fn((id: string) => log.push(`unmount ${id}`)),
    fit: vi.fn(),
    focus: vi.fn(),
    claim: vi.fn(),
  };
}

type StartAgain = () => Promise<StartTerminalResult | null>;

interface PaneOver {
  row?: TerminalRow | undefined;
  screens?: ReturnType<typeof fakeScreens>;
  autoFocus?: boolean;
  onStartAgain?: StartAgain;
  onClose?: () => void;
}

// The tab is `t1` and its terminal `term-1`: a screen belongs to the terminal, so the two ids
// must never be one string here.
function pane(over: PaneOver = {}) {
  const screens = over.screens ?? fakeScreens();
  return {
    screens,
    ui: (
      <TerminalPane
        tabId="t1"
        row={"row" in over ? over.row : row()}
        screens={screens as unknown as TerminalScreens}
        autoFocus={over.autoFocus ?? true}
        onStartAgain={
          over.onStartAgain ?? vi.fn<StartAgain>().mockResolvedValue({ terminalId: "term-new" })
        }
        onClose={over.onClose ?? vi.fn()}
      />
    ),
  };
}

const settle = () => act(async () => {});

describe("TerminalPane", () => {
  test("no row is an empty body with nothing mounted", () => {
    const { ui, screens } = pane({ row: undefined });
    const { container } = render(ui);
    expect(container.querySelector(".terminal-pane-empty")).not.toBeNull();
    expect(container.textContent).toBe("");
    expect(screens.mount).not.toHaveBeenCalled();
  });

  test("a live row mounts and fits its terminal's screen, never the tab id", () => {
    const { ui, screens } = pane();
    const { container } = render(ui);
    expect(screens.mount).toHaveBeenCalledWith("term-1", expect.any(HTMLElement));
    expect(screens.fit).toHaveBeenCalledWith("term-1");
    expect(screens.mount).not.toHaveBeenCalledWith("t1", expect.anything());
    expect(container.querySelector('[data-terminal-tab="t1"]')).not.toBeNull();
  });

  test("a tab pointed at another terminal parks the old screen and mounts the new one", () => {
    const log: string[] = [];
    const screens = fakeScreens(log);
    const { rerender } = render(pane({ screens }).ui);
    rerender(pane({ screens, row: row({ terminal_id: "term-2" }) }).ui);
    expect(log).toEqual(["mount term-1", "unmount term-1", "mount term-2"]);
  });

  test("ended with an exit code names the title and the code", () => {
    render(pane({ row: row({ ended: true, exit_code: 3 }) }).ui);
    expect(screen.getByText(tf("terminals.ended", { title: "Build", code: 3 }))).not.toBeNull();
  });

  test("ended without a code drops the code", () => {
    render(pane({ row: row({ ended: true }) }).ui);
    expect(screen.getByText(tf("terminals.ended_unknown", { title: "Build" }))).not.toBeNull();
  });

  test("an ended terminal mounts no screen", () => {
    const { ui, screens } = pane({ row: row({ ended: true }) });
    render(ui);
    expect(screens.mount).not.toHaveBeenCalled();
  });

  test("a title from the program renders as text, not markup", () => {
    const { container } = render(pane({ row: row({ ended: true, title: "<img src=x>" }) }).ui);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("<img src=x>");
  });

  test("Start again asks the caller once and shows no alert when the start works", async () => {
    const onStartAgain = vi.fn<StartAgain>().mockResolvedValue({ terminalId: "term-new" });
    render(pane({ row: row({ ended: true }), onStartAgain }).ui);
    fireEvent.click(screen.getByRole("button", { name: t("terminals.again") }));
    await settle();
    expect(onStartAgain).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("both buttons are off while starting and come back when there was nothing to start", async () => {
    let finish: (value: StartTerminalResult | null) => void = () => {};
    const onStartAgain = vi.fn<StartAgain>().mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    render(pane({ row: row({ ended: true }), onStartAgain }).ui);
    fireEvent.click(screen.getByRole("button", { name: t("terminals.again") }));
    await settle();
    for (const button of screen.getAllByRole("button")) {
      expect(button).toHaveProperty("disabled", true);
    }
    fireEvent.click(screen.getByRole("button", { name: t("terminals.starting") }));
    expect(onStartAgain).toHaveBeenCalledTimes(1);
    await act(async () => finish(null));
    for (const button of screen.getAllByRole("button")) {
      expect(button).toHaveProperty("disabled", false);
    }
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("a refused start shows the catalog words and nothing else changes", async () => {
    const onStartAgain = vi.fn<StartAgain>().mockResolvedValue({ code: "terminal_limit" });
    const onClose = vi.fn();
    render(pane({ row: row({ ended: true }), onStartAgain, onClose }).ui);
    fireEvent.click(screen.getByRole("button", { name: t("terminals.again") }));
    await settle();
    expect(screen.getByRole("alert").textContent).toBe(t("terminals.refusal.terminal_limit"));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: t("terminals.again") })).toHaveProperty(
      "disabled",
      false,
    );
  });

  test("Close calls onClose and starts nothing", () => {
    const onClose = vi.fn();
    const onStartAgain = vi.fn<StartAgain>();
    render(pane({ row: row({ ended: true }), onClose, onStartAgain }).ui);
    fireEvent.click(
      screen.getByRole("button", { name: tf("terminals.close", { title: "Build" }) }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onStartAgain).not.toHaveBeenCalled();
  });

  test("a tab that moves parks its screen before it mounts elsewhere", () => {
    const log: string[] = [];
    const screens = fakeScreens(log);
    const first = render(pane({ screens }).ui);
    first.unmount();
    render(pane({ screens }).ui);
    expect(log).toEqual(["mount term-1", "unmount term-1", "mount term-1"]);
  });

  test("moving inside one render tree unmounts before mounting", () => {
    const log: string[] = [];
    const screens = fakeScreens(log);
    const { ui } = pane({ screens });
    const place = (second: boolean) => (second ? <section>{ui}</section> : <div>{ui}</div>);
    const { rerender } = render(place(false));
    rerender(place(true));
    expect(log).toEqual(["mount term-1", "unmount term-1", "mount term-1"]);
  });

  test("autoFocus false does not focus; true does", () => {
    const off = pane({ autoFocus: false });
    render(off.ui);
    expect(off.screens.focus).not.toHaveBeenCalled();
    cleanup();
    const on = pane({ autoFocus: true });
    render(on.ui);
    expect(on.screens.focus).toHaveBeenCalledWith("term-1");
  });

  test("autoFocus turning on later focuses without mounting again", () => {
    const log: string[] = [];
    const screens = fakeScreens(log);
    const { rerender } = render(pane({ screens, autoFocus: false }).ui);
    rerender(pane({ screens, autoFocus: true }).ui);
    expect(screens.focus).toHaveBeenCalledWith("term-1");
    expect(log).toEqual(["mount term-1"]);
  });
});

test("a mount and a focus claim the terminal's size, and a new row alone does not", () => {
  const screens = fakeScreens();
  const { container, rerender } = render(pane({ screens, autoFocus: false }).ui);
  expect(screens.claim.mock.calls).toEqual([["term-1", { cols: 80, rows: 24 }]]);

  rerender(pane({ screens, autoFocus: false, row: row({ cols: 90 }) }).ui);
  expect(screens.claim).toHaveBeenCalledTimes(1);

  const host = container.querySelector(".terminal-pane-host") as HTMLElement;
  fireEvent.focusIn(host.appendChild(document.createElement("textarea")));
  expect(screens.claim).toHaveBeenLastCalledWith("term-1", { cols: 90, rows: 24 });
});
