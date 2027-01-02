import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { ChatPart, Envelope, EventMap, SessionRow } from "../../protocol";
import { fakeDurable } from "../../testDurable";

const CODEX = "33333333-3333-4333-8333-333333333333";
const CLAUDE = "44444444-4444-4444-8444-444444444444";
const AT = "2026-10-01T10:00:00.000Z";
const part = (session_id: string, provider: ChatPart["provider"]): ChatPart => ({
  session_id,
  provider,
  model: null,
});
const PARTS = [part(CODEX, "codex"), part(CLAUDE, "claude")];

function clear(): void {
  window.sessionStorage.clear();
  window.localStorage.clear();
}
beforeEach(clear);
afterEach(() => {
  cleanup();
  clear();
});

function frame<K extends keyof EventMap>(
  session_id: string,
  seq: number,
  type: K,
  data: EventMap[K],
): Envelope {
  return { v: 2, type, seq, data, generation: GENERATION, request_id: "", session_id } as Envelope;
}

/** The user went back to Codex and loaded the window again while Codex still started. The message
 * shows a moment later, in the session that the chat had left. */
test("a chat that goes on without a send of this window's keeps its tab and the words typed", async () => {
  const rows: SessionRow[] = [
    sessionRow({ session_id: CLAUDE, title: "Plan the trip", provider: "claude", parts: PARTS }),
  ];
  const rest = fakeRest({ sessions: rows });
  const { viki, socket } = fakeViki();
  render(
    <App
      viki={viki}
      rest={rest}
      durable={fakeDurable()}
      organization={{ list: async () => [], patch: vi.fn(), remove: vi.fn() }}
    />,
  );
  act(() => socket.open());
  fireEvent.click(await screen.findByText("Plan the trip"));
  act(() =>
    socket.receive(frame(CLAUDE, 1, "user.message", { text: "Go on", at: AT, command: "" })),
  );
  const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  fireEvent.change(box(), { target: { value: "Do something else" } });

  // The other session is live, so the window follows it.
  const live = { others: [], live: [CODEX, CLAUDE] };
  act(() => socket.receive(frame("", 1, "vault.sessions" as never, live as never)));
  rows.splice(0, 1, {
    ...(rows[0] as SessionRow),
    session_id: CODEX,
    provider: "codex",
    parts: [...PARTS, part(CODEX, "codex")],
  });
  const read = rest.calls.length;
  act(() =>
    socket.receive(
      frame(CODEX, 1, "user.message", {
        text: "Keep going",
        at: AT,
        command: "",
        earlier: { messages: [], left_out: 0 },
      } as never),
    ),
  );

  await waitFor(() => expect(document.getElementById(`session-tab-${CODEX}`)).not.toBeNull());
  expect(rest.calls.length).toBeGreaterThan(read);
  expect(document.querySelectorAll(".session-tab-select")).toHaveLength(1);
  await waitFor(() => expect(box().value).toBe("Do something else"));
});

test("the change line names a model as its own agent does, not as another agent does", async () => {
  const other = "55555555-5555-4555-8555-555555555555";
  const parts: ChatPart[] = [
    part(CODEX, "codex"),
    { session_id: CLAUDE, provider: "claude", model: "shared-model" },
  ];
  const { viki, socket } = fakeViki();
  render(
    <App
      viki={viki}
      rest={fakeRest({
        sessions: [
          sessionRow({ session_id: CLAUDE, title: "Plan the trip", provider: "claude", parts }),
          sessionRow({ session_id: other, title: "Code chat", provider: "codex" }),
        ],
      })}
      durable={fakeDurable()}
      organization={{ list: async () => [], patch: vi.fn(), remove: vi.fn() }}
    />,
  );
  act(() => socket.open());
  // A Codex chat of its own, open in this window, calls the same model something else.
  fireEvent.click(await screen.findByText("Code chat"));
  act(() => {
    socket.receive(
      frame(other, 1, "session.started", {
        provider: "codex",
        model: "shared-model",
        models: [{ value: "shared-model", label: "Codex's own name" }],
        mode: "ask",
        effort: "low",
        commands: [],
        agents: [],
        cli_version: "0.166.0",
        resumed: true,
      } as never),
    );
  });
  fireEvent.click(screen.getByText("Plan the trip"));
  act(() =>
    socket.receive(
      frame(CLAUDE, 1, "user.message", {
        text: "Go on",
        at: AT,
        command: "",
        earlier: { messages: [], left_out: 0 },
      } as never),
    ),
  );
  expect(await screen.findByText(/took over from Codex/)).toHaveProperty(
    "textContent",
    "Claude Code, with shared-model, took over from Codex.",
  );
});
