/**
 * Acceptance (frozen): the conversation header and the other-session banner.
 *
 * The header exposes send history. It must not substitute a log-and-commit prompt
 * for the owner's draft, even when the user opens a chat or another session holds the vault.
 * Only an explicit send should submit the message to the chosen chat.
 *
 * Same harness as m4b: the m3b fakes, real timers, a pinned clock.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import type { Envelope, EventMap, OtherSession, Rails } from "../../protocol";
import { fakeDurable } from "../../testDurable";
import { fakeRest, fakeViki, localIso, sessionRow } from "../m3b/fakes";

afterEach(cleanup);

const day = (h: number, m: number) => localIso(2026, 9, 12, h, m);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(day(20, 0)));
});

afterEach(() => {
  vi.useRealTimers();
});

const rows = [
  sessionRow({ session_id: "s-1", title: "Dashboard v1 → reverted", modified: day(17, 20) }),
  sessionRow({ session_id: "s-2", title: "retro H1–H4", modified: day(16, 0) }),
];

function rails(): Rails {
  return {
    agents: [],
    gates: [],
    routines: [],
    counts: { knowledge: 116, sources: 202, inbox: 1 },
    git: {
      state: "known",
      ref_state: "branch",
      branch: "main",
      head: "c8868e6",
      committed_at: day(19, 16),
      dirty: 3,
    },
  };
}

function mount({ open = true }: { open?: boolean } = {}) {
  const rest = fakeRest({ sessions: rows, rails: rails() });
  const { viki, socket } = fakeViki();
  const durable = fakeDurable();
  const utils = render(<App viki={viki} rest={rest} durable={durable} />);
  if (open) {
    act(() => socket.open());
    socket.sent.length = 0;
  }
  return { ...utils, durable, viki, socket };
}

function frame<K extends keyof EventMap>(
  session: string,
  seq: number,
  type: K,
  data: EventMap[K],
): Envelope {
  return {
    v: 2,
    generation: "11111111-1111-4111-8111-111111111111",
    request_id: "",
    type,
    session_id: session,
    seq,
    data,
  } as Envelope;
}

function other(over: Partial<OtherSession> = {}): OtherSession {
  return {
    session_id: "v-1",
    entrypoint: "claude-vscode",
    pid: 4242,
    title: "retro H1–H4",
    ...over,
  };
}

/** vault.sessions is connection-wide; the store takes it from whatever session_id carries it. */
let globalSequence = 0;
function vaultSessions(socket: ReturnType<typeof mount>["socket"], others: OtherSession[]): void {
  act(() => socket.receive(frame("", ++globalSequence, "vault.sessions", { others, live: [] })));
}

async function openFirstRow(container: HTMLElement, socket: ReturnType<typeof mount>["socket"]) {
  const row = await waitFor(() => {
    const found = container.querySelector<HTMLElement>('[data-session-id="s-1"]');
    if (!found) throw new Error("the list has not arrived");
    return found;
  });
  fireEvent.click(row);
  socket.sent.length = 0;
}

const message = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const sentOf = (socket: ReturnType<typeof mount>["socket"], type: string) =>
  socket.sent.filter((message) => message.type === type);

test("the header opens send history without submitting or replacing the draft", async () => {
  const { container, socket, durable } = mount();
  await openFirstRow(container, socket);
  fireEvent.change(message(), { target: { value: "Still drafting" } });
  expect(screen.queryByLabelText("Session actions")).toBeNull();
  const tools = screen.getByRole("button", { name: "Send history" });
  expect(tools.closest(".conversation-header")).not.toBeNull();
  const panel = document.getElementById(tools.getAttribute("aria-controls") ?? "");
  expect(panel?.hidden).toBe(true);
  fireEvent.click(tools);
  expect(tools.getAttribute("aria-expanded")).toBe("true");
  expect(panel?.hidden).toBe(false);
  expect(message().value).toBe("Still drafting");
  expect(durable.submissions).toEqual([]);
  expect(sentOf(socket, "turn.send")).toEqual([]);
});

test("an open session submits only the owner's explicit message", async () => {
  const { container, socket, durable } = mount();
  await openFirstRow(container, socket);
  expect(screen.queryByLabelText("Session actions")).toBeNull();
  fireEvent.change(message(), { target: { value: "Review my changes" } });
  expect(durable.submissions).toEqual([]);
  await act(async () => {
    fireEvent.keyDown(message(), { key: "Enter" });
  });
  expect(sentOf(socket, "turn.send")).toEqual([]);
  expect(durable.submissions).toEqual([
    {
      session_id: "s-1",
      generation: expect.any(String),
      command_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      draft_revision: expect.any(Number),
    },
  ]);
  expect([...durable.commands.values()].map((command) => command.text)).toEqual([
    "Review my changes",
  ]);
  expect(message().value).toBe("");
});

test("with nothing selected, only Send opens a chat and submits the draft to it", async () => {
  const { socket, durable } = mount();
  expect(screen.queryByLabelText("Session actions")).toBeNull();
  fireEvent.change(message(), { target: { value: "Start a new review" } });
  expect(sentOf(socket, "session.open")).toEqual([]);
  expect(durable.submissions).toEqual([]);
  await act(async () => {
    fireEvent.click(screen.getByLabelText("Send"));
  });
  expect(sentOf(socket, "turn.send")).toEqual([]);
  const opened = sentOf(socket, "session.open");
  expect(opened).toHaveLength(1);
  const sends = [...durable.commands.values()];
  expect(sends).toHaveLength(1);
  expect(sends[0]?.text).toBe("Start a new review");
  expect(opened[0]).toMatchObject({ session_id: sends[0]?.session_id });
});

test("another session is named without offering to commit its unfinished work", async () => {
  const { container, socket, durable } = mount();
  await openFirstRow(container, socket);
  fireEvent.change(message(), { target: { value: "Keep this draft" } });
  vaultSessions(socket, [other()]);
  expect(container.querySelector(".vault-banner")?.textContent).toBe(
    "Also using this vault: retro H1–H4",
  );
  expect(screen.queryByLabelText("Session actions")).toBeNull();
  expect(screen.queryByText(/Wrap up/)).toBeNull();
  expect(message().value).toBe("Keep this draft");
  expect(sentOf(socket, "turn.send")).toEqual([]);
  expect(durable.submissions).toEqual([]);
});

// --- the banner -----------------------------------------------------------------------------

test("the banner appears with vault.sessions and leaves with it", () => {
  const { container, socket } = mount();
  expect(container.querySelector(".vault-banner")).toBeNull();
  vaultSessions(socket, [other()]);
  const banner = container.querySelector(".vault-banner") as HTMLElement;
  expect(banner).not.toBeNull();
  expect(banner.getAttribute("role")).toBe("status");
  expect(banner.textContent).toContain("retro H1–H4");
  vaultSessions(socket, []);
  expect(container.querySelector(".vault-banner")).toBeNull();
});

test("a dropped socket and a busy vault are two banners, not a contest", () => {
  const { container, socket } = mount();
  vaultSessions(socket, [other()]);
  act(() => socket.onclose?.({ code: 1006 }));
  const conversation = container.querySelector(".conversation") as HTMLElement;
  const kids = [...conversation.children].map((el) => el.className);
  // Header, the reconnect banner, then the vault banner: the socket being down is the more
  // urgent of the two, so it keeps the line nearest the header.
  expect(kids.indexOf("banner jp")).toBe(kids.indexOf("conversation-header") + 1);
  expect(kids.indexOf("vault-banner jp")).toBe(kids.indexOf("banner jp") + 1);
});
