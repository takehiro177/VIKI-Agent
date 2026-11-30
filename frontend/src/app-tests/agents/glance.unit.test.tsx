/**
 * App-level wiring for At a glance: its left-rail destination opens it, the window's live sessions
 * become its cards, Open selects the chat and Stop interrupts it through the same actions Running
 * work uses, and the destination counts the cards that need the user.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { Envelope, EventMap, ModelOption } from "../../protocol";
import { fakeDurable } from "../../testDurable";

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

const MODELS: ModelOption[] = [{ value: "sonnet", label: "Sonnet", description: "" }];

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
    models: MODELS,
    cli_version: "2.1.259",
    resumed: true,
  });
}

function vaultSessions(seq: number, live: string[]): Envelope {
  return {
    v: 2,
    generation: GENERATION,
    request_id: "",
    type: "vault.sessions",
    session_id: "",
    seq,
    data: { others: [], live },
  } as Envelope;
}

/** As in runningWork.unit.test.tsx: the second identical report keeps the session live. */
function makeLive(socket: { receive: (message: unknown) => void }, ids: string[]): void {
  act(() => socket.receive(vaultSessions(1, ids)));
  act(() => socket.receive(vaultSessions(2, ids)));
}

function rail(): HTMLElement {
  return screen.getByRole("navigation", { name: "Navigation and sessions" });
}

test("the At a glance destination opens the view; Stop interrupts a running chat and Open selects it", async () => {
  const BUSY = "glance-busy";
  const WAITING = "glance-waiting";
  const rest = fakeRest({
    sessions: [
      sessionRow({ session_id: BUSY, title: "Busy chat" }),
      sessionRow({ session_id: WAITING, title: "Waiting chat" }),
    ],
  });
  const { viki, socket } = fakeViki();
  render(<App viki={viki} rest={rest} durable={fakeDurable()} />);
  act(() => socket.open());
  makeLive(socket, [BUSY, WAITING]);
  act(() => socket.receive(started(BUSY, 1)));
  act(() =>
    socket.receive(
      frame(BUSY, 2, "user.message", { text: "go", command: "", at: "2026-11-29T10:00:00.000Z" }),
    ),
  );
  act(() => socket.receive(frame(BUSY, 3, "text.delta", { block_id: "b1", text: "Working" })));
  act(() => socket.receive(started(WAITING, 1)));
  act(() =>
    socket.receive(
      frame(WAITING, 2, "permission.requested", {
        tool_use_id: "tu-1",
        kind: "tool",
        tool: "Write",
        summary: "notes/plan.md",
        question: "",
        reason: "",
        agent: "",
        plan: "",
      }),
    ),
  );

  const destination = await within(rail()).findByRole("button", {
    name: "At a glance, 1 need you",
  });
  fireEvent.click(destination);
  expect(await screen.findByRole("heading", { level: 1, name: "At a glance" })).toBeTruthy();

  const needs = screen.getByRole("region", { name: "Needs you, 1" });
  expect(within(needs).getByText("Waiting chat")).toBeTruthy();
  expect(within(needs).getByText("Waiting for approval · Write notes/plan.md")).toBeTruthy();
  const working = screen.getByRole("region", { name: "Working, 1" });
  expect(within(working).getByText("Writing")).toBeTruthy();

  socket.sent.length = 0;
  fireEvent.click(within(working).getByRole("button", { name: "Stop Busy chat" }));
  await waitFor(() =>
    expect(
      socket.sent.filter((m) => m.type === "turn.interrupt" && m.session_id === BUSY).length,
    ).toBe(1),
  );

  fireEvent.click(within(working).getByRole("button", { name: "Open Busy chat" }));
  await waitFor(() => expect(screen.queryByRole("heading", { name: "At a glance" })).toBeNull());
  expect(document.querySelector(".conversation-title")?.textContent).toBe("Busy chat");

  viki.client.close();
});

test("a reply that finished since the chat was last shown is Done until the chat is opened", async () => {
  const FINISHED = "glance-finished";
  const rest = fakeRest({
    sessions: [sessionRow({ session_id: FINISHED, title: "Finished chat" })],
  });
  const { viki, socket } = fakeViki();
  render(<App viki={viki} rest={rest} durable={fakeDurable()} />);
  act(() => socket.open());
  makeLive(socket, [FINISHED]);
  act(() => socket.receive(started(FINISHED, 1)));
  act(() =>
    socket.receive(
      frame(FINISHED, 2, "user.message", {
        text: "go",
        command: "",
        at: "2025-01-01T10:00:00.000Z",
      }),
    ),
  );
  act(() =>
    socket.receive(frame(FINISHED, 3, "text.done", { block_id: "b1", text: "All tests pass." })),
  );
  act(() =>
    socket.receive(
      frame(FINISHED, 4, "turn.done", {
        status: "success",
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_read_tokens: 0,
          cache_creation_tokens: 0,
        },
        context_percent: null,
        duration_ms: 1000,
      }),
    ),
  );

  fireEvent.click(await within(rail()).findByRole("button", { name: "At a glance" }));
  const done = await screen.findByRole("region", { name: "Done, 1" });
  expect(within(done).getByText("All tests pass.")).toBeTruthy();

  fireEvent.click(within(done).getByRole("button", { name: "Open Finished chat" }));
  await waitFor(() =>
    expect(document.querySelector(".conversation-title")?.textContent).toBe("Finished chat"),
  );

  fireEvent.click(within(rail()).getByRole("button", { name: "At a glance" }));
  const idle = await screen.findByRole("region", { name: "Idle, 1" });
  expect(within(idle).getByText("Finished chat")).toBeTruthy();
  expect(screen.getByRole("region", { name: "Done, 0" })).toBeTruthy();

  viki.client.close();
});
