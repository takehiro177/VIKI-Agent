import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import {
  ContextApiError,
  type ContextReason,
  type ContextReport,
} from "../../clients/conversations/contextApi";
import { CHAT_CAPABILITIES } from "../../state/chatAgents";
import { narrowBlock, readCss, ruleIn } from "../../testing/css";
import { ContextMeter } from "./ContextMeter";
import { localClock } from "./localClock";

afterEach(cleanup);

const SESSION = "11111111-1111-4111-8111-111111111111";
const OTHER_SESSION = "22222222-2222-4222-8222-222222222222";
const OBSERVED_MS = 1_770_000_000_000;

function reportFixture(overrides: Partial<ContextReport> = {}): ContextReport {
  return {
    observed_at: new Date(OBSERVED_MS).toISOString(),
    total_tokens: 127_700,
    max_tokens: 200_000,
    raw_max_tokens: 200_000,
    percentage: 63.85,
    auto_compact: { enabled: true, threshold: 180_000, source: "cli" },
    categories: [
      { name: "System prompt", tokens: 4_200, kind: "used" },
      { name: "Messages", tokens: 120_000, kind: "used" },
      { name: "Skills", tokens: 1_000, kind: "used" },
      { name: "MCP tools", tokens: 500, kind: "used" },
      { name: "Autocompact buffer", tokens: 2_000, kind: "buffer" },
      { name: "Free space", tokens: 72_300, kind: "free" },
    ],
    memory_files: null,
    mcp_servers: null,
    skills: null,
    agents: null,
    reasons: {},
    hidden: { categories: 0, memory_files: 0, mcp_servers: 0, skills: 0, agents: 0 },
    ...overrides,
  };
}

/** A promise plus its own settlers, for pinning the component mid-fetch. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function pendingApi() {
  const calls: (AbortSignal | undefined)[] = [];
  const get = vi.fn((_sessionId: string, signal?: AbortSignal) => {
    calls.push(signal);
    return new Promise<ContextReport>(() => {});
  });
  return { get, calls };
}

function openToggle(percent: number): void {
  fireEvent.click(screen.getByRole("button", { name: `Context window: ${percent}% used` }));
}

test("closed by default; opening fetches the report exactly once", () => {
  const { get } = pendingApi();
  render(<ContextMeter percent={42} sessionId={SESSION} api={{ get }} onOpenPage={vi.fn()} />);
  const toggle = screen.getByRole("button", { name: "Context window: 42% used" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(get).not.toHaveBeenCalled();

  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  screen.getByRole("dialog");
  expect(get).toHaveBeenCalledTimes(1);
  expect(get).toHaveBeenCalledWith(SESSION, expect.anything());
});

test("a percentage-only provider has the same interactive ring without a report request", () => {
  const { get } = pendingApi();
  const onOpenPage = vi.fn();
  const props = { sessionId: SESSION, api: { get }, onOpenPage, provider: "codex" as const };
  const { rerender } = render(<ContextMeter {...props} percent={0} />);
  const ring = screen.getByRole("button", { name: "Context window: 0% used" });
  expect(ring.title).toContain("Last reported by Codex");
  openToggle(0);
  const dialog = screen.getByRole("dialog", { name: "Context" });
  expect(dialog.textContent).toContain("Codex reports 0% of the context window used.");
  expect(dialog.textContent).not.toContain("Claude");
  rerender(<ContextMeter {...props} percent={46} />);
  expect(dialog.textContent).toContain("Codex reports 46%");
  const link = within(dialog).getByRole("button", { name: "Open Context & loadout" });
  expect(document.activeElement).toBe(link);
  fireEvent.keyDown(link, { key: "Escape" });
  expect(document.activeElement).toBe(ring);
  expect(screen.queryByRole("dialog")).toBeNull();
  openToggle(46);
  fireEvent.click(screen.getByRole("button", { name: "Open Context & loadout" }));
  expect(onOpenPage).toHaveBeenCalledTimes(1);
  expect(get).not.toHaveBeenCalled();
});

test("re-rendering while open (e.g. a new percent) does not refetch", () => {
  const { get } = pendingApi();
  const api = { get };
  const { rerender } = render(
    <ContextMeter percent={10} sessionId={SESSION} api={api} onOpenPage={vi.fn()} />,
  );
  openToggle(10);
  expect(get).toHaveBeenCalledTimes(1);
  rerender(<ContextMeter percent={55} sessionId={SESSION} api={api} onOpenPage={vi.fn()} />);
  expect(get).toHaveBeenCalledTimes(1);
  screen.getByRole("button", { name: "Context window: 55% used" });
});

test("closing aborts the in-flight request", () => {
  const { get, calls } = pendingApi();
  render(<ContextMeter percent={1} sessionId={SESSION} api={{ get }} onOpenPage={vi.fn()} />);
  const toggle = screen.getByRole("button", { name: "Context window: 1% used" });
  fireEvent.click(toggle);
  fireEvent.click(toggle);
  expect(calls[0]?.aborted).toBe(true);
});

test("unmounting aborts the in-flight request", () => {
  const { get, calls } = pendingApi();
  const { unmount } = render(
    <ContextMeter percent={1} sessionId={SESSION} api={{ get }} onOpenPage={vi.fn()} />,
  );
  openToggle(1);
  unmount();
  expect(calls[0]?.aborted).toBe(true);
});

test("a session change while open aborts the old request and fetches the new session", () => {
  const { get, calls } = pendingApi();
  const api = { get };
  const { rerender } = render(
    <ContextMeter percent={1} sessionId={SESSION} api={api} onOpenPage={vi.fn()} />,
  );
  openToggle(1);
  rerender(<ContextMeter percent={1} sessionId={OTHER_SESSION} api={api} onOpenPage={vi.fn()} />);
  expect(calls[0]?.aborted).toBe(true);
  expect(get).toHaveBeenCalledTimes(2);
  expect(get).toHaveBeenLastCalledWith(OTHER_SESSION, expect.anything());
});

test("shows a reading message before the report resolves", () => {
  const pending = deferred<ContextReport>();
  const get = vi.fn().mockReturnValue(pending.promise);
  render(<ContextMeter percent={62} sessionId={SESSION} api={{ get }} onOpenPage={vi.fn()} />);
  openToggle(62);
  screen.getByText("Reading the context…");
});

test("the loaded panel shows the bar, the totals, auto-compact and the top used categories", async () => {
  const pending = deferred<ContextReport>();
  const get = vi.fn().mockReturnValue(pending.promise);
  render(<ContextMeter percent={62} sessionId={SESSION} api={{ get }} onOpenPage={vi.fn()} />);
  openToggle(62);

  await act(async () => {
    pending.resolve(reportFixture());
  });

  expect(screen.queryByText("Reading the context…")).toBeNull();
  const dialog = screen.getByRole("dialog", { name: "Context" });
  within(dialog).getByRole("img", { name: "127,700 of 200,000 tokens" });
  within(dialog).getByText("127,700 of 200,000 tokens");
  within(dialog).getByText("Auto-compact at 180,000 tokens");
  within(dialog).getByText("Messages 120,000 · System prompt 4,200 · Skills 1,000");
  within(dialog).getByText(
    `Reported by Claude Code at ${localClock(new Date(OBSERVED_MS).toISOString())}`,
  );
});

test("auto-compact reads as not reported, not off, when auto_compact itself is missing", async () => {
  const pending = deferred<ContextReport>();
  const get = vi.fn().mockReturnValue(pending.promise);
  render(<ContextMeter percent={1} sessionId={SESSION} api={{ get }} onOpenPage={vi.fn()} />);
  openToggle(1);
  await act(async () => {
    pending.resolve(reportFixture({ auto_compact: null }));
  });
  screen.getByText("Claude Code did not report this.");
  expect(screen.queryByText("Auto-compact is off")).toBeNull();
});

// `failed_report(reason)` (context_report.py): every field null, every part's reason the same
// one value — the route's exact body shape, parameterized over the reason. A respawn
// (effort changed on a live chat, then sent) keeps the old process's percent on the trigger while
// the new process answers `failed_report("not_observed")`; a first read that itself timed out or
// errored answers `failed_report("timeout"/"unavailable")` instead — same null shape, different
// reason, so it must not read as "no reply has ended yet" when a reply did end.
function failedReport(reason: ContextReason): ContextReport {
  return {
    observed_at: null,
    total_tokens: null,
    max_tokens: null,
    raw_max_tokens: null,
    percentage: null,
    auto_compact: null,
    categories: null,
    memory_files: null,
    mcp_servers: null,
    skills: null,
    agents: null,
    hidden: { categories: 0, memory_files: 0, mcp_servers: 0, skills: 0, agents: 0 },
    reasons: {
      categories: reason,
      memory_files: reason,
      mcp_servers: reason,
      skills: reason,
      agents: reason,
    },
  };
}

test("an unobserved report shows the not-observed reason, not zeros, while the trigger keeps its percent", async () => {
  const pending = deferred<ContextReport>();
  const get = vi.fn().mockReturnValue(pending.promise);
  render(<ContextMeter percent={42} sessionId={SESSION} api={{ get }} onOpenPage={vi.fn()} />);
  openToggle(42);
  await act(async () => {
    pending.resolve(failedReport("not_observed"));
  });

  const dialog = screen.getByRole("dialog", { name: "Context" });
  const paragraphs = [...dialog.querySelectorAll("p")].map((p) => p.textContent);
  expect(paragraphs).toEqual(["No reply has ended yet in this Claude Code process."]);
  expect(dialog.querySelector(".context-bar")).toBeNull();
  screen.getByRole("button", { name: "Context window: 42% used" });
});

test.each([
  ["timeout", "The request timed out."],
  ["unavailable", "This is unavailable."],
] as const)(
  "a failed first read (%s) shows its own reason, not the not-observed sentence",
  async (reason, text) => {
    const pending = deferred<ContextReport>();
    const get = vi.fn().mockReturnValue(pending.promise);
    render(<ContextMeter percent={7} sessionId={SESSION} api={{ get }} onOpenPage={vi.fn()} />);
    openToggle(7);
    await act(async () => {
      pending.resolve(failedReport(reason));
    });

    const dialog = screen.getByRole("dialog", { name: "Context" });
    const paragraphs = [...dialog.querySelectorAll("p")].map((p) => p.textContent);
    expect(paragraphs).toEqual([text]);
    expect(dialog.querySelector(".context-bar")).toBeNull();
  },
);

// --- auto-compact: on / off / not reported — the same three reports ContextView.unit.test.tsx
// pins, so the popover and the page never again read one report two different ways ---

test("auto-compact: enabled with a known threshold reads on, with a mark", async () => {
  const pending = deferred<ContextReport>();
  const get = vi.fn().mockReturnValue(pending.promise);
  const { container } = render(
    <ContextMeter percent={1} sessionId={SESSION} api={{ get }} onOpenPage={vi.fn()} />,
  );
  openToggle(1);
  await act(async () => {
    pending.resolve(
      reportFixture({ auto_compact: { enabled: true, threshold: 167_000, source: "cli" } }),
    );
  });
  screen.getByText("Auto-compact at 167,000 tokens");
  expect(container.querySelector(".context-bar-mark")).not.toBeNull();
});

test("auto-compact: disabled reads off even with a threshold present, and omits the mark", async () => {
  const pending = deferred<ContextReport>();
  const get = vi.fn().mockReturnValue(pending.promise);
  const { container } = render(
    <ContextMeter percent={1} sessionId={SESSION} api={{ get }} onOpenPage={vi.fn()} />,
  );
  openToggle(1);
  await act(async () => {
    pending.resolve(
      reportFixture({ auto_compact: { enabled: false, threshold: 167_000, source: "cli" } }),
    );
  });
  screen.getByText("Auto-compact is off");
  expect(container.querySelector(".context-bar-mark")).toBeNull();
});

test("auto-compact: enabled with no threshold reads not reported, not off, and omits the mark", async () => {
  const pending = deferred<ContextReport>();
  const get = vi.fn().mockReturnValue(pending.promise);
  const { container } = render(
    <ContextMeter percent={1} sessionId={SESSION} api={{ get }} onOpenPage={vi.fn()} />,
  );
  openToggle(1);
  await act(async () => {
    pending.resolve(
      reportFixture({ auto_compact: { enabled: true, threshold: null, source: "cli" } }),
    );
  });
  screen.getByText("Claude Code did not report this.");
  expect(screen.queryByText("Auto-compact is off")).toBeNull();
  expect(container.querySelector(".context-bar-mark")).toBeNull();
});

test.each([
  [409, "Claude Code is not running for this chat."],
  [404, "This chat is not open."],
  [500, "Could not read the context."],
])("a %i response renders %s", async (status, message) => {
  const get = vi.fn().mockRejectedValue(new ContextApiError(status, "code"));
  render(<ContextMeter percent={5} sessionId={SESSION} api={{ get }} onOpenPage={vi.fn()} />);
  openToggle(5);
  await screen.findByText(message);
});

test("a non-ContextApiError rejection also reads as unavailable", async () => {
  const get = vi.fn().mockRejectedValue(new Error("network down"));
  render(<ContextMeter percent={5} sessionId={SESSION} api={{ get }} onOpenPage={vi.fn()} />);
  openToggle(5);
  await screen.findByText("Could not read the context.");
});

test("Escape closes the popover and returns focus to the toggle", () => {
  const { get } = pendingApi();
  render(<ContextMeter percent={1} sessionId={SESSION} api={{ get }} onOpenPage={vi.fn()} />);
  const toggle = screen.getByRole("button", { name: "Context window: 1% used" });
  fireEvent.click(toggle);
  expect(document.activeElement).not.toBe(toggle);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(toggle);
});

test("Escape is ignored while composing or for keyCode 229", () => {
  const { get } = pendingApi();
  render(<ContextMeter percent={1} sessionId={SESSION} api={{ get }} onOpenPage={vi.fn()} />);
  openToggle(1);
  fireEvent.keyDown(window, { key: "Escape", isComposing: true });
  screen.getByRole("dialog");
  fireEvent.keyDown(window, { key: "Escape", keyCode: 229 });
  screen.getByRole("dialog");
});

test("Escape reaches only the popover: a bubble-phase window listener (e.g. App's own) never runs", () => {
  const outerCalls: string[] = [];
  function onWindowKeyDownBubble(event: KeyboardEvent): void {
    if (event.key === "Escape") outerCalls.push("outer");
  }
  // Mounted before the popover opens, mirroring App's own listener added once at mount, well
  // before any popover exists to open.
  window.addEventListener("keydown", onWindowKeyDownBubble);
  try {
    const { get } = pendingApi();
    render(<ContextMeter percent={1} sessionId={SESSION} api={{ get }} onOpenPage={vi.fn()} />);
    const toggle = screen.getByRole("button", { name: "Context window: 1% used" });
    fireEvent.click(toggle);
    const action = screen.getByRole("button", { name: "Open Context & loadout" });
    expect(document.activeElement).toBe(action);

    // Dispatched on the focused control, not window itself, so the event genuinely captures down
    // from window before it bubbles back up — the same path a real keypress takes.
    fireEvent.keyDown(action, { key: "Escape" });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(toggle);
    expect(outerCalls).toEqual([]);
  } finally {
    window.removeEventListener("keydown", onWindowKeyDownBubble);
  }
});

test("a pointerdown outside the popover closes it", () => {
  const { get } = pendingApi();
  render(
    <div>
      <ContextMeter percent={1} sessionId={SESSION} api={{ get }} onOpenPage={vi.fn()} />
      <button type="button">elsewhere</button>
    </div>,
  );
  openToggle(1);
  fireEvent.pointerDown(screen.getByText("elsewhere"));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a pointerdown inside the popover leaves it open", () => {
  const { get } = pendingApi();
  render(<ContextMeter percent={1} sessionId={SESSION} api={{ get }} onOpenPage={vi.fn()} />);
  openToggle(1);
  fireEvent.pointerDown(screen.getByRole("button", { name: "Open Context & loadout" }));
  screen.getByRole("dialog", { name: "Context" });
});

test("Tab while focus is inside the popover closes it", () => {
  const { get } = pendingApi();
  render(<ContextMeter percent={1} sessionId={SESSION} api={{ get }} onOpenPage={vi.fn()} />);
  openToggle(1);
  const action = screen.getByRole("button", { name: "Open Context & loadout" });
  expect(document.activeElement).toBe(action);
  fireEvent.keyDown(action, { key: "Tab" });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("Open Context & loadout calls onOpenPage and closes, even while still loading", () => {
  const { get } = pendingApi();
  const onOpenPage = vi.fn();
  render(<ContextMeter percent={1} sessionId={SESSION} api={{ get }} onOpenPage={onOpenPage} />);
  openToggle(1);
  fireEvent.click(screen.getByRole("button", { name: "Open Context & loadout" }));
  expect(onOpenPage).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("without an api the ring is a labelled image, not a button, and reads nothing", () => {
  const get = vi.fn();
  const { container } = render(<ContextMeter percent={42} sessionId={SESSION} />);
  screen.getByRole("img", { name: "Context window: 42% used" });
  expect(screen.queryByRole("button")).toBeNull();
  expect(container.querySelector(".context-ring-value")?.textContent).toBe("42%");
  expect(get).not.toHaveBeenCalled();
});

test("the ring fill is clamped to 100", () => {
  const { container } = render(<ContextMeter percent={120} sessionId={SESSION} />);
  const fill = container.querySelector(".context-ring-fill");
  expect(fill?.getAttribute("stroke-dasharray")?.startsWith("100 100")).toBe(true);
});

test("a narrow message box hides the ring's number through a conversation container rule", () => {
  const css = readCss(import.meta.url, "ContextMeter.css");
  const block = narrowBlock(css, "@container conversation (max-width: 520px)");
  expect(ruleIn(block, ".context-ring-value")).toMatch(/display:\s*none/);
});

test("no width hides the ring itself, only its number", () => {
  // The ring is the message box's one control that shows the context percentage and opens its
  // breakdown, so a narrow box makes room for it another way (the model chip's cap in
  // ../Composer/ModelChip.css) and never by dropping it.
  const css = readCss(import.meta.url, "ContextMeter.css");
  expect(css).not.toMatch(/\.context-ring(-wrap)?\s*\{[^}]*display:\s*none/);
});

test("both ring forms start their title with the label, so the number stays on hover", () => {
  const { unmount } = render(
    <ContextMeter percent={42} sessionId={SESSION} api={{ get: vi.fn() }} onOpenPage={vi.fn()} />,
  );
  const button = screen.getByRole("button", { name: "Context window: 42% used" });
  expect(button.getAttribute("title")?.startsWith("Context window: 42% used.")).toBe(true);
  unmount();
  render(<ContextMeter percent={42} sessionId={SESSION} />);
  const image = screen.getByRole("img", { name: "Context window: 42% used" });
  expect(image.getAttribute("title")?.startsWith("Context window: 42% used.")).toBe(true);
});

test("opening places the popover with inline right and bottom", () => {
  const { get } = pendingApi();
  render(<ContextMeter percent={1} sessionId={SESSION} api={{ get }} onOpenPage={vi.fn()} />);
  openToggle(1);
  const dialog = screen.getByRole("dialog", { name: "Context" });
  expect(dialog.style.right).not.toBe("");
  expect(dialog.style.bottom).not.toBe("");
});

// --- placement: jsdom boxes are all zeros, so the ring's box and the window are stubbed ---

const realInner = { width: window.innerWidth, height: window.innerHeight };

afterEach(() => {
  window.innerWidth = realInner.width;
  window.innerHeight = realInner.height;
});

function ringBox(right: number, top: number): DOMRect {
  return { right, top, left: right - 20, bottom: top + 20, width: 20, height: 20 } as DOMRect;
}

/** Renders the meter with its wrap's box under the test's control; the returned setter moves it. */
function renderWithBox(initial: DOMRect) {
  const { get } = pendingApi();
  const { container } = render(
    <ContextMeter percent={1} sessionId={SESSION} api={{ get }} onOpenPage={vi.fn()} />,
  );
  const wrap = container.querySelector(".context-ring-wrap") as HTMLElement;
  let box = initial;
  wrap.getBoundingClientRect = () => box;
  return {
    move(next: DOMRect) {
      box = next;
    },
  };
}

function popoverStyle(): { right: string; bottom: string } {
  const { style } = screen.getByRole("dialog", { name: "Context" });
  return { right: style.right, bottom: style.bottom };
}

test("in a wide window the popover sits under the ring's right edge, 8px above its top", () => {
  window.innerWidth = 1200;
  window.innerHeight = 800;
  renderWithBox(ringBox(900, 700));
  openToggle(1);
  expect(popoverStyle()).toEqual({ right: "300px", bottom: "108px" });
});

test("at another text size the offsets are the window's, divided by the page's zoom", () => {
  window.innerWidth = 1440;
  window.innerHeight = 900;
  document.documentElement.style.setProperty("--font-scale", "1.5");
  try {
    renderWithBox(ringBox(690, 795));
    openToggle(1);
    expect(popoverStyle()).toEqual({ right: "500px", bottom: "78px" });
  } finally {
    document.documentElement.style.removeProperty("--font-scale");
  }
});

test("a ring near the left edge of a narrow window keeps the popover's left edge on screen", () => {
  window.innerWidth = 400;
  window.innerHeight = 800;
  renderWithBox(ringBox(60, 700));
  openToggle(1);
  expect(popoverStyle().right).toBe(`${400 - 328}px`);
});

test("a window narrower than the popover leaves the minimum edge of 8", () => {
  window.innerWidth = 300;
  window.innerHeight = 800;
  renderWithBox(ringBox(100, 700));
  openToggle(1);
  expect(popoverStyle().right).toBe("8px");
});

test("a resize while open places the popover again from the ring's new box", () => {
  window.innerWidth = 1200;
  window.innerHeight = 800;
  const box = renderWithBox(ringBox(900, 700));
  openToggle(1);
  expect(popoverStyle()).toEqual({ right: "300px", bottom: "108px" });

  window.innerWidth = 1000;
  window.innerHeight = 600;
  box.move(ringBox(700, 500));
  fireEvent(window, new Event("resize"));
  expect(popoverStyle()).toEqual({ right: "300px", bottom: "108px" });

  box.move(ringBox(800, 450));
  fireEvent(window, new Event("resize"));
  expect(popoverStyle()).toEqual({ right: "200px", bottom: "158px" });
});

test("after the popover closes a resize listens to nothing", () => {
  window.innerWidth = 1200;
  window.innerHeight = 800;
  const added = vi.spyOn(window, "addEventListener");
  const removed = vi.spyOn(window, "removeEventListener");
  try {
    renderWithBox(ringBox(900, 700));
    openToggle(1);
    const resizeAdds = added.mock.calls.filter(([type]) => type === "resize");
    expect(resizeAdds).toHaveLength(1);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("dialog")).toBeNull();
    const resizeRemoves = removed.mock.calls.filter(([type]) => type === "resize");
    expect(resizeRemoves).toHaveLength(1);
    expect(resizeRemoves[0]?.[1]).toBe(resizeAdds[0]?.[1]);
    fireEvent(window, new Event("resize"));
    expect(screen.queryByRole("dialog")).toBeNull();
  } finally {
    added.mockRestore();
    removed.mockRestore();
  }
});

test("another agent's chat that is not running is named", async () => {
  // Codex with the breakdown a third agent might have.
  const row = CHAT_CAPABILITIES.codex as { detailedContext: boolean };
  const { detailedContext } = row;
  row.detailedContext = true;
  try {
    const get = vi.fn().mockRejectedValue(new ContextApiError(409, "not_running"));
    render(
      <ContextMeter
        percent={5}
        sessionId={SESSION}
        provider="codex"
        api={{ get }}
        onOpenPage={vi.fn()}
      />,
    );
    openToggle(5);
    await screen.findByText("Codex is not running for this chat.");
  } finally {
    row.detailedContext = detailedContext;
  }
});
