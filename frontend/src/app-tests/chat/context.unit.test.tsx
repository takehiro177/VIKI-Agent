/**
 * App-level wiring for the context clients, the composer's context ring, the status bar's vault
 * counts and the Context & loadout page: a turn.done's context_percent puts the ring in the
 * composer (a button with a context client, a read-only image without one); opening the ring
 * fetches the report once, and its own Open button reaches the Context & loadout page; a limits
 * reading shows the plan meter; the status bar never carries a context field and shows the counts
 * unless the right panel's Work tab is on screen.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { ContextApi, ContextReport } from "../../clients/conversations/contextApi";
import type { LimitsApi, PlanLimitReading } from "../../clients/conversations/limitsApi";
import type { Envelope, EventMap } from "../../protocol";
import { fakeDurable } from "../../testDurable";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

/** One matchMedia for the whole App, answering `(min-width: Npx)` for a viewport of `width`,
 * able to announce a change the way Edge does when the window is resized or zoomed. Copied from
 * app-tests/shell/narrowLayout.unit.test.tsx. */
function stubViewport(width: number) {
  let current = width;
  const listeners = new Map<string, Set<(event: MediaQueryListEvent) => void>>();
  const matches = (query: string) => {
    const min = /min-width:\s*(\d+)px/.exec(query)?.[1];
    return min !== undefined && current >= Number(min);
  };
  vi.stubGlobal("matchMedia", (query: string) => {
    return {
      media: query,
      get matches(): boolean {
        return matches(query);
      },
      addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
        const registered = listeners.get(query) ?? new Set();
        registered.add(listener);
        listeners.set(query, registered);
      },
      removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
        listeners.get(query)?.delete(listener);
      },
    };
  });
  return {
    resizeTo(next: number): void {
      const previous = new Map([...listeners.keys()].map((query) => [query, matches(query)]));
      current = next;
      act(() => {
        for (const [query, registered] of listeners) {
          if (previous.get(query) === matches(query)) continue;
          const event = Object.assign(new Event("change"), {
            media: query,
            matches: matches(query),
          });
          for (const listener of [...registered]) listener(event);
        }
      });
    },
  };
}

function frame<K extends keyof EventMap>(
  sessionId: string,
  seq: number,
  type: K,
  data: EventMap[K],
): Envelope {
  return {
    v: 2,
    generation: GENERATION,
    request_id: "",
    type,
    session_id: sessionId,
    seq,
    data,
  } as Envelope;
}

function started(sessionId: string, seq: number): Envelope {
  return frame(sessionId, seq, "session.started", {
    model: "sonnet",
    mode: "auto",
    effort: "low",
    commands: [],
    agents: [],
    models: [],
    cli_version: "2.1.259",
    resumed: true,
  });
}

function turnDone(sessionId: string, seq: number, contextPercent: number): Envelope {
  return frame(sessionId, seq, "turn.done", {
    status: "success",
    usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 },
    context_percent: contextPercent,
    duration_ms: 10,
  });
}

function contextReport(overrides: Partial<ContextReport> = {}): ContextReport {
  return {
    observed_at: "2026-10-09T02:00:00.000Z",
    total_tokens: 1200,
    max_tokens: 200000,
    raw_max_tokens: 200000,
    percentage: 0.6,
    auto_compact: { enabled: true, threshold: 180000, source: "cli" },
    categories: [{ name: "Messages", tokens: 1200, kind: "used" }],
    memory_files: [],
    mcp_servers: [],
    skills: { total: 0, included: 0, tokens: 0, items: [] },
    agents: [],
    reasons: {},
    hidden: { categories: 0, memory_files: 0, mcp_servers: 0, skills: 0, agents: 0 },
    ...overrides,
  };
}

/** Clicks "New session", lets the fake socket's automatic session.open handshake run, then
 * delivers session.started so `info` (and the generation every later frame needs) is set. */
function openSession(socket: {
  sent: Record<string, unknown>[];
  receive: (m: unknown) => void;
}): string {
  fireEvent.click(screen.getByText("New session"));
  const opened = socket.sent.find((f) => f.type === "session.open") as { session_id: string };
  act(() => socket.receive(started(opened.session_id, 1)));
  return opened.session_id;
}

/** The composer's action row, where the context ring sits right after the model chip. */
function composerActions(): HTMLElement {
  const found = document.querySelector<HTMLElement>(".composer-actions");
  if (!found) throw new Error("no composer actions");
  return found;
}

test("a turn.done with context_percent puts the context ring in the composer", async () => {
  const rest = fakeRest();
  const { viki, socket } = fakeViki();
  const contextApi: ContextApi = { get: vi.fn() };
  render(<App viki={viki} rest={rest} durable={fakeDurable()} contextApi={contextApi} />);
  act(() => socket.open());
  await waitFor(() => expect(rest.calls).toContain("rails"));
  const sessionId = openSession(socket);
  act(() => socket.receive(turnDone(sessionId, 2, 37)));
  expect(
    await within(composerActions()).findByRole("button", { name: "Context window: 37% used" }),
  ).toBeTruthy();
  viki.client.close();
});

test("the context ring is absent before a measurement and follows only the selected chat", async () => {
  const rest = fakeRest();
  const { viki, socket } = fakeViki();
  const get = vi.fn().mockResolvedValue(contextReport());
  render(<App viki={viki} rest={rest} durable={fakeDurable()} contextApi={{ get }} />);
  act(() => socket.open());
  await waitFor(() => expect(rest.calls).toContain("rails"));
  expect(screen.queryByLabelText(/^Context window:/)).toBeNull();
  const sessionId = openSession(socket);
  expect(screen.queryByLabelText(/^Context window:/)).toBeNull();
  act(() => socket.receive(turnDone(sessionId, 2, 37)));
  expect(screen.getByRole("button", { name: "Context window: 37% used" })).toBeTruthy();
  expect(get).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("New session"));
  const next = socket.sent.findLast((item) => item.type === "session.open") as {
    session_id: string;
  };
  act(() => socket.receive(started(next.session_id, 1)));
  // The new chat has no measurement of its own: the first chat's ring does not carry over.
  expect(screen.queryByLabelText(/^Context window:/)).toBeNull();
  expect(get).not.toHaveBeenCalled();
  act(() => socket.receive(turnDone(next.session_id, 2, 12)));
  expect(screen.getByRole("button", { name: "Context window: 12% used" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Context window: 37% used" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Context window: 12% used" }));
  fireEvent.click(await screen.findByRole("button", { name: "Open Context & loadout" }));
  expect(await screen.findByRole("heading", { name: "Context & loadout" })).toBeTruthy();
  expect(get).toHaveBeenCalledWith(next.session_id, expect.any(AbortSignal));
  viki.client.close();
});

test("the left rail has no Context entry, and no ring shows before a measurement", async () => {
  const rest = fakeRest();
  const { viki, socket } = fakeViki();
  const get = vi.fn().mockResolvedValue(contextReport());
  render(<App viki={viki} rest={rest} durable={fakeDurable()} contextApi={{ get }} />);
  act(() => socket.open());
  await waitFor(() => expect(rest.calls).toContain("rails"));
  const nav = screen.getByRole("navigation", { name: "Navigation and sessions" });
  expect(within(nav).getByRole("button", { name: "Chat" })).toBeTruthy();
  expect(within(nav).queryByRole("button", { name: "Context" })).toBeNull();
  expect(screen.queryByLabelText(/^Context window:/)).toBeNull();
  viki.client.close();
});

test("without a context client the ring is a read-only image", async () => {
  const rest = fakeRest();
  const { viki, socket } = fakeViki();
  render(<App viki={viki} rest={rest} durable={fakeDurable()} />);
  act(() => socket.open());
  await waitFor(() => expect(rest.calls).toContain("rails"));
  const sessionId = openSession(socket);
  act(() => socket.receive(turnDone(sessionId, 2, 37)));
  expect(
    within(composerActions()).getByRole("img", { name: "Context window: 37% used" }),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Context window: 37% used" })).toBeNull();
  viki.client.close();
});

test("a reopened Codex chat shows its own context, tools and Stop without using the Claude report", async () => {
  const sessionId = "33333333-3333-4333-8333-333333333333";
  const rest = fakeRest({
    sessions: [sessionRow({ session_id: sessionId, title: "Codex work", provider: "codex" })],
  });
  const { viki, socket } = fakeViki();
  const get = vi.fn();
  render(<App viki={viki} rest={rest} durable={fakeDurable()} contextApi={{ get }} />);
  act(() => socket.open());
  fireEvent.click(await screen.findByText("Codex work"));
  act(() => {
    socket.receive({
      v: 2,
      generation: GENERATION,
      request_id: "",
      session_id: sessionId,
      seq: 0,
      type: "session.synced",
      data: { provider: "codex", model: "gpt-test" },
    });
    socket.receive(frame(sessionId, 1, "turn.started", { turn_id: "synthetic-turn" }));
    socket.receive(
      frame(sessionId, 2, "tool.started", {
        block_id: "read",
        tool: "Command",
        parent_id: "",
        row: { head: "Command", rest: "Read sample.md", tail: "" },
      }),
    );
  });
  expect(screen.queryByLabelText(/^Context window:/)).toBeNull();
  expect(screen.getByText("Read sample.md")).toBeTruthy();

  act(() => socket.receive(frame(sessionId, 3, "context.updated", { context_percent: 0 })));
  const meter = within(composerActions()).getByRole("img", { name: "Context window: 0% used" });
  expect(meter.title).toContain("Last reported by Codex");
  expect(get).not.toHaveBeenCalled();

  fireEvent.click(within(composerActions()).getByRole("button", { name: "Stop" }));
  expect(socket.sent).toContainEqual(
    expect.objectContaining({ type: "turn.interrupt", session_id: sessionId }),
  );
  act(() =>
    socket.receive(
      frame(sessionId, 4, "turn.done", {
        status: "cancelled",
        context_percent: null,
        duration_ms: 10,
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_read_tokens: 0,
          cache_creation_tokens: 0,
        },
      }),
    ),
  );
  expect(within(composerActions()).queryByRole("button", { name: "Stop" })).toBeNull();
  expect(
    within(composerActions()).getByRole("img", { name: "Context window: 0% used" }),
  ).toBeTruthy();
  viki.client.close();
});

test("opening the context ring fetches once, and Open shows the Context & loadout page", async () => {
  const rest = fakeRest();
  const { viki, socket } = fakeViki();
  const get = vi.fn().mockResolvedValue(contextReport());
  const contextApi: ContextApi = { get };
  render(<App viki={viki} rest={rest} durable={fakeDurable()} contextApi={contextApi} />);
  act(() => socket.open());
  await waitFor(() => expect(rest.calls).toContain("rails"));
  const sessionId = openSession(socket);
  act(() => socket.receive(turnDone(sessionId, 2, 10)));
  const toggle = await within(composerActions()).findByRole("button", {
    name: "Context window: 10% used",
  });
  fireEvent.click(toggle);
  expect(get).toHaveBeenCalledTimes(1);
  expect(get).toHaveBeenCalledWith(sessionId, expect.any(AbortSignal));
  fireEvent.click(await screen.findByRole("button", { name: "Open Context & loadout" }));
  expect(await screen.findByRole("heading", { name: "Context & loadout" })).toBeTruthy();
  viki.client.close();
});

test("a limits reading shows the plan meter", async () => {
  const resetsAt = Math.floor(Date.now() / 1000) + 3600;
  const reading: PlanLimitReading = {
    observed_at: "2026-10-09T02:00:00.000Z",
    status: "allowed_warning",
    limiting: "five_hour",
    utilization: 0.42,
    resets_at: resetsAt,
    windows: {
      five_hour: { utilization: 0.42, resets_at: resetsAt },
      seven_day: null,
    },
  };
  const limitsApi: LimitsApi = { get: vi.fn().mockResolvedValue(reading) };
  const rest = fakeRest();
  const { viki } = fakeViki();
  render(<App viki={viki} rest={rest} durable={fakeDurable()} limitsApi={limitsApi} />);
  expect(await screen.findByText(/5-hour window/)).toBeTruthy();
  viki.client.close();
});

/** The status bar carries the vault counts unless the right panel's Work tab is on screen (docked,
 * or open as the drawer): the Work tab shows them in its own tiles, never both places at once.
 * It never carries a context field: the ring lives in the composer. */
function statusbar(): HTMLElement {
  const found = document.querySelector<HTMLElement>('[data-region="statusbar"]');
  if (!found) throw new Error("no status bar");
  return found;
}

function rightSidebarTab(name: string): HTMLElement {
  return within(screen.getByRole("tablist", { name: "Right sidebar" })).getByRole("tab", { name });
}

test("at 1100, with no context client, the status bar carries the counts and no context field", async () => {
  stubViewport(1100);
  const rest = fakeRest();
  const { viki, socket } = fakeViki();
  render(<App viki={viki} rest={rest} durable={fakeDurable()} />);
  act(() => socket.open());
  await waitFor(() => expect(rest.calls).toContain("rails"));
  const sessionId = openSession(socket);
  act(() => socket.receive(turnDone(sessionId, 2, 37)));
  expect(statusbar().textContent).toContain("knowledge");
  expect(statusbar().querySelector(".statusbar-context")).toBeNull();
  expect(within(statusbar()).queryByLabelText(/^Context window:/)).toBeNull();
  expect(statusbar().textContent).not.toContain("context");
  viki.client.close();
});

test("at 1100, a context client's ring stays in the composer and the status bar keeps the counts", async () => {
  stubViewport(1100);
  const rest = fakeRest();
  const { viki, socket } = fakeViki();
  const contextApi: ContextApi = { get: vi.fn() };
  render(<App viki={viki} rest={rest} durable={fakeDurable()} contextApi={contextApi} />);
  act(() => socket.open());
  await waitFor(() => expect(rest.calls).toContain("rails"));
  const sessionId = openSession(socket);
  act(() => socket.receive(turnDone(sessionId, 2, 37)));
  expect(statusbar().textContent).toContain("knowledge");
  expect(within(statusbar()).queryByLabelText(/^Context window:/)).toBeNull();
  expect(
    within(composerActions()).getByRole("button", { name: "Context window: 37% used" }),
  ).toBeTruthy();
  viki.client.close();
});

test("with the VIKI panel drawer open at 1100, the counts leave the status bar only on the Work tab", async () => {
  stubViewport(1100);
  const rest = fakeRest();
  const { viki, socket } = fakeViki();
  const contextApi: ContextApi = { get: vi.fn() };
  render(<App viki={viki} rest={rest} durable={fakeDurable()} contextApi={contextApi} />);
  act(() => socket.open());
  await waitFor(() => expect(rest.calls).toContain("rails"));
  const sessionId = openSession(socket);
  act(() => socket.receive(turnDone(sessionId, 2, 37)));
  expect(statusbar().textContent).toContain("knowledge");
  fireEvent.click(screen.getByRole("button", { name: "VIKI panel" }));
  // The drawer opens on Home, which does not show the counts.
  expect(rightSidebarTab("Home").getAttribute("aria-selected")).toBe("true");
  expect(statusbar().textContent).toContain("knowledge");
  fireEvent.click(rightSidebarTab("Work"));
  expect(statusbar().textContent).not.toContain("knowledge");
  expect(within(statusbar()).queryByLabelText(/^Context window:/)).toBeNull();
  viki.client.close();
});

test("docked (the default width), the counts show on Home and leave the status bar on the Work tab", async () => {
  const rest = fakeRest();
  const { viki, socket } = fakeViki();
  const get = vi.fn().mockResolvedValue(contextReport());
  render(<App viki={viki} rest={rest} durable={fakeDurable()} contextApi={{ get }} />);
  act(() => socket.open());
  await waitFor(() => expect(rest.calls).toContain("rails"));
  const sessionId = openSession(socket);
  act(() => socket.receive(turnDone(sessionId, 2, 37)));
  expect(rightSidebarTab("Home").getAttribute("aria-selected")).toBe("true");
  expect(statusbar().textContent).toContain("knowledge");
  fireEvent.click(rightSidebarTab("Work"));
  expect(statusbar().textContent).not.toContain("knowledge");
  expect(within(statusbar()).queryByLabelText(/^Context window:/)).toBeNull();
  expect(
    within(composerActions()).getByRole("button", { name: "Context window: 37% used" }),
  ).toBeTruthy();
  viki.client.close();
});
