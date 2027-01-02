// The Context & loadout page and the plan-limit meter read again on the turn cue App passes them
// (`replyLanded`) and on a chat switch, never on an older history page or a turn that has only
// started. Both sit in App with a key the components' own tests cannot see.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { AccountApi } from "../../clients/app/accountApi";
import type { ContextApi, ContextReport } from "../../clients/conversations/contextApi";
import type { AgentProvider, Envelope, EventMap } from "../../protocol";
import { serializeLayout } from "../../state/paneFormat";
import { openTab, singlePane } from "../../state/panes";
import { PANES_STORAGE_KEY } from "../../state/usePanes";
import { fakeDurable } from "../../testDurable";

const CHAT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const USAGE = {
  input_tokens: 0,
  output_tokens: 0,
  cache_read_tokens: 0,
  cache_creation_tokens: 0,
};

beforeEach(() => {
  window.sessionStorage.clear();
  // Wide enough to dock both rails, as the neighbouring App suites do.
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: 1440 >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? "0"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

async function settled(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

function frame<K extends keyof EventMap>(
  seq: number,
  type: K,
  data: EventMap[K],
  sessionId = CHAT,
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

const turnDone = (seq: number): Envelope =>
  frame(seq, "turn.done", {
    status: "success",
    usage: USAGE,
    context_percent: 10,
    duration_ms: 10,
  });

const report: ContextReport = {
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
};

async function mount(provider: AgentProvider = "claude") {
  window.sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(openTab(singlePane(), CHAT)));
  const fake = fakeViki();
  const get = vi.fn<ContextApi["get"]>(async () => report);
  const limits = vi.fn<AccountApi["limits"]>(async () => null);
  await act(async () => {
    render(
      <App
        viki={fake.viki}
        rest={fakeRest({
          sessions: [
            sessionRow({ session_id: CHAT, title: "Chat one", provider }),
            sessionRow({ session_id: OTHER, title: "Chat two" }),
          ],
        })}
        durable={fakeDurable()}
        contextApi={{ get }}
        accountApis={{ claude: { limits, startLogin: vi.fn() } }}
      />,
    );
    fake.socket.open();
  });
  await settled();
  await settled();
  return { ...fake, get, limits };
}

test("a Codex chat keeps its own history notice and opens Context without querying Claude", async () => {
  const app = await mount("codex");
  act(() => {
    app.socket.receive({
      v: 2,
      generation: GENERATION,
      request_id: "",
      type: "history.page",
      session_id: CHAT,
      seq: 1,
      data: { events: [], next_before_uuid: null, error: "transcript_missing" },
    });
    app.socket.receive(frame(2, "context.updated", { context_percent: 18 }));
  });
  expect(await screen.findByText(/Codex may have deleted it or moved it/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Context window: 18% used" }));
  const dialog = within(screen.getByRole("dialog", { name: "Context" }));
  expect(dialog.getByText(/Codex reports 18%/)).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Open Context & loadout" }));
  expect(await screen.findByRole("heading", { name: "Context & loadout" })).toBeTruthy();
  expect(screen.getByText(/Codex reports 18%/)).toBeTruthy();
  expect(app.get).not.toHaveBeenCalled();
});

test("the context page updates when a reply lands and the hidden plan meter stays idle", async () => {
  const app = await mount();
  const more = app.socket.sent.find(
    (item) => item.type === "history.more" && item.session_id === CHAT,
  ) as { generation: string; request_id: string } | undefined;
  if (!more) throw new Error("the chat asked for no history");

  act(() => app.socket.receive(frame(2, "turn.started", { turn_id: "t0" })));
  act(() => app.socket.receive(turnDone(3)));
  await settled();
  fireEvent.click(await screen.findByRole("button", { name: "Context window: 10% used" }));
  fireEvent.click(await screen.findByRole("button", { name: "Open Context & loadout" }));
  await settled();
  expect(await screen.findByRole("heading", { name: "Context & loadout" })).toBeTruthy();
  const contextBefore = app.get.mock.calls.length;
  const limitsBefore = app.limits.mock.calls.length;

  // (a) an older history page prepends finished turns, but nothing new landed.
  act(() =>
    app.socket.receive({
      v: 2,
      generation: more.generation,
      request_id: more.request_id,
      type: "history.page",
      session_id: CHAT,
      seq: 1,
      data: {
        events: [
          { type: "user.message", data: { text: "an earlier prompt", command: "", at: "" } },
          {
            type: "turn.done",
            data: { status: "success", usage: USAGE, context_percent: null, duration_ms: 1 },
          },
        ],
        next_before_uuid: null,
      },
    }),
  );
  await settled();
  expect(app.get).toHaveBeenCalledTimes(contextBefore);
  expect(app.limits).toHaveBeenCalledTimes(limitsBefore);

  // (b) a reply that has only started has finished nothing.
  act(() => app.socket.receive(frame(4, "turn.started", { turn_id: "t1" })));
  await settled();
  expect(app.get).toHaveBeenCalledTimes(contextBefore);
  expect(app.limits).toHaveBeenCalledTimes(limitsBefore);

  // Only the visible context page refreshes when the turn ends.
  act(() => app.socket.receive(turnDone(5)));
  await settled();
  expect(app.get).toHaveBeenCalledTimes(contextBefore + 1);
  expect(app.limits).toHaveBeenCalledTimes(limitsBefore);
});

test("the plan meter reads once on a switch between two chats that have no live reply", async () => {
  // Neither chat has a reply landing, so the turn cue is the same for both: only the chat id in
  // the meter's key can tell the switch (the account-wide reading may have moved elsewhere).
  const app = await mount();
  const before = app.limits.mock.calls.length;
  const nav = screen.getByRole("navigation", { name: "Navigation and sessions" });
  await act(async () => fireEvent.click(within(nav).getByText("Chat two")));
  await settled();
  expect(app.limits).toHaveBeenCalledTimes(before + 1);
});

test("a lost Copilot record is not blamed on Copilot, which never held it", async () => {
  const app = await mount("copilot");
  act(() => {
    app.socket.receive({
      v: 2,
      generation: GENERATION,
      request_id: "",
      type: "history.page",
      session_id: CHAT,
      seq: 1,
      data: { events: [], next_before_uuid: null, error: "transcript_missing" },
    });
  });
  expect(
    await screen.findByText("Can't find this chat's record. It may have been deleted or moved."),
  ).toBeTruthy();
});
