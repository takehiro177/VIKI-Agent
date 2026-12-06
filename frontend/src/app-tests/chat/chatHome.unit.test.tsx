/**
 * The plain chat's Home as App wires it (S5): the status card, the Outline and the shell rows
 * appear in order for the chat in front, an Outline row jumps to its turn and shuts the drawer,
 * a background shell lists until its clearing frame, and none of it is built while Home is not on
 * screen (Work selected, sidebar collapsed or shut, window hidden). The pieces have their own
 * suites: ChatHome.unit, HomeTab.unit, AgentRuns.unit.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import {
  type FakeSocket,
  fakeRest,
  fakeViki,
  GENERATION,
  sessionRow,
} from "../../accept/m3b/fakes";
import type { Envelope, EventMap } from "../../protocol";
import { fakeDurable } from "../../testDurable";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USAGE = {
  input_tokens: 1,
  output_tokens: 1,
  cache_read_tokens: 0,
  cache_creation_tokens: 0,
};

beforeEach(() => {
  window.sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(document, "visibilityState");
  Reflect.deleteProperty(document, "hidden");
  window.sessionStorage.clear();
});

let seq = 0;
function frame<K extends keyof EventMap>(type: K, data: EventMap[K], sessionId = A): Envelope {
  seq += 1;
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

async function settled(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

/** A viewport of `width` px that announces a resize the way a window does. */
function stubViewport(width: number) {
  let current = width;
  const listeners = new Map<string, Set<(event: MediaQueryListEvent) => void>>();
  const matches = (query: string) => {
    const min = /min-width:\s*(\d+)px/.exec(query)?.[1];
    return min !== undefined && current >= Number(min);
  };
  vi.stubGlobal("matchMedia", (query: string) => ({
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
  }));
  return {
    resizeTo(next: number): void {
      const before = new Map([...listeners.keys()].map((query) => [query, matches(query)]));
      current = next;
      act(() => {
        for (const [query, registered] of listeners) {
          if (before.get(query) === matches(query)) continue;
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

function setVisibility(state: "visible" | "hidden"): void {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  Object.defineProperty(document, "hidden", { configurable: true, get: () => state === "hidden" });
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

function mount() {
  const rest = fakeRest({ sessions: [sessionRow({ session_id: A, title: "Alpha" })] });
  const { viki, socket } = fakeViki();
  const view = render(
    <App
      viki={viki}
      rest={rest}
      durable={fakeDurable()}
      // The plain Home's marker: its list never answers, the section still draws.
      betweenChatsApi={{ list: vi.fn(() => new Promise<never>(() => {})) }}
    />,
  );
  act(() => socket.open());
  return { ...view, socket };
}

async function openAlpha(): Promise<void> {
  await settled();
  await act(async () => {
    fireEvent.click(document.querySelector(`.sess[data-session-id="${A}"]`) as Element);
  });
  await settled();
}

/** One finished turn (a prompt and its reply) and, with `running`, a second that is still going. */
function turns(socket: FakeSocket, prompts: string[], running: string | null = null): void {
  for (const prompt of prompts) {
    act(() =>
      socket.receive(
        frame("user.message", { text: prompt, command: "", at: "2026-12-07T09:00:00Z" }),
      ),
    );
    act(() => socket.receive(frame("text.done", { block_id: `d${seq}`, text: "Done." })));
    act(() =>
      socket.receive(
        frame("turn.done", {
          status: "success",
          usage: USAGE,
          context_percent: null,
          duration_ms: 1,
        }),
      ),
    );
  }
  if (running !== null) {
    act(() =>
      socket.receive(
        frame("user.message", { text: running, command: "", at: "2026-12-07T09:05:00Z" }),
      ),
    );
    act(() => socket.receive(frame("text.delta", { block_id: `r${seq}`, text: "On it" })));
  }
}

const shell = (description: string) => ({
  block_id: "toolu_01",
  description,
  started_at: "2026-12-07T09:00:00.000Z",
});
function shells(socket: FakeSocket, list: ReturnType<typeof shell>[]): void {
  act(() => socket.receive(frame("background.changed", { agents: 0, shells: list })));
}

const card = () => document.querySelector(".chat-home-card");
const outlineRows = () => [...document.querySelectorAll(".chat-home-outline-row")];
const shellRow = () => document.querySelector(".chat-home-shell");
const tablist = () => screen.queryByRole("tablist", { name: "Right sidebar" });
const tab = (name: string) => within(tablist() as HTMLElement).getByRole("tab", { name });
async function click(element: Element): Promise<void> {
  await act(async () => {
    fireEvent.click(element);
  });
  await settled();
}

test("a plain chat's Home reads status card, Outline, agents, Up next, Between chats", async () => {
  const { socket } = mount();
  await openAlpha();
  turns(socket, ["Draft the plan"], "Now fix it");

  expect(card()?.textContent).toContain("Working");
  expect(outlineRows().map((row) => row.textContent)).toEqual([
    expect.stringContaining("Draft the plan"),
    expect.stringContaining("Now fix it"),
  ]);
  const outline = screen.getByRole("button", { name: /^Outline/ });
  const parts = [
    card(),
    outline,
    document.querySelector(".rail-agents"),
    document.querySelector(".rail-up-next"),
    document.querySelector(".between-chats"),
  ];
  expect(parts.every((part) => part !== null)).toBe(true);
  for (let i = 1; i < parts.length; i++)
    expect((parts[i - 1] as Node).compareDocumentPosition(parts[i] as Node)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
});

test("an Outline row scrolls to its turn, focuses it and shuts the drawer", async () => {
  const viewport = stubViewport(1400);
  const { socket } = mount();
  await openAlpha();
  turns(socket, ["Draft the plan", "Check the plan"]);
  viewport.resizeTo(1000);
  await settled();
  expect(tablist()).toBeNull();

  await click(screen.getByRole("button", { name: "VIKI panel" }));
  expect(tablist()).not.toBeNull();
  const rows = outlineRows();
  expect(rows).toHaveLength(2);
  const first = document.querySelector<HTMLElement>("[data-turn-id]");
  expect(first?.textContent).toContain("Draft the plan");
  await click(rows[0] as Element);

  expect(document.activeElement).toBe(first);
  expect(tablist()).toBeNull();
});

test("a background shell lists in Working until the frame that clears it", async () => {
  const { socket } = mount();
  await openAlpha();
  turns(socket, ["Start the server"]);
  expect(shellRow()).toBeNull();

  shells(socket, [shell("npm run dev")]);
  await settled();
  expect(shellRow()?.textContent).toContain("npm run dev");
  expect(shellRow()?.textContent).toContain("this chat");

  shells(socket, []);
  await settled();
  expect(shellRow()).toBeNull();
});

test("with Work selected nothing of the chat Home is drawn, and Home comes back as it was left", async () => {
  const { socket } = mount();
  await openAlpha();
  turns(socket, ["Draft the plan"], "Now fix it");
  shells(socket, [shell("npm run dev")]);
  await settled();
  // Fold the Outline first: the fold must come back folded.
  await click(screen.getByRole("button", { name: /^Outline/ }));
  expect(outlineRows()).toHaveLength(0);

  await click(tab("Work"));
  expect(card()).toBeNull();
  expect(shellRow()).toBeNull();
  expect(screen.queryByRole("button", { name: /^Outline/ })).toBeNull();

  await click(tab("Home"));
  expect(card()).not.toBeNull();
  expect(shellRow()?.textContent).toContain("npm run dev");
  expect(screen.getByRole("button", { name: /^Outline/ }).getAttribute("aria-expanded")).toBe(
    "false",
  );
});

test("a collapsed sidebar, a shut drawer and a hidden window draw nothing of it", async () => {
  const viewport = stubViewport(1400);
  const { socket } = mount();
  await openAlpha();
  turns(socket, ["Draft the plan"]);
  shells(socket, [shell("npm run dev")]);
  await settled();
  expect(card()).not.toBeNull();
  const gone = () => {
    expect(card()).toBeNull();
    expect(shellRow()).toBeNull();
    expect(outlineRows()).toHaveLength(0);
  };

  const separator = screen.getByRole("separator", { name: "Resize right rail" });
  await act(async () => {
    fireEvent.keyDown(separator, { key: "Enter" });
  });
  await settled();
  gone();
  await act(async () => {
    fireEvent.keyDown(separator, { key: "Enter" });
  });
  await settled();
  expect(card()).not.toBeNull();

  setVisibility("hidden");
  await settled();
  gone();
  setVisibility("visible");
  await settled();
  expect(card()).not.toBeNull();

  viewport.resizeTo(1000);
  await settled();
  gone();
  viewport.resizeTo(1400);
  await settled();
  expect(card()).not.toBeNull();
  expect(shellRow()).not.toBeNull();
});

test("with older history not loaded the Outline says so", async () => {
  const { socket } = mount();
  await openAlpha();
  const more = socket.sent.find((item) => item.type === "history.more") as {
    generation: string;
    request_id: string;
  };
  act(() =>
    socket.receive({
      v: 2,
      generation: more.generation,
      request_id: more.request_id,
      type: "history.page",
      session_id: A,
      seq: 1,
      data: {
        events: [
          { type: "user.message", data: { text: "an earlier prompt", command: "", at: "" } },
          {
            type: "turn.done",
            data: { status: "success", usage: USAGE, context_percent: null, duration_ms: 1 },
          },
        ],
        next_before_uuid: "older-1",
      },
    }),
  );
  await settled();
  expect(outlineRows()).toHaveLength(1);
  expect(screen.getByText("Earlier prompts load when you scroll up the chat.")).toBeTruthy();
});
